import { env } from "./config/env";
import crypto from "node:crypto";
import express, { Request, Response } from "express";
import http from "http";
import cors from "cors";
import compression from "compression";
import helmet from "helmet";
import path from "path";
import { setupChatHub, closeChatHub } from "./websocket/chatHub";
import { requestIdMiddleware, finalErrorHandler, logSafeError } from "./utils/errorHandler";
import {
  authenticateJwt,
  extractJwtToken,
  verifyJwtToken,
  AuthenticatedUser,
  isAdminRole,
  VERIFICATION_REQUIRED_PAYLOAD,
} from "./middleware/auth";
import { createCorsOptions, isAllowedOrigin } from "./utils/cors";
import { ID_UPLOAD_JSON_LIMIT } from "./utils/idPhoto";
import { authRouter } from "./routes/auth.routes";
import { confessionRouter } from "./routes/confession.routes";
import { interactionRouter } from "./routes/interaction.routes";
import { chatRoomRouter } from "./routes/chatroom.routes";
import { adminRouter } from "./routes/admin.routes";
import { verificationRouter } from "./routes/verification.routes";
import { profileRouter } from "./routes/profile.routes";
import { notificationRouter } from "./routes/notification.routes";
import { discoverRouter } from "./routes/discover.routes";
import { sponsorRouter } from "./routes/sponsor.routes";
import { prisma } from "./prisma";

const app = express();
const server = http.createServer(app);

// Trust configured proxy hop count (Render proxy: default 1 in production, 0 in dev)
app.set("trust proxy", env.TRUST_PROXY_HOPS);

// Explicitly disable X-Powered-By and apply security headers
app.disable("x-powered-by");
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: "cross-origin" },
    referrerPolicy: { policy: "no-referrer" },
  })
);
app.use(
  "/api",
  helmet.contentSecurityPolicy({
    directives: {
      defaultSrc: ["'none'"],
      frameAncestors: ["'none'"],
    },
  })
);

// Attach random X-Request-Id header per request for safe log correlation
app.use(requestIdMiddleware);

// Strict CORS allowlist (no wildcard, credentials: false)
app.use((req: Request, res: Response, next) => {
  const origin = req.headers.origin;
  if (typeof origin === "string" && !isAllowedOrigin(origin)) {
    return res.status(403).json({ error: "Origin not allowed by CORS policy." });
  }
  return next();
});
app.use(cors(createCorsOptions()));

// Compress JSON responses > 1 KB (Feed, Chat history, Discover, Sponsors) without touching WS upgrades
app.use(compression({ threshold: 1024 }));

// Dedicated 6 MB JSON parser ONLY for ID photo upload routes (3.5 MB decoded ≈ 4.7 MB base64)
const idUploadJsonParser = express.json({ limit: ID_UPLOAD_JSON_LIMIT });
app.post("/api/auth/upload-id", idUploadJsonParser);
app.post("/api/verification/upload", idUploadJsonParser);

// Tight global payload limits for all other routes
app.use(express.json({ limit: "100kb" }));
app.use(express.urlencoded({ extended: true, limit: "100kb" }));

// Clean JSON response for oversized payloads
app.use((err: any, _req: Request, res: Response, next: express.NextFunction) => {
  if (err?.type === "entity.too.large" || err?.status === 413) {
    return res.status(413).json({ error: "Request payload too large." });
  }
  return next(err);
});

// SignalR HTTP Negotiation Endpoint (supports POST & GET)
app.all("/hubs/chat/negotiate", authenticateJwt, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized." });
    }
    const dbUser = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, isActive: true, role: true, isVerifiedBadge: true },
    });
    if (!dbUser || !dbUser.isActive) {
      return res.status(403).json({ error: "Forbidden. Account is inactive." });
    }
    if (!isAdminRole(dbUser.role) && !dbUser.isVerifiedBadge) {
      return res.status(403).json(VERIFICATION_REQUIRED_PAYLOAD);
    }

    return res.json({
      negotiateVersion: 1,
      connectionId: "conn_" + crypto.randomBytes(12).toString("base64url"),
      connectionToken: "tok_" + crypto.randomBytes(12).toString("base64url"),
      availableTransports: [
        {
          transport: "WebSockets",
          transferFormats: ["Text"],
        },
      ],
    });
  } catch {
    return res.status(503).json({ error: "Service unavailable." });
  }
});

// Setup WebSocket Hub for SignalR
const wss = setupChatHub(server);

// Handle HTTP upgrade to WebSocket for /hubs/chat with mandatory JWT + active-user verification
server.on("upgrade", async (request, socket, head) => {
  let url: URL;
  try {
    url = new URL(request.url || "/", "http://localhost");
  } catch {
    socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }

  const pathname = url.pathname;
  if (pathname === "/hubs/chat" || pathname.startsWith("/hubs/chat/")) {
    const originHeader = request.headers.origin;
    if (typeof originHeader === "string" && !isAllowedOrigin(originHeader)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const token = extractJwtToken(
      request.headers.authorization,
      url.searchParams.get("access_token")
    );
    if (!token) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    let user: AuthenticatedUser;
    try {
      user = verifyJwtToken(token);
    } catch {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    if (!user.id) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    let dbUser: {
      id: string;
      isActive: boolean;
      role: string;
      anonymousUsername: string;
      email: string;
      tokenVersion: number;
      isVerifiedBadge: boolean;
    } | null;
    try {
      dbUser = await prisma.user.findUnique({
        where: { id: user.id },
        select: {
          id: true,
          isActive: true,
          role: true,
          anonymousUsername: true,
          email: true,
          tokenVersion: true,
          isVerifiedBadge: true,
        },
      });
    } catch {
      socket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    if (!dbUser || !dbUser.isActive) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const dbTokenVersion = dbUser.tokenVersion ?? 0;
    if ((user.tokenVersion ?? 0) !== dbTokenVersion) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    if (!isAdminRole(dbUser.role) && !dbUser.isVerifiedBadge) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const verifiedUser: AuthenticatedUser = {
      id: dbUser.id,
      email: dbUser.email,
      mysteryName: dbUser.anonymousUsername,
      role: dbUser.role,
      tokenVersion: dbTokenVersion,
      isVerified: Boolean(dbUser.isVerifiedBadge),
    };

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit("connection", ws, request, verifiedUser);
    });
  } else {
    socket.destroy();
  }
});

// Mount API Routes
app.use("/api/auth", authRouter);
app.use("/api/confession", confessionRouter);
app.use("/api/interaction", interactionRouter);
app.use("/api/chatroom", chatRoomRouter);
app.use("/api/admin", adminRouter);
app.use("/api/verification", verificationRouter);
app.use("/api/profile", profileRouter);
app.use("/api/notifications", notificationRouter);
app.use("/api/discover", discoverRouter);
app.use("/api/sponsors", sponsorRouter);

// Health check
app.get("/api/health", (req: Request, res: Response) => {
  res.json({ status: "healthy", timestamp: new Date().toISOString(), runtime: "Node.js + Express + Prisma (100% Free Campus Platform)" });
});

// JSON 404 for every HTTP method on unknown /api and /hubs routes
app.all("/api/*", (_req: Request, res: Response) => {
  return res.status(404).json({ error: "Endpoint not found" });
});
app.all("/hubs/*", (_req: Request, res: Response) => {
  return res.status(404).json({ error: "Endpoint not found" });
});

// Serve frontend production build if available
const distPath = path.resolve(__dirname, "../../frontend/dist");
app.use(express.static(distPath));

app.get("*", (req: Request, res: Response) => {
  if (!req.path.startsWith("/api") && !req.path.startsWith("/hubs")) {
    const indexPath = path.join(distPath, "index.html");
    res.sendFile(indexPath, (err) => {
      if (err) {
        res.status(200).send("Finding Node.js API Server Running.");
      }
    });
  } else {
    res.status(404).json({ error: "Endpoint not found" });
  }
});

// Final Express error handler (never leaks stack traces or internal error messages)
app.use(finalErrorHandler);

import { seedDatabase } from "./seed";

const PORT = env.PORT;
server.listen(Number(PORT), "0.0.0.0", async () => {
  console.log(`====================================================`);
  console.log(` Finding Node.js API Server is running on:`);
  console.log(` Local:   http://localhost:${PORT}`);
  console.log(` Network: http://0.0.0.0:${PORT}`);
  console.log(` Hub:     http://localhost:${PORT}/hubs/chat`);
  console.log(`====================================================`);

  await seedDatabase();
});

let isShuttingDown = false;
async function gracefulShutdown(signal: string, exitCode = 0) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`Received ${signal}; shutting down gracefully.`);

  const forceTimer = setTimeout(() => {
    console.error("Graceful shutdown timed out; forcing exit.");
    process.exit(1);
  }, 10_000);
  forceTimer.unref?.();

  try {
    await closeChatHub();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    await prisma.$disconnect();
  } catch (err) {
    logSafeError("graceful_shutdown", undefined, err);
  } finally {
    clearTimeout(forceTimer);
    process.exit(exitCode);
  }
}

process.on("SIGTERM", () => {
  void gracefulShutdown("SIGTERM", 0);
});
process.on("SIGINT", () => {
  void gracefulShutdown("SIGINT", 0);
});
process.on("unhandledRejection", (reason) => {
  logSafeError("unhandled_rejection", undefined, reason);
});
process.on("uncaughtException", (err) => {
  logSafeError("uncaught_exception", undefined, err);
  void gracefulShutdown("uncaughtException", 1);
});

