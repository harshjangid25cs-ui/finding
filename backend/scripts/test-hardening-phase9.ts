import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";
import express from "express";
import jwt from "jsonwebtoken";
import {
  AUTH_USER_CACHE_MAX_ENTRIES,
  AUTH_USER_CACHE_TTL_MS,
  clearAuthUserCache,
  getAuthUserCacheSize,
  getCachedAuthUser,
  setCachedAuthUser,
} from "../src/services/authUserCache";

async function main() {
  process.env.DATABASE_URL = "postgresql://placeholder:placeholder@127.0.0.1:5432/testdb";
  process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
  process.env.ADMIN_SEED_EMAIL = "p9-admin@example.com";
  process.env.ADMIN_SEED_PASSWORD = crypto.randomBytes(18).toString("base64url");
  process.env.NODE_ENV = "test";
  process.env.EMAIL_SINK = "";
  process.env.FRONTEND_ORIGINS = "https://app.example.com";
  process.env.TURNSTILE_SECRET_KEY = "";

  const { prisma } = await import("../src/prisma");
  const { JWT_SECRET, authenticateJwt, requireVerified } = await import("../src/middleware/auth");
  const { defaultOtpService } = await import("../src/services/otpService");
  const { authRouter } = await import("../src/routes/auth.routes");
  const { adminRouter } = await import("../src/routes/admin.routes");
  const { profileRouter } = await import("../src/routes/profile.routes");
  const { chatRoomRouter } = await import("../src/routes/chatroom.routes");

  // --- 1. Unit tests for authUserCache invariants ---
  clearAuthUserCache();
  setCachedAuthUser(
    {
      id: "u-ttl",
      isActive: true,
      role: "User",
      email: "ttl@example.com",
      anonymousUsername: "TTL",
      tokenVersion: 0,
      isVerifiedBadge: false,
      // Attempt sneaking extra fields (must not persist)
      ...( { passwordHash: "SECRET", realName: "REAL_NAME" } as any ),
    },
    1000
  );
  const hit: any = getCachedAuthUser("u-ttl", 1000 + AUTH_USER_CACHE_TTL_MS - 1);
  assert.ok(hit);
  assert.equal("passwordHash" in hit, false, "passwordHash must never be cached");
  assert.equal("realName" in hit, false, "realName must never be cached");
  assert.equal(getCachedAuthUser("u-ttl", 1000 + AUTH_USER_CACHE_TTL_MS), null, "TTL must expire at 30s");

  // Bounded eviction check
  clearAuthUserCache();
  for (let i = 0; i < AUTH_USER_CACHE_MAX_ENTRIES + 5; i++) {
    setCachedAuthUser({
      id: `cap-${i}`,
      isActive: true,
      role: "User",
      email: `c${i}@example.com`,
      anonymousUsername: `C${i}`,
      tokenVersion: 0,
      isVerifiedBadge: false,
    });
  }
  assert.equal(getAuthUserCacheSize(), AUTH_USER_CACHE_MAX_ENTRIES);
  assert.equal(getCachedAuthUser("cap-0"), null, "Oldest entry must be evicted");
  clearAuthUserCache();
  console.log("PASS | authUserCache invariants (no passwordHash/realName, 30s TTL, 2000-entry FIFO cap)");

  // --- 2. All 9 invalidation points + (sentAt, id) tie-breaker tests ---
  const mkUser = (id: string, overrides: Record<string, any> = {}) => ({
    id,
    email: `${id}@example.com`,
    anonymousUsername: `Handle_${id}`,
    realName: `Real ${id}`,
    passwordHash: "hash",
    role: "User",
    isActive: true,
    isVerifiedBadge: false,
    tokenVersion: 0,
    studentIdPhotoKey: null,
    collegeName: "C",
    branch: "CS",
    yearSemester: "1",
    mobileNumber: "",
    gender: "Male",
    avatarUrl: null,
    dateOfBirth: null,
    isSetupComplete: true,
    lastActiveAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });

  const users: any[] = [
    mkUser("adm-1", { role: "Super Admin", isVerifiedBadge: true }),
    mkUser("u-patch"),
    mkUser("u-del"),
    mkUser("u-status"),
    mkUser("u-promote"),
    mkUser("u-ver-patch"),
    mkUser("u-ver-rev"),
    mkUser("u-reset", { isVerifiedBadge: true }),
    mkUser("u-logout", { isVerifiedBadge: true }),
    mkUser("u-profile", { isVerifiedBadge: true }),
    mkUser("u-tie-1", { isVerifiedBadge: true }),
    mkUser("u-tie-2", { isVerifiedBadge: true }),
  ];

  const verifications: any[] = [
    { id: "ver-1", userId: "u-ver-patch", status: "Pending", studentIdPhotoKey: null },
    { id: "ver-2", userId: "u-ver-rev", status: "Pending", studentIdPhotoKey: null },
  ];

  // Deliberate identical sentAt timestamp on 5 messages (m-b..m-f)
  const t0 = Date.UTC(2026, 6, 1, 10, 0, 0);
  const tiedMessages: any[] = [
    { id: "m-a", chatRoomId: "room-tie", senderId: "u-tie-1", content: "A", sentAt: new Date(t0 - 1000), isRead: false, sender: { id: "u-tie-1", anonymousUsername: "H1" } },
    { id: "m-b", chatRoomId: "room-tie", senderId: "u-tie-1", content: "B", sentAt: new Date(t0), isRead: false, sender: { id: "u-tie-1", anonymousUsername: "H1" } },
    { id: "m-c", chatRoomId: "room-tie", senderId: "u-tie-2", content: "C", sentAt: new Date(t0), isRead: false, sender: { id: "u-tie-2", anonymousUsername: "H2" } },
    { id: "m-d", chatRoomId: "room-tie", senderId: "u-tie-1", content: "D", sentAt: new Date(t0), isRead: false, sender: { id: "u-tie-1", anonymousUsername: "H1" } },
    { id: "m-e", chatRoomId: "room-tie", senderId: "u-tie-2", content: "E", sentAt: new Date(t0), isRead: false, sender: { id: "u-tie-2", anonymousUsername: "H2" } },
    { id: "m-f", chatRoomId: "room-tie", senderId: "u-tie-1", content: "F", sentAt: new Date(t0), isRead: false, sender: { id: "u-tie-1", anonymousUsername: "H1" } },
    { id: "m-g", chatRoomId: "room-tie", senderId: "u-tie-2", content: "G", sentAt: new Date(t0 + 1000), isRead: false, sender: { id: "u-tie-2", anonymousUsername: "H2" } },
  ];

  // Stub Prisma
  (prisma.user as any).findUnique = async (args: any) => users.find((u) => u.id === args?.where?.id) || null;
  (prisma.user as any).findFirst = async (args: any) => {
    const em = args?.where?.OR?.[0]?.email || args?.where?.email?.equals;
    if (em) return users.find((u) => u.email.toLowerCase() === String(em).toLowerCase()) || null;
    return null;
  };
  (prisma.user as any).findMany = async () => users.map((u) => ({ ...u }));
  (prisma.user as any).count = async (args: any) =>
    args?.where?.role === "Super Admin" ? users.filter((u) => u.role === "Super Admin").length : users.length;
  (prisma.user as any).update = async (args: any) => {
    const u = users.find((x) => x.id === args?.where?.id);
    if (!u) return null;
    for (const [k, v] of Object.entries(args?.data || {})) {
      if (v === undefined) continue;
      if (v && typeof v === "object" && "increment" in (v as any)) {
        u[k] = (u[k] ?? 0) + Number((v as any).increment);
      } else {
        u[k] = v;
      }
    }
    return { ...u };
  };
  (prisma.user as any).delete = async (args: any) => {
    const idx = users.findIndex((x) => x.id === args?.where?.id);
    if (idx >= 0) users.splice(idx, 1);
    return { id: args?.where?.id };
  };

  (prisma.studentVerification as any).findMany = async () => [];
  (prisma.studentVerification as any).findFirst = async () => null;
  (prisma.studentVerification as any).findUnique = async (args: any) =>
    verifications.find((v) => v.id === args?.where?.id) || null;
  (prisma.studentVerification as any).update = async (args: any) => {
    const v = verifications.find((x) => x.id === args?.where?.id);
    if (!v) return null;
    Object.assign(v, args.data);
    return { ...v, user: users.find((u) => u.id === v.userId) };
  };

  (prisma.chatRoom as any).findUnique = async (args: any) =>
    args?.where?.id === "room-tie"
      ? { id: "room-tie", user1Id: "u-tie-1", user2Id: "u-tie-2", isActive: true }
      : null;

  const evalMsgCond = (m: any, cond: any): boolean => {
    if (!cond) return true;
    if (cond.chatRoomId && m.chatRoomId !== cond.chatRoomId) return false;
    if (cond.OR && Array.isArray(cond.OR)) {
      return cond.OR.some((branch: any) => evalMsgCond(m, branch));
    }
    if (cond.sentAt) {
      const ms = m.sentAt.getTime();
      if (cond.sentAt.lt && !(ms < cond.sentAt.lt.getTime())) return false;
      if (cond.sentAt.gt && !(ms > cond.sentAt.gt.getTime())) return false;
      if (cond.sentAt instanceof Date && ms !== cond.sentAt.getTime()) return false;
    }
    if (cond.id) {
      if (cond.id.lt && !(m.id < cond.id.lt)) return false;
      if (cond.id.gt && !(m.id > cond.id.gt)) return false;
    }
    return true;
  };
  (prisma.chatMessage as any).findMany = async (args: any) => {
    let list = tiedMessages.filter((m) => evalMsgCond(m, args?.where));
    const orders = Array.isArray(args?.orderBy) ? args.orderBy : [args?.orderBy];
    list.sort((a, b) => {
      for (const ord of orders) {
        if (ord?.sentAt) {
          const d = a.sentAt.getTime() - b.sentAt.getTime();
          if (d !== 0) return ord.sentAt === "desc" ? -d : d;
        }
        if (ord?.id) {
          const d = a.id.localeCompare(b.id);
          if (d !== 0) return ord.id === "desc" ? -d : d;
        }
      }
      return 0;
    });
    return list.slice(0, args?.take ?? list.length);
  };

  const sign = (id: string, role = "User") =>
    jwt.sign({ uid: id, id, email: `${id}@example.com`, mystery_name: `Handle_${id}`, role, tv: 0 }, JWT_SECRET, {
      algorithm: "HS256",
      expiresIn: "1h",
    });
  const admTok = sign("adm-1", "Super Admin");

  const app = express();
  app.use(express.json());
  app.use("/api/auth", authRouter);
  app.use("/api/admin", adminRouter);
  app.use("/api/profile", profileRouter);
  app.use("/api/chatroom", chatRoomRouter);
  app.get("/api/test-me", authenticateJwt, (req, res) => res.json({ user: req.user }));
  app.get("/api/test-verified", authenticateJwt, requireVerified, (_req, res) => res.json({ ok: true }));

  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  const base = `http://127.0.0.1:${port}`;

  try {
    // Bad token & missing user never cached
    const badRes = await fetch(`${base}/api/test-me`, { headers: { Authorization: "Bearer bad.token.here" } });
    assert.equal(badRes.status, 401);
    const missingTok = sign("does-not-exist");
    const missRes = await fetch(`${base}/api/test-me`, { headers: { Authorization: `Bearer ${missingTok}` } });
    assert.equal(missRes.status, 401);
    assert.equal(getCachedAuthUser("does-not-exist"), null);

    // Warm cache for each user, mutate via each of the 9 endpoints, assert immediate effect on next request
    const warm = async (tok: string) => {
      const r = await fetch(`${base}/api/test-me`, { headers: { Authorization: `Bearer ${tok}` } });
      assert.equal(r.status, 200);
    };

    // 1. PATCH /api/admin/users/:id
    const tPatch = sign("u-patch");
    await warm(tPatch);
    await fetch(`${base}/api/admin/users/u-patch`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${admTok}`, "Content-Type": "application/json" },
      body: JSON.stringify({ isActive: false }),
    });
    assert.equal((await fetch(`${base}/api/test-me`, { headers: { Authorization: `Bearer ${tPatch}` } })).status, 403);

    // 2. DELETE /api/admin/users/:id
    const tDel = sign("u-del");
    await warm(tDel);
    await fetch(`${base}/api/admin/users/u-del`, { method: "DELETE", headers: { Authorization: `Bearer ${admTok}` } });
    assert.equal((await fetch(`${base}/api/test-me`, { headers: { Authorization: `Bearer ${tDel}` } })).status, 401);

    // 3. PATCH /api/admin/users/:id/status
    const tStatus = sign("u-status");
    await warm(tStatus);
    await fetch(`${base}/api/admin/users/u-status/status`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${admTok}`, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "suspended" }),
    });
    assert.equal((await fetch(`${base}/api/test-me`, { headers: { Authorization: `Bearer ${tStatus}` } })).status, 403);

    // 4. POST /api/admin/users/:id/promote
    const tPromote = sign("u-promote");
    await warm(tPromote);
    await fetch(`${base}/api/admin/users/u-promote/promote`, {
      method: "POST",
      headers: { Authorization: `Bearer ${admTok}`, "Content-Type": "application/json" },
      body: JSON.stringify({ isAdmin: true }),
    });
    assert.equal((await fetch(`${base}/api/test-me`, { headers: { Authorization: `Bearer ${tPromote}` } })).status, 401);

    // 5. PATCH /api/admin/verifications/:id
    const tVer1 = sign("u-ver-patch");
    assert.equal((await fetch(`${base}/api/test-verified`, { headers: { Authorization: `Bearer ${tVer1}` } })).status, 403);
    await fetch(`${base}/api/admin/verifications/ver-1`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${admTok}`, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "Approved" }),
    });
    assert.equal((await fetch(`${base}/api/test-verified`, { headers: { Authorization: `Bearer ${tVer1}` } })).status, 200);

    // 6. POST /api/admin/verifications/review
    const tVer2 = sign("u-ver-rev");
    assert.equal((await fetch(`${base}/api/test-verified`, { headers: { Authorization: `Bearer ${tVer2}` } })).status, 403);
    await fetch(`${base}/api/admin/verifications/review`, {
      method: "POST",
      headers: { Authorization: `Bearer ${admTok}`, "Content-Type": "application/json" },
      body: JSON.stringify({ verificationId: "ver-2", status: "Approved" }),
    });
    assert.equal((await fetch(`${base}/api/test-verified`, { headers: { Authorization: `Bearer ${tVer2}` } })).status, 200);

    // 7. POST /api/auth/reset-password
    const tReset = sign("u-reset");
    await warm(tReset);
    const resetProof = defaultOtpService.issueVerificationProof("password_reset", "u-reset@example.com");
    const rReset = await fetch(`${base}/api/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "u-reset@example.com", passwordResetToken: resetProof, newPassword: "BrandNewPassword1!" }),
    });
    assert.equal(rReset.status, 200);
    assert.equal((await fetch(`${base}/api/test-me`, { headers: { Authorization: `Bearer ${tReset}` } })).status, 401);

    // 8. POST /api/auth/logout-all
    const tLogout = sign("u-logout");
    await warm(tLogout);
    assert.equal((await fetch(`${base}/api/auth/logout-all`, { method: "POST", headers: { Authorization: `Bearer ${tLogout}` } })).status, 200);
    assert.equal((await fetch(`${base}/api/test-me`, { headers: { Authorization: `Bearer ${tLogout}` } })).status, 401);

    // 9. PUT /api/profile
    const tProf = sign("u-profile");
    await warm(tProf);
    await fetch(`${base}/api/profile`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${tProf}`, "Content-Type": "application/json" },
      body: JSON.stringify({ secretName: "RenamedHandle" }),
    });
    const afterProf = await (await fetch(`${base}/api/test-me`, { headers: { Authorization: `Bearer ${tProf}` } })).json();
    assert.equal(afterProf.user.mysteryName, "RenamedHandle");
    console.log("PASS | All 9 authUserCache invalidation points take effect on the very next request");

    // --- 3. Chat (sentAt, id) tie-breaker tests (before AND after) ---
    const tokTie = sign("u-tie-1");
    assert.equal(
      (await fetch(`${base}/api/chatroom/room-tie/messages?before=x&after=y`, { headers: { Authorization: `Bearer ${tokTie}` } })).status,
      400
    );
    assert.equal(
      (await fetch(`${base}/api/chatroom/room-tie/messages?after=not-valid`, { headers: { Authorization: `Bearer ${tokTie}` } })).status,
      400
    );

    // Walk backwards with limit=2 across identical sentAt messages
    const backCollected: string[] = [];
    let beforeCur: string | null = null;
    for (let i = 0; i < 6; i++) {
      const url = `${base}/api/chatroom/room-tie/messages?limit=2${beforeCur ? `&before=${encodeURIComponent(beforeCur)}` : ""}`;
      const r = await fetch(url, { headers: { Authorization: `Bearer ${tokTie}` } });
      assert.equal(r.status, 200);
      const batch = await r.json();
      backCollected.unshift(...batch.map((m: any) => m.id));
      if (r.headers.get("x-has-more") === "true") {
        beforeCur = r.headers.get("x-next-cursor");
      } else {
        break;
      }
    }
    assert.deepEqual(backCollected, ["m-a", "m-b", "m-c", "m-d", "m-e", "m-f", "m-g"]);

    // Walk forwards with after cursor starting after m-a (limit=2)
    const startAfter = Buffer.from(JSON.stringify({ t: new Date(t0 - 1000).toISOString(), id: "m-a" })).toString("base64url");
    const fwdCollected: string[] = [];
    let afterCur: string | null = startAfter;
    for (let i = 0; i < 6; i++) {
      const url = `${base}/api/chatroom/room-tie/messages?limit=2&after=${encodeURIComponent(afterCur!)}`;
      const r = await fetch(url, { headers: { Authorization: `Bearer ${tokTie}` } });
      assert.equal(r.status, 200);
      const batch = await r.json();
      fwdCollected.push(...batch.map((m: any) => m.id));
      if (r.headers.get("x-has-more") === "true") {
        afterCur = r.headers.get("x-next-cursor");
      } else {
        break;
      }
    }
    assert.deepEqual(fwdCollected, ["m-b", "m-c", "m-d", "m-e", "m-f", "m-g"]);
    console.log("PASS | Chat (sentAt, id) tie-breaker: before & after cover all tied messages with 0 skipped/duplicated");
  } finally {
    server.close();
    await prisma.$disconnect().catch(() => {});
  }
  console.log("All Phase 9 cache & chat-cursor tests passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error("FAIL:", err?.message || err);
  process.exit(1);
});
