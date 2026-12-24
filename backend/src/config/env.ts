import dotenv from "dotenv";

// Load .env before any module reads process.env
dotenv.config();

export interface EnvConfig {
  DATABASE_URL: string;
  DIRECT_URL?: string;
  JWT_SECRET: string;
  ADMIN_SEED_EMAIL: string;
  ADMIN_SEED_PASSWORD: string;
  BREVO_API_KEY?: string;
  MAILJET_API_KEY?: string;
  MAILJET_API_SECRET?: string;
  EMAIL_FROM?: string;
  EMAIL_FROM_NAME: string;
  EMAIL_SINK?: "console";
  TRUST_PROXY_HOPS: number;
  FRONTEND_ORIGINS: string[];
  TURNSTILE_SECRET_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  ENABLE_DEBUG_ENDPOINTS: boolean;
  S3_ENDPOINT?: string;
  S3_REGION?: string;
  S3_BUCKET?: string;
  S3_ACCESS_KEY_ID?: string;
  S3_SECRET_ACCESS_KEY?: string;
  ID_PHOTO_RETENTION_DAYS: number;
  PORT: number;
  NODE_ENV: string;
}

const MIN_JWT_SECRET_LENGTH = 32;
const MIN_ADMIN_PASSWORD_LENGTH = 12;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const POSTGRES_URL_REGEX = /^postgres(?:ql)?:\/\//i;
const DEV_LOCAL_ORIGINS = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:5174",
  "http://127.0.0.1:5174",
];

function parseOrigins(raw: string, errors: string[]): string[] {
  const result: string[] = [];
  if (!raw) return result;
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed === "*" || trimmed.includes("*")) {
      errors.push("FRONTEND_ORIGINS must not contain wildcards");
      return [];
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        errors.push("FRONTEND_ORIGINS entries must use http:// or https://");
        return [];
      }
      if (parsed.pathname !== "/" || parsed.search || parsed.hash) {
        errors.push("FRONTEND_ORIGINS entries must be bare origins without path, query, or hash");
        return [];
      }
      if (!result.includes(parsed.origin)) {
        result.push(parsed.origin);
      }
    } catch {
      errors.push("FRONTEND_ORIGINS contains an invalid origin URL");
      return [];
    }
  }
  return result;
}

function validateEnv(): EnvConfig {
  const errors: string[] = [];

  const databaseUrl = (process.env.DATABASE_URL || "").trim();
  if (!databaseUrl) {
    errors.push("DATABASE_URL is required");
  } else if (!POSTGRES_URL_REGEX.test(databaseUrl)) {
    errors.push("DATABASE_URL must start with postgres:// or postgresql://");
  }

  const directUrl = (process.env.DIRECT_URL || "").trim() || undefined;

  const jwtSecret = process.env.JWT_SECRET || "";
  if (!jwtSecret.trim()) {
    errors.push("JWT_SECRET is required");
  } else if (jwtSecret.length < MIN_JWT_SECRET_LENGTH) {
    errors.push(`JWT_SECRET must be at least ${MIN_JWT_SECRET_LENGTH} characters long`);
  }

  const adminSeedEmail = (process.env.ADMIN_SEED_EMAIL || "").trim().toLowerCase();
  if (!adminSeedEmail) {
    errors.push("ADMIN_SEED_EMAIL is required");
  } else if (!EMAIL_REGEX.test(adminSeedEmail)) {
    errors.push("ADMIN_SEED_EMAIL must be a valid email address");
  }

  const adminSeedPassword = process.env.ADMIN_SEED_PASSWORD || "";
  if (!adminSeedPassword) {
    errors.push("ADMIN_SEED_PASSWORD is required");
  } else if (adminSeedPassword.length < MIN_ADMIN_PASSWORD_LENGTH) {
    errors.push(`ADMIN_SEED_PASSWORD must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters long`);
  }

  const rawPort = (process.env.PORT || "5000").trim();
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    errors.push("PORT must be an integer between 1 and 65535");
  }

  const nodeEnv = (process.env.NODE_ENV || "development").trim() || "development";
  const isProduction = nodeEnv === "production";
  const isHostedPlatform = Boolean(
    (process.env.RENDER || "").trim() || (process.env.VERCEL || "").trim()
  );

  if (isHostedPlatform && !isProduction) {
    console.warn(
      '[CONFIG] Warning: running on a hosted platform while NODE_ENV is not "production".'
    );
  }

  const rawEmailSink = (process.env.EMAIL_SINK || "").trim().toLowerCase();
  let emailSink: "console" | undefined;
  if (rawEmailSink) {
    if (isHostedPlatform) {
      errors.push("EMAIL_SINK is forbidden on hosted platforms");
    } else if (nodeEnv !== "development" && nodeEnv !== "test") {
      errors.push("EMAIL_SINK is forbidden outside development and test environments");
    } else if (rawEmailSink !== "console") {
      errors.push("EMAIL_SINK must be 'console' when set");
    } else {
      emailSink = "console";
    }
  }

  const brevoApiKey = (process.env.BREVO_API_KEY || "").trim() || undefined;
  const mailjetApiKey = (process.env.MAILJET_API_KEY || "").trim() || undefined;
  const mailjetApiSecret = (process.env.MAILJET_API_SECRET || "").trim() || undefined;
  const emailFrom = (process.env.EMAIL_FROM || "").trim() || undefined;
  const emailFromName = (process.env.EMAIL_FROM_NAME || "").trim() || "Finding";

  if ((mailjetApiKey && !mailjetApiSecret) || (!mailjetApiKey && mailjetApiSecret)) {
    errors.push("MAILJET_API_KEY and MAILJET_API_SECRET must both be provided together");
  }

  if (emailFrom && !EMAIL_REGEX.test(emailFrom)) {
    errors.push("EMAIL_FROM must be a valid email address");
  }

  const rawTrustProxy = (process.env.TRUST_PROXY_HOPS ?? (isProduction ? "1" : "0")).trim();
  const trustProxyHops = Number(rawTrustProxy);
  if (!Number.isInteger(trustProxyHops) || trustProxyHops < 0 || trustProxyHops > 5) {
    errors.push("TRUST_PROXY_HOPS must be an integer between 0 and 5");
  }

  const configuredOrigins = parseOrigins((process.env.FRONTEND_ORIGINS || "").trim(), errors);
  const frontendOrigins = isProduction
    ? configuredOrigins
    : Array.from(new Set([...configuredOrigins, ...DEV_LOCAL_ORIGINS]));

  const turnstileSecretKey = (process.env.TURNSTILE_SECRET_KEY || "").trim() || undefined;
  const googleClientId = (process.env.GOOGLE_CLIENT_ID || "").trim() || undefined;
  const enableDebugEndpoints = (process.env.ENABLE_DEBUG_ENDPOINTS || "").trim().toLowerCase() === "true";

  const s3Endpoint = (process.env.S3_ENDPOINT || "").trim() || undefined;
  const s3Region = (process.env.S3_REGION || "").trim() || undefined;
  const s3Bucket = (process.env.S3_BUCKET || "").trim() || undefined;
  const s3AccessKeyId = (process.env.S3_ACCESS_KEY_ID || "").trim() || undefined;
  const s3SecretAccessKey = (process.env.S3_SECRET_ACCESS_KEY || "").trim() || undefined;

  if (s3Endpoint) {
    try {
      const parsed = new URL(s3Endpoint);
      if (parsed.protocol !== "https:") {
        errors.push("S3_ENDPOINT must use https://");
      }
    } catch {
      errors.push("S3_ENDPOINT must be a valid URL");
    }
  }

  const s3Fields = [s3Endpoint, s3Region, s3Bucket, s3AccessKeyId, s3SecretAccessKey];
  const s3SetCount = s3Fields.filter(Boolean).length;
  if (s3SetCount > 0 && s3SetCount < s3Fields.length) {
    errors.push("S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY must all be provided together");
  }

  const rawRetention = (process.env.ID_PHOTO_RETENTION_DAYS || "7").trim();
  const idPhotoRetentionDays = Number(rawRetention);
  if (!Number.isInteger(idPhotoRetentionDays) || idPhotoRetentionDays < 1 || idPhotoRetentionDays > 365) {
    errors.push("ID_PHOTO_RETENTION_DAYS must be an integer between 1 and 365");
  }

  const hasAnyEmailProvider = Boolean(brevoApiKey || (mailjetApiKey && mailjetApiSecret));
  if (isProduction) {
    if (!hasAnyEmailProvider) {
      errors.push("At least one email provider (BREVO_API_KEY or MAILJET_API_KEY/MAILJET_API_SECRET) is required in production");
    }
    if (!emailFrom) {
      errors.push("EMAIL_FROM is required in production");
    }
    if (configuredOrigins.length === 0) {
      errors.push("FRONTEND_ORIGINS is required in production");
    }
    if (!turnstileSecretKey) {
      errors.push("TURNSTILE_SECRET_KEY is required in production");
    }
    if (s3SetCount < s3Fields.length) {
      errors.push("S3 object storage configuration (S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY) is required in production");
    }
  }

  if (errors.length > 0) {
    throw new Error(
      `Invalid or missing environment configuration:\n  - ${errors.join("\n  - ")}`
    );
  }

  return {
    DATABASE_URL: databaseUrl,
    DIRECT_URL: directUrl,
    JWT_SECRET: jwtSecret,
    ADMIN_SEED_EMAIL: adminSeedEmail,
    ADMIN_SEED_PASSWORD: adminSeedPassword,
    BREVO_API_KEY: brevoApiKey,
    MAILJET_API_KEY: mailjetApiKey,
    MAILJET_API_SECRET: mailjetApiSecret,
    EMAIL_FROM: emailFrom,
    EMAIL_FROM_NAME: emailFromName,
    EMAIL_SINK: emailSink,
    TRUST_PROXY_HOPS: trustProxyHops,
    FRONTEND_ORIGINS: frontendOrigins,
    TURNSTILE_SECRET_KEY: turnstileSecretKey,
    GOOGLE_CLIENT_ID: googleClientId,
    ENABLE_DEBUG_ENDPOINTS: enableDebugEndpoints,
    S3_ENDPOINT: s3Endpoint,
    S3_REGION: s3Region,
    S3_BUCKET: s3Bucket,
    S3_ACCESS_KEY_ID: s3AccessKeyId,
    S3_SECRET_ACCESS_KEY: s3SecretAccessKey,
    ID_PHOTO_RETENTION_DAYS: idPhotoRetentionDays,
    PORT: port,
    NODE_ENV: nodeEnv,
  };
}

let cachedEnv: EnvConfig | null = null;

export const env: EnvConfig = new Proxy({} as EnvConfig, {
  get(_target, prop: keyof EnvConfig) {
    if (!cachedEnv) {
      cachedEnv = validateEnv();
    }
    return cachedEnv[prop];
  },
  ownKeys() {
    if (!cachedEnv) {
      cachedEnv = validateEnv();
    }
    return Reflect.ownKeys(cachedEnv);
  },
  getOwnPropertyDescriptor(_target, prop) {
    if (!cachedEnv) {
      cachedEnv = validateEnv();
    }
    return Object.getOwnPropertyDescriptor(cachedEnv, prop);
  },
});

export interface PurgeEnvConfig {
  DATABASE_URL: string;
  S3_ENDPOINT?: string;
  S3_REGION?: string;
  S3_BUCKET?: string;
  S3_ACCESS_KEY_ID?: string;
  S3_SECRET_ACCESS_KEY?: string;
  ID_PHOTO_RETENTION_DAYS: number;
}

/**
 * Minimal environment loader for standalone retention-purge jobs.
 * Avoids requiring JWT_SECRET, admin seed credentials, Turnstile, or email API keys.
 */
export function getPurgeEnv(requireStorage = false): PurgeEnvConfig {
  const errors: string[] = [];

  const databaseUrl = (process.env.DATABASE_URL || "").trim();
  if (!databaseUrl) {
    errors.push("DATABASE_URL is required");
  } else if (!POSTGRES_URL_REGEX.test(databaseUrl)) {
    errors.push("DATABASE_URL must start with postgres:// or postgresql://");
  }

  const s3Endpoint = (process.env.S3_ENDPOINT || "").trim() || undefined;
  const s3Region = (process.env.S3_REGION || "").trim() || undefined;
  const s3Bucket = (process.env.S3_BUCKET || "").trim() || undefined;
  const s3AccessKeyId = (process.env.S3_ACCESS_KEY_ID || "").trim() || undefined;
  const s3SecretAccessKey = (process.env.S3_SECRET_ACCESS_KEY || "").trim() || undefined;

  if (s3Endpoint) {
    try {
      const parsed = new URL(s3Endpoint);
      if (parsed.protocol !== "https:") {
        errors.push("S3_ENDPOINT must use https://");
      }
    } catch {
      errors.push("S3_ENDPOINT must be a valid URL");
    }
  }

  const s3Fields = [s3Endpoint, s3Region, s3Bucket, s3AccessKeyId, s3SecretAccessKey];
  const s3SetCount = s3Fields.filter(Boolean).length;
  if (requireStorage && s3SetCount < s3Fields.length) {
    errors.push("S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY are required for --apply");
  } else if (s3SetCount > 0 && s3SetCount < s3Fields.length) {
    errors.push("S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY must all be provided together");
  }

  const rawRetention = (process.env.ID_PHOTO_RETENTION_DAYS || "7").trim();
  const idPhotoRetentionDays = Number(rawRetention);
  if (!Number.isInteger(idPhotoRetentionDays) || idPhotoRetentionDays < 1 || idPhotoRetentionDays > 365) {
    errors.push("ID_PHOTO_RETENTION_DAYS must be an integer between 1 and 365");
  }

  if (errors.length > 0) {
    throw new Error(
      `Invalid or missing purge environment configuration:\n  - ${errors.join("\n  - ")}`
    );
  }

  return {
    DATABASE_URL: databaseUrl,
    S3_ENDPOINT: s3Endpoint,
    S3_REGION: s3Region,
    S3_BUCKET: s3Bucket,
    S3_ACCESS_KEY_ID: s3AccessKeyId,
    S3_SECRET_ACCESS_KEY: s3SecretAccessKey,
    ID_PHOTO_RETENTION_DAYS: idPhotoRetentionDays,
  };
}
