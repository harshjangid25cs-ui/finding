import type { Request } from "express";

let warnedMissingIp = false;

/**
 * Resolves the client IP using Express's `trust proxy`-derived `req.ip`.
 * Returns `null` when the IP cannot be determined so per-IP limiters never
 * collapse all unknown clients into a single shared bucket.
 */
export function resolveClientIp(req: Pick<Request, "ip" | "socket">): string | null {
  const raw = (req.ip || req.socket?.remoteAddress || "").trim();
  if (!raw || raw.toLowerCase() === "unknown") {
    if (!warnedMissingIp) {
      warnedMissingIp = true;
      console.warn("[IP] Client IP could not be resolved; skipping IP-only rate bucket.");
    }
    return null;
  }

  // Normalize IPv6-mapped IPv4 (e.g. ::ffff:203.0.113.5 -> 203.0.113.5)
  if (raw.startsWith("::ffff:")) {
    return raw.slice(7);
  }
  return raw;
}

export function getClientIpDiagnostics(req: Request) {
  const resolvedIp = resolveClientIp(req);
  const xffRaw = req.headers["x-forwarded-for"];
  const xffHeader = Array.isArray(xffRaw) ? xffRaw.join(",") : xffRaw || "";
  const xffEntryCount = xffHeader
    ? xffHeader
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean).length
    : 0;

  const cfRaw = req.headers["cf-connecting-ip"];
  const cfHeader = (Array.isArray(cfRaw) ? cfRaw[0] : cfRaw || "").trim();
  const normalizedCf = cfHeader.startsWith("::ffff:") ? cfHeader.slice(7) : cfHeader;

  return {
    resolvedIp,
    xffEntryCount,
    hasCfConnectingIp: Boolean(normalizedCf),
    cfMatchesResolved: Boolean(normalizedCf && resolvedIp && normalizedCf === resolvedIp),
  };
}
