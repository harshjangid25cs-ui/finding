import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { env } from "../config/env";
import { normalizeEmailForUniqueness } from "../utils/email";

export type OtpPurpose = "email_verified" | "password_reset";

export const OTP_TTL_MS = 10 * 60 * 1000;
export const OTP_TTL_MINUTES = 10;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_COOLDOWN_MS = 60 * 1000;
export const OTP_MAX_PER_EMAIL_HOUR = 3;
export const OTP_MAX_PER_EMAIL_DAY = 6;
// Campus WiFi NAT-safe per-IP cap (~300 students sharing one IP + launch resends)
export const OTP_MAX_PER_IP_HOUR = 400;
export const PROOF_TTL_SECONDS = 15 * 60;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MAX_STORE_ENTRIES = 10_000;

// Domain-separated subkeys derived from JWT_SECRET via labeled HMAC-SHA256
const OTP_HMAC_KEY = crypto
  .createHmac("sha256", env.JWT_SECRET)
  .update("finding:otp-hmac:v1")
  .digest();

const PROOF_SIGNING_KEY = crypto
  .createHmac("sha256", env.JWT_SECRET)
  .update("finding:proof-jwt:v1")
  .digest("hex");

interface OtpRecord {
  otpDigest: Buffer;
  salt: string;
  expiresAt: number;
  lastSentAt: number;
  attempts: number;
}

/**
 * In-memory OTP and rate-limit stores.
 *
 * Assumption: single server instance (Render free tier). State resets on
 * process restart and is not shared across multiple replicas.
 */
export class OtpService {
  private readonly otpRecords = new Map<string, OtpRecord>();
  private readonly emailSendHistory = new Map<string, number[]>();
  private readonly ipSendHistory = new Map<string, number[]>();
  private readonly usedProofJtis = new Map<string, number>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  private sweepExpired(current: number) {
    for (const [k, rec] of this.otpRecords) {
      if (current > rec.expiresAt) this.otpRecords.delete(k);
    }
    for (const [k, list] of this.emailSendHistory) {
      const pruned = list.filter((ts) => current - ts < DAY_MS);
      if (pruned.length === 0) this.emailSendHistory.delete(k);
      else this.emailSendHistory.set(k, pruned);
    }
    for (const [k, list] of this.ipSendHistory) {
      const pruned = list.filter((ts) => current - ts < HOUR_MS);
      if (pruned.length === 0) this.ipSendHistory.delete(k);
      else this.ipSendHistory.set(k, pruned);
    }
    for (const [jti, expMs] of this.usedProofJtis) {
      if (current > expMs) this.usedProofJtis.delete(jti);
    }
  }

  private enforceCap<T>(map: Map<string, T>) {
    if (map.size <= MAX_STORE_ENTRIES) return;
    const excess = map.size - MAX_STORE_ENTRIES;
    let removed = 0;
    for (const key of map.keys()) {
      map.delete(key);
      removed += 1;
      if (removed >= excess) break;
    }
  }

  private computeDigest(purpose: OtpPurpose, salt: string, canonicalEmail: string, otp: string): Buffer {
    return crypto
      .createHmac("sha256", OTP_HMAC_KEY)
      .update(`${purpose}:${salt}:${canonicalEmail}:${otp}`)
      .digest();
  }

  private recordKey(purpose: OtpPurpose, canonicalEmail: string): string {
    return `${purpose}:${canonicalEmail}`;
  }

  checkSendLimits(
    purpose: OtpPurpose,
    rawEmail: string,
    clientIp: string | null
  ): { allowed: true } | { allowed: false; retryAfterSeconds: number; message: string } {
    const current = this.now();
    this.sweepExpired(current);

    const canonical = normalizeEmailForUniqueness(rawEmail);
    const emailKey = this.recordKey(purpose, canonical);
    const emailHistory = (this.emailSendHistory.get(emailKey) || []).filter(
      (ts) => current - ts < DAY_MS
    );

    if (emailHistory.length > 0) {
      const lastSent = emailHistory[emailHistory.length - 1];
      if (current - lastSent < OTP_COOLDOWN_MS) {
        const waitSec = Math.ceil((OTP_COOLDOWN_MS - (current - lastSent)) / 1000);
        return {
          allowed: false,
          retryAfterSeconds: waitSec,
          message: `Please wait ${waitSec} seconds before requesting a new code.`,
        };
      }
    }

    const emailLastHour = emailHistory.filter((ts) => current - ts < HOUR_MS);
    if (emailLastHour.length >= OTP_MAX_PER_EMAIL_HOUR) {
      return {
        allowed: false,
        retryAfterSeconds: Math.ceil((HOUR_MS - (current - emailLastHour[0])) / 1000),
        message: "Too many verification codes requested. Please try again later.",
      };
    }

    if (emailHistory.length >= OTP_MAX_PER_EMAIL_DAY) {
      return {
        allowed: false,
        retryAfterSeconds: Math.ceil((DAY_MS - (current - emailHistory[0])) / 1000),
        message: "Daily verification code limit reached. Please try again tomorrow.",
      };
    }

    if (clientIp) {
      const ipHistory = (this.ipSendHistory.get(clientIp) || []).filter((ts) => current - ts < HOUR_MS);
      if (ipHistory.length >= OTP_MAX_PER_IP_HOUR) {
        return {
          allowed: false,
          retryAfterSeconds: Math.ceil((HOUR_MS - (current - ipHistory[0])) / 1000),
          message: "Too many verification requests from your network. Please try again later.",
        };
      }
    }

    return { allowed: true };
  }

  recordSendAttempt(purpose: OtpPurpose, rawEmail: string, clientIp: string | null) {
    const current = this.now();
    const canonical = normalizeEmailForUniqueness(rawEmail);
    const emailKey = this.recordKey(purpose, canonical);
    const emailHistory = (this.emailSendHistory.get(emailKey) || []).filter(
      (ts) => current - ts < DAY_MS
    );
    emailHistory.push(current);
    this.emailSendHistory.set(emailKey, emailHistory);
    this.enforceCap(this.emailSendHistory);

    if (clientIp) {
      const ipHistory = (this.ipSendHistory.get(clientIp) || []).filter((ts) => current - ts < HOUR_MS);
      ipHistory.push(current);
      this.ipSendHistory.set(clientIp, ipHistory);
      this.enforceCap(this.ipSendHistory);
    }
  }

  createOtp(purpose: OtpPurpose, rawEmail: string): string {
    const current = this.now();
    this.sweepExpired(current);

    const canonical = normalizeEmailForUniqueness(rawEmail);
    const otp = crypto.randomInt(100000, 1000000).toString();
    const salt = crypto.randomBytes(16).toString("hex");
    const otpDigest = this.computeDigest(purpose, salt, canonical, otp);

    // Overwrites any previous OTP for this (purpose, canonicalEmail), invalidating it immediately.
    this.otpRecords.set(this.recordKey(purpose, canonical), {
      otpDigest,
      salt,
      expiresAt: current + OTP_TTL_MS,
      lastSentAt: current,
      attempts: 0,
    });
    this.enforceCap(this.otpRecords);
    return otp;
  }

  deleteOtp(purpose: OtpPurpose, rawEmail: string) {
    const canonical = normalizeEmailForUniqueness(rawEmail);
    this.otpRecords.delete(this.recordKey(purpose, canonical));
  }

  verifyOtp(
    purpose: OtpPurpose,
    rawEmail: string,
    submittedOtp: string
  ): { ok: true } | { ok: false; status: number; error: string } {
    const current = this.now();
    const canonical = normalizeEmailForUniqueness(rawEmail);
    const key = this.recordKey(purpose, canonical);
    const record = this.otpRecords.get(key);

    if (!record) {
      return { ok: false, status: 400, error: "Invalid or expired verification code." };
    }

    if (current > record.expiresAt) {
      this.otpRecords.delete(key);
      return { ok: false, status: 410, error: "Verification code has expired. Please request a new code." };
    }

    const candidate = String(submittedOtp || "").trim();
    const candidateDigest = this.computeDigest(purpose, record.salt, canonical, candidate);
    const matches =
      candidateDigest.length === record.otpDigest.length &&
      crypto.timingSafeEqual(candidateDigest, record.otpDigest);

    if (!matches) {
      record.attempts += 1;
      if (record.attempts >= OTP_MAX_ATTEMPTS) {
        this.otpRecords.delete(key);
        return {
          ok: false,
          status: 429,
          error: "Too many failed attempts. Please request a new code.",
        };
      }
      return { ok: false, status: 400, error: "Invalid or expired verification code." };
    }

    // Single-use: consume OTP immediately on success.
    this.otpRecords.delete(key);
    return { ok: true };
  }

  issueVerificationProof(purpose: OtpPurpose, rawEmail: string): string {
    const canonical = normalizeEmailForUniqueness(rawEmail);
    return jwt.sign(
      {
        purpose,
        email: canonical,
        jti: crypto.randomUUID(),
      },
      PROOF_SIGNING_KEY,
      { algorithm: "HS256", expiresIn: PROOF_TTL_SECONDS }
    );
  }

  consumeVerificationProof(
    token: unknown,
    expectedPurpose: OtpPurpose,
    rawEmail: string
  ): boolean {
    if (typeof token !== "string" || !token.trim()) {
      return false;
    }

    const current = this.now();
    this.sweepExpired(current);

    let decoded: any;
    try {
      decoded = jwt.verify(token.trim(), PROOF_SIGNING_KEY, { algorithms: ["HS256"] });
    } catch {
      return false;
    }

    const canonical = normalizeEmailForUniqueness(rawEmail);
    if (
      !decoded ||
      decoded.purpose !== expectedPurpose ||
      typeof decoded.email !== "string" ||
      decoded.email !== canonical ||
      typeof decoded.jti !== "string" ||
      !decoded.jti
    ) {
      return false;
    }

    if (this.usedProofJtis.has(decoded.jti)) {
      return false;
    }

    const expMs = typeof decoded.exp === "number" ? decoded.exp * 1000 : current + PROOF_TTL_SECONDS * 1000;
    this.usedProofJtis.set(decoded.jti, expMs);
    this.enforceCap(this.usedProofJtis);
    return true;
  }
}

export function buildOtpEmail(otp: string, purpose: OtpPurpose): {
  subject: string;
  text: string;
  html: string;
} {
  const isReset = purpose === "password_reset";
  const subject = isReset
    ? `${otp} is your Finding password reset code`
    : `${otp} is your Finding verification code`;
  const heading = isReset ? "Finding password reset" : "Finding email verification";
  const bodyLine = isReset
    ? "Use the code below to reset your Finding password."
    : "Use the code below to verify your email address for Finding.";

  // Plain text + minimal HTML. No links and no images.
  const text = [
    `${bodyLine}`,
    "",
    `Code: ${otp}`,
    "",
    `This code expires in ${OTP_TTL_MINUTES} minutes.`,
    "If you did not request this, you can safely ignore this email.",
  ].join("\n");

  const html = `<!doctype html>
<html>
  <body style="font-family: Arial, sans-serif; color: #222; line-height: 1.5; padding: 16px;">
    <h2 style="margin: 0 0 12px 0;">${heading}</h2>
    <p style="margin: 0 0 16px 0;">${bodyLine}</p>
    <p style="font-size: 28px; font-weight: bold; letter-spacing: 6px; margin: 0 0 16px 0;">${otp}</p>
    <p style="margin: 0 0 8px 0;">This code expires in ${OTP_TTL_MINUTES} minutes.</p>
    <p style="margin: 0; color: #555; font-size: 13px;">If you did not request this, you can safely ignore this email.</p>
  </body>
</html>`;

  return { subject, text, html };
}

export const defaultOtpService = new OtpService();
