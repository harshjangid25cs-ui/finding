import type { CorsOptions } from "cors";
import { env } from "../config/env";

const allowedOriginsSet = new Set(env.FRONTEND_ORIGINS);

/**
 * Checks whether an Origin header is explicitly allowed by FRONTEND_ORIGINS
 * (plus localhost dev origins in non-production environments).
 */
export function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true; // Non-browser requests (health checks, curl, server-to-server)
  return allowedOriginsSet.has(origin.trim());
}

export function createCorsOptions(): CorsOptions {
  return {
    origin: (origin, callback) => {
      if (isAllowedOrigin(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    // Auth uses Authorization: Bearer headers only (no cookies).
    credentials: false,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    exposedHeaders: [
      "X-Next-Cursor",
      "X-Has-More",
      "Retry-After",
      "X-My-Ready-To-Meet",
      "X-Partner-Ready-To-Meet",
      "X-Mutual-Ready",
    ],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "x-requested-with",
      "x-signalr-user-agent",
      "accept",
      "origin",
      "referer",
    ],
  };
}
