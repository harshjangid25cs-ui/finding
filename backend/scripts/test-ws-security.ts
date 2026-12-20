import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { WebSocket } from "ws";
import jwt from "jsonwebtoken";

const RS = String.fromCharCode(0x1e);

interface ClientHandle {
  ws: WebSocket;
  messages: any[];
  closeCode: number | null;
  waitClosed: Promise<number | null>;
}

function connectClient(url: string): Promise<ClientHandle> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages: any[] = [];
    let closeCode: number | null = null;
    const waitClosed = new Promise<number | null>((res) => {
      ws.on("close", (code) => {
        closeCode = code;
        res(code);
      });
    });
    ws.on("message", (raw) => {
      const parts = raw.toString().split(RS).filter(Boolean);
      for (const p of parts) {
        try {
          messages.push(JSON.parse(p));
        } catch {}
      }
    });
    ws.on("open", () => {
      ws.send(JSON.stringify({ protocol: "json", version: 1 }) + RS);
      resolve({
        ws,
        messages,
        get closeCode() {
          return closeCode;
        },
        waitClosed,
      });
    });
    ws.on("error", () => {});
    ws.once("unexpected-response", (_req, res) => {
      res.resume();
      reject(new Error(`HTTP ${res.statusCode}`));
    });
  });
}

function invoke(client: ClientHandle, target: string, args: any[], invocationId?: string) {
  const frame: Record<string, any> = { type: 1, target, arguments: args };
  if (invocationId !== undefined) frame.invocationId = invocationId;
  client.ws.send(JSON.stringify(frame) + RS);
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function main() {
  process.env.DATABASE_URL = "postgresql://placeholder:placeholder@127.0.0.1:5432/testdb";
  process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
  process.env.ADMIN_SEED_EMAIL = "sec-test-admin@example.com";
  process.env.ADMIN_SEED_PASSWORD = crypto.randomBytes(18).toString("base64url");
  process.env.EMAIL_SINK = "";

  const { prisma } = await import("../src/prisma");
  const { extractJwtToken, verifyJwtToken, JWT_SECRET } = await import("../src/middleware/auth");
  const { getAuthorizedChatRoom } = await import("../src/services/chatRoomAuth");
  const { setupChatHub, invalidateRoom, disconnectUserSockets } = await import(
    "../src/websocket/chatHub"
  );

  const rooms = new Map<string, { id: string; user1Id: string; user2Id: string; isActive: boolean }>([
    ["room-active", { id: "room-active", user1Id: "u-a", user2Id: "u-b", isActive: true }],
    ["room-frozen", { id: "room-frozen", user1Id: "u-a", user2Id: "u-b", isActive: false }],
  ]);

  let roomLookups = 0;
  const origRoomFind = prisma.chatRoom.findUnique;
  (prisma.chatRoom as any).findUnique = async (args: any) => {
    roomLookups += 1;
    return rooms.get(args?.where?.id) || null;
  };

  const userA = { id: "u-a", email: "a@example.com", mysteryName: "Alice", role: "User" };
  const userB = { id: "u-b", email: "b@example.com", mysteryName: "Bob", role: "User" };
  const userC = { id: "u-c", email: "c@example.com", mysteryName: "Eve", role: "User" };
  const admin = { id: "u-adm", email: "adm@example.com", mysteryName: "Admin", role: "Super Admin" };

  // 1. Unit checks for shared getAuthorizedChatRoom
  assert.deepEqual(await getAuthorizedChatRoom("missing", userA), { ok: false, reason: "not_found" });
  assert.deepEqual(await getAuthorizedChatRoom("room-active", userC), { ok: false, reason: "forbidden" });
  assert.deepEqual(await getAuthorizedChatRoom("room-frozen", userA), { ok: false, reason: "inactive" });
  assert.equal((await getAuthorizedChatRoom("room-frozen", userA, { allowInactiveRead: true })).ok, true);
  assert.equal((await getAuthorizedChatRoom("room-frozen", admin)).ok, true);
  console.log("PASS: getAuthorizedChatRoom covers missing, forbidden, inactive, allowInactiveRead, and Admin");

  const server = http.createServer();
  const wss = setupChatHub(server);
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url || "/", "http://localhost");
    const token = extractJwtToken(req.headers.authorization, url.searchParams.get("access_token"));
    if (!token) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    try {
      const user = verifyJwtToken(token);
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req, user));
    } catch {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const baseWs = `ws://127.0.0.1:${port}/hubs/chat`;

  const mkToken = (u: any) =>
    jwt.sign({ uid: u.id, id: u.id, email: u.email, mystery_name: u.mysteryName, role: u.role }, JWT_SECRET, {
      expiresIn: "15m",
    });

  let cA: ClientHandle | undefined;
  let cB: ClientHandle | undefined;
  let cC: ClientHandle | undefined;
  let cAdm: ClientHandle | undefined;
  let cFlood: ClientHandle | undefined;
  let cBig: ClientHandle | undefined;

  try {
    cA = await connectClient(`${baseWs}?access_token=${mkToken(userA)}`);
    cB = await connectClient(`${baseWs}?access_token=${mkToken(userB)}`);
    cC = await connectClient(`${baseWs}?access_token=${mkToken(userC)}`);
    cAdm = await connectClient(`${baseWs}?access_token=${mkToken(admin)}`);
    await sleep(60);

    // 2. Unauthorized JoinRoom, SendMessage, SendTyping rejected with HubError + type:3 error
    invoke(cC, "JoinRoom", ["room-active"], "j1");
    invoke(cC, "SendMessage", ["room-active", "u-c", "Eve", "hijack"], "m1");
    invoke(cC, "SendTyping", ["room-active", "u-c", "Eve", true], "t1");
    invoke(cA, "JoinRoom", ["room-frozen"], "f1");
    invoke(cA, "JoinRoom", ["missing-room"], "x1");
    invoke(cA, "JoinRoom", [""], "inv1");
    invoke(cAdm, "JoinRoom", ["room-frozen"], "af1");
    await sleep(100);

    const errCodesC = cC.messages.filter((m) => m.target === "HubError").map((m) => m.arguments[0].code);
    assert.deepEqual(errCodesC, ["ROOM_ACCESS_DENIED", "ROOM_ACCESS_DENIED", "ROOM_ACCESS_DENIED"]);
    assert.equal(cC.messages.filter((m) => m.type === 3 && m.error).length, 3);

    const errCodesA = cA.messages.filter((m) => m.target === "HubError").map((m) => m.arguments[0].code);
    assert.deepEqual(errCodesA, ["ROOM_INACTIVE", "ROOM_NOT_FOUND", "INVALID_ROOM_ID"]);

    assert.ok(cAdm.messages.some((m) => m.type === 3 && m.invocationId === "af1" && !m.error));
    console.log("PASS: JoinRoom/SendMessage/SendTyping rejections return HubError + SignalR error frame");

    // 3. Message validation (empty, > 4000 chars) + per-socket cache + LeaveRoom invalidation
    cA.messages.length = 0;
    cB.messages.length = 0;
    roomLookups = 0;
    invoke(cA, "JoinRoom", ["room-active"], "ja");
    invoke(cB, "JoinRoom", ["room-active"], "jb");
    await sleep(80);
    assert.equal(roomLookups, 2); // once for A, once for B

    invoke(cA, "SendMessage", ["room-active", "u-a", "Alice", "   "], "me");
    invoke(cA, "SendMessage", ["room-active", "u-a", "Alice", "x".repeat(4001)], "ml");
    invoke(cA, "SendMessage", ["room-active", "u-a", "Alice", "hi bob"], "mok1");
    invoke(cA, "SendMessage", ["room-active", "u-a", "Alice", "second msg"], "mok2");
    await sleep(100);
    assert.equal(roomLookups, 2, "Per-socket cache should avoid extra DB queries for A");
    assert.ok(cA.messages.some((m) => m.target === "HubError" && m.arguments[0].code === "INVALID_MESSAGE"));
    assert.ok(cA.messages.some((m) => m.target === "HubError" && m.arguments[0].code === "MESSAGE_TOO_LONG"));
    assert.equal(cB.messages.filter((m) => m.target === "ReceiveMessage").length, 2);

    // LeaveRoom clears cache for A
    invoke(cA, "LeaveRoom", ["room-active"], "la");
    await sleep(50);
    invoke(cA, "SendMessage", ["room-active", "u-a", "Alice", "after leave"], "mok3");
    await sleep(60);
    assert.equal(roomLookups, 3, "LeaveRoom must invalidate authorizedRooms cache");
    console.log("PASS: message validation, per-socket cache, and LeaveRoom invalidation verified");

    // 4. invalidateRoom evicts non-admin socket and emits ROOM_INACTIVE, preserves admin
    cA.messages.length = 0;
    cB.messages.length = 0;
    cAdm.messages.length = 0;
    invoke(cA, "JoinRoom", ["room-active"]);
    invoke(cAdm, "JoinRoom", ["room-active"]);
    await sleep(60);
    rooms.get("room-active")!.isActive = false;
    invalidateRoom("room-active");
    await sleep(60);
    assert.ok(cB.messages.some((m) => m.target === "HubError" && m.arguments[0].code === "ROOM_INACTIVE"));
    assert.equal(cAdm.messages.some((m) => m.target === "HubError"), false);
    rooms.get("room-active")!.isActive = true;
    console.log("PASS: invalidateRoom evicts non-admin sockets on freeze while preserving Admin");

    // 5. SendTyping throttle (1/sec) is independent of 60/min SendMessage limit
    cFlood = await connectClient(`${baseWs}?access_token=${mkToken(userA)}`);
    cB.messages.length = 0;
    await sleep(50);
    invoke(cFlood, "JoinRoom", ["room-active"]);
    invoke(cB, "JoinRoom", ["room-active"]);
    await sleep(60);

    for (let i = 0; i < 5; i++) {
      invoke(cFlood, "SendTyping", ["room-active", "u-a", "Alice", true]);
    }
    await sleep(80);
    assert.equal(
      cB.messages.filter((m) => m.target === "UserTyping").length,
      1,
      "Rapid SendTyping burst should be throttled to 1 event/sec"
    );

    // Full 60 SendMessage budget still available (typing did NOT count against it!)
    for (let i = 1; i <= 61; i++) {
      invoke(cFlood, "SendMessage", ["room-active", "u-a", "Alice", `m${i}`]);
    }
    await sleep(300);
    assert.equal(cB.messages.filter((m) => m.target === "ReceiveMessage").length, 60);
    assert.equal(
      cFlood.messages.filter((m) => m.target === "HubError" && m.arguments[0].code === "RATE_LIMIT_EXCEEDED").length,
      1
    );
    console.log("PASS: SendTyping throttled separately and excluded from 60/min SendMessage limit");

    // 6. maxPayload 64KB closes oversized frame with 1009
    cBig = await connectClient(`${baseWs}?access_token=${mkToken(userA)}`);
    await sleep(40);
    cBig.ws.send("A".repeat(70 * 1024));
    const bigCloseCode = await cBig.waitClosed;
    assert.equal(bigCloseCode, 1009, "Oversized WS frame (>64KB) must close with 1009");
    console.log("PASS: frame > 64KB rejected with close code 1009");

    // 7. disconnectUserSockets closes live socket with 1008
    disconnectUserSockets("u-c", "Account role updated");
    const cCloseCode = await cC.waitClosed;
    assert.equal(cCloseCode, 1008);
    console.log("PASS: disconnectUserSockets terminates live sockets with code 1008");

    // 8. Static sanity: AdminActivity payloads contain no actor/description/content fields
    const confessionSrc = fs.readFileSync(path.resolve(__dirname, "../src/routes/confession.routes.ts"), "utf8");
    const interactionSrc = fs.readFileSync(path.resolve(__dirname, "../src/routes/interaction.routes.ts"), "utf8");
    const confMatch = confessionSrc.match(/broadcastGlobal\("AdminActivity",\s*\{[\s\S]*?\}\);/);
    const intMatch = interactionSrc.match(/broadcastGlobal\("AdminActivity",\s*\{[\s\S]*?\}\);/);
    assert.ok(confMatch && !/actor|description|content/.test(confMatch[0]));
    assert.ok(intMatch && !/actor|description|confession\.id/.test(intMatch[0]));
    console.log("PASS: AdminActivity payloads scrubbed to non-sensitive metadata");
  } finally {
    cA?.ws.close();
    cB?.ws.close();
    cC?.ws.close();
    cAdm?.ws.close();
    cFlood?.ws.close();
    cBig?.ws.close();
    (prisma.chatRoom as any).findUnique = origRoomFind;
    wss.close();
    server.close();
    await prisma.$disconnect().catch(() => {});
  }
  console.log("All WebSocket security rejection-path tests passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
