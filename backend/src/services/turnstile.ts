import type { Request, Response, NextFunction, RequestHandler } from "express";
import { env } from "../config/env";
import { resolveClientIp } from "../utils/clientIp";

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const VERIFY_TIMEOUT_MS = 5000;
export const MIN_FORM_FILL_MS = 1000;

export type TurnstileResult =
  | { status: "passed" }
  | { status: "failed" }
  | { status: "unavailable" };

export class TurnstileService {
  constructor(
    private readonly secretKey: string | undefined,
    private fetchImpl: typeof fetch = fetch
  ) {}

  isEnabled(): boolean {
    return Boolean(this.secretKey);
  }

  /** Test hook only: allows stubbing siteverify calls without network access. */
  setFetchImpl(impl: typeof fetch) {
    this.fetchImpl = impl;
  }

  async verify(token: string, remoteIp: string | null): Promise<TurnstileResult> {
    if (!this.secretKey) {
      return { status: "passed" };
    }

    try {
      const form = new URLSearchParams();
      form.set("secret", this.secretKey);
      form.set("response", token);
      if (remoteIp) {
        form.set("remoteip", remoteIp);
      }

      const res = await this.fetchImpl(SITEVERIFY_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
        signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
      });

      if (!res.ok) {
        return { status: "unavailable" };
      }

      const data: any = await res.json().catch(() => null);
      if (!data || typeof data.success !== "boolean") {
        return { status: "unavailable" };
      }

      return data.success ? { status: "passed" } : { status: "failed" };
    } catch {
      return { status: "unavailable" };
    }
  }
}

export const defaultTurnstileService = new TurnstileService(env.TURNSTILE_SECRET_KEY);

function runMiddlewareChain(
  req: Request,
  res: Response,
  next: NextFunction,
  middlewares: RequestHandler[]
) {
  let index = 0;
  const dispatch = (err?: any) => {
    if (err) return next(err);
    if (res.headersSent) return;
    const fn = middlewares[index++];
    if (!fn) return next();
    return fn(req, res, dispatch);
  };
  return dispatch();
}

export function requireTurnstile(
  failMode: "closed" | "open" | "fallback",
  service: TurnstileService = defaultTurnstileService,
  fallbackLimiters: RequestHandler[] = []
) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!service.isEnabled()) {
      return next();
    }

    const token =
      typeof req.body?.turnstileToken === "string"
        ? req.body.turnstileToken.trim()
        : "";
    if (!token) {
      return res.status(400).json({ error: "Human verification is required." });
    }

    const remoteIp = resolveClientIp(req);
    const result = await service.verify(token, remoteIp);

    if (result.status === "passed") {
      return next();
    }

    if (result.status === "failed") {
      return res.status(403).json({ error: "Human verification failed. Please try again." });
    }

    // Cloudflare unreachable / timed out
    if (failMode === "open") {
      console.warn("[TURNSTILE] Verifier unreachable; failing open for login (rate limits active).");
      return next();
    }

    if (failMode === "fallback") {
      console.warn("[TURNSTILE] Verifier unreachable; enforcing stricter fallback rate limits.");
      return runMiddlewareChain(req, res, next, fallbackLimiters);
    }

    return res.status(503).json({
      error: "Verification service is temporarily unavailable. Please try again later.",
    });
  };
}

/**
 * Rejects submissions that fill the hidden honeypot field (`contact_pref_x1`).
 */
export function honeypotCheck(req: Request, res: Response, next: NextFunction) {
  const body = req.body;
  if (body && typeof body === "object") {
    const honeypot = body.contact_pref_x1;
    if (typeof honeypot === "string" && honeypot.trim().length > 0) {
      return res.status(400).json({ error: "Unable to process request." });
    }
  }
  return next();
}

/**
 * Checks client-measured elapsed fill time (`formElapsedMs` from `performance.now()` delta).
 * Applied only to signup and OTP-send (not login, admin login, or password reset).
 * Missing, non-finite, negative, or very large values are allowed so skewed clocks never block real users.
 */
export function minFillTimeCheck(req: Request, res: Response, next: NextFunction) {
  const body = req.body;
  if (
    body &&
    typeof body === "object" &&
    body.formElapsedMs !== undefined &&
    body.formElapsedMs !== null &&
    body.formElapsedMs !== ""
  ) {
    const elapsed = Number(body.formElapsedMs);
    if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < MIN_FORM_FILL_MS) {
      return res.status(400).json({ error: "Please try again." });
    }
  }
  return next();
}
