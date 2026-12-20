import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";
import express from "express";
import jwt from "jsonwebtoken";

async function main() {
  // Ephemeral test-only env before dynamically importing backend modules
  process.env.DATABASE_URL = "postgresql://placeholder:placeholder@127.0.0.1:5432/testdb";
  process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
  process.env.ADMIN_SEED_EMAIL = "leak-check-admin@example.com";
  process.env.ADMIN_SEED_PASSWORD = crypto.randomBytes(18).toString("base64url");
  process.env.EMAIL_SINK = "";

  const { prisma } = await import("../src/prisma");
  const { JWT_SECRET } = await import("../src/middleware/auth");
  const { authRouter } = await import("../src/routes/auth.routes");
  const { confessionRouter } = await import("../src/routes/confession.routes");
  const { interactionRouter } = await import("../src/routes/interaction.routes");
  const { discoverRouter } = await import("../src/routes/discover.routes");
  const { adminRouter } = await import("../src/routes/admin.routes");
  const { idPhotoStorage } = await import("../src/services/idPhotoStorage");
  const sharp = (await import("sharp")).default;

  idPhotoStorage.setAdapter({
    isConfigured: () => true,
    putObject: async () => {},
    deleteObject: async () => {},
    getPresignedGetUrl: async () => "https://stub.invalid/signed",
  });
  const tinyPngBuf = await sharp({
    create: { width: 2, height: 2, channels: 3, background: { r: 10, g: 20, b: 30 } },
  }).png().toBuffer();
  const tinyPngDataUrl = `data:image/png;base64,${tinyPngBuf.toString("base64")}`;

  // Synthetic test-only fixtures (no real PII or secrets)
  const fakeAdmin = {
    id: "admin-1",
    anonymousUsername: "SuperAdmin",
    email: "admin@example.com",
    passwordHash: "FAKE_ADMIN_HASH_MARKER",
    realName: "FAKE_ADMIN_REAL_NAME",
    mobileNumber: "FAKE_ADMIN_PHONE",
    studentIdPhotoUrl: "FAKE_ADMIN_ID_PHOTO",
    collegeName: "Test College",
    branch: "CS",
    yearSemester: "8",
    avatarUrl: null,
    bio: "Admin",
    role: "Super Admin",
    isActive: true,
    isVerifiedBadge: true,
    isSetupComplete: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    lastActiveAt: new Date(),
    dateOfBirth: new Date("2000-01-01"),
  };

  const fakeUserA = {
    id: "user-a",
    anonymousUsername: "AnonFox",
    email: "alice@example.com",
    passwordHash: "FAKE_ALICE_HASH_MARKER",
    realName: "FAKE_ALICE_REAL_NAME",
    mobileNumber: "FAKE_ALICE_PHONE",
    studentIdPhotoUrl: "FAKE_ALICE_ID_PHOTO",
    collegeName: "Test College",
    branch: "CS",
    yearSemester: "4",
    avatarUrl: null,
    bio: "Music, Coding",
    role: "User",
    isActive: true,
    isVerifiedBadge: true,
    isSetupComplete: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    lastActiveAt: new Date(),
    dateOfBirth: new Date("2003-01-01"),
  };

  const fakeUserB = {
    id: "user-b",
    anonymousUsername: "AnonOwl",
    email: "bob@example.com",
    passwordHash: "FAKE_BOB_HASH_MARKER",
    realName: "FAKE_BOB_REAL_NAME",
    mobileNumber: "FAKE_BOB_PHONE",
    studentIdPhotoUrl: "FAKE_BOB_ID_PHOTO",
    collegeName: "Test College",
    branch: "IT",
    yearSemester: "6",
    avatarUrl: null,
    bio: "Coffee, Books",
    role: "User",
    isActive: true,
    isVerifiedBadge: true,
    isSetupComplete: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    lastActiveAt: new Date(),
    dateOfBirth: new Date("2002-01-01"),
  };

  const users = [fakeAdmin, fakeUserA, fakeUserB];
  let uploadedForUserId: string | null = null;
  let commentCreatedAuthorId: string | null = null;

  function applySelect<T extends Record<string, any>>(obj: T, select?: Record<string, any>): any {
    if (!select) return { ...obj };
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(select)) {
      if (v === true && k in obj) out[k] = obj[k];
      else if (k === "_count") out._count = { confessions: 1, confessionLikes: 2 };
    }
    return out;
  }

  const orig = {
    userFindMany: prisma.user.findMany,
    userFindFirst: prisma.user.findFirst,
    userFindUnique: prisma.user.findUnique,
    userUpdate: prisma.user.update,
    userCount: prisma.user.count,
    confessionFindMany: prisma.confession.findMany,
    confessionCount: prisma.confession.count,
    reportCount: prisma.report.count,
    interactionFindMany: prisma.interactionRequest.findMany,
    verFindFirst: prisma.studentVerification.findFirst,
    verUpdate: prisma.studentVerification.update,
    verCreate: prisma.studentVerification.create,
    verCount: prisma.studentVerification.count,
    commentCreate: prisma.confessionComment.create,
    chatMsgCreate: prisma.chatMessage.create,
    chatRoomFindUnique: prisma.chatRoom.findUnique,
    chatRoomUpdate: prisma.chatRoom.update,
    auditLogFindMany: prisma.auditLog.findMany,
  };

  (prisma.auditLog as any).findMany = async () => [];

  (prisma.user as any).findMany = async (args: any) =>
    users.filter((u) => u.isActive && u.role !== "Super Admin").map((u) => applySelect(u, args?.select));
  (prisma.user as any).findFirst = async (args: any) => {
    const orList = args?.where?.OR;
    if (Array.isArray(orList)) {
      for (const cond of orList) {
        if (cond.anonymousUsername?.equals) {
          const m = users.find(
            (u) => u.anonymousUsername.toLowerCase() === String(cond.anonymousUsername.equals).toLowerCase()
          );
          if (m) return applySelect(m, args?.select);
        }
        if (cond.id) {
          const m = users.find((u) => u.id === cond.id);
          if (m) return applySelect(m, args?.select);
        }
      }
      return null;
    }
    return applySelect(fakeAdmin, args?.select);
  };
  (prisma.user as any).findUnique = async (args: any) => {
    const m = users.find((u) => u.id === args?.where?.id);
    return m ? applySelect(m, args?.select) : null;
  };
  (prisma.user as any).update = async (args: any) => {
    uploadedForUserId = args?.where?.id || null;
    const m = users.find((u) => u.id === args?.where?.id) || fakeUserA;
    return applySelect({ ...m, ...args?.data }, args?.select);
  };
  (prisma.user as any).count = async () => users.length;

  (prisma.confession as any).findMany = async (args: any) => {
    const author = args?.include?.author?.select
      ? applySelect(fakeUserA, args.include.author.select)
      : args?.include?.author === true
        ? { ...fakeUserA }
        : undefined;
    return [
      {
        id: "conf-1",
        authorId: fakeUserA.id,
        content: "Synthetic tagged confession",
        targetPerson: "TypedTargetName",
        type: "tagged",
        status: "visible",
        isApproved: true,
        isPinned: false,
        reportCount: 0,
        collegeName: "Test College",
        branch: "CS",
        yearSemester: "4",
        createdAt: new Date(),
        updatedAt: new Date(),
        likes: [],
        comments: [],
        ...(author ? { author } : {}),
      },
    ];
  };
  (prisma.confession as any).findUnique = async (args: any) => ({
    id: args?.where?.id || "conf-1",
    authorId: fakeUserA.id,
    content: "Synthetic public confession",
    targetPerson: null,
    type: "public",
    status: "visible",
    isApproved: true,
    isPinned: false,
    reportCount: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  (prisma.confession as any).count = async () => 1;
  (prisma.report as any).count = async () => 0;

  (prisma.interactionRequest as any).findMany = async (args: any) => [
    {
      id: "int-1",
      confessionId: "conf-1",
      confessorId: fakeUserA.id,
      targetUserId: fakeUserB.id,
      targetResponse: "TaggedAlert",
      confessorAction: "Pending",
      createdAt: new Date(),
      targetUser: args?.include?.targetUser?.select
        ? applySelect(fakeUserB, args.include.targetUser.select)
        : { ...fakeUserB },
      confessor: args?.include?.confessor?.select
        ? applySelect(fakeUserA, args.include.confessor.select)
        : { ...fakeUserA },
      confession: { id: "conf-1", content: "", targetPerson: "TypedTargetName" },
      chatRoom: null,
    },
  ];

  (prisma.studentVerification as any).findFirst = async () => ({
    id: "ver-1",
    userId: fakeUserB.id,
    status: "Approved",
  });
  (prisma.studentVerification as any).update = async (args: any) => ({ id: args?.where?.id, ...args?.data });
  (prisma.studentVerification as any).create = async (args: any) => ({ id: "ver-new", ...args?.data });
  (prisma.studentVerification as any).count = async () => 0;

  (prisma.confessionComment as any).create = async (args: any) => {
    commentCreatedAuthorId = args?.data?.authorId || null;
    const authorObj = users.find((u) => u.id === commentCreatedAuthorId) || fakeAdmin;
    const author = args?.include?.author?.select
      ? applySelect(authorObj, args.include.author.select)
      : { ...authorObj };
    return {
      id: "cmt-1",
      confessionId: args?.data?.confessionId,
      authorId: commentCreatedAuthorId,
      content: args?.data?.content,
      createdAt: new Date(),
      author,
    };
  };

  (prisma.chatMessage as any).create = async (args: any) => ({ id: "msg-1", ...args?.data });

  const makeRoom = (isActive: boolean, args: any) => ({
    id: "room-1",
    user1Id: fakeUserA.id,
    user2Id: fakeUserB.id,
    isActive,
    createdAt: new Date(),
    user1: args?.include?.user1?.select
      ? applySelect(fakeUserA, args.include.user1.select)
      : { ...fakeUserA },
    user2: args?.include?.user2?.select
      ? applySelect(fakeUserB, args.include.user2.select)
      : { ...fakeUserB },
    messages: [
      {
        id: "msg-1",
        chatRoomId: "room-1",
        senderId: fakeUserA.id,
        content: "hello",
        sentAt: new Date(),
        ...(args?.include?.messages?.include?.sender?.select
          ? { sender: applySelect(fakeUserA, args.include.messages.include.sender.select) }
          : {}),
      },
    ],
  });

  (prisma.chatRoom as any).findUnique = async (args: any) => makeRoom(true, args);
  (prisma.chatRoom as any).update = async (args: any) => makeRoom(Boolean(args?.data?.isActive), args);

  const app = express();
  app.use(express.json());
  app.use("/api/auth", authRouter);
  app.use("/api/confession", confessionRouter);
  app.use("/api/interaction", interactionRouter);
  app.use("/api/discover", discoverRouter);
  app.use("/api/admin", adminRouter);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const base = `http://127.0.0.1:${port}`;

  const tokenB = jwt.sign(
    { uid: fakeUserB.id, id: fakeUserB.id, email: fakeUserB.email, mystery_name: fakeUserB.anonymousUsername, role: "User" },
    JWT_SECRET,
    { expiresIn: "15m" }
  );
  const tokenA = jwt.sign(
    { uid: fakeUserA.id, id: fakeUserA.id, email: fakeUserA.email, mystery_name: fakeUserA.anonymousUsername, role: "User" },
    JWT_SECRET,
    { expiresIn: "15m" }
  );
  const tokenAdmin = jwt.sign(
    { uid: fakeAdmin.id, id: fakeAdmin.id, email: fakeAdmin.email, mystery_name: fakeAdmin.anonymousUsername, role: "Super Admin" },
    JWT_SECRET,
    { expiresIn: "15m" }
  );

  const assertNoPrivate = (label: string, text: string, forbidden: string[]) => {
    for (const marker of forbidden) {
      assert.equal(text.includes(marker), false, `${label} leaked forbidden marker: ${marker}`);
    }
  };

  try {
    // 1. H-01a: /api/discover
    const discUnauth = await fetch(`${base}/api/discover`);
    assert.equal(discUnauth.status, 401);
    const discAuth = await fetch(`${base}/api/discover`, { headers: { Authorization: `Bearer ${tokenB}` } });
    assert.equal(discAuth.status, 200);
    const discText = await discAuth.text();
    assertNoPrivate("GET /api/discover", discText, [
      "FAKE_ALICE_HASH_MARKER", "FAKE_ALICE_REAL_NAME", "FAKE_ALICE_PHONE", "FAKE_ALICE_ID_PHOTO", "alice@example.com", "capturedIdImage", "realName",
    ]);
    console.log("PASS | H-01a GET /api/discover — 401 unauth; 200 auth with no PII/ID photo");

    // 2. H-01b: /api/confession/targeted (Adjustment A: anonymous handle only)
    const targUnauth = await fetch(`${base}/api/confession/targeted`);
    assert.equal(targUnauth.status, 401);
    const targAuth = await fetch(`${base}/api/confession/targeted`, { headers: { Authorization: `Bearer ${tokenB}` } });
    assert.equal(targAuth.status, 200);
    const targText = await targAuth.text();
    assertNoPrivate("GET /api/confession/targeted", targText, [
      "FAKE_ALICE_HASH_MARKER", "FAKE_ALICE_REAL_NAME", "FAKE_ALICE_PHONE", "FAKE_ALICE_ID_PHOTO", "alice@example.com",
      "authorCollege", "authorBranch", "authorYear", "authorId",
    ]);
    console.log("PASS | H-01b GET /api/confession/targeted — 401 unauth; 200 auth with anonymous handle only");

    // 3. Feed anonymity (Adjustment A)
    const feedRes = await fetch(`${base}/api/confession/feed`, { headers: { Authorization: `Bearer ${tokenB}` } });
    assert.equal(feedRes.status, 200);
    const feedText = await feedRes.text();
    assertNoPrivate("GET /api/confession/feed", feedText, [
      "FAKE_ALICE_HASH_MARKER", "FAKE_ALICE_REAL_NAME", "authorCollege", "authorBranch", "authorYear",
    ]);
    console.log("PASS | GET /api/confession/feed — anonymous handle only (no college/branch/year)");

    // 4. H-01c: /api/confession/users/search
    const srchUnauth = await fetch(`${base}/api/confession/users/search?q=FAKE`);
    assert.equal(srchUnauth.status, 401);
    const srchAuth = await fetch(`${base}/api/confession/users/search?q=Anon`, { headers: { Authorization: `Bearer ${tokenB}` } });
    assert.equal(srchAuth.status, 200);
    const srchText = await srchAuth.text();
    assertNoPrivate("GET /api/confession/users/search", srchText, [
      "FAKE_ALICE_HASH_MARKER", "FAKE_ALICE_REAL_NAME", "FAKE_ALICE_PHONE", "FAKE_ALICE_ID_PHOTO", "alice@example.com", "\"name\":",
    ]);
    console.log("PASS | H-01c GET /api/confession/users/search — 401 unauth; 200 auth with no realName");

    // 5. H-02: POST /api/auth/upload-id
    uploadedForUserId = null;
    const upUnauth = await fetch(`${base}/api/auth/upload-id`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: fakeUserA.email, capturedIdImage: "SPOOFED" }),
    });
    assert.equal(upUnauth.status, 401);
    assert.equal(uploadedForUserId, null);

    const upAuthSpoof = await fetch(`${base}/api/auth/upload-id`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenB}` },
      body: JSON.stringify({ email: fakeUserA.email, mysteryName: fakeUserA.anonymousUsername, capturedIdImage: tinyPngDataUrl }),
    });
    assert.equal(upAuthSpoof.status, 200);
    assert.equal(uploadedForUserId, fakeUserB.id, "upload-id must ignore body email/mysteryName and bind to req.user.id");
    console.log("PASS | H-02  POST /api/auth/upload-id — 401 unauth; bound strictly to req.user.id");

    // 6. H-03: POST /api/confession/:id/comments
    commentCreatedAuthorId = null;
    const cmtUnauth = await fetch(`${base}/api/confession/conf-1/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "impersonate" }),
    });
    assert.equal(cmtUnauth.status, 401);
    assert.equal(commentCreatedAuthorId, null);

    const cmtAuth = await fetch(`${base}/api/confession/conf-1/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenB}` },
      body: JSON.stringify({ content: "legit comment" }),
    });
    assert.equal(cmtAuth.status, 200);
    assert.equal(commentCreatedAuthorId, fakeUserB.id);
    console.log("PASS | H-03  POST /api/confession/:id/comments — 401 unauth; 200 auth as req.user.id");

    // 7. Adjustment C: GET /api/auth/profile/:username
    const profUnauth = await fetch(`${base}/api/auth/profile/AnonFox`);
    assert.equal(profUnauth.status, 401);
    const profAuth = await fetch(`${base}/api/auth/profile/AnonFox`, { headers: { Authorization: `Bearer ${tokenB}` } });
    assert.equal(profAuth.status, 200);
    const profText = await profAuth.text();
    assertNoPrivate("GET /api/auth/profile/:username", profText, [
      "FAKE_ALICE_HASH_MARKER", "FAKE_ALICE_REAL_NAME", "FAKE_ALICE_PHONE", "FAKE_ALICE_ID_PHOTO", "alice@example.com",
    ]);
    console.log("PASS | ADJ-C GET /api/auth/profile/:username — 401 unauth; 200 auth with publicUserSelect");

    // 8. Adjustment B: GET /api/interaction/my never leaks targetUser.realName
    const intRes = await fetch(`${base}/api/interaction/my`, { headers: { Authorization: `Bearer ${tokenA}` } });
    assert.equal(intRes.status, 200);
    const intText = await intRes.text();
    assertNoPrivate("GET /api/interaction/my", intText, [
      "FAKE_BOB_HASH_MARKER", "FAKE_BOB_REAL_NAME", "FAKE_BOB_PHONE", "FAKE_BOB_ID_PHOTO", "bob@example.com",
    ]);
    assert.ok(intText.includes("TypedTargetName"), "Confessor should see the name they typed themselves");
    console.log("PASS | ADJ-B GET /api/interaction/my — shows typed targetPerson only, no stored realName");

    // 9. Admin chat routes omit passwordHash/mobileNumber/studentIdPhotoUrl
    for (const [label, url, method, body] of [
      ["ADMIN POST /api/admin/chats/:id/messages", `${base}/api/admin/chats/room-1/messages`, "POST", { text: "notice" }],
      ["ADMIN PATCH /api/admin/chats/:id/status", `${base}/api/admin/chats/room-1/status`, "PATCH", { status: "frozen" }],
    ] as const) {
      const r = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenAdmin}` },
        body: JSON.stringify(body),
      });
      assert.equal(r.status, 200);
      const t = await r.text();
      assertNoPrivate(label, t, [
        "FAKE_ALICE_HASH_MARKER", "FAKE_BOB_HASH_MARKER", "FAKE_ALICE_PHONE", "FAKE_BOB_PHONE", "FAKE_ALICE_ID_PHOTO", "FAKE_BOB_ID_PHOTO",
      ]);
      console.log(`PASS | ${label} — 200 DTO without passwordHash/phone/ID photo`);
    }

    // 10. Admin stats & activity-log require Admin JWT
    for (const p of ["/api/admin/stats", "/api/admin/stats/overview", "/api/admin/activity-log"]) {
      const rUnauth = await fetch(`${base}${p}`);
      assert.equal(rUnauth.status, 401, `${p} must reject unauthenticated requests with 401`);
      const rUser = await fetch(`${base}${p}`, { headers: { Authorization: `Bearer ${tokenB}` } });
      assert.equal(rUser.status, 403, `${p} must reject non-admin users with 403`);
      const rAdm = await fetch(`${base}${p}`, { headers: { Authorization: `Bearer ${tokenAdmin}` } });
      assert.equal(rAdm.status, 200, `${p} must allow Admin`);
      console.log(`PASS | ADMIN GET ${p} — 401 unauth, 403 user, 200 admin`);
    }
  } finally {
    Object.assign(prisma.user, {
      findMany: orig.userFindMany,
      findFirst: orig.userFindFirst,
      findUnique: orig.userFindUnique,
      update: orig.userUpdate,
      count: orig.userCount,
    });
    Object.assign(prisma.confession, { findMany: orig.confessionFindMany, count: orig.confessionCount });
    (prisma.report as any).count = orig.reportCount;
    (prisma.interactionRequest as any).findMany = orig.interactionFindMany;
    Object.assign(prisma.studentVerification, {
      findFirst: orig.verFindFirst,
      update: orig.verUpdate,
      create: orig.verCreate,
      count: orig.verCount,
    });
    (prisma.confessionComment as any).create = orig.commentCreate;
    (prisma.chatMessage as any).create = orig.chatMsgCreate;
    Object.assign(prisma.chatRoom, { findUnique: orig.chatRoomFindUnique, update: orig.chatRoomUpdate });
    (prisma.auditLog as any).findMany = orig.auditLogFindMany;
    server.close();
    await prisma.$disconnect().catch(() => {});
  }
  console.log("All API leak & auth-rejection checks passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error("FAIL:", err?.message || err);
  process.exit(1);
});
