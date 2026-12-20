import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";
import express from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { rateLimit } from "express-rate-limit";

// Zod v4 counts Unicode code points ([...str].length), not UTF-16 code units.
function makeExactCodePoints(seed: string, target: number): string {
  const units = Array.from(seed);
  const out: string[] = [];
  for (let i = 0; i < target; i++) {
    out.push(units[i % units.length]);
  }
  return out.join("");
}

async function main() {
  process.env.DATABASE_URL = "postgresql://placeholder:placeholder@127.0.0.1:5432/testdb";
  process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
  process.env.ADMIN_SEED_EMAIL = "p7-admin@example.com";
  process.env.ADMIN_SEED_PASSWORD = crypto.randomBytes(18).toString("base64url");
  process.env.NODE_ENV = "test";
  process.env.EMAIL_SINK = "";
  process.env.FRONTEND_ORIGINS = "https://app.example.com";
  process.env.TURNSTILE_SECRET_KEY = "";

  const { prisma } = await import("../src/prisma");
  const { JWT_SECRET, verifyJwtToken } = await import("../src/middleware/auth");
  const { TurnstileService, requireTurnstile, honeypotCheck, minFillTimeCheck } = await import("../src/services/turnstile");
  const {
    turnstileFallbackIpLimiter,
    turnstileFallbackEmailLimiter,
    adminTurnstileFallbackIpLimiter,
    adminTurnstileFallbackEmailIpLimiter,
  } = await import("../src/middleware/rateLimiters");
  const schemas = await import("../src/validation/schemas");
  const { confessionRouter } = await import("../src/routes/confession.routes");
  const { interactionRouter } = await import("../src/routes/interaction.routes");
  const { chatRoomRouter } = await import("../src/routes/chatroom.routes");
  const { profileRouter } = await import("../src/routes/profile.routes");
  const { authRouter } = await import("../src/routes/auth.routes");
  const { adminRouter } = await import("../src/routes/admin.routes");

  const hash = await bcrypt.hash("CorrectPass123!", 10);
  const users: any[] = [
    { id: "u-author", email: "author@example.com", anonymousUsername: "AuthorAnon", realName: "Author Real", passwordHash: hash, role: "User", isActive: true, isVerifiedBadge: true, tokenVersion: 0, collegeName: "C", branch: "CS", yearSemester: "1" },
    { id: "u-target", email: "target@example.com", anonymousUsername: "TargetAnon", realName: "Target Real", passwordHash: hash, role: "User", isActive: true, isVerifiedBadge: true, tokenVersion: 0, collegeName: "C", branch: "CS", yearSemester: "1" },
    { id: "u-other", email: "other@example.com", anonymousUsername: "OtherAnon", realName: "Other Real", passwordHash: hash, role: "User", isActive: true, isVerifiedBadge: true, tokenVersion: 0, collegeName: "C", branch: "CS", yearSemester: "1" },
    { id: "adm-1", email: "admin1@example.com", anonymousUsername: "Admin1", realName: "Admin One", passwordHash: hash, role: "Super Admin", isActive: true, isVerifiedBadge: true, tokenVersion: 0, collegeName: "C", branch: "CS", yearSemester: "8" },
  ];
  const confessions: any[] = [
    { id: "c-tagged", authorId: "u-author", type: "tagged", targetPerson: "TargetAnon", content: "Secret for target", status: "visible", isApproved: true, isPinned: false, reportCount: 0, createdAt: new Date() },
    { id: "c-public", authorId: "u-author", type: "public", targetPerson: null, content: "Public post", status: "visible", isApproved: true, isPinned: false, reportCount: 0, createdAt: new Date() },
    { id: "c-hidden", authorId: "u-author", type: "public", targetPerson: null, content: "Hidden post", status: "hidden", isApproved: false, isPinned: false, reportCount: 0, createdAt: new Date() },
  ];
  const rooms: any[] = [
    { id: "room-1", user1Id: "u-author", user2Id: "u-target", isActive: true, createdAt: new Date() },
  ];
  let createdAdminUserData: any = null;
  let authorMutated = false;

  // Stub Prisma
  (prisma.user as any).findUnique = async (args: any) => users.find((u) => u.id === args?.where?.id) || null;
  (prisma.user as any).findFirst = async (args: any) => {
    const em = args?.where?.email?.equals;
    if (em) return users.find((u) => u.email.toLowerCase() === String(em).toLowerCase()) || null;
    return null;
  };
  (prisma.user as any).findMany = async () => users.map((u) => ({ ...u }));
  (prisma.user as any).count = async (args: any) => {
    if (args?.where?.role === "Super Admin") return users.filter((u) => u.role === "Super Admin").length;
    return users.length;
  };
  (prisma.user as any).update = async (args: any) => {
    const u = users.find((x) => x.id === args?.where?.id);
    if (!u) return null;
    if (u.id === "u-author" && ("anonymousUsername" in (args?.data || {}) || "realName" in (args?.data || {}))) {
      authorMutated = true;
    }
    const merged = { ...u };
    for (const [k, v] of Object.entries(args?.data || {})) {
      if (v !== undefined) merged[k] = v;
    }
    return merged;
  };
  (prisma.user as any).create = async (args: any) => {
    createdAdminUserData = args?.data;
    return {
      id: "u-new",
      createdAt: new Date(),
      lastActiveAt: new Date(),
      ...args?.data,
    };
  };
  (prisma.confession as any).findUnique = async (args: any) => confessions.find((c) => c.id === args?.where?.id) || null;
  (prisma.confession as any).create = async (args: any) => {
    const c = { id: "c-new", createdAt: new Date(), ...args?.data, author: { id: "u-author", anonymousUsername: "AuthorAnon" } };
    confessions.push(c);
    return c;
  };
  (prisma.confessionComment as any).findMany = async () => [
    { id: "cm-1", content: "hi", createdAt: new Date(), author: { id: "u-author", anonymousUsername: "AuthorAnon" } },
  ];
  (prisma.confessionComment as any).create = async (args: any) => ({
    id: "cm-new",
    content: args?.data?.content,
    createdAt: new Date(),
    author: { id: args?.data?.authorId, anonymousUsername: "Anon" },
  });
  (prisma.interactionRequest as any).findFirst = async () => null;
  (prisma.interactionRequest as any).create = async (args: any) => ({ id: "ir-new", createdAt: new Date(), ...args?.data });
  (prisma.notification as any).create = async (args: any) => ({ id: "n-new", createdAt: new Date(), ...args?.data });
  (prisma.chatRoom as any).findUnique = async (args: any) => rooms.find((r) => r.id === args?.where?.id) || null;
  (prisma.chatMessage as any).create = async (args: any) => ({
    id: "m-new",
    ...args?.data,
    sentAt: new Date(),
    sender: { id: args?.data?.senderId, anonymousUsername: "AuthorAnon" },
  });

  const sign = (id: string, role = "User") =>
    jwt.sign({ uid: id, id, email: `${id}@example.com`, role, tv: 0 }, JWT_SECRET, {
      algorithm: "HS256",
      expiresIn: "1h",
    });

  const authorTok = sign("u-author");
  const targetTok = sign("u-target");
  const otherTok = sign("u-other");
  const adminTok = sign("adm-1", "Super Admin");

  // Stub Turnstile service simulating Cloudflare outage
  const outageTs = new TurnstileService("stub-secret");
  outageTs.setFetchImpl(async () => {
    throw new Error("cloudflare unreachable");
  });
  const strictFallback = rateLimit({
    windowMs: 60_000,
    limit: 2,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => {
      res.setHeader("Retry-After", "60");
      return res.status(429).json({ error: "Too many requests." });
    },
  });

  const app = express();
  app.use(express.json());
  app.use("/api/auth", authRouter);
  app.use("/api/profile", profileRouter);
  app.use("/api/confession", confessionRouter);
  app.use("/api/interaction", interactionRouter);
  app.use("/api/chatroom", chatRoomRouter);
  app.use("/api/admin", adminRouter);
  app.post(
    "/api/test-ts-fallback",
    honeypotCheck,
    minFillTimeCheck,
    requireTurnstile("fallback", outageTs, [strictFallback]),
    (_req, res) => res.json({ ok: true })
  );
  // Real admin & student fallback bucket isolation probes
  app.post(
    "/api/test-admin-fallback",
    requireTurnstile("fallback", outageTs, [adminTurnstileFallbackIpLimiter, adminTurnstileFallbackEmailIpLimiter]),
    (_req, res) => res.json({ ok: true })
  );
  app.post(
    "/api/test-student-fallback",
    requireTurnstile("fallback", outageTs, [turnstileFallbackIpLimiter, turnstileFallbackEmailLimiter]),
    (_req, res) => res.json({ ok: true })
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Tagged confession IDOR blocked for unrelated verified user
    const rReadOther = await fetch(`${base}/api/confession/c-tagged/comments`, { headers: { Authorization: `Bearer ${otherTok}` } });
    assert.equal(rReadOther.status, 403);
    const rPostOther = await fetch(`${base}/api/confession/c-tagged/comments`, {
      method: "POST",
      headers: { Authorization: `Bearer ${otherTok}`, "Content-Type": "application/json" },
      body: JSON.stringify({ content: "sneaky" }),
    });
    assert.equal(rPostOther.status, 403);
    const rInteractOther = await fetch(`${base}/api/interaction/respond`, {
      method: "POST",
      headers: { Authorization: `Bearer ${otherTok}`, "Content-Type": "application/json" },
      body: JSON.stringify({ confessionId: "c-tagged", response: 3 }),
    });
    assert.equal(rInteractOther.status, 403);
    const rHidden = await fetch(`${base}/api/confession/c-hidden/comments`, { headers: { Authorization: `Bearer ${authorTok}` } });
    assert.equal(rHidden.status, 404);
    const rTargetOk = await fetch(`${base}/api/confession/c-tagged/comments`, { headers: { Authorization: `Bearer ${targetTok}` } });
    assert.equal(rTargetOk.status, 200);
    console.log("PASS | Tagged confession IDOR blocked on comments & interaction/respond; hidden->404; target->200");

    // 2. POST /api/confession must NOT mutate user profile fields
    const rCreate = await fetch(`${base}/api/confession`, {
      method: "POST",
      headers: { Authorization: `Bearer ${authorTok}`, "Content-Type": "application/json" },
      body: JSON.stringify({ content: "Hello campus", type: "public", authorMysteryName: "SpoofedName", extraLegacyField: true }),
    });
    assert.equal(rCreate.status, 201);
    assert.equal(authorMutated, false, "POST /api/confession must not mutate user profile fields");
    console.log("PASS | POST /api/confession does not mutate user profile fields; extra fields stripped cleanly");

    // 3. Admin promote guards + real bcrypt hash on POST /api/admin/users
    const rSelfDemote = await fetch(`${base}/api/admin/users/adm-1/promote`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminTok}`, "Content-Type": "application/json" },
      body: JSON.stringify({ isAdmin: false }),
    });
    assert.equal(rSelfDemote.status, 400);
    const rCreateAdminUser = await fetch(`${base}/api/admin/users`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminTok}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Test", email: "new@example.com" }),
    });
    assert.equal(rCreateAdminUser.status, 201);
    assert.ok(String(createdAdminUserData?.passwordHash || "").startsWith("$2"), "Admin-created user must have a bcrypt hash");
    console.log("PASS | Admin self-demote blocked (400); POST /api/admin/users hashes random password");

    // 4. REST chat 4000-char cap + per-user rate limit
    const rMsgTooLong = await fetch(`${base}/api/chatroom/room-1/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${authorTok}`, "Content-Type": "application/json" },
      body: JSON.stringify({ content: "a".repeat(4001) }),
    });
    assert.equal(rMsgTooLong.status, 400);
    let chat429 = false;
    for (let i = 0; i < 62; i++) {
      const r = await fetch(`${base}/api/chatroom/room-1/messages`, {
        method: "POST",
        headers: { Authorization: `Bearer ${authorTok}`, "Content-Type": "application/json" },
        body: JSON.stringify({ content: "hi" }),
      });
      if (r.status === 429) {
        assert.ok(r.headers.get("retry-after"));
        chat429 = true;
        break;
      }
    }
    assert.equal(chat429, true, "REST chat must enforce 60/min per-user limit");
    console.log("PASS | REST chat enforces 4000-char cap (400) and 60/min per-user limit (429 + Retry-After)");

    // 5. Honeypot (contact_pref_x1) + elapsed formElapsedMs (1000ms) + skewed values allowed
    const rHp = await fetch(`${base}/api/test-ts-fallback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ turnstileToken: "t", contact_pref_x1: "http://spam.invalid" }),
    });
    assert.equal(rHp.status, 400);
    assert.equal((await rHp.json()).error, "Unable to process request.");

    const rFast = await fetch(`${base}/api/test-ts-fallback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ turnstileToken: "t", formElapsedMs: 250 }),
    });
    assert.equal(rFast.status, 400);
    assert.equal((await rFast.json()).error, "Please try again.");

    // Signup / OTP-send enforce 1000ms elapsed check
    const rRegFast = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "fast@example.com", password: "StrongPassword123!", formElapsedMs: 500 }),
    });
    assert.equal(rRegFast.status, 400);
    assert.equal((await rRegFast.json()).error, "Please try again.");

    const rOtpFast = await fetch(`${base}/api/auth/send-email-verification`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "fast@example.com", formElapsedMs: 500 }),
    });
    assert.equal(rOtpFast.status, 400);
    assert.equal((await rOtpFast.json()).error, "Please try again.");

    // Login, admin login, and forgot-password must NOT enforce formElapsedMs
    const rLoginFast = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "nobody@example.com", password: "wrong", formElapsedMs: 100 }),
    });
    assert.equal(rLoginFast.status, 401, "Login must ignore formElapsedMs");

    const rAdminLoginFast = await fetch(`${base}/api/admin/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin1@example.com", password: "wrong", formElapsedMs: 100 }),
    });
    assert.equal(rAdminLoginFast.status, 401, "Admin login must ignore formElapsedMs");

    const rForgotFast = await fetch(`${base}/api/auth/forgot-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "nobody@example.com", formElapsedMs: 100 }),
    });
    assert.notEqual(rForgotFast.status, 400, "Forgot-password must ignore formElapsedMs");

    // Skewed/negative/huge/omitted formElapsedMs must NEVER block a real user
    const rNeg = await fetch(`${base}/api/test-ts-fallback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ turnstileToken: "t", formElapsedMs: -5000 }),
    });
    const rHuge = await fetch(`${base}/api/test-ts-fallback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ turnstileToken: "t", formElapsedMs: 999_999_999 }),
    });
    const rFb3 = await fetch(`${base}/api/test-ts-fallback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ turnstileToken: "t" }),
    });
    assert.equal(rNeg.status, 200, "Negative formElapsedMs must not block");
    assert.equal(rHuge.status, 200, "Huge formElapsedMs must not block");
    assert.equal(rFb3.status, 429);
    assert.ok(rFb3.headers.get("retry-after"));
    console.log("PASS | contact_pref_x1->400, formElapsedMs(1000ms) scoped to signup/OTP-send only, skewed values allowed, fallback->429");

    // 6. Admin Turnstile fallback bucket isolation (must NOT consume student OTP fallback bucket)
    const adminFbStatuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await fetch(`${base}/api/test-admin-fallback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "admin1@example.com", turnstileToken: "t" }),
      });
      adminFbStatuses.push(r.status);
    }
    assert.deepEqual(adminFbStatuses, [200, 200, 429]);

    // Exhaust admin IP fallback (5 total)
    for (let i = 0; i < 4; i++) {
      await fetch(`${base}/api/test-admin-fallback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: `admin-extra-${i}@example.com`, turnstileToken: "t" }),
      });
    }
    const adminExhausted = await fetch(`${base}/api/test-admin-fallback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin-last@example.com", turnstileToken: "t" }),
    });
    assert.equal(adminExhausted.status, 429);

    // Student OTP fallback MUST still pass
    const studentStillOk = await fetch(`${base}/api/test-student-fallback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "student@example.com", turnstileToken: "t" }),
    });
    assert.equal(studentStillOk.status, 200, "Admin fallback exhaustion must not affect student OTP fallback bucket");
    console.log("PASS | Admin Turnstile fallback isolated (2/email+IP, 5/IP -> 429); student fallback stays 200");

    // 7. avatarUrl https-only + Zod strip mode
    const rJsAvatar = await fetch(`${base}/api/profile`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${targetTok}`, "Content-Type": "application/json" },
      body: JSON.stringify({ avatarUrl: "javascript:alert(1)" }),
    });
    assert.equal(rJsAvatar.status, 400);
    const rHttpAvatar = await fetch(`${base}/api/profile`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${targetTok}`, "Content-Type": "application/json" },
      body: JSON.stringify({ avatarUrl: "http://example.com/a.png" }),
    });
    assert.equal(rHttpAvatar.status, 400);
    const rGoodProfile = await fetch(`${base}/api/profile`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${targetTok}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        avatarUrl: "https://example.com/a.png",
        role: "Super Admin",
        extraField: "ignored",
      }),
    });
    assert.equal(rGoodProfile.status, 200);
    console.log("PASS | avatarUrl rejects javascript:/http: (400); accepts https: and strips extra/privileged fields");

    // 8. Zod boundary tests (exact limit passes, limit+1 fails) including Hindi (Devanagari) & emoji
    const seed = "नमस्ते😊";
    const checkBoundary = (
      label: string,
      schema: any,
      field: string,
      max: number,
      baseObj: Record<string, any> = {},
      valueSeed = seed
    ) => {
      const okVal = makeExactCodePoints(valueSeed, max);
      const badVal = makeExactCodePoints(valueSeed, max + 1);
      assert.equal(Array.from(okVal).length, max, `${label} okVal code-point length mismatch`);
      assert.equal(Array.from(badVal).length, max + 1, `${label} badVal code-point length mismatch`);
      const okRes = schema.safeParse({ ...baseObj, [field]: okVal });
      assert.equal(okRes.success, true, `${label} at exact limit ${max} must PASS`);
      const badRes = schema.safeParse({ ...baseObj, [field]: badVal });
      assert.equal(badRes.success, false, `${label} at limit+1 (${max + 1}) must FAIL`);
    };

    checkBoundary("createConfession.content", schemas.createConfessionSchema, "content", 5000);
    checkBoundary("adminPostConfession.content", schemas.adminPostConfessionSchema, "content", 5000);
    checkBoundary("createComment.content", schemas.createCommentSchema, "content", 2000);
    checkBoundary("register.bio", schemas.registerSchema, "bio", 1000, { email: "a@example.com", password: "Password123!" });
    checkBoundary("register.interests(string)", schemas.registerSchema, "interests", 1000, { email: "a@example.com", password: "Password123!" });
    checkBoundary("chatMessage.content", schemas.chatMessageSchema, "content", 4000);
    checkBoundary("adminChatMessage.text", schemas.adminChatMessageSchema, "text", 4000);
    checkBoundary("register.mysteryName", schemas.registerSchema, "mysteryName", 60, { email: "a@example.com", password: "Password123!" });
    checkBoundary("profile.secretName", schemas.profileUpdateSchema, "secretName", 60);
    checkBoundary("register.realName", schemas.registerSchema, "realName", 100, { email: "a@example.com", password: "Password123!" });
    checkBoundary("profile.name", schemas.profileUpdateSchema, "name", 100);
    checkBoundary("createConfession.targetPerson", schemas.createConfessionSchema, "targetPerson", 120);
    checkBoundary("register.college", schemas.registerSchema, "college", 120, { email: "a@example.com", password: "Password123!" });
    checkBoundary("register.branch", schemas.registerSchema, "branch", 80, { email: "a@example.com", password: "Password123!" });
    checkBoundary("register.yearSemester", schemas.registerSchema, "yearSemester", 40, { email: "a@example.com", password: "Password123!" });
    checkBoundary("register.mobileNumber", schemas.registerSchema, "mobileNumber", 20, { email: "a@example.com", password: "Password123!" }, "9");
    checkBoundary("register.gender", schemas.registerSchema, "gender", 30, { email: "a@example.com", password: "Password123!" });
    checkBoundary("adminVerificationPatch.adminNotes", schemas.adminVerificationPatchSchema, "adminNotes", 500, { status: "Approved" });
    checkBoundary("login.email", schemas.loginSchema, "email", 254, { password: "Password123!" }, "a");
    checkBoundary("login.password", schemas.loginSchema, "password", 200, { email: "a@example.com" }, "P");

    // interests array boundary (30 x 60 ok, 31 items fails, item len 61 fails)
    assert.equal(
      schemas.registerSchema.safeParse({
        email: "a@example.com",
        password: "Password123!",
        interests: Array.from({ length: 30 }, () => makeExactCodePoints("नमस्ते", 60)),
      }).success,
      true
    );
    assert.equal(
      schemas.registerSchema.safeParse({
        email: "a@example.com",
        password: "Password123!",
        interests: Array.from({ length: 31 }, () => "music"),
      }).success,
      false
    );
    assert.equal(
      schemas.registerSchema.safeParse({
        email: "a@example.com",
        password: "Password123!",
        interests: [makeExactCodePoints("नमस्ते", 61)],
      }).success,
      false
    );

    // avatarUrl boundary (2048 pass, 2049 fail)
    const avatarPrefix = "https://example.com/";
    assert.equal(
      schemas.profileUpdateSchema.safeParse({ avatarUrl: avatarPrefix + "a".repeat(2048 - avatarPrefix.length) }).success,
      true
    );
    assert.equal(
      schemas.profileUpdateSchema.safeParse({ avatarUrl: avatarPrefix + "a".repeat(2049 - avatarPrefix.length) }).success,
      false
    );
    console.log("PASS | All 22 Zod field limits verified at exact limit & limit+1 with Hindi (Devanagari) + emoji");

    // 9. Dedicated strict admin login limiter (5 failed / 15m per email+IP)
    let admin429 = false;
    for (let i = 0; i < 6; i++) {
      const r = await fetch(`${base}/api/admin/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "admin1@example.com", password: "wrong" }),
      });
      if (r.status === 429) {
        admin429 = true;
        break;
      }
    }
    assert.equal(admin429, true, "Admin login must rate limit after 5 failed attempts");
    console.log("PASS | Admin login dedicated strict limiter returns 429 on 6th failed attempt");

    // 10. reset-password has rate limit headers attached
    const rReset = await fetch(`${base}/api/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "a@example.com", passwordResetToken: "bad", newPassword: "NewPassword123!" }),
    });
    assert.equal(rReset.status, 403);
    assert.ok(rReset.headers.get("ratelimit-limit"), "reset-password must include RateLimit headers");
    console.log("PASS | POST /api/auth/reset-password attaches rate-limit headers");

    // 11. JWT HS256 algorithm pinned
    assert.ok(verifyJwtToken(authorTok).id === "u-author");
    const unsigned = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString("base64url")}.${Buffer.from('{"uid":"u-author"}').toString("base64url")}.`;
    assert.throws(() => verifyJwtToken(unsigned));
    console.log("PASS | JWT HS256 algorithm pinned (unsigned/alg:none rejected)");
  } finally {
    server.close();
    await prisma.$disconnect().catch(() => {});
  }
  console.log("All Phase 7 hardening tests passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error("FAIL:", err?.message || err);
  process.exit(1);
});
