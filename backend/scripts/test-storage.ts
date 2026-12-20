/**
 * Manual Backblaze B2 / S3-compatible storage compatibility test.
 *
 * Steps: generate -> upload -> presign -> fetch -> delete.
 * Usage:
 *   cd backend
 *   npx tsx scripts/test-storage.ts
 *
 * Prints ONLY pass/fail statuses, Node/sharp versions, and allowlisted
 * failure metadata (step, errorName, errorCode, httpStatus, static B2 hint).
 * Never logs endpoints, bucket names, keys, URLs, request IDs, stack traces,
 * error messages, credentials, or image bytes.
 */
import { idPhotoStorage } from "../src/services/idPhotoStorage";

export type StorageTestStep = "generate" | "upload" | "presign" | "fetch" | "delete";

const SAFE_IDENT_REGEX = /^[A-Za-z][A-Za-z0-9_]{0,60}$/;

function sanitizeIdentifier(value: unknown, fallback: string): string {
  if (typeof value === "string" && SAFE_IDENT_REGEX.test(value)) {
    return value;
  }
  return fallback;
}

function getSafeHint(step: StorageTestStep, errorCode: string, httpStatus: number | null): string {
  if (step === "generate") {
    return "sharp failed to load or run; use Node 22 LTS and reinstall dependencies with npm ci.";
  }

  switch (errorCode) {
    case "NoSuchBucket":
      return "Check S3_BUCKET matches your exact B2 bucket name and S3_REGION matches its region.";
    case "InvalidAccessKeyId":
      return "Check S3_ACCESS_KEY_ID (do not use a Master Application Key with S3).";
    case "SignatureDoesNotMatch":
      return "Check S3_SECRET_ACCESS_KEY and S3_REGION (and ensure no extra spaces).";
    case "AccessDenied":
      return "Check B2 application key capabilities (readFiles, writeFiles, deleteFiles, listAllBucketNames) and bucket scope.";
    case "InvalidBucketName":
      return "Check S3_BUCKET formatting (no https://, slashes, or trailing spaces).";
    case "MalformedXML":
    case "InvalidRequest":
    case "XAmzContentSHA256Mismatch":
      return "Check S3 checksum compatibility and B2 endpoint settings.";
    case "ENOTFOUND":
    case "EAI_AGAIN":
    case "TimeoutError":
    case "ECONNREFUSED":
      return "Check S3_ENDPOINT hostname and outbound network access.";
    case "ExpiredToken":
    case "RequestTimeTooSkewed":
      return "Check system clock skew against UTC.";
    default:
      break;
  }

  if (httpStatus === 403) {
    return "Check B2 application key capabilities (readFiles, writeFiles, deleteFiles, listAllBucketNames) and bucket scope.";
  }
  if (step === "fetch") {
    return "Presigned GET failed; verify readFiles capability and ResponseContentType support.";
  }
  return "Verify S3_ENDPOINT, S3_REGION, S3_BUCKET, and scoped B2 application key settings.";
}

export function formatSafeStorageFailure(
  step: StorageTestStep,
  err: unknown,
  httpStatusOverride?: number
): string {
  const anyErr = (err && typeof err === "object" ? err : {}) as Record<string, any>;
  const errorName = sanitizeIdentifier(anyErr.name, "unknown");
  const errorCode = sanitizeIdentifier(anyErr.Code ?? anyErr.code, "unknown");
  const rawStatus =
    typeof httpStatusOverride === "number"
      ? httpStatusOverride
      : anyErr.$metadata?.httpStatusCode;
  const httpStatusNum =
    typeof rawStatus === "number" && Number.isInteger(rawStatus) && rawStatus >= 100 && rawStatus <= 599
      ? rawStatus
      : null;
  const httpStatusLabel = httpStatusNum !== null ? String(httpStatusNum) : "none";
  const hint = getSafeHint(step, errorCode, httpStatusNum);

  return `FAIL | step=${step} errorName=${errorName} errorCode=${errorCode} httpStatus=${httpStatusLabel} hint="${hint}"`;
}

function getSharpVersion(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const pkg = require("sharp/package.json");
    if (typeof pkg?.version === "string" && /^[0-9A-Za-z._-]+$/.test(pkg.version)) {
      return pkg.version;
    }
  } catch {}
  return "unavailable";
}

async function main() {
  console.log(`INFO | node=${process.version} sharp=${getSharpVersion()}`);

  if (!idPhotoStorage.isConfigured()) {
    console.log(
      'FAIL | step=upload errorName=ConfigError errorCode=MissingS3Env httpStatus=none hint="Set all S3_* env vars in backend/.env before running test-storage.ts."'
    );
    process.exit(1);
  }

  let jpegBuffer: Buffer | null = null;
  let uploadedKey: string | null = null;
  let signedUrl: string | null = null;
  let failed = false;

  const pass = (step: StorageTestStep, detail?: string) =>
    console.log(`PASS | step=${step}${detail ? ` (${detail})` : ""}`);
  const fail = (step: StorageTestStep, err: unknown, httpStatusOverride?: number) => {
    failed = true;
    process.exitCode = 1;
    console.log(formatSafeStorageFailure(step, err, httpStatusOverride));
  };

  try {
    // 1. generate
    try {
      const sharpModule = await import("sharp");
      const sharp = sharpModule.default;
      jpegBuffer = await sharp({
        create: { width: 8, height: 8, channels: 3, background: { r: 64, g: 128, b: 192 } },
      })
        .jpeg({ quality: 80 })
        .toBuffer();
      pass("generate", "tiny JPEG created with sharp");
    } catch (err) {
      fail("generate", err);
      return;
    }

    // 2. upload
    try {
      uploadedKey = await idPhotoStorage.uploadProcessedPhoto(jpegBuffer);
      pass("upload", "JPEG object stored");
    } catch (err) {
      fail("upload", err);
      return;
    }

    // 3. presign
    try {
      const signed = await idPhotoStorage.createAdminPresignedUrl(uploadedKey);
      if (
        signed.expiresInSeconds === 300 &&
        signed.contentType === "image/jpeg" &&
        signed.url.startsWith("https://")
      ) {
        signedUrl = signed.url;
        pass("presign", "5-minute HTTPS presigned GET URL created");
      } else {
        fail("presign", { name: "InvalidPresignResult", code: "InvalidRequest" });
        return;
      }
    } catch (err) {
      fail("presign", err);
      return;
    }

    // 4. fetch
    try {
      const res = await fetch(signedUrl);
      const contentType = (res.headers.get("content-type") || "").toLowerCase();
      const body = Buffer.from(await res.arrayBuffer());
      if (
        res.status === 200 &&
        contentType.includes("image/jpeg") &&
        body.length > 0 &&
        body[0] === 0xff &&
        body[1] === 0xd8
      ) {
        pass("fetch", "HTTP 200, image/jpeg, valid JPEG bytes");
      } else {
        fail(
          "fetch",
          {
            name: "FetchValidationError",
            code: res.status === 403 ? "AccessDenied" : "UnexpectedResponse",
          },
          res.status
        );
      }
    } catch (err) {
      fail("fetch", err);
    }
  } finally {
    // 5. delete (always attempt cleanup if upload succeeded)
    if (uploadedKey) {
      try {
        await idPhotoStorage.deletePhoto(uploadedKey);
        pass("delete", "test object removed");
      } catch (err) {
        fail("delete", err);
      }
    }
  }

  if (failed) {
    process.exit(1);
  }
  console.log("All storage compatibility checks passed.");
}

if (require.main === module) {
  main()
    .then(() => {
      if (process.exitCode && process.exitCode !== 0) {
        process.exit(process.exitCode);
      }
    })
    .catch((err) => {
      console.log(formatSafeStorageFailure("upload", err));
      process.exit(1);
    });
}
