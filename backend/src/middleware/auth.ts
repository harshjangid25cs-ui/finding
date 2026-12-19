import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env";

export const JWT_SECRET = env.JWT_SECRET;

export interface AuthenticatedUser {
  id: string;
  email: string;
  mysteryName?: string;
  role?: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

export function extractJwtToken(
  authorizationHeader?: string | string[],
  queryAccessToken?: string | string[] | null
): string | null {
  const authHeader = Array.isArray(authorizationHeader)
    ? authorizationHeader[0]
    : authorizationHeader;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const bearer = authHeader.substring(7).trim();
    return bearer || null;
  }

  const queryToken = Array.isArray(queryAccessToken)
    ? queryAccessToken[0]
    : queryAccessToken;
  if (typeof queryToken === "string" && queryToken.trim()) {
    return queryToken.trim();
  }

  return null;
}

export function verifyJwtToken(token: string): AuthenticatedUser {
  const decoded = jwt.verify(token, JWT_SECRET) as any;
  return {
    id: String(decoded?.uid || decoded?.id || decoded?.sub || ""),
    email: String(decoded?.email || ""),
    mysteryName: String(decoded?.mystery_name || decoded?.mysteryName || ""),
    role: String(decoded?.role || "User"),
  };
}

export const authenticateJwt = (req: Request, res: Response, next: NextFunction) => {
  const token = extractJwtToken(
    req.headers.authorization,
    req.query.access_token as string | undefined
  );

  if (!token) {
    return res.status(401).json({ error: "Unauthorized. Token is missing." });
  }

  try {
    req.user = verifyJwtToken(token);
    next();
  } catch (err) {
    return res.status(401).json({ error: "Invalid or expired token." });
  }
};

export const optionalJwt = (req: Request, res: Response, next: NextFunction) => {
  const token = extractJwtToken(
    req.headers.authorization,
    req.query.access_token as string | undefined
  );

  if (token) {
    try {
      req.user = verifyJwtToken(token);
    } catch (_) {}
  }
  next();
};

export const requireAdmin = (req: Request, res: Response, next: NextFunction) => {
  authenticateJwt(req, res, () => {
    if (req.user && (req.user.role === "Admin" || req.user.role === "Super Admin")) {
      return next();
    }
    return res.status(403).json({ error: "Forbidden. Admin access required." });
  });
};

