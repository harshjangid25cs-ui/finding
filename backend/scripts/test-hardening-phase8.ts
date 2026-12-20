import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import express from "express";
import jwt from "jsonwebtoken";

async function main() {
  process.env.DATABASE_URL = "postgresql://placeholder:placeholder@127.0.0.1:5432/testdb";
  process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
  process.env.ADMIN_SEED_EMAIL = "p8-admin@example.com";
  process.env.ADMIN_SEED_PASSWORD = crypto.randomBytes(18).toString("base64url");
  process.env.NODE_ENV = "test";
  process.env.EMAIL_SINK = "";
  process.env.FRONTEND_ORIGINS = "https://app.example.com";
  process.env.TURNSTILE_SECRET_KEY = "";

  const { prisma } = await import("../src/prisma");
  const { JWT_SECRET } = await import("../src/middleware/auth");
  const {
    confessionRouter,
    shouldEmitLikeNotification,
    resetLikeNotificationThrottleForTest,
  } = await import("../src/routes/confession.routes");
  const { chatRoomRouter } = await import("../src/routes/chatroom.routes");
  const { notificationRouter } = await import("../src/routes/notification.routes");
  const { interactionRouter } = await import("../src/routes/interaction.routes");
  const { adminRouter } = await import("../src/routes/admin.routes");

  const users: any[] = [
    { id: "u-a", email: "a@example.com", anonymousUsername: "AliceAnon", realName: "Alice", role: "User", isActive: true, isVerifiedBadge: true, tokenVersion: 0 },
    { id: "u-b", email: "b@example.com", anonymousUsername: "BobAnon", realName: "Bob", role: "User", isActive: true, isVerifiedBadge: true, tokenVersion: 0 },
    { id: "u-c", email: "c@example.com", anonymousUsername: "CaraAnon", realName: "Cara", role: "User", isActive: true, isVerifiedBadge: true, tokenVersion: 0 },
    { id: "u-d", email: "d@example.com", anonymousUsername: "DanAnon", realName: "Dan", role: "User", isActive: true, isVerifiedBadge: true, tokenVersion: 0 },
    { id: "adm-1", email: "adm@example.com", anonymousUsername: "Admin1", realName: "Admin", role: "Super Admin", isActive: true, isVerifiedBadge: true, tokenVersion: 0 },
  ];

  // Build 65 confessions (2 pinned + 63 unpinned with a deliberate timestamp tie)
  const baseTs = Date.UTC(2026, 5, 1, 12, 0, 0);
  const confessions: any[] = [];
  for (let i = 0; i < 65; i++) {
    const isPinned = i >= 63;
    // Deliberate timestamp tie on items 10 and 11
    const offset = i === 11 ? 10 : i;
    confessions.push({
      id: `c-${String(i).padStart(3, "0")}`,
      authorId: "u-a",
      content: `Post ${i}`,
      type: "public",
      status: "visible",
      isApproved: true,
      isPinned,
      reportCount: 0,
      targetPerson: null,
      createdAt: new Date(baseTs + offset * 1000),
      author: { id: "u-a", anonymousUsername: "AliceAnon" },
    });
  }

  // Build 150 chat messages (m-001 .. m-150) in chronological order
  const chatMessages: any[] = Array.from({ length: 150 }, (_, i) => ({
    id: `m-${String(i + 1).padStart(3, "0")}`,
    chatRoomId: "room-1",
    senderId: i % 2 === 0 ? "u-a" : "u-b",
    content: `Msg ${i + 1}`,
    sentAt: new Date(baseTs + i * 1000),
    isRead: false,
    sender: { id: i % 2 === 0 ? "u-a" : "u-b", anonymousUsername: i % 2 === 0 ? "AliceAnon" : "BobAnon" },
  }));

  const notifications: any[] = Array.from({ length: 70 }, (_, i) => ({
    id: `n-seed-${i}`,
    userId: "u-b",
    type: "System",
    title: "T",
    body: "B",
    isRead: false,
    data: null,
    createdAt: new Date(baseTs + i * 1000),
  }));
  const likes: any[] = [];
  let recordedFeedTake: number | undefined;
  let recordedAdminChatMsgTake: number | undefined;
  let recordedNotifTake: number | undefined;
  let recordedRoomTake: number | undefined;
  let recordedInteractionTake: number | undefined;
  let likeFindUserCalls = 0;

  // Stub Prisma
  (prisma.user as any).findUnique = async (args: any) => {
    const u = users.find((x) => x.id === args?.where?.id) || null;
    if (!u) return null;
    if (args?.select) {
      const keys = Object.keys(args.select);
      if (keys.length === 2 && args.select.anonymousUsername && args.select.id) {
        likeFindUserCalls += 1;
      }
      const out: any = {};
      for (const k of keys) out[k] = u[k];
      return out;
    }
    return { ...u };
  };

  (prisma.interactionRequest as any).findMany = async (args: any) => {
    if (args?.take !== undefined) recordedInteractionTake = args.take;
    return [];
  };

  (prisma.confession as any).findMany = async (args: any) => {
    recordedFeedTake = args?.take;
    let list = [...confessions].sort((a, b) => {
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      const dt = b.createdAt.getTime() - a.createdAt.getTime();
      if (dt !== 0) return dt;
      return b.id.localeCompare(a.id);
    });
    // Minimal cursor filter matcher matching confession.routes.ts
    const andConds = args?.where?.AND || [];
    for (const cond of andConds) {
      if (cond.OR && cond.OR[0]?.isPinned === true) {
        const pinnedBranch = cond.OR[0].OR;
        const cDate = pinnedBranch[0].createdAt.lt.getTime();
        const cId = pinnedBranch[1].id.lt;
        list = list.filter(
          (x) => !x.isPinned || x.createdAt.getTime() < cDate || (x.createdAt.getTime() === cDate && x.id < cId)
        );
      } else if (cond.isPinned === false && cond.OR) {
        const cDate = cond.OR[0].createdAt.lt.getTime();
        const cId = cond.OR[1].id.lt;
        list = list.filter(
          (x) => !x.isPinned && (x.createdAt.getTime() < cDate || (x.createdAt.getTime() === cDate && x.id < cId))
        );
      }
    }
    const take = args?.take ?? list.length;
    return list.slice(0, take).map((c) => ({
      ...c,
      _count: { likes: likes.filter((l) => l.confessionId === c.id).length, comments: 0 },
      likes: likes.filter((l) => l.confessionId === c.id && (!args?.include?.likes?.where?.userId || l.userId === args.include.likes.where.userId)),
    }));
  };

  (prisma.confession as any).findUnique = async (args: any) =>
    confessions.find((c) => c.id === args?.where?.id) || null;

  (prisma.confessionLike as any).findUnique = async (args: any) => {
    const key = args?.where?.confessionId_userId;
    return likes.find((l) => l.confessionId === key.confessionId && l.userId === key.userId) || null;
  };
  (prisma.confessionLike as any).create = async (args: any) => {
    const row = { id: `l-${likes.length + 1}`, ...args.data };
    likes.push(row);
    return row;
  };
  (prisma.confessionLike as any).delete = async (args: any) => {
    const idx = likes.findIndex((l) => l.id === args?.where?.id);
    if (idx >= 0) likes.splice(idx, 1);
    return {};
  };
  (prisma.confessionLike as any).count = async (args: any) =>
    likes.filter((l) => l.confessionId === args?.where?.confessionId).length;

  (prisma.notification as any).findMany = async (args: any) => {
    recordedNotifTake = args?.take;
    return notifications
      .filter((n) => n.userId === args?.where?.userId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, args?.take ?? notifications.length);
  };
  (prisma.notification as any).findFirst = async (args: any) => {
    const w = args?.where || {};
    const hit = notifications
      .filter(
        (n) =>
          n.userId === w.userId &&
          n.type === w.type &&
          n.isRead === w.isRead &&
          (!w.data?.contains || String(n.data || "").includes(w.data.contains))
      )
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
    return hit || null;
  };
  (prisma.notification as any).create = async (args: any) => {
    const row = {
      id: `n-${notifications.length + 1}`,
      isRead: false,
      createdAt: new Date(),
      ...args.data,
    };
    notifications.push(row);
    return row;
  };
  (prisma.notification as any).update = async (args: any) => {
    const row = notifications.find((n) => n.id === args?.where?.id);
    if (!row) return null;
    Object.assign(row, args.data);
    return row;
  };

  (prisma.chatRoom as any).findUnique = async (args: any) => {
    if (args?.where?.id !== "room-1") return null;
    return {
      id: "room-1",
      user1Id: "u-a",
      user2Id: "u-b",
      isActive: true,
      createdAt: new Date(baseTs),
      user1: { id: "u-a", anonymousUsername: "AliceAnon" },
      user2: { id: "u-b", anonymousUsername: "BobAnon" },
    };
  };
  (prisma.chatRoom as any).findMany = async (args: any) => {
    recordedRoomTake = args?.take;
    if (args?.include?.messages?.take !== undefined) {
      recordedAdminChatMsgTake = args.include.messages.take;
    }
    const last = chatMessages[chatMessages.length - 1];
    return [
      {
        id: "room-1",
        user1Id: "u-a",
        user2Id: "u-b",
        isActive: true,
        createdAt: new Date(baseTs),
        user1: users[0],
        user2: users[1],
        _count: { messages: chatMessages.length },
        messages: [last],
      },
    ];
  };

  (prisma.chatMessage as any).findMany = async (args: any) => {
    let list = chatMessages.filter((m) => m.chatRoomId === args?.where?.chatRoomId);
    if (args?.where?.OR && Array.isArray(args.where.OR)) {
      list = list.filter((m) => {
        const ltBranch = args.where.OR[0];
        const eqBranch = args.where.OR[1];
        if (ltBranch?.sentAt?.lt && m.sentAt.getTime() < ltBranch.sentAt.lt.getTime()) return true;
        if (
          eqBranch?.sentAt instanceof Date &&
          m.sentAt.getTime() === eqBranch.sentAt.getTime() &&
          eqBranch?.id?.lt &&
          m.id < eqBranch.id.lt
        ) {
          return true;
        }
        return false;
      });
    } else if (args?.where?.sentAt?.lt) {
      const ltMs = args.where.sentAt.lt.getTime();
      list = list.filter((m) => m.sentAt.getTime() < ltMs);
    }
    const orders = Array.isArray(args?.orderBy) ? args.orderBy : [args?.orderBy];
    const primary = orders[0];
    if (primary?.sentAt === "desc") {
      list = [...list].sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime() || b.id.localeCompare(a.id));
    } else {
      list = [...list].sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime() || a.id.localeCompare(b.id));
    }
    return list.slice(0, args?.take ?? list.length);
  };

  const sign = (id: string, role = "User", mysteryName = "Anon") =>
    jwt.sign({ uid: id, id, email: `${id}@example.com`, mystery_name: mysteryName, role, tv: 0 }, JWT_SECRET, {
      algorithm: "HS256",
      expiresIn: "1h",
    });
  const tokA = sign("u-a", "User", "AliceAnon");
  const tokB = sign("u-b", "User", "BobAnon");
  const tokC = sign("u-c", "User", "CaraAnon");
  const tokD = sign("u-d", "User", "DanAnon");
  const tokAdmin = sign("adm-1", "Super Admin", "Admin1");

  const app = express();
  app.use(express.json());
  app.use("/api/confession", confessionRouter);
  app.use("/api/chatroom", chatRoomRouter);
  app.use("/api/notifications", notificationRouter);
  app.use("/api/interaction", interactionRouter);
  app.use("/api/admin", adminRouter);

  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Feed pagination: default 30, clamp max 50, array shape, pinned first, cursor stability, invalid cursor 400
    const badCursor = await fetch(`${base}/api/confession/feed?cursor=not-a-valid-cursor`, {
      headers: { Authorization: `Bearer ${tokA}` },
    });
    assert.equal(badCursor.status, 400);

    const pDef = await fetch(`${base}/api/confession/feed`, {
      headers: { Authorization: `Bearer ${tokA}` },
    });
    const dItems = await pDef.json();
    assert.ok(Array.isArray(dItems), "Feed body must remain an array");
    assert.equal(dItems.length, 30, "Feed default limit must be 30");
    assert.equal(dItems[0].isPinned, true);
    assert.equal(pDef.headers.get("x-has-more"), "true");
    const c1 = pDef.headers.get("x-next-cursor");
    assert.ok(c1);

    const pMax = await fetch(`${base}/api/confession/feed?limit=999`, {
      headers: { Authorization: `Bearer ${tokA}` },
    });
    const mItems = await pMax.json();
    assert.equal(mItems.length, 50, "Feed max limit must clamp to 50");
    assert.equal(recordedFeedTake, 51);

    // Fetch all pages with limit=25 to verify zero duplicates and exact total 65
    const seen = new Set<string>();
    let cur: string | null = null;
    for (let page = 0; page < 4; page++) {
      const url = `${base}/api/confession/feed?limit=25${cur ? `&cursor=${encodeURIComponent(cur)}` : ""}`;
      const r = await fetch(url, { headers: { Authorization: `Bearer ${tokA}` } });
      assert.equal(r.status, 200);
      const batch = await r.json();
      for (const it of batch) {
        assert.equal(seen.has(it.id), false, `Duplicate feed item ${it.id}`);
        seen.add(it.id);
      }
      if (r.headers.get("x-has-more") === "true") {
        cur = r.headers.get("x-next-cursor");
      } else {
        break;
      }
    }
    assert.equal(seen.size, 65, "All 65 items must be returned exactly once across cursor pages");
    console.log("PASS | Feed pagination: array shape, default 30, max 50, pinned+tie cursor stability, invalid->400");

    // 2. Chat messages regression: 150 messages -> newest 50 chronological, then previous 50 chronological
    const badBefore = await fetch(`${base}/api/chatroom/room-1/messages?before=bad-date`, {
      headers: { Authorization: `Bearer ${tokA}` },
    });
    assert.equal(badBefore.status, 400);

    const mRes1 = await fetch(`${base}/api/chatroom/room-1/messages`, {
      headers: { Authorization: `Bearer ${tokA}` },
    });
    const m1 = await mRes1.json();
    assert.equal(m1.length, 50);
    assert.equal(m1[0].id, "m-101");
    assert.equal(m1[49].id, "m-150");
    assert.equal(mRes1.headers.get("x-has-more"), "true");
    const before1 = mRes1.headers.get("x-next-cursor");
    assert.ok(before1);

    const mRes2 = await fetch(`${base}/api/chatroom/room-1/messages?before=${encodeURIComponent(before1!)}`, {
      headers: { Authorization: `Bearer ${tokA}` },
    });
    const m2 = await mRes2.json();
    assert.equal(m2.length, 50);
    assert.equal(m2[0].id, "m-051");
    assert.equal(m2[49].id, "m-100");
    console.log("PASS | Chat messages (150 total): returns newest 50 (m-101..m-150) chronological + before cursor");

    // 3. Notifications / chat list / interaction/my caps
    const nRes = await fetch(`${base}/api/notifications?limit=999`, { headers: { Authorization: `Bearer ${tokB}` } });
    assert.equal((await nRes.json()).length, 50);
    assert.equal(recordedNotifTake, 50);

    await fetch(`${base}/api/chatroom?limit=999`, { headers: { Authorization: `Bearer ${tokA}` } });
    assert.equal(recordedRoomTake, 100);

    await fetch(`${base}/api/interaction/my?limit=999`, { headers: { Authorization: `Bearer ${tokA}` } });
    assert.equal(recordedInteractionTake, 100);
    console.log("PASS | Notifications (max 50), chat list (max 100), and interaction/my (max 100) capped");

    // 4. GET /api/admin/chats capped: latest message + messageCount only
    const admChatRes = await fetch(`${base}/api/admin/chats`, { headers: { Authorization: `Bearer ${tokAdmin}` } });
    const admChatJson = await admChatRes.json();
    assert.equal(recordedAdminChatMsgTake, 1);
    assert.equal(admChatJson.threads[0].messages.length, 1);
    assert.equal(admChatJson.threads[0].messageCount, 150);
    console.log("PASS | GET /api/admin/chats returns latest message only + messageCount=150");

    // 5. Like notifications: self-like ignored, unread coalesced, read creates new, no redundant user lookup, 1/min WS throttle
    resetLikeNotificationThrottleForTest();
    const authorLikeNotifs = () =>
      notifications.filter((n) => n.userId === "u-a" && n.type === "StoryLiked");

    await fetch(`${base}/api/confession/c-001/like`, { method: "POST", headers: { Authorization: `Bearer ${tokA}` } });
    assert.equal(authorLikeNotifs().length, 0, "Self-like must not create notification");

    await fetch(`${base}/api/confession/c-001/like`, { method: "POST", headers: { Authorization: `Bearer ${tokB}` } });
    assert.equal(authorLikeNotifs().length, 1);
    assert.equal(JSON.parse(authorLikeNotifs()[0].data).count, 1);

    await fetch(`${base}/api/confession/c-001/like`, { method: "POST", headers: { Authorization: `Bearer ${tokC}` } });
    assert.equal(authorLikeNotifs().length, 1, "Unread like notification must be updated in place");
    assert.equal(JSON.parse(authorLikeNotifs()[0].data).count, 2);
    assert.ok(authorLikeNotifs()[0].body.includes("CaraAnon") && authorLikeNotifs()[0].body.includes("1 other"));
    assert.equal(likeFindUserCalls, 0, "Redundant user.findUnique must not run during like");

    // Mark as read -> next like creates a new row
    authorLikeNotifs()[0].isRead = true;
    await fetch(`${base}/api/confession/c-001/like`, { method: "POST", headers: { Authorization: `Bearer ${tokD}` } });
    assert.equal(authorLikeNotifs().length, 2, "Read like notification must allow a new row");

    // WS throttle check (1/min per author+confession)
    resetLikeNotificationThrottleForTest();
    assert.equal(shouldEmitLikeNotification("u-a", "c-001", 1000), true);
    assert.equal(shouldEmitLikeNotification("u-a", "c-001", 30_000), false);
    assert.equal(shouldEmitLikeNotification("u-a", "c-001", 61_000), true);
    assert.equal(shouldEmitLikeNotification("u-a", "c-002", 1000), true);
    console.log("PASS | Like notifications: self-like ignored, unread coalesced, read creates new, no dup lookup, 1/min WS throttle");

    // 6. Verify participant-matched room lookup in both load scripts
    const httpLoadSrc = fs.readFileSync(path.resolve(__dirname, "load/http-load.ts"), "utf8");
    const k6LoadSrc = fs.readFileSync(path.resolve(__dirname, "load/k6-mixed.js"), "utf8");
    assert.ok(httpLoadSrc.includes("r.user1Index === userIdx || r.user2Index === userIdx"));
    assert.ok(k6LoadSrc.includes("r.user1Index === userIdx || r.user2Index === userIdx"));
    console.log("PASS | http-load.ts and k6-mixed.js match each VU to a participant chat room");
  } finally {
    server.close();
    await prisma.$disconnect().catch(() => {});
  }
  console.log("All Phase 8 pagination & like-coalescing tests passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error("FAIL:", err?.message || err);
  process.exit(1);
});
