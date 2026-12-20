/**
 * Regression test for W-01 / Adjustment A:
 * - REST routes and /hubs/chat/negotiate reject ?access_token= query strings (401).
 * - /hubs/chat/negotiate succeeds with Authorization: Bearer header.
 * - optionalJwt ignores ?access_token= query strings.
 * - WebSocket upgrade (/hubs/chat) still accepts ?access_token= for browser clients.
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
import { WebSocket, WebSocketServer } from "ws";

async function main() {
  const { prisma } = await import("../src/prisma");
  const { authenticateJwt, optionalJwt, extractJwtToken, verifyJwtToken, JWT_SECRET } = await import(
    "../src/middleware/auth"
  );
  const { invalidateAuthUser } = await import("../src/services/authUserCache");

  const activeUser = {
    id: "user-query-token-1",
    isActive: true,
    role: "User",
    email: "u1@test.invalid",
    anonymousUsername: "AnonOne",
    tokenVersion: 0,
    isVerifiedBadge: true,
  };
  invalidateAuthUser(activeUser.id);

  // Stub prisma.user.findUnique
  const originalFindUnique = prisma.user.findUnique;
  (prisma.user as any).findUnique = async ({ where }: any) => {
    if (where?.id === activeUser.id) return activeUser;
    return null;
  };

  const token = jwt.sign(
    { uid: activeUser.id, email: activeUser.email, role: activeUser.role, tv: 0 },
    JWT_SECRET,
    { algorithm: "HS256", expiresIn: "1h" }
  );

  const app = express();
  app.get("/api/protected", authenticateJwt, (req, res) => {
    res.json({ ok: true, userId: req.user?.id });
  });
  app.get("/api/optional", optionalJwt, (req, res) => {
    res.json({ hasUser: Boolean(req.user) });
  });
  app.all("/hubs/chat/negotiate", authenticateJwt, (req, res) => {
    res.json({
      negotiateVersion: 1,
      availableTransports: [{ transport: "WebSockets", transferFormats: ["Text"] }],
    });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url || "/", "http://localhost");
    if (url.pathname === "/hubs/chat") {
      const wsToken = extractJwtToken(req.headers.authorization, url.searchParams.get("access_token"));
      if (!wsToken) {
        socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      try {
        const decoded = verifyJwtToken(wsToken);
        if (decoded.id !== activeUser.id) throw new Error("mismatch");
      } catch {
        socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.send(JSON.stringify({ ok: true }));
        ws.close();
      });
    } else {
      socket.destroy();
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. REST rejects ?access_token=
    const r1 = await fetch(`${base}/api/protected?access_token=${encodeURIComponent(token)}`);
    assert.equal(r1.status, 401, "REST route must reject ?access_token=");

    // 2. REST accepts Authorization: Bearer
    const r2 = await fetch(`${base}/api/protected`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(r2.status, 200, "REST route must accept Authorization header");
    const j2 = await r2.json();
    assert.equal(j2.userId, activeUser.id);

    // 3. optionalJwt ignores ?access_token=
    const r3 = await fetch(`${base}/api/optional?access_token=${encodeURIComponent(token)}`);
    assert.equal(r3.status, 200);
    const j3 = await r3.json();
    assert.equal(j3.hasUser, false, "optionalJwt must ignore ?access_token=");

    // 4. SignalR negotiate rejects ?access_token=
    const r4 = await fetch(`${base}/hubs/chat/negotiate?access_token=${encodeURIComponent(token)}`, {
      method: "POST",
    });
    assert.equal(r4.status, 401, "negotiate must reject ?access_token=");

    // 5. SignalR negotiate succeeds with Authorization: Bearer
    const r5 = await fetch(`${base}/hubs/chat/negotiate?negotiateVersion=1`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(r5.status, 200, "negotiate must succeed with Authorization header");
    const j5 = await r5.json();
    assert.equal(j5.availableTransports?.[0]?.transport, "WebSockets");

    // 6. WebSocket upgrade still accepts ?access_token=
    const wsMsg = await new Promise<any>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/hubs/chat?access_token=${encodeURIComponent(token)}`);
      ws.on("message", (data) => resolve(JSON.parse(data.toString())));
      ws.on("error", reject);
    });
    assert.equal(wsMsg.ok, true, "WS upgrade must still accept ?access_token=");

    console.log("PASS: query-string token restricted to WebSocket upgrade only (6/6)");
  } finally {
    (prisma.user as any).findUnique = originalFindUnique;
    wss.close();
    server.close();
  }
}

main().catch((err) => {
  console.error("FAIL:", err?.message || err);
  process.exit(1);
});
