import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";
import express from "express";
import jwt from "jsonwebtoken";
import { WebSocket } from "ws";

async function main() {
  process.env.DATABASE_URL = "postgresql://placeholder:placeholder@127.0.0.1:5432/testdb";
  process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
  process.env.ADMIN_SEED_EMAIL = "p6-admin@example.com";
  process.env.ADMIN_SEED_PASSWORD = crypto.randomBytes(18).toString("base64url");
  process.env.NODE_ENV = "test";
  process.env.EMAIL_SINK = "";
  process.env.FRONTEND_ORIGINS = "https://app.example.com";

  const { prisma } = await import("../src/prisma");
  const {
    JWT_SECRET,
    authenticateJwt,
    optionalJwt,
    extractJwtToken,
    verifyJwtToken,
    isAdminRole,
    VERIFICATION_REQUIRED_PAYLOAD,
  } = await import("../src/middleware/auth");
  const { idPhotoStorage } = await import("../src/services/idPhotoStorage");
  const { setupChatHub } = await import("../src/websocket/chatHub");
  const { authRouter } = await import("../src/routes/auth.routes");
  const { confessionRouter } = await import("../src/routes/confession.routes");
  const { interactionRouter } = await import("../src/routes/interaction.routes");
  const { chatRoomRouter } = await import("../src/routes/chatroom.routes");
  const { discoverRouter } = await import("../src/routes/discover.routes");
  const { adminRouter } = await import("../src/routes/admin.routes");
  const sharp = (await import("sharp")).default;

  // Synthetic fixtures
  interface FakeUser {
    id: string;
    email: string;
    anonymousUsername: string;
    realName: string;
    passwordHash: string;
    role: string;
    isActive: boolean;
    isVerifiedBadge: boolean;
    tokenVersion: number;
    studentIdPhotoKey: string | null;
    studentIdPhotoUrl: string | null;
    collegeName: string;
    branch: string;
    yearSemester: string;
    gender: string;
    mobileNumber: string;
    dateOfBirth: Date;
    isSetupComplete: boolean;
    bio: string;
    avatarUrl: string | null;
    createdAt: Date;
    lastActiveAt: Date;
  }

  const users: FakeUser[] = [
    {
      id: "u-unverified",
      email: "unverified@example.com",
      anonymousUsername: "PendingFox",
      realName: "Pending User",
      passwordHash: "FAKE_HASH",
      role: "User",
      isActive: true,
      isVerifiedBadge: false,
      tokenVersion: 0,
      studentIdPhotoKey: null,
      studentIdPhotoUrl: null,
      collegeName: "Campus",
      branch: "CS",
      yearSemester: "2",
      gender: "Other",
      mobileNumber: "",
      dateOfBirth: new Date("2003-01-01"),
      isSetupComplete: true,
      bio: "Music",
      avatarUrl: null,
      createdAt: new Date(),
      lastActiveAt: new Date(),
    },
    {
      id: "u-verified",
      email: "verified@example.com",
      anonymousUsername: "VerifiedOwl",
      realName: "Verified User",
      passwordHash: "FAKE_HASH",
      role: "User",
      isActive: true,
      isVerifiedBadge: true,
      tokenVersion: 0,
      studentIdPhotoKey: "id-photos/existing-user-key.jpg",
      studentIdPhotoUrl: null,
      collegeName: "Campus",
      branch: "CS",
      yearSemester: "4",
      gender: "Other",
      mobileNumber: "",
      dateOfBirth: new Date("2002-01-01"),
      isSetupComplete: true,
      bio: "Coding",
      avatarUrl: null,
      createdAt: new Date(),
      lastActiveAt: new Date(),
    },
    {
      id: "u-admin",
      email: "admin@example.com",
      anonymousUsername: "AdminMod",
      realName: "Admin Mod",
      passwordHash: "FAKE_HASH",
      role: "Super Admin",
      isActive: true,
      isVerifiedBadge: false, // Even unbadged admins must bypass requireVerified
      tokenVersion: 0,
      studentIdPhotoKey: null,
      studentIdPhotoUrl: null,
      collegeName: "Campus",
      branch: "CS",
      yearSemester: "8",
      gender: "Other",
      mobileNumber: "",
      dateOfBirth: new Date("1999-01-01"),
      isSetupComplete: true,
      bio: "Admin",
      avatarUrl: null,
      createdAt: new Date(),
      lastActiveAt: new Date(),
    },
  ];

  const confessions = [
    {
      id: "conf-public",
      authorId: "u-verified",
      content: "Public campus story",
      type: "public",
      targetPerson: null,
      status: "visible",
      isApproved: true,
      isPinned: false,
      reportCount: 0,
      collegeName: "Campus",
      branch: "CS",
      yearSemester: "4",
      createdAt: new Date(),
      author: { id: "u-verified", anonymousUsername: "VerifiedOwl" },
      likes: [],
      comments: [],
    },
    {
      id: "conf-tagged",
      authorId: "u-verified",
      content: "Secret tagged story",
      type: "tagged",
      targetPerson: "VerifiedOwl",
      status: "visible",
      isApproved: true,
      isPinned: false,
      reportCount: 0,
      collegeName: "Campus",
      branch: "CS",
      yearSemester: "4",
      createdAt: new Date(),
      author: { id: "u-verified", anonymousUsername: "VerifiedOwl" },
      likes: [],
      comments: [],
    },
  ];

  const verifications = [
    {
      id: "ver-1",
      userId: "u-verified",
      studentIdPhotoKey: "id-photos/existing-ver-key.jpg",
      studentIdPhotoUrl: null,
      status: "Pending",
      submittedAt: new Date(),
      reviewedAt: null,
    },
  ];

  // Track storage ops and order of delete vs DB delete
  const opLog: string[] = [];
  const storedObjects = new Map<string, { body: Buffer; contentType: string }>();
  let failDelete = false;

  idPhotoStorage.setAdapter({
    isConfigured: () => true,
    putObject: async (key, body, contentType) => {
      storedObjects.set(key, { body, contentType });
    },
    deleteObject: async (key) => {
      opLog.push(`s3_delete:${key}`);
      if (failDelete) throw new Error("Simulated B2 delete outage");
      storedObjects.delete(key);
    },
    getPresignedGetUrl: async (key, expiresInSeconds, contentType) => {
      assert.equal(expiresInSeconds, 300);
      assert.equal(contentType, "image/jpeg");
      return `https://stub-b2.invalid/get/${encodeURIComponent(key)}?exp=${expiresInSeconds}&ct=${encodeURIComponent(contentType)}`;
    },
  });

  function applySelect(obj: any, select?: any) {
    if (!select) return { ...obj };
    const out: any = {};
    for (const [k, v] of Object.entries(select)) {
      if (v === true && k in obj) out[k] = obj[k];
      else if (k === "_count") out._count = { confessions: 0, confessionLikes: 0 };
      else if (k === "user" && typeof v === "object" && v && "select" in v) {
        const u = users.find((x) => x.id === obj.userId);
        out.user = u ? applySelect(u, (v as any).select) : null;
      }
    }
    return out;
  }

  // Patch Prisma methods
  const origUser = { ...prisma.user };
  const origConf = { ...prisma.confession };
  const origVer = { ...prisma.studentVerification };
  const origLike = { ...prisma.confessionLike };
  const origComment = { ...prisma.confessionComment };
  const origRoom = { ...prisma.chatRoom };
  const origInt = { ...prisma.interactionRequest };
  const origNotif = { ...prisma.notification };

  (prisma.user as any).findUnique = async (args: any) => {
    const u = users.find((x) => x.id === args?.where?.id);
    return u ? applySelect(u, args?.select) : null;
  };
  (prisma.user as any).findFirst = async (args: any) => {
    const u = users.find(
      (x) =>
        x.id === args?.where?.id ||
        x.anonymousUsername.toLowerCase() === String(args?.where?.OR?.[0]?.anonymousUsername?.equals || "").toLowerCase()
    );
    return u ? applySelect(u, args?.select) : null;
  };
  (prisma.user as any).findMany = async (args: any) => users.map((u) => applySelect(u, args?.select));
  (prisma.user as any).count = async (args: any) => {
    if (args?.where?.role) {
      return users.filter((u) => u.role === args.where.role).length;
    }
    return users.length;
  };
  (prisma.user as any).update = async (args: any) => {
    const u = users.find((x) => x.id === args?.where?.id);
    if (!u) throw new Error("Not found");
    const data = args?.data || {};
    if (data.tokenVersion?.increment) {
      u.tokenVersion += data.tokenVersion.increment;
    }
    if (typeof data.isActive === "boolean") u.isActive = data.isActive;
    if (typeof data.role === "string") u.role = data.role;
    if ("studentIdPhotoKey" in data) u.studentIdPhotoKey = data.studentIdPhotoKey;
    if ("studentIdPhotoUrl" in data) u.studentIdPhotoUrl = data.studentIdPhotoUrl;
    return applySelect(u, args?.select);
  };
  (prisma.user as any).delete = async (args: any) => {
    const idx = users.findIndex((x) => x.id === args?.where?.id);
    if (idx === -1) throw new Error("Not found");
    opLog.push(`db_delete:${args.where.id}`);
    const [removed] = users.splice(idx, 1);
    return applySelect(removed, args?.select);
  };

  (prisma.studentVerification as any).findUnique = async (args: any) => {
    const v = verifications.find((x) => x.id === args?.where?.id);
    return v ? applySelect(v, args?.select) : null;
  };
  (prisma.studentVerification as any).findFirst = async (args: any) => {
    const v = verifications.find((x) => x.userId === args?.where?.userId);
    return v ? applySelect(v, args?.select) : null;
  };
  (prisma.studentVerification as any).findMany = async (args: any) => {
    const list = args?.where?.userId
      ? verifications.filter((x) => x.userId === args.where.userId)
      : verifications;
    return list.map((v) => applySelect(v, args?.select));
  };
  (prisma.studentVerification as any).create = async (args: any) => ({ id: "ver-new", ...args.data });
  (prisma.studentVerification as any).update = async (args: any) => ({ id: args.where.id, ...args.data });

  (prisma.confession as any).findUnique = async (args: any) =>
    confessions.find((c) => c.id === args?.where?.id) || null;
  (prisma.confession as any).findMany = async (args: any) => {
    const andFilters: any[] = args?.where?.AND || [];
    const forcesPublic = andFilters.some((f) => f && f.type === "public");
    if (forcesPublic) return confessions.filter((c) => c.type === "public");
    return confessions;
  };
  (prisma.confessionLike as any).findUnique = async () => null;
  (prisma.confessionLike as any).create = async () => ({ id: "like-1" });
  (prisma.confessionLike as any).count = async () => 1;
  (prisma.confessionComment as any).findMany = async () => [];
  (prisma.confessionComment as any).create = async (args: any) => ({
    id: "cmt-1",
    content: args.data.content,
    author: { anonymousUsername: "VerifiedOwl" },
    createdAt: new Date(),
  });
  (prisma.interactionRequest as any).findMany = async () => [];
  (prisma.chatRoom as any).findMany = async () => [];
  (prisma.notification as any).create = async (args: any) => ({ id: "notif-1", ...args.data });

  const signToken = (u: FakeUser, includeTv = true) =>
    jwt.sign(
      {
        uid: u.id,
        id: u.id,
        email: u.email,
        mystery_name: u.anonymousUsername,
        role: u.role,
        ...(includeTv ? { tv: u.tokenVersion } : {}),
      },
      JWT_SECRET,
      { expiresIn: "1h" }
    );

  const app = express();
  app.use(express.json({ limit: "6mb" }));
  app.get("/api/test-optional", optionalJwt, (req, res) => {
    res.json({ authenticated: Boolean(req.user), userId: req.user?.id || null });
  });
  app.all("/hubs/chat/negotiate", authenticateJwt, async (req, res) => {
    const dbUser = await prisma.user.findUnique({
      where: { id: req.user!.id },
      select: { id: true, isActive: true, role: true, isVerifiedBadge: true },
    });
    if (!dbUser || !dbUser.isActive) return res.status(403).json({ error: "Inactive" });
    if (!isAdminRole(dbUser.role) && !dbUser.isVerifiedBadge) {
      return res.status(403).json(VERIFICATION_REQUIRED_PAYLOAD);
    }
    return res.json({ negotiateVersion: 1 });
  });
  app.use("/api/auth", authRouter);
  app.use("/api/confession", confessionRouter);
  app.use("/api/interaction", interactionRouter);
  app.use("/api/chatroom", chatRoomRouter);
  app.use("/api/discover", discoverRouter);
  app.use("/api/admin", adminRouter);

  const server = http.createServer(app);
  const wss = setupChatHub(server);
  server.on("upgrade", async (request, socket, head) => {
    const url = new URL(request.url || "/", "http://localhost");
    if (url.pathname !== "/hubs/chat") return socket.destroy();
    const token = extractJwtToken(request.headers.authorization, url.searchParams.get("access_token"));
    if (!token) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      return socket.destroy();
    }
    let user: any;
    try {
      user = verifyJwtToken(token);
    } catch {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      return socket.destroy();
    }
    const dbUser = await prisma.user.findUnique({
      where: { id: user.id },
      select: { id: true, isActive: true, role: true, anonymousUsername: true, email: true, tokenVersion: true, isVerifiedBadge: true },
    });
    if (!dbUser || !dbUser.isActive) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return socket.destroy();
    }
    if ((user.tokenVersion ?? 0) !== (dbUser.tokenVersion ?? 0)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      return socket.destroy();
    }
    if (!isAdminRole(dbUser.role) && !dbUser.isVerifiedBadge) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return socket.destroy();
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit("connection", ws, request, {
        id: dbUser.id,
        email: dbUser.email,
        mysteryName: dbUser.anonymousUsername,
        role: dbUser.role,
        tokenVersion: dbUser.tokenVersion,
        isVerified: dbUser.isVerifiedBadge,
      });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as any).port;
  const base = `http://127.0.0.1:${port}`;
  const wsBase = `ws://127.0.0.1:${port}/hubs/chat`;

  const unverifiedTok = signToken(users[0]);
  const verifiedTok = signToken(users[1]);
  const adminTok = signToken(users[2]);
  const legacyVerifiedTokNoTv = signToken(users[1], false);

  const checkWsStatus = (token: string): Promise<number> =>
    new Promise((resolve) => {
      const ws = new WebSocket(`${wsBase}?access_token=${encodeURIComponent(token)}`);
      ws.once("open", () => {
        ws.close();
        resolve(101);
      });
      ws.once("unexpected-response", (_req, res) => {
        resolve(res.statusCode || 0);
      });
      ws.once("error", () => resolve(0));
    });

  const assertVerRequired = async (url: string, init: RequestInit, label: string) => {
    const r = await fetch(url, init);
    assert.equal(r.status, 403, `${label}: expected 403, got ${r.status}`);
    const body = await r.json();
    assert.equal(body.code, "VERIFICATION_REQUIRED", `${label}: missing VERIFICATION_REQUIRED code`);
  };

  try {
    // 1. Legacy token without tv works at tokenVersion === 0
    const legOk = await fetch(`${base}/api/auth/me`, {
      headers: { Authorization: `Bearer ${legacyVerifiedTokNoTv}` },
    });
    assert.equal(legOk.status, 200);
    console.log("PASS | Legacy token without tv claim works when DB tokenVersion === 0");

    // 2. Unverified account gating on every listed route
    const unvHdr = { Authorization: `Bearer ${unverifiedTok}`, "Content-Type": "application/json" };
    await assertVerRequired(`${base}/api/discover`, { headers: unvHdr }, "discover");
    await assertVerRequired(`${base}/api/auth/profile/VerifiedOwl`, { headers: unvHdr }, "profile/:username");
    await assertVerRequired(`${base}/api/confession/targeted`, { headers: unvHdr }, "confession/targeted");
    await assertVerRequired(`${base}/api/confession/users/search?q=owl`, { headers: unvHdr }, "users/search");
    await assertVerRequired(`${base}/api/confession`, { method: "POST", headers: unvHdr, body: JSON.stringify({ content: "hi", type: "tagged", targetPerson: "VerifiedOwl" }) }, "POST tagged confession");
    await assertVerRequired(`${base}/api/confession/conf-public/comments`, { method: "POST", headers: unvHdr, body: JSON.stringify({ content: "hi" }) }, "POST comment");
    await assertVerRequired(`${base}/api/confession/conf-tagged/comments`, { headers: unvHdr }, "GET tagged comments");
    await assertVerRequired(`${base}/api/confession/conf-tagged/like`, { method: "POST", headers: unvHdr }, "POST tagged like");
    await assertVerRequired(`${base}/api/interaction/my`, { headers: unvHdr }, "interaction/my");
    await assertVerRequired(`${base}/api/interaction/respond`, { method: "POST", headers: unvHdr, body: JSON.stringify({ confessionId: "conf-public", response: 3 }) }, "interaction/respond");
    await assertVerRequired(`${base}/api/interaction/confessor-action`, { method: "POST", headers: unvHdr, body: JSON.stringify({ interactionRequestId: "ir-1", action: 2 }) }, "interaction/confessor-action");
    await assertVerRequired(`${base}/api/chatroom`, { headers: unvHdr }, "chatroom list");
    await assertVerRequired(`${base}/api/chatroom/room-1`, { headers: unvHdr }, "chatroom detail");
    await assertVerRequired(`${base}/api/chatroom/room-1/messages`, { headers: unvHdr }, "chatroom messages");
    await assertVerRequired(`${base}/api/chatroom/room-1/messages`, { method: "POST", headers: unvHdr, body: JSON.stringify({ content: "hi" }) }, "chatroom send");
    await assertVerRequired(`${base}/hubs/chat/negotiate`, { method: "POST", headers: unvHdr }, "WS negotiate");
    assert.equal(await checkWsStatus(unverifiedTok), 403, "Unverified WS upgrade must return 403");
    console.log("PASS | requireVerified returns 403 VERIFICATION_REQUIRED on every gated route + WS upgrade");

    // 3. Unverified user CAN read public feed (no targetPerson), read public comments, and LIKE public story
    const unvFeed = await fetch(`${base}/api/confession/feed`, { headers: unvHdr });
    assert.equal(unvFeed.status, 200);
    const feedItems = await unvFeed.json();
    assert.ok(Array.isArray(feedItems) && feedItems.every((x: any) => x.type === "public" && x.targetPerson === null));
    const ISO_Z_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
    assert.ok(
      feedItems.every((x: any) => ISO_Z_REGEX.test(x.createdAt) && x.time === undefined),
      "Feed responses must return UTC ISO-Z createdAt and no server-formatted time string"
    );

    const unvPubCmt = await fetch(`${base}/api/confession/conf-public/comments`, { headers: unvHdr });
    assert.equal(unvPubCmt.status, 200);

    const unvPubLike = await fetch(`${base}/api/confession/conf-public/like`, { method: "POST", headers: unvHdr });
    assert.equal(unvPubLike.status, 200);
    console.log("PASS | Unverified user reads public feed/comments and likes public story only");

    // 4. Admin bypasses requireVerified even with isVerifiedBadge === false
    const admDiscover = await fetch(`${base}/api/discover`, { headers: { Authorization: `Bearer ${adminTok}` } });
    assert.equal(admDiscover.status, 200);
    assert.equal(await checkWsStatus(adminTok), 101);
    console.log("PASS | Admin bypasses requireVerified on HTTP and WS");

    // 5. Magic-byte & sharp corrupt-image decode rejection (415, never 500)
    const fakeJpg = `data:image/jpeg;base64,${Buffer.from("not-a-real-jpeg-at-all").toString("base64")}`;
    const magicFail = await fetch(`${base}/api/auth/upload-id`, {
      method: "POST",
      headers: { Authorization: `Bearer ${verifiedTok}`, "Content-Type": "application/json" },
      body: JSON.stringify({ capturedIdImage: fakeJpg }),
    });
    assert.equal(magicFail.status, 415);

    const corruptPng = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from("corrupt-png-body-bytes"),
    ]);
    const sharpFail = await fetch(`${base}/api/auth/upload-id`, {
      method: "POST",
      headers: { Authorization: `Bearer ${verifiedTok}`, "Content-Type": "application/json" },
      body: JSON.stringify({ capturedIdImage: `data:image/png;base64,${corruptPng.toString("base64")}` }),
    });
    assert.equal(sharpFail.status, 415);

    // Valid PNG -> re-encoded to JPEG and stored under random id-photos/<uuid>.jpg key
    const validPng = await sharp({
      create: { width: 4, height: 4, channels: 3, background: { r: 255, g: 0, b: 0 } },
    }).png().toBuffer();
    const validUp = await fetch(`${base}/api/auth/upload-id`, {
      method: "POST",
      headers: { Authorization: `Bearer ${verifiedTok}`, "Content-Type": "application/json" },
      body: JSON.stringify({ capturedIdImage: `data:image/png;base64,${validPng.toString("base64")}` }),
    });
    assert.equal(validUp.status, 200);
    const upBody = await validUp.json();
    assert.equal(upBody.hasIdPhoto, true);
    assert.ok(users[1].studentIdPhotoKey?.startsWith("id-photos/"));
    assert.equal(users[1].studentIdPhotoUrl, null);
    console.log("PASS | Magic-byte & sharp decode reject with 415; valid upload stored as random JPEG key");

    // 6. Presigned URL authorization + Cache-Control: no-store + 300s + image/jpeg
    const preUnauth = await fetch(`${base}/api/admin/verifications/ver-1/photo-url`);
    assert.equal(preUnauth.status, 401);
    const preUser = await fetch(`${base}/api/admin/verifications/ver-1/photo-url`, {
      headers: { Authorization: `Bearer ${verifiedTok}` },
    });
    assert.equal(preUser.status, 403);
    const preAdmin = await fetch(`${base}/api/admin/verifications/ver-1/photo-url`, {
      headers: { Authorization: `Bearer ${adminTok}` },
    });
    assert.equal(preAdmin.status, 200);
    assert.equal(preAdmin.headers.get("cache-control"), "no-store");
    const preData = await preAdmin.json();
    assert.equal(preData.expiresInSeconds, 300);
    assert.equal(preData.contentType, "image/jpeg");
    assert.ok(typeof preData.url === "string" && preData.url.startsWith("https://"));

    const preUserAdmin = await fetch(`${base}/api/admin/users/u-verified/photo-url`, {
      headers: { Authorization: `Bearer ${adminTok}` },
    });
    assert.equal(preUserAdmin.status, 200);
    assert.equal(preUserAdmin.headers.get("cache-control"), "no-store");
    console.log("PASS | Presigned photo-url enforces admin auth, Cache-Control: no-store, 300s, image/jpeg");

    // 7. tokenVersion revocation: logout-all, HTTP 401, optionalJwt ignores revoked token, WS 401
    const optBefore = await (await fetch(`${base}/api/test-optional`, { headers: { Authorization: `Bearer ${verifiedTok}` } })).json();
    assert.equal(optBefore.authenticated, true);

    const logoutAllRes = await fetch(`${base}/api/auth/logout-all`, {
      method: "POST",
      headers: { Authorization: `Bearer ${verifiedTok}` },
    });
    assert.equal(logoutAllRes.status, 200);
    assert.equal(users[1].tokenVersion, 1);

    const afterRevokeHttp = await fetch(`${base}/api/auth/me`, {
      headers: { Authorization: `Bearer ${verifiedTok}` },
    });
    assert.equal(afterRevokeHttp.status, 401);

    const afterRevokeLegacy = await fetch(`${base}/api/auth/me`, {
      headers: { Authorization: `Bearer ${legacyVerifiedTokNoTv}` },
    });
    assert.equal(afterRevokeLegacy.status, 401);

    const optAfter = await (await fetch(`${base}/api/test-optional`, { headers: { Authorization: `Bearer ${verifiedTok}` } })).json();
    assert.equal(optAfter.authenticated, false);
    assert.equal(optAfter.userId, null);

    assert.equal(await checkWsStatus(verifiedTok), 401, "Revoked token on WS upgrade must return 401");
    console.log("PASS | tokenVersion revocation blocks HTTP (401), legacy token (401), WS (401), ignored by optionalJwt");

    // 8. Admin account deletion: refuse self-delete and last Super Admin
    const delSelf = await fetch(`${base}/api/admin/users/u-admin`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminTok}` },
    });
    assert.equal(delSelf.status, 400);
    assert.ok(users.some((u) => u.id === "u-admin"), "Admin must not delete self");

    // A different Admin trying to delete the only Super Admin must also be rejected (400)
    const secondAdmin: FakeUser = {
      ...users[2],
      id: "u-admin-2",
      email: "admin2@example.com",
      anonymousUsername: "AdminMod2",
      role: "Admin",
      tokenVersion: 0,
    };
    users.push(secondAdmin);
    const secondAdminTok = signToken(secondAdmin);
    const delLastSuper = await fetch(`${base}/api/admin/users/u-admin`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${secondAdminTok}` },
    });
    assert.equal(delLastSuper.status, 400);
    assert.ok(users.some((u) => u.id === "u-admin"), "Last Super Admin must not be deleted");
    console.log("PASS | DELETE /api/admin/users/:id refuses self-delete and last Super Admin (400)");

    // 9. Admin account deletion: B2 FIRST; 502 keeps DB row on B2 failure; succeeds in order when B2 works
    opLog.length = 0;
    failDelete = true;
    const delFail = await fetch(`${base}/api/admin/users/u-verified`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminTok}` },
    });
    assert.equal(delFail.status, 502);
    assert.ok(users.some((u) => u.id === "u-verified"), "User row must remain in DB when B2 delete fails");

    opLog.length = 0;
    failDelete = false;
    const delOk = await fetch(`${base}/api/admin/users/u-verified`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminTok}` },
    });
    assert.equal(delOk.status, 200);
    assert.ok(!users.some((u) => u.id === "u-verified"));
    const dbDelIdx = opLog.findIndex((e) => e.startsWith("db_delete:"));
    const lastS3Idx = opLog.map((e) => e.startsWith("s3_delete:")).lastIndexOf(true);
    assert.ok(lastS3Idx >= 0 && dbDelIdx > lastS3Idx, "All B2 deletions must happen strictly before DB deletion");
    console.log("PASS | DELETE /api/admin/users/:id deletes B2 objects first, returns 502 & keeps rows on failure");
  } finally {
    Object.assign(prisma.user, origUser);
    Object.assign(prisma.confession, origConf);
    Object.assign(prisma.studentVerification, origVer);
    Object.assign(prisma.confessionLike, origLike);
    Object.assign(prisma.confessionComment, origComment);
    Object.assign(prisma.chatRoom, origRoom);
    Object.assign(prisma.interactionRequest, origInt);
    Object.assign(prisma.notification, origNotif);
    wss.close();
    server.close();
    await prisma.$disconnect().catch(() => {});
  }

  console.log("All Phase 6 hardening tests passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error("FAIL:", err?.message || err);
  process.exit(1);
});
