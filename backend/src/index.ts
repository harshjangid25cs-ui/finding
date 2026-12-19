import { env } from "./config/env";
import express, { Request, Response } from "express";
import http from "http";
import cors from "cors";
import path from "path";
import { setupChatHub } from "./websocket/chatHub";
import { authenticateJwt, extractJwtToken, verifyJwtToken, AuthenticatedUser } from "./middleware/auth";
import { authRouter } from "./routes/auth.routes";
import { confessionRouter } from "./routes/confession.routes";
import { interactionRouter } from "./routes/interaction.routes";
import { chatRoomRouter } from "./routes/chatroom.routes";
import { adminRouter } from "./routes/admin.routes";
import { verificationRouter } from "./routes/verification.routes";
import { profileRouter } from "./routes/profile.routes";
import { notificationRouter } from "./routes/notification.routes";
import { prisma } from "./prisma";

const app = express();
const server = http.createServer(app);

// CORS configuration (allow all origins, headers, credentials)
app.use(
  cors({
    origin: (origin, callback) => callback(null, true),
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "x-admin-auth",
      "x-requested-with",
      "x-signalr-user-agent",
      "dnt",
      "sec-ch-ua",
      "sec-ch-ua-mobile",
      "sec-ch-ua-platform",
      "accept",
      "origin",
      "referer",
    ],
  })
);

// Large payload limits for ID photo and base64 uploads
app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ extended: true, limit: "50mb" }));

// SignalR HTTP Negotiation Endpoint (supports POST & GET)
app.all("/hubs/chat/negotiate", authenticateJwt, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized." });
    }
    const dbUser = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, isActive: true },
    });
    if (!dbUser || !dbUser.isActive) {
      return res.status(403).json({ error: "Forbidden. Account is inactive." });
    }

    return res.json({
      negotiateVersion: 1,
      connectionId: "conn_" + Math.random().toString(36).substring(2, 10),
      connectionToken: "tok_" + Math.random().toString(36).substring(2, 10),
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

    const verifiedUser: AuthenticatedUser = {
      id: dbUser.id,
      email: dbUser.email,
      mysteryName: dbUser.anonymousUsername,
      role: dbUser.role,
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

// GET /api/discover — Student discovery & suggestions endpoint
app.get("/api/discover", async (req: Request, res: Response) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(50, Math.max(1, Number(req.query.pageSize) || 10));
    const skip = (page - 1) * pageSize;

    const users = await prisma.user.findMany({
      where: { isActive: true },
      take: pageSize,
      skip,
      orderBy: { createdAt: "desc" },
    });

    const items = users.map((u) => {
      let interests = ["Campus Life", "Music", "Coding", "Gaming"];
      if (u.bio && u.bio.includes(",")) {
        interests = u.bio.split(",").map((s) => s.trim()).filter(Boolean);
      } else if (u.bio && u.bio.trim()) {
        interests = [u.bio.trim()];
      }

      return {
        id: u.id,
        mysteryName: u.anonymousUsername,
        realName: u.realName,
        college: u.collegeName || "Campus",
        branch: u.branch || "Student",
        yearSemester: u.yearSemester || "1",
        capturedIdImage: u.studentIdPhotoUrl || null,
        isVerifiedBadge: u.isVerifiedBadge,
        interests,
      };
    });

    return res.json({ items, page, pageSize, total: items.length });
  } catch (err: any) {
    return res.json({ items: [], page: 1, pageSize: 10, total: 0 });
  }
});

// Health check
app.get("/api/health", (req: Request, res: Response) => {
  res.json({ status: "healthy", timestamp: new Date().toISOString(), runtime: "Node.js + Express + Prisma (100% Free Campus Platform)" });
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

