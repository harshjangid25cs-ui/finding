/**
 * Regression test for W-09 / Adjustment D (backend):
 * - GET /api/admin/me requires a valid admin JWT (401 missing, 403 non-admin, 403 deactivated).
 * - Returns strictly { id, name, role, email } from live DB (never passwordHash/tokenVersion).
 * - Reflects live DB role even if the JWT claim holds an older role.
 */
import crypto from "node:crypto";

process.env.NODE_ENV = "test";
process.env.EMAIL_SINK = "";
process.env.TURNSTILE_SECRET_KEY = "";
process.env.DATABASE_URL = "postgresql://stub:stub@127.0.0.1:5432/stub";
process.env.DIRECT_URL = process.env.DATABASE_URL;
process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
process.env.ADMIN_SEED_EMAIL = "seed-admin@test.invalid";
process.env.ADMIN_SEED_PASSWORD = crypto.randomBytes(18).toString("base64url");
process.env.FRONTEND_ORIGINS = "http://localhost:5173";

import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import jwt from "jsonwebtoken";

async function main() {
  const { prisma } = await import("../src/prisma");
  const { JWT_SECRET } = await import("../src/middleware/auth");
  const { adminRouter } = await import("../src/routes/admin.routes");
  const { invalidateAuthUser } = await import("../src/services/authUserCache");

  const users: Record<string, any> = {
    "u-normal": {
      id: "u-normal",
      isActive: true,
      role: "User",
      email: "user@test.invalid",
      realName: "Normal Student",
      anonymousUsername: "AnonStudent",
      tokenVersion: 0,
      isVerifiedBadge: true,
      passwordHash: "MUST_NOT_LEAK",
    },
    "u-admin-live": {
      id: "u-admin-live",
      isActive: true,
      role: "Super Admin",
      email: "boss@test.invalid",
      realName: "Live Boss",
      anonymousUsername: "BossHandle",
      tokenVersion: 0,
      isVerifiedBadge: true,
      passwordHash: "MUST_NOT_LEAK",
    },
    "u-admin-inactive": {
      id: "u-admin-inactive",
      isActive: false,
      role: "Admin",
      email: "inactive@test.invalid",
      realName: "Former Admin",
      anonymousUsername: "Former",
      tokenVersion: 0,
      isVerifiedBadge: true,
    },
  };
  Object.keys(users).forEach(invalidateAuthUser);

  const origFindUnique = prisma.user.findUnique;
  (prisma.user as any).findUnique = async ({ where }: any) => users[where?.id] ?? null;

  const sign = (uid: string, roleClaim: string) =>
    jwt.sign({ uid, role: roleClaim, tv: 0 }, JWT_SECRET, {
      algorithm: "HS256",
      expiresIn: "1h",
    });

  const app = express();
  app.use(express.json());
  app.use("/api/admin", adminRouter);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const url = `http://127.0.0.1:${port}/api/admin/me`;

  try {
    // 1. Missing token -> 401
    let res = await fetch(url);
    assert.equal(res.status, 401);

    // 2. Normal user -> 403
    res = await fetch(url, { headers: { Authorization: `Bearer ${sign("u-normal", "User")}` } });
    assert.equal(res.status, 403);

    // 3. Deactivated admin -> 403
    res = await fetch(url, {
      headers: { Authorization: `Bearer ${sign("u-admin-inactive", "Admin")}` },
    });
    assert.equal(res.status, 403);

    // 4. Valid admin whose JWT still says "Admin" while DB says "Super Admin"
    res = await fetch(url, {
      headers: { Authorization: `Bearer ${sign("u-admin-live", "Admin")}` },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(Object.keys(body).sort(), ["email", "id", "name", "role"]);
    assert.equal(body.id, "u-admin-live");
    assert.equal(body.name, "Live Boss");
    assert.equal(body.role, "Super Admin", "must reflect live DB role, not stale JWT claim");
    assert.equal(body.email, "boss@test.invalid");

    console.log("PASS: GET /api/admin/me authorization and live-role hydration (4/4)");
  } finally {
    (prisma.user as any).findUnique = origFindUnique;
    server.close();
  }
}

main().catch((err) => {
  console.error("FAIL:", err?.message || err);
  process.exit(1);
});
