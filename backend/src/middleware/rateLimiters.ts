import type { Request, Response } from "express";
import { rateLimit, type RateLimitRequestHandler } from "express-rate-limit";
import { resolveClientIp } from "../utils/clientIp";
import { normalizeEmailForUniqueness } from "../utils/email";

/**
 * In-memory HTTP rate limiters (single-instance assumption on Render free tier).
 *
 * Calibrated for ~300 students sharing a single campus WiFi NAT IP:
 * generous per-IP caps + stricter per-email / per-user caps + failed-only
 * composite (email + IP) buckets to avoid targeted lockout of victims.
 */

const MIN_MS = 60 * 1000;
const FIFTEEN_MIN_MS = 15 * MIN_MS;
const HOUR_MS = 60 * MIN_MS;

function isHealthRequest(req: Request): boolean {
  const pathOnly = (req.originalUrl || req.url || "").split("?")[0];
  return req.path === "/api/health" || pathOnly === "/api/health" || pathOnly === "/health";
}

function sendRateLimitResponse(windowMs: number) {
  return (req: Request, res: Response) => {
    const resetTime = (req as any).rateLimit?.resetTime;
    const retryAfterSec =
      resetTime instanceof Date
        ? Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000))
        : Math.max(1, Math.ceil(windowMs / 1000));
    res.setHeader("Retry-After", String(retryAfterSec));
    return res.status(429).json({
      error: "Too many requests. Please try again later.",
    });
  };
}

function emailKeyFromReq(req: Request): string {
  const raw = req.body?.email ?? req.body?.username;
  if (typeof raw !== "string" || !raw.trim()) return "";
  return normalizeEmailForUniqueness(raw);
}

function makeIpLimiter(windowMs: number, limit: number, skipSuccessfulRequests = false): RateLimitRequestHandler {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests,
    // Fail safe: never collapse requests with unresolvable IPs into one shared bucket.
    skip: (req) => isHealthRequest(req) || resolveClientIp(req) === null,
    keyGenerator: (req) => resolveClientIp(req) as string,
    handler: sendRateLimitResponse(windowMs),
    validate: { keyGeneratorIpFallback: false },
  });
}

function makeEmailLimiter(
  windowMs: number,
  limit: number,
  skipSuccessfulRequests = false
): RateLimitRequestHandler {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests,
    skip: (req) => isHealthRequest(req) || !emailKeyFromReq(req),
    keyGenerator: (req) => `email:${emailKeyFromReq(req)}`,
    handler: sendRateLimitResponse(windowMs),
    validate: { keyGeneratorIpFallback: false },
  });
}

function makeEmailIpLimiter(
  windowMs: number,
  limit: number,
  skipSuccessfulRequests = false
): RateLimitRequestHandler {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests,
    skip: (req) => {
      if (isHealthRequest(req)) return true;
      return !emailKeyFromReq(req) || resolveClientIp(req) === null;
    },
    keyGenerator: (req) => `email_ip:${emailKeyFromReq(req)}:${resolveClientIp(req)}`,
    handler: sendRateLimitResponse(windowMs),
    validate: { keyGeneratorIpFallback: false },
  });
}

function makeUserLimiter(windowMs: number, limit: number): RateLimitRequestHandler {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => isHealthRequest(req) || !req.user?.id,
    keyGenerator: (req) => `user:${req.user!.id}`,
    handler: sendRateLimitResponse(windowMs),
    validate: { keyGeneratorIpFallback: false },
  });
}

// --- Unauthenticated / auth endpoints ---
export const loginIpLimiter = makeIpLimiter(FIFTEEN_MIN_MS, 400);
export const loginEmailIpLimiter = makeEmailIpLimiter(FIFTEEN_MIN_MS, 10, true);
export const loginEmailLimiter = makeEmailLimiter(HOUR_MS, 50, true);

// Dedicated stricter limiters for the admin login endpoint
export const adminLoginIpLimiter = makeIpLimiter(FIFTEEN_MIN_MS, 30);
export const adminLoginEmailIpLimiter = makeEmailIpLimiter(FIFTEEN_MIN_MS, 5, true);
export const adminLoginEmailLimiter = makeEmailLimiter(HOUR_MS, 15, true);

export const registerIpLimiter = makeIpLimiter(HOUR_MS, 400);
export const registerEmailLimiter = makeEmailLimiter(HOUR_MS, 5);

export const otpSendIpLimiter = makeIpLimiter(HOUR_MS, 400);

export const otpVerifyIpLimiter = makeIpLimiter(FIFTEEN_MIN_MS, 300);
export const otpVerifyEmailIpLimiter = makeEmailIpLimiter(FIFTEEN_MIN_MS, 10, true);
export const otpVerifyEmailLimiter = makeEmailLimiter(HOUR_MS, 50, true);

export const resetPasswordIpLimiter = makeIpLimiter(HOUR_MS, 50);
export const resetPasswordEmailLimiter = makeEmailLimiter(HOUR_MS, 10);

// Stricter temporary fallback limiters used only when Cloudflare Turnstile is unreachable
export const turnstileFallbackIpLimiter = makeIpLimiter(FIFTEEN_MIN_MS, 20);
export const turnstileFallbackEmailLimiter = makeEmailLimiter(FIFTEEN_MIN_MS, 3);

// Dedicated stricter fallback limiters for admin login only (isolated from student buckets)
export const adminTurnstileFallbackIpLimiter = makeIpLimiter(FIFTEEN_MIN_MS, 5);
export const adminTurnstileFallbackEmailIpLimiter = makeEmailIpLimiter(FIFTEEN_MIN_MS, 2);

// --- Authenticated endpoints (high campus-NAT IP safety net + strict per-user limits) ---
export const authIpSafetyLimiter = makeIpLimiter(FIFTEEN_MIN_MS, 30000);
export const discoverUserLimiter = makeUserLimiter(FIFTEEN_MIN_MS, 60);
export const searchUserLimiter = makeUserLimiter(FIFTEEN_MIN_MS, 60);
export const postConfessionUserLimiter = makeUserLimiter(HOUR_MS, 10);
export const commentUserLimiter = makeUserLimiter(FIFTEEN_MIN_MS, 30);
export const likeUserLimiter = makeUserLimiter(FIFTEEN_MIN_MS, 60);
export const chatMessageUserLimiter = makeUserLimiter(MIN_MS, 60);
export const uploadIdUserLimiter = makeUserLimiter(HOUR_MS, 5);
export const sponsorClaimUserLimiter = makeUserLimiter(FIFTEEN_MIN_MS, 30);
export const readyToMeetUserLimiter = makeUserLimiter(5 * MIN_MS, 15);
