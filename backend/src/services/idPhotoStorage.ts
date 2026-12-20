import crypto from "node:crypto";
import sharp from "sharp";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { env } from "../config/env";
import { MAX_ID_PHOTO_DECODED_BYTES } from "../utils/idPhoto";

// Render free tier (512 MB RAM): disable sharp cache & limit concurrency to 1.
sharp.cache(false);
sharp.concurrency(1);

const MAX_INPUT_PIXELS = 25_000_000;
const MAX_OUTPUT_DIMENSION = 1600;
const PRESIGNED_URL_TTL_SECONDS = 300; // 5 minutes
const DATA_URL_BASE64_REGEX = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\r\n]+)$/i;

export type DetectedImageType = "jpeg" | "png" | "webp";

export function detectImageMagicBytes(buf: Buffer): DetectedImageType | null {
  if (buf.length < 12) return null;

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "jpeg";
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return "png";
  }

  // WebP: "RIFF" <4 bytes> "WEBP"
  if (
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "webp";
  }

  return null;
}

export async function validateAndReencodeIdPhoto(
  rawDataUrl: unknown
): Promise<{ ok: true; buffer: Buffer; contentType: "image/jpeg" } | { ok: false; status: number; error: string }> {
  if (typeof rawDataUrl !== "string" || !rawDataUrl.trim()) {
    return { ok: false, status: 400, error: "No ID photo provided." };
  }

  const match = DATA_URL_BASE64_REGEX.exec(rawDataUrl.trim());
  if (!match) {
    return {
      ok: false,
      status: 415,
      error: "ID photo must be a JPEG, PNG, or WebP base64 image.",
    };
  }

  const base64Clean = match[2].replace(/\s+/g, "");
  const padding = base64Clean.endsWith("==") ? 2 : base64Clean.endsWith("=") ? 1 : 0;
  const estimatedBytes = Math.floor((base64Clean.length * 3) / 4) - padding;
  if (estimatedBytes <= 0) {
    return { ok: false, status: 400, error: "ID photo payload is empty or malformed." };
  }
  if (estimatedBytes > MAX_ID_PHOTO_DECODED_BYTES) {
    return { ok: false, status: 413, error: "ID photo exceeds the 3.5 MB maximum size." };
  }

  const decoded = Buffer.from(base64Clean, "base64");
  if (decoded.length > MAX_ID_PHOTO_DECODED_BYTES) {
    return { ok: false, status: 413, error: "ID photo exceeds the 3.5 MB maximum size." };
  }

  // Verify real file signature (magic bytes), never trust declared data-URL MIME alone.
  if (!detectImageMagicBytes(decoded)) {
    return {
      ok: false,
      status: 415,
      error: "Uploaded file is not a valid JPEG, PNG, or WebP image.",
    };
  }

  try {
    // Re-encode with sharp: strips EXIF/GPS/metadata by default (no .withMetadata()).
    const reencoded = await sharp(decoded, {
      limitInputPixels: MAX_INPUT_PIXELS,
      failOn: "error",
    })
      .rotate()
      .resize({
        width: MAX_OUTPUT_DIMENSION,
        height: MAX_OUTPUT_DIMENSION,
        fit: "inside",
        withoutEnlargement: true,
      })
      .jpeg({ quality: 80 })
      .toBuffer();

    return { ok: true, buffer: reencoded, contentType: "image/jpeg" };
  } catch {
    // Never return 500 on malformed/corrupt image payloads.
    return {
      ok: false,
      status: 415,
      error: "Unable to decode uploaded image.",
    };
  }
}

export interface ObjectStorageAdapter {
  isConfigured(): boolean;
  putObject(key: string, body: Buffer, contentType: string): Promise<void>;
  deleteObject(key: string): Promise<void>;
  getPresignedGetUrl(key: string, expiresInSeconds: number, contentType: string): Promise<string>;
}

class S3ObjectStorageAdapter implements ObjectStorageAdapter {
  private client: S3Client | null = null;
  private readonly bucket: string | undefined;

  constructor() {
    this.bucket = env.S3_BUCKET;
    if (
      env.S3_ENDPOINT &&
      env.S3_REGION &&
      env.S3_BUCKET &&
      env.S3_ACCESS_KEY_ID &&
      env.S3_SECRET_ACCESS_KEY
    ) {
      this.client = new S3Client({
        endpoint: env.S3_ENDPOINT,
        region: env.S3_REGION,
        forcePathStyle: true,
        // Backblaze B2 compatibility with AWS SDK v3 flexible checksums.
        requestChecksumCalculation: "WHEN_REQUIRED",
        responseChecksumValidation: "WHEN_REQUIRED",
        credentials: {
          accessKeyId: env.S3_ACCESS_KEY_ID,
          secretAccessKey: env.S3_SECRET_ACCESS_KEY,
        },
      });
    }
  }

  isConfigured(): boolean {
    return Boolean(this.client && this.bucket);
  }

  async putObject(key: string, body: Buffer, contentType: string): Promise<void> {
    if (!this.client || !this.bucket) {
      throw new Error("Object storage not configured");
    }
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      })
    );
  }

  async deleteObject(key: string): Promise<void> {
    if (!this.client || !this.bucket) {
      throw new Error("Object storage not configured");
    }
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: key,
      })
    );
  }

  async getPresignedGetUrl(
    key: string,
    expiresInSeconds: number,
    contentType: string
  ): Promise<string> {
    if (!this.client || !this.bucket) {
      throw new Error("Object storage not configured");
    }
    const cmd = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ResponseContentType: contentType,
    });
    return getSignedUrl(this.client, cmd, { expiresIn: expiresInSeconds });
  }
}

export class IdPhotoStorageService {
  constructor(private adapter: ObjectStorageAdapter) {}

  /** Test hook: swap storage adapter (e.g. in-memory fake for tests). */
  setAdapter(adapter: ObjectStorageAdapter) {
    this.adapter = adapter;
  }

  isConfigured(): boolean {
    return this.adapter.isConfigured();
  }

  generateKey(): string {
    return `id-photos/${crypto.randomUUID()}.jpg`;
  }

  async uploadProcessedPhoto(buffer: Buffer): Promise<string> {
    const key = this.generateKey();
    await this.adapter.putObject(key, buffer, "image/jpeg");
    return key;
  }

  async deletePhoto(key: string): Promise<void> {
    if (!key) return;
    await this.adapter.deleteObject(key);
  }

  async createAdminPresignedUrl(key: string): Promise<{ url: string; expiresInSeconds: number; contentType: "image/jpeg" }> {
    const url = await this.adapter.getPresignedGetUrl(
      key,
      PRESIGNED_URL_TTL_SECONDS,
      "image/jpeg"
    );
    return {
      url,
      expiresInSeconds: PRESIGNED_URL_TTL_SECONDS,
      contentType: "image/jpeg",
    };
  }
}

export const idPhotoStorage = new IdPhotoStorageService(new S3ObjectStorageAdapter());
