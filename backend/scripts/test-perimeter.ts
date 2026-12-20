import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { WebSocket } from "ws";

async function main() {
  process.env.DATABASE_URL = "postgresql://placeholder:placeholder@127.0.0.1:5432/testdb";
  process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
  process.env.ADMIN_SEED_EMAIL = "perim-admin@example.com";
  process.env.ADMIN_SEED_PASSWORD = crypto.randomBytes(18).toString("base64url");
  process.env.NODE_ENV = "production";
  process.env.EMAIL_SINK = "";
  process.env.TRUST_PROXY_HOPS = "1";
  process.env.FRONTEND_ORIGINS = "https://app.example.com";
  process.env.BREVO_API_KEY = "stub-brevo-key";
  process.env.EMAIL_FROM = "no-reply@example.com";
  process.env.TURNSTILE_SECRET_KEY = "stub-turnstile-secret";
  process.env.ENABLE_DEBUG_ENDPOINTS = "false";
  process.env.S3_ENDPOINT = "https://s3.us-west-004.backblazeb2.com";
  process.env.S3_REGION = "us-west-004";
  process.env.S3_BUCKET = "stub-bucket";
  process.env.S3_ACCESS_KEY_ID = "stub-key-id";
  process.env.S3_SECRET_ACCESS_KEY = "stub-secret-key";

  const { env } = await import("../src/config/env");
  const { prisma } = await import("../src/prisma");
  const { JWT_SECRET, extractJwtToken, verifyJwtToken } = await import("../src/middleware/auth");
  const { createCorsOptions, isAllowedOrigin } = await import("../src/utils/cors");
  const { resolveClientIp, getClientIpDiagnostics } = await import("../src/utils/clientIp");
  const { ID_UPLOAD_JSON_LIMIT } = await import("../src/utils/idPhoto");
  const { OTP_MAX_PER_IP_HOUR } = await import("../src/services/otpService");
  const { TurnstileService, requireTurnstile } = await import("../src/services/turnstile");
  const { idPhotoStorage } = await import("../src/services/idPhotoStorage");
  const sharp = (await import("sharp")).default;
  const { setupChatHub } = await import("../src/websocket/chatHub");
  const { authRouter } = await import("../src/routes/auth.routes");
  const { verificationRouter } = await import("../src/routes/verification.routes");
  const { adminRouter } = await import("../src/routes/admin.routes");

  // 0. Campus WiFi NAT-safe OTP per-IP cap must be 400/hr
  assert.equal(OTP_MAX_PER_IP_HOUR, 400);
  console.log("PASS | OTP_MAX_PER_IP_HOUR = 400 (campus WiFi NAT-safe)");

  // 1. Fail-safe IP resolver (never collapses missing IP to 'unknown')
  assert.equal(resolveClientIp({ ip: undefined, socket: {} } as any), null);
  assert.equal(resolveClientIp({ ip: "unknown", socket: {} } as any), null);
  assert.equal(resolveClientIp({ ip: "::ffff:203.0.113.5", socket: {} } as any), "203.0.113.5");
  console.log("PASS | resolveClientIp normalizes IPv6-mapped IPv4 and returns null when unknown");

  // Stub Prisma user lookups
  const userHash = await bcrypt.hash("CorrectPass123!", 10);
  const users: any[] = [
    { id: "u-1", email: "alice@example.com", anonymousUsername: "Alice", passwordHash: userHash, role: "User", isActive: true },
    { id: "u-2", email: "bob@example.com", anonymousUsername: "Bob", passwordHash: userHash, role: "User", isActive: true },
    { id: "adm-1", email: "admin@example.com", anonymousUsername: "Admin", passwordHash: userHash, role: "Super Admin", isActive: true },
  ];
  const orig = {
    userFindFirst: prisma.user.findFirst,
    userFindUnique: prisma.user.findUnique,
    userFindMany: prisma.user.findMany,
    userUpdate: prisma.user.update,
    verFindFirst: prisma.studentVerification.findFirst,
    verCreate: prisma.studentVerification.create,
    verUpdate: prisma.studentVerification.update,
  };
  (prisma.user as any).findFirst = async (args: any) => {
    const em = args?.where?.OR?.[0]?.email || args?.where?.email?.equals;
    if (em) return users.find((u) => u.email.toLowerCase() === String(em).toLowerCase()) || null;
    if (args?.where?.anonymousUsername) return users.find((u) => u.anonymousUsername === args.where.anonymousUsername) || null;
    return null;
  };
  (prisma.user as any).findMany = async () => users.map((u) => ({ ...u }));
  (prisma.user as any).findUnique = async (args: any) => users.find((u) => u.id === args?.where?.id) || null;
  (prisma.user as any).update = async (args: any) => ({ id: args?.where?.id });
  (prisma.studentVerification as any).findFirst = async () => null;
  (prisma.studentVerification as any).create = async (args: any) => ({ id: "ver-1", ...args?.data });
  (prisma.studentVerification as any).update = async (args: any) => ({ id: args?.where?.id });

  // Stub object storage adapter + generate valid 1x1 PNG test fixture
  idPhotoStorage.setAdapter({
    isConfigured: () => true,
    putObject: async () => {},
    deleteObject: async () => {},
    getPresignedGetUrl: async (_k, _e, _c) => "https://stub.invalid/signed",
  });
  const tinyPngBuf = await sharp({
    create: { width: 2, height: 2, channels: 3, background: { r: 100, g: 120, b: 200 } },
  }).png().toBuffer();
  const tinyPngDataUrl = `data:image/png;base64,${tinyPngBuf.toString("base64")}`;

  // Stub Turnstile for route tests
  const turnstileSvc = new TurnstileService("stub-secret");
  turnstileSvc.setFetchImpl(async () => new Response('{"success":true}', { status: 200 }));

  const app = express();
  app.set("trust proxy", env.TRUST_PROXY_HOPS);
  app.disable("x-powered-by");
  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: "cross-origin" }, referrerPolicy: { policy: "no-referrer" } }));
  app.use("/api", helmet.contentSecurityPolicy({ directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } }));
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (typeof origin === "string" && !isAllowedOrigin(origin)) {
      return res.status(403).json({ error: "Origin not allowed by CORS policy." });
    }
    return next();
  });
  app.use(cors(createCorsOptions()));

  const idParser = express.json({ limit: ID_UPLOAD_JSON_LIMIT });
  app.post("/api/auth/upload-id", idParser);
  app.post("/api/verification/upload", idParser);
  app.use(express.json({ limit: "100kb" }));
  app.use((err: any, _req: any, res: any, next: any) => {
    if (err?.type === "entity.too.large" || err?.status === 413) {
      return res.status(413).json({ error: "Request payload too large." });
    }
    return next(err);
  });

  app.get("/api/health", (_req, res) => res.json({ status: "healthy" }));
  app.post("/api/echo", (req, res) => res.json({ size: JSON.stringify(req.body).length }));
  app.get("/api/test-ip", (req, res) => res.json(getClientIpDiagnostics(req)));
  app.post("/api/test-turnstile-closed", requireTurnstile("closed", turnstileSvc), (_req, res) => res.json({ ok: true }));
  app.post("/api/test-turnstile-open", requireTurnstile("open", turnstileSvc), (_req, res) => res.json({ ok: true }));

  app.use("/api/auth", authRouter);
  app.use("/api/verification", verificationRouter);
  app.use("/api/admin", adminRouter);

  const server = http.createServer(app);
  const wss = setupChatHub(server);
  server.on("upgrade", (request, socket, head) => {
    const originHeader = request.headers.origin;
    if (typeof originHeader === "string" && !isAllowedOrigin(originHeader)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const url = new URL(request.url || "/", "http://localhost");
    const token = extractJwtToken(request.headers.authorization, url.searchParams.get("access_token"));
    if (!token) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    try {
      const u = verifyJwtToken(token);
      wss.handleUpgrade(request, socket, head, (ws) => wss.emit("connection", ws, request, u));
    } catch {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const base = `http://127.0.0.1:${port}`;
  const wsBase = `ws://127.0.0.1:${port}/hubs/chat`;

  const userToken = jwt.sign({ uid: "u-1", id: "u-1", email: "alice@example.com", role: "User" }, JWT_SECRET, { expiresIn: "1h" });
  const adminToken = jwt.sign({ uid: "adm-1", id: "adm-1", email: "admin@example.com", role: "Super Admin" }, JWT_SECRET, { expiresIn: "1h" });

  try {
    // 2. Simulated X-Forwarded-For including forged leftmost IP
    const ip1 = await (await fetch(`${base}/api/test-ip`, { headers: { "X-Forwarded-For": "203.0.113.10" } })).json();
    assert.equal(ip1.resolvedIp, "203.0.113.10");
    assert.equal(ip1.xffEntryCount, 1);

    const ipForged = await (await fetch(`${base}/api/test-ip`, {
      headers: { "X-Forwarded-For": "1.2.3.4, 203.0.113.20", "CF-Connecting-IP": "203.0.113.20" },
    })).json();
    assert.equal(ipForged.resolvedIp, "203.0.113.20", "Forged leftmost XFF IP must be ignored with trust proxy=1");
    assert.equal(ipForged.xffEntryCount, 2);
    assert.equal(ipForged.hasCfConnectingIp, true);
    assert.equal(ipForged.cfMatchesResolved, true);
    console.log("PASS | X-Forwarded-For trust proxy=1 ignores forged leftmost IP");

    // 3. CORS allowlist (HTTP & WebSocket)
    const corsOk = await fetch(`${base}/api/health`, { headers: { Origin: "https://app.example.com" } });
    assert.equal(corsOk.status, 200);
    assert.equal(corsOk.headers.get("access-control-allow-origin"), "https://app.example.com");
    assert.equal(corsOk.headers.get("access-control-allow-credentials"), null);

    const corsBad = await fetch(`${base}/api/health`, { headers: { Origin: "https://evil.example.com" } });
    assert.equal(corsBad.status, 403);
    assert.equal(corsBad.headers.get("access-control-allow-origin"), null);

    const wsBad = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`${wsBase}?access_token=${userToken}`, { headers: { Origin: "https://evil.example.com" } });
      ws.on("unexpected-response", (_req, res) => { res.resume(); resolve(res.statusCode || 0); });
      ws.on("open", () => { ws.close(); resolve(101); });
    });
    assert.equal(wsBad, 403);

    const wsOk = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`${wsBase}?access_token=${userToken}`, { headers: { Origin: "https://app.example.com" } });
      ws.on("unexpected-response", (_req, res) => { res.resume(); resolve(res.statusCode || 0); });
      ws.on("open", () => { ws.close(); resolve(101); });
    });
    assert.equal(wsOk, 101);
    console.log("PASS | CORS allowlist enforced on HTTP (credentials: false) and WebSocket upgrade");

    // 4. Helmet headers & X-Powered-By disabled
    assert.equal(corsOk.headers.get("x-powered-by"), null);
    assert.equal(corsOk.headers.get("x-content-type-options"), "nosniff");
    assert.equal(corsOk.headers.get("referrer-policy"), "no-referrer");
    assert.ok((corsOk.headers.get("content-security-policy") || "").includes("default-src 'none'"));
    console.log("PASS | helmet headers set, strict /api CSP active, X-Powered-By disabled");

    // 5. Debug endpoint disabled when ENABLE_DEBUG_ENDPOINTS=false
    const dbgOff = await fetch(`${base}/api/admin/debug/client-ip`, { headers: { Authorization: `Bearer ${adminToken}` } });
    assert.equal(dbgOff.status, 404);
    console.log("PASS | /api/admin/debug/client-ip returns 404 when ENABLE_DEBUG_ENDPOINTS=false");

    // 6. Body limits (100kb global -> 413; ID upload 415/413/200; verification/upload auth)
    const bigGlobal = await fetch(`${base}/api/echo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pad: "x".repeat(150 * 1024) }),
    });
    assert.equal(bigGlobal.status, 413);

    const badCt = await fetch(`${base}/api/auth/upload-id`, {
      method: "POST",
      headers: { "Content-Type": "text/plain", Authorization: `Bearer ${userToken}` },
      body: "not-json",
    });
    assert.equal(badCt.status, 415);

    const svgRes = await fetch(`${base}/api/auth/upload-id`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${userToken}` },
      body: JSON.stringify({ capturedIdImage: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" }),
    });
    assert.equal(svgRes.status, 415);

    const hugeDecoded = Buffer.alloc(3.6 * 1024 * 1024).toString("base64");
    const bigImgRes = await fetch(`${base}/api/auth/upload-id`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${userToken}` },
      body: JSON.stringify({ capturedIdImage: `data:image/jpeg;base64,${hugeDecoded}` }),
    });
    assert.equal(bigImgRes.status, 413);

    const verUnauth = await fetch(`${base}/api/verification/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ capturedIdImage: tinyPngDataUrl }),
    });
    assert.equal(verUnauth.status, 401);

    const verOk = await fetch(`${base}/api/verification/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${userToken}` },
      body: JSON.stringify({ capturedIdImage: tinyPngDataUrl }),
    });
    assert.equal(verOk.status, 200);
    console.log("PASS | Body limits (100kb->413, ID >3.5MB->413, SVG/plain->415, /verification/upload auth->401/200)");

    // 7. Rate limiter 429 + Retry-After (per-user upload cap = 5/hr; hit #6 -> 429)
    let upload429: Response | null = null;
    for (let i = 0; i < 6; i++) {
      const r = await fetch(`${base}/api/auth/upload-id`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${userToken}` },
        body: JSON.stringify({ capturedIdImage: tinyPngDataUrl }),
      });
      if (r.status === 429) upload429 = r;
    }
    assert.ok(upload429 && upload429.headers.get("retry-after"), "Upload limiter must return 429 with Retry-After");
    // Health endpoint remains unaffected
    const healthOk = await fetch(`${base}/api/health`);
    assert.equal(healthOk.status, 200);
    console.log("PASS | Rate limiters return 429 with Retry-After; /api/health excluded");

    // 8. Turnstile pass / missing / fail / timeout (fail-closed vs fail-open)
    const tsMissing = await fetch(`${base}/api/test-turnstile-closed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(tsMissing.status, 400);

    turnstileSvc.setFetchImpl(async () => new Response('{"success":true}', { status: 200 }));
    const tsPass = await fetch(`${base}/api/test-turnstile-closed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ turnstileToken: "good" }),
    });
    assert.equal(tsPass.status, 200);

    turnstileSvc.setFetchImpl(async () => new Response('{"success":false}', { status: 200 }));
    const tsFail = await fetch(`${base}/api/test-turnstile-closed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ turnstileToken: "bad" }),
    });
    assert.equal(tsFail.status, 403);

    turnstileSvc.setFetchImpl(async () => { throw new Error("timeout"); });
    const tsClosedDown = await fetch(`${base}/api/test-turnstile-closed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ turnstileToken: "any" }),
    });
    assert.equal(tsClosedDown.status, 503);

    const tsOpenDown = await fetch(`${base}/api/test-turnstile-open`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ turnstileToken: "any" }),
    });
    assert.equal(tsOpenDown.status, 200);
    console.log("PASS | Turnstile missing->400, pass->200, fail->403, timeout closed->503 / open->200");
  } finally {
    Object.assign(prisma.user, {
      findFirst: orig.userFindFirst,
      findUnique: orig.userFindUnique,
      findMany: orig.userFindMany,
      update: orig.userUpdate,
    });
    Object.assign(prisma.studentVerification, {
      findFirst: orig.verFindFirst,
      create: orig.verCreate,
      update: orig.verUpdate,
    });
    wss.close();
    server.close();
    await prisma.$disconnect().catch(() => {});
  }
  console.log("All perimeter security tests passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error("FAIL:", err?.message || err);
  process.exit(1);
});
