import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env";
import { prisma } from "../prisma";
import {
  getCachedAuthUser,
  setCachedAuthUser,
  type CachedAuthUser,
} from "../services/authUserCache";

export const JWT_SECRET = env.JWT_SECRET;

export interface AuthenticatedUser {
  id: string;
  email: string;
  mysteryName?: string;
  role?: string;
  tokenVersion?: number;
  isVerified?: boolean;
}

export function isAdminRole(role?: string): boolean {
  return role === "Admin" || role === "Super Admin";
}

export function isSuperAdminRole(role?: string): boolean {
  return role === "Super Admin";
}

export function isVerifiedOrAdmin(user?: AuthenticatedUser): boolean {
  if (!user) return false;
  return isAdminRole(user.role) || user.isVerified === true;
}

export const VERIFICATION_REQUIRED_PAYLOAD = {
  code: "VERIFICATION_REQUIRED",
  error: "Your student ID must be verified by an admin to access this feature.",
};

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
  const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ["HS256"] }) as any;
  // Reject purpose-scoped proof tokens (e.g. email_verified / password_reset) from being used as session JWTs.
  if (decoded && typeof decoded === "object" && "purpose" in decoded) {
    throw new Error("Invalid session token.");
  }
  return {
    id: String(decoded?.uid || decoded?.id || decoded?.sub || ""),
    email: String(decoded?.email || ""),
    mysteryName: String(decoded?.mystery_name || decoded?.mysteryName || ""),
    role: String(decoded?.role || "User"),
    tokenVersion:
      typeof decoded?.tv === "number" && Number.isInteger(decoded.tv) ? decoded.tv : 0,
  };
}

export const authenticateJwt = async (req: Request, res: Response, next: NextFunction) => {
  // HTTP/REST routes accept Authorization: Bearer headers only (never ?access_token= in URLs).
  // Browser WebSocket upgrades handle ?access_token= exclusively in index.ts.
  const token = extractJwtToken(req.headers.authorization);

  if (!token) {
    return res.status(401).json({ error: "Unauthorized. Token is missing." });
  }

  let verified: AuthenticatedUser;
  try {
    verified = verifyJwtToken(token);
  } catch {
    return res.status(401).json({ error: "Invalid or expired token." });
  }

  if (!verified.id) {
    return res.status(401).json({ error: "Invalid or expired token." });
  }

  try {
    let dbUser: CachedAuthUser | null = getCachedAuthUser(verified.id);
    if (!dbUser) {
      const loaded = await prisma.user.findUnique({
        where: { id: verified.id },
        select: {
          id: true,
          isActive: true,
          role: true,
          email: true,
          anonymousUsername: true,
          tokenVersion: true,
          isVerifiedBadge: true,
        },
      });
      if (!loaded) {
        // Never cache "user not found" results.
        return res.status(401).json({ error: "Unauthorized." });
      }
      dbUser = loaded;
      setCachedAuthUser(dbUser);
    }
    if (!dbUser.isActive) {
      return res.status(403).json({ error: "Account is deactivated." });
    }
    const dbTokenVersion = dbUser.tokenVersion ?? 0;
    if ((verified.tokenVersion ?? 0) !== dbTokenVersion) {
      return res.status(401).json({ error: "Session revoked. Please sign in again." });
    }
    req.user = {
      id: dbUser.id,
      email: dbUser.email,
      mysteryName: dbUser.anonymousUsername,
      role: dbUser.role,
      tokenVersion: dbTokenVersion,
      isVerified: Boolean(dbUser.isVerifiedBadge),
    };
    return next();
  } catch {
    return res.status(503).json({ error: "Service unavailable." });
  }
};

export const optionalJwt = async (req: Request, _res: Response, next: NextFunction) => {
  // HTTP/REST routes accept Authorization: Bearer headers only (never ?access_token= in URLs).
  const token = extractJwtToken(req.headers.authorization);

  if (token) {
    try {
      const verified = verifyJwtToken(token);
      if (verified.id) {
        let dbUser: CachedAuthUser | null = getCachedAuthUser(verified.id);
        if (!dbUser) {
          const loaded = await prisma.user.findUnique({
            where: { id: verified.id },
            select: {
              id: true,
              isActive: true,
              role: true,
              email: true,
              anonymousUsername: true,
              tokenVersion: true,
              isVerifiedBadge: true,
            },
          });
          if (loaded) {
            dbUser = loaded;
            setCachedAuthUser(dbUser);
          }
        }
        const dbTokenVersion = dbUser?.tokenVersion ?? 0;
        if (dbUser && dbUser.isActive && (verified.tokenVersion ?? 0) === dbTokenVersion) {
          req.user = {
            id: dbUser.id,
            email: dbUser.email,
            mysteryName: dbUser.anonymousUsername,
            role: dbUser.role,
            tokenVersion: dbTokenVersion,
            isVerified: Boolean(dbUser.isVerifiedBadge),
          };
        }
      }
    } catch {
      // Silently ignore invalid, expired, inactive, or revoked tokens.
    }
  }
  return next();
};

export const requireAdmin = (req: Request, res: Response, next: NextFunction) => {
  authenticateJwt(req, res, () => {
    if (req.user && isAdminRole(req.user.role)) {
      return next();
    }
    return res.status(403).json({ error: "Forbidden. Admin access required." });
  });
};

export const requireSuperAdmin = (req: Request, res: Response, next: NextFunction) => {
  authenticateJwt(req, res, () => {
    if (req.user && isSuperAdminRole(req.user.role)) {
      return next();
    }
    return res.status(403).json({ error: "Forbidden. Super Admin access required." });
  });
};

export const requireVerified = (req: Request, res: Response, next: NextFunction) => {
  if (req.user) {
    if (isVerifiedOrAdmin(req.user)) {
      return next();
    }
    return res.status(403).json(VERIFICATION_REQUIRED_PAYLOAD);
  }
  return authenticateJwt(req, res, () => {
    if (isVerifiedOrAdmin(req.user)) {
      return next();
    }
    return res.status(403).json(VERIFICATION_REQUIRED_PAYLOAD);
  });
};

