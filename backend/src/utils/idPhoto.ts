import type { Request, Response, NextFunction } from "express";

export const MAX_ID_PHOTO_DECODED_BYTES = 3.5 * 1024 * 1024;
export const ID_UPLOAD_JSON_LIMIT = "6mb";

const ID_PHOTO_DATA_URL_REGEX = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\r\n]+)$/i;

export function requireJsonContentType(req: Request, res: Response, next: NextFunction) {
  if (!req.is("application/json")) {
    return res.status(415).json({ error: "Content-Type must be application/json." });
  }
  return next();
}

export function validateIdPhotoDataUrl(
  raw: unknown
): { ok: true; dataUrl: string } | { ok: false; status: number; error: string } {
  if (typeof raw !== "string" || !raw.trim()) {
    return { ok: false, status: 400, error: "No ID photo provided." };
  }

  const trimmed = raw.trim();
  const match = ID_PHOTO_DATA_URL_REGEX.exec(trimmed);
  if (!match) {
    return {
      ok: false,
      status: 415,
      error: "ID photo must be a JPEG, PNG, or WebP base64 image.",
    };
  }

  const base64Clean = match[2].replace(/\s+/g, "");
  const padding = base64Clean.endsWith("==") ? 2 : base64Clean.endsWith("=") ? 1 : 0;
  const decodedBytes = Math.floor((base64Clean.length * 3) / 4) - padding;

  if (decodedBytes <= 0) {
    return { ok: false, status: 400, error: "ID photo payload is empty or malformed." };
  }
  if (decodedBytes > MAX_ID_PHOTO_DECODED_BYTES) {
    return {
      ok: false,
      status: 413,
      error: "ID photo exceeds the 3.5 MB maximum size.",
    };
  }

  return { ok: true, dataUrl: trimmed };
}
