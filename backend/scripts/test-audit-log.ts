/**
 * Regression test for W-08 / Adjustment B:
 * - Every admin mutation writes a PII-free AuditLog entry (actorId, role label, action, "type:id", timestamp).
 * - Deleting a user writes an entry and does not remove existing audit entries.
 * - AuditLog write failure is non-fatal (admin action still succeeds).
 * - GET /api/admin/activity-log and /api/admin/audit-logs cap reads at 50, order by (timestamp desc, id desc),
 *   and return 500 on DB error (never fake data).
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
    id: "admin-audit-1",
    isActive: true,
    role: "Super Admin",
    email: "secret-admin@test.invalid",
    realName: "ShouldNeverAppearInAudit",
    anonymousUsername: "AdminHandle",
    tokenVersion: 0,
    isVerifiedBadge: true,
  };
  invalidateAuthUser(adminUser.id);

  const auditRows: any[] = [];
  let lastFindManyArgs: any = null;
  let failAuditCreate = false;
  let failAuditRead = false;

  const orig = {
    userFindUnique: prisma.user.findUnique,
    userCount: prisma.user.count,
    userUpdate: prisma.user.update,
    userDelete: prisma.user.delete,
    verifFindUnique: prisma.studentVerification.findUnique,
    verifFindMany: prisma.studentVerification.findMany,
    verifUpdate: prisma.studentVerification.update,
    confUpdate: prisma.confession.update,
    confDelete: prisma.confession.delete,
    chatUpdate: prisma.chatRoom.update,
    auditCreate: prisma.auditLog.create,
    auditFindMany: prisma.auditLog.findMany,
  };

  (prisma.user as any).findUnique = async ({ where }: any) => {
    if (where?.id === adminUser.id) return adminUser;
    if (where?.id === "target-user-1") {
      return { id: "target-user-1", role: "User", studentIdPhotoKey: null };
    }
    return null;
  };
  (prisma.user as any).count = async () => 2;
  (prisma.user as any).update = async ({ where, data }: any) => ({
    id: where.id,
    isActive: data.isActive ?? true,
    role: data.role ?? "User",
  });
  (prisma.user as any).delete = async ({ where }: any) => ({ id: where.id });
  (prisma.studentVerification as any).findMany = async () => [];
  (prisma.studentVerification as any).findUnique = async ({ where }: any) => ({
    id: where.id,
    userId: "target-user-1",
    status: "Pending",
  });
  (prisma.studentVerification as any).update = async ({ where, data }: any) => ({
    id: where.id,
    userId: "target-user-1",
    status: data.status,
    submittedAt: new Date(),
  });
  (prisma.confession as any).update = async ({ where, data }: any) => ({
    id: where.id,
    status: data.status,
  });
  (prisma.confession as any).delete = async ({ where }: any) => ({ id: where.id });
  (prisma.chatRoom as any).update = async ({ where, data }: any) => ({
    id: where.id,
    isActive: data.isActive,
    createdAt: new Date(),
    user1: { id: "u1", anonymousUsername: "A", role: "User", isActive: true, isVerifiedBadge: true },
    user2: { id: "u2", anonymousUsername: "B", role: "User", isActive: true, isVerifiedBadge: true },
    messages: [],
  });
  (prisma.auditLog as any).create = async ({ data }: any) => {
    if (failAuditCreate) throw new Error("audit_db_down");
    const row = {
      id: `audit-${auditRows.length + 1}`,
      ...data,
      timestamp: new Date(Date.now() + auditRows.length * 1000),
    };
    auditRows.push(row);
    return row;
  };
  (prisma.auditLog as any).findMany = async (args: any) => {
    if (failAuditRead) throw new Error("audit_read_down");
    lastFindManyArgs = args;
    return [...auditRows].reverse().slice(0, args?.take ?? 50);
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
    // 1. Verify (PATCH)
    let res = await fetch(`${base}/verifications/verif-1`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ status: "Approved" }),
    });
    assert.equal(res.status, 200);

    // 2. Verify (POST review)
    res = await fetch(`${base}/verifications/review`, {
      method: "POST",
      headers,
      body: JSON.stringify({ verificationId: "verif-2", status: "Rejected" }),
    });
    assert.equal(res.status, 200);

    // 3. Deactivate + Reactivate user
    res = await fetch(`${base}/users/target-user-1/status`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ status: "suspended" }),
    });
    assert.equal(res.status, 200);
    res = await fetch(`${base}/users/target-user-1/status`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ status: "active" }),
    });
    assert.equal(res.status, 200);

    // 4. Promote + Demote user
    res = await fetch(`${base}/users/target-user-1/promote`, {
      method: "POST",
      headers,
      body: JSON.stringify({ isAdmin: true }),
    });
    assert.equal(res.status, 200);
    res = await fetch(`${base}/users/target-user-1/promote`, {
      method: "POST",
      headers,
      body: JSON.stringify({ isAdmin: false }),
    });
    assert.equal(res.status, 200);

    // 5. Moderate confession
    res = await fetch(`${base}/confessions/conf-1/moderate`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ status: "hidden" }),
    });
    assert.equal(res.status, 200);

    // 6. Freeze chat
    res = await fetch(`${base}/chats/room-1/status`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ status: "frozen" }),
    });
    assert.equal(res.status, 200);

    // 7. Delete user — persists audit entry & retains prior entries
    res = await fetch(`${base}/users/target-user-1`, { method: "DELETE", headers });
    assert.equal(res.status, 200);

    const actions = auditRows.map((r) => r.action);
    assert.deepEqual(actions, [
      "verification_approved",
      "verification_rejected",
      "user_deactivated",
      "user_reactivated",
      "user_promoted",
      "user_demoted",
      "confession_moderated_hidden",
      "chat_frozen",
      "user_deleted",
    ]);

    // Verify NO personal data leaked into any audit row
    const serialized = JSON.stringify(auditRows);
    assert.equal(serialized.includes(adminUser.email), false);
    assert.equal(serialized.includes(adminUser.realName), false);
    assert.equal(auditRows.every((r) => r.adminName === "Super Admin"), true);
    assert.equal(auditRows.every((r) => r.actorId === adminUser.id), true);
    assert.equal(auditRows[8].target, "user:target-user-1");

    // 8. Audit write failure is non-fatal
    failAuditCreate = true;
    res = await fetch(`${base}/confessions/conf-2/moderate`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ status: "hidden" }),
    });
    assert.equal(res.status, 200, "Admin action must succeed even if AuditLog write fails");
    failAuditCreate = false;

    // 9. GET /activity-log & /audit-logs cap at 50 and use stable ordering
    res = await fetch(`${base}/audit-logs`, { headers });
    assert.equal(res.status, 200);
    const logs = await res.json();
    assert.equal(logs.length, 9);
    assert.equal(lastFindManyArgs?.take, 50);
    assert.deepEqual(lastFindManyArgs?.orderBy, [{ timestamp: "desc" }, { id: "desc" }]);
    assert.ok(logs[0].timestamp.endsWith("Z"));

    res = await fetch(`${base}/activity-log`, { headers });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).length, 9);

    // 10. DB read error returns 500 (never fake rows)
    failAuditRead = true;
    res = await fetch(`${base}/audit-logs`, { headers });
    assert.equal(res.status, 500);
    res = await fetch(`${base}/activity-log`, { headers });
    assert.equal(res.status, 500);

    console.log("PASS: AuditLog mutations, PII-free schema, non-fatal writes, capped reads (10/10)");
  } finally {
    (prisma.user as any).findUnique = orig.userFindUnique;
    (prisma.user as any).count = orig.userCount;
    (prisma.user as any).update = orig.userUpdate;
    (prisma.user as any).delete = orig.userDelete;
    (prisma.studentVerification as any).findUnique = orig.verifFindUnique;
    (prisma.studentVerification as any).findMany = orig.verifFindMany;
    (prisma.studentVerification as any).update = orig.verifUpdate;
    (prisma.confession as any).update = orig.confUpdate;
    (prisma.confession as any).delete = orig.confDelete;
    (prisma.chatRoom as any).update = orig.chatUpdate;
    (prisma.auditLog as any).create = orig.auditCreate;
    (prisma.auditLog as any).findMany = orig.auditFindMany;
    server.close();
  }
}

main().catch((err) => {
  console.error("FAIL:", err?.message || err);
  process.exit(1);
});
