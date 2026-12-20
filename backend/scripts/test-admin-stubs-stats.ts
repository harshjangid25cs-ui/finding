/**
 * Regression test for W-08 Option A + Adjustment F + 500 error handling:
 * - /settings and /staff endpoints return honest 501 { error: "Not available yet" }.
 * - /stats and /stats/overview return real totalUsers (0 allowed), real activeAdmins,
 *   no fake "Nominal (100%)" or hardcoded maintenanceMode, and 500 on DB errors.
 * - Admin list routes (/users, /verifications, /confessions, /reports, /chats, /interaction-requests)
 *   return 500 on DB errors instead of swallowing them as 200 empty arrays.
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

  const adminUser = {
    id: "admin-stub-1",
    isActive: true,
    role: "Super Admin",
    email: "admin-stub@test.invalid",
    anonymousUsername: "AdminStub",
    tokenVersion: 0,
    isVerifiedBadge: true,
  };
  invalidateAuthUser(adminUser.id);

  let failDb = false;
  const orig = {
    userFindUnique: prisma.user.findUnique,
    userFindMany: prisma.user.findMany,
    userCount: prisma.user.count,
    confCount: prisma.confession.count,
    confFindMany: prisma.confession.findMany,
    reportCount: prisma.report.count,
    reportFindMany: prisma.report.findMany,
    verifCount: prisma.studentVerification.count,
    verifFindMany: prisma.studentVerification.findMany,
    chatFindMany: prisma.chatRoom.findMany,
    irFindMany: prisma.interactionRequest.findMany,
  };

  (prisma.user as any).findUnique = async ({ where }: any) =>
    where?.id === adminUser.id ? adminUser : null;
  (prisma.user as any).count = async (args: any) => {
    if (failDb) throw new Error("db_down");
    const where = args?.where;
    if (where?.role?.in) return 3; // activeAdmins
    if (where?.isActive === false) return 0; // bannedUsers
    return 0; // real totalUsers === 0 (must NOT be clamped to 1!)
  };
  (prisma.confession as any).count = async () => {
    if (failDb) throw new Error("db_down");
    return 0;
  };
  (prisma.report as any).count = async () => {
    if (failDb) throw new Error("db_down");
    return 0;
  };
  (prisma.studentVerification as any).count = async () => {
    if (failDb) throw new Error("db_down");
    return 0;
  };
  (prisma.user as any).findMany = async () => {
    if (failDb) throw new Error("db_down");
    return [];
  };
  (prisma.studentVerification as any).findMany = async () => {
    if (failDb) throw new Error("db_down");
    return [];
  };
  (prisma.confession as any).findMany = async () => {
    if (failDb) throw new Error("db_down");
    return [];
  };
  (prisma.report as any).findMany = async () => {
    if (failDb) throw new Error("db_down");
    return [];
  };
  (prisma.chatRoom as any).findMany = async () => {
    if (failDb) throw new Error("db_down");
    return [];
  };
  (prisma.interactionRequest as any).findMany = async () => {
    if (failDb) throw new Error("db_down");
    return [];
  };

  const token = jwt.sign(
    { uid: adminUser.id, email: adminUser.email, role: adminUser.role, tv: 0 },
    JWT_SECRET,
    { algorithm: "HS256", expiresIn: "1h" }
  );
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
  };

  const app = express();
  app.use(express.json());
  app.use("/api/admin", adminRouter);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const base = `http://127.0.0.1:${port}/api/admin`;

  try {
    // 1. /settings & /staff return honest 501
    for (const [method, p] of [
      ["GET", "/settings"],
      ["PATCH", "/settings"],
      ["GET", "/staff"],
      ["POST", "/staff"],
      ["PATCH", "/staff/abc/status"],
    ] as const) {
      const res = await fetch(`${base}${p}`, {
        method,
        headers,
        body: method === "GET" ? undefined : JSON.stringify({}),
      });
      assert.equal(res.status, 501, `${method} ${p} must return 501`);
      const body = await res.json();
      assert.equal(body.error, "Not available yet");
    }

    // 2. /stats & /stats/overview return real zero totalUsers, real activeAdmins, no fake fields
    for (const p of ["/stats", "/stats/overview"]) {
      const res = await fetch(`${base}${p}`, { headers });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.totalUsers, 0, "totalUsers must not be clamped to 1");
      assert.equal(body.activeAdmins, 3, "activeAdmins must come from DB count");
      assert.equal(body.dbStatus, "ok");
      assert.equal("systemHealth" in body, false);
      assert.equal("maintenanceMode" in body, false);
    }

    // 3. DB errors return 500 across stats and all list routes (never 200 empty arrays)
    failDb = true;
    for (const p of [
      "/stats",
      "/stats/overview",
      "/users",
      "/verifications",
      "/confessions",
      "/reports",
      "/chats",
      "/interaction-requests",
    ]) {
      const res = await fetch(`${base}${p}`, { headers });
      assert.equal(res.status, 500, `${p} must return 500 on DB error`);
      const body = await res.json();
      assert.equal(body.error, "Internal server error.");
      assert.ok(body.requestId);
    }

    console.log("PASS: admin 501 stubs, truthful stats, and 500 error propagation (3/3 groups)");
  } finally {
    (prisma.user as any).findUnique = orig.userFindUnique;
    (prisma.user as any).findMany = orig.userFindMany;
    (prisma.user as any).count = orig.userCount;
    (prisma.confession as any).count = orig.confCount;
    (prisma.confession as any).findMany = orig.confFindMany;
    (prisma.report as any).count = orig.reportCount;
    (prisma.report as any).findMany = orig.reportFindMany;
    (prisma.studentVerification as any).count = orig.verifCount;
    (prisma.studentVerification as any).findMany = orig.verifFindMany;
    (prisma.chatRoom as any).findMany = orig.chatFindMany;
    (prisma.interactionRequest as any).findMany = orig.irFindMany;
    server.close();
  }
}

main().catch((err) => {
  console.error("FAIL:", err?.message || err);
  process.exit(1);
});
