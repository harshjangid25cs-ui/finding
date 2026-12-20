import crypto from "node:crypto";
import type { Request, Response, NextFunction } from "express";

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
    }
  }
}

export function requestIdMiddleware(req: Request, res: Response, next: NextFunction) {
  const id = crypto.randomUUID();
  req.requestId = id;
  res.setHeader("X-Request-Id", id);
  return next();
}

function safePrismaCode(err: unknown): string | undefined {
  const code = (err as any)?.code;
  if (typeof code === "string" && /^P\d{4}$/.test(code)) {
    return code;
  }
  return undefined;
}

function safeErrorName(err: unknown): string {
  const name = (err as any)?.name;
  if (typeof name === "string" && /^[A-Za-z][A-Za-z0-9_]{0,60}$/.test(name)) {
    return name;
  }
  return "Error";
}

export function logSafeError(tag: string, requestId: string | undefined, err: unknown) {
  const entry: Record<string, string> = {
    tag,
    requestId: requestId || "none",
    errorName: safeErrorName(err),
  };
  const prismaCode = safePrismaCode(err);
  if (prismaCode) {
    entry.prismaCode = prismaCode;
  }
  console.error("[ERROR]", JSON.stringify(entry));
}

export function sendServerError(res: Response, tag: string, err: unknown) {
  const requestId = res.req?.requestId || (res.getHeader("X-Request-Id") as string | undefined) || "none";
  logSafeError(tag, typeof requestId === "string" ? requestId : "none", err);
  if (res.headersSent) return;
  return res.status(500).json({
    error: "Internal server error.",
    requestId,
  });
}

export function finalErrorHandler(err: any, req: Request, res: Response, _next: NextFunction) {
  if (err?.type === "entity.too.large" || err?.status === 413) {
    return res.status(413).json({ error: "Request payload too large.", requestId: req.requestId });
  }
  if (err?.type === "entity.parse.failed" || err?.status === 400) {
    return res.status(400).json({ error: "Malformed JSON payload.", requestId: req.requestId });
  }
  return sendServerError(res, "unhandled_route_error", err);
}
