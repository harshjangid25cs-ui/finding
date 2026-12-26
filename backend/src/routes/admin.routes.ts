import { Router, Request, Response } from "express";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import { prisma } from "../prisma";
import jwt from "jsonwebtoken";
import { JWT_SECRET, requireAdmin, requireSuperAdmin } from "../middleware/auth";
import { adminSponsorsRouter } from "./adminSponsors.routes";
import { env } from "../config/env";
import { getClientIpDiagnostics } from "../utils/clientIp";
import {
  adminLoginIpLimiter,
  adminLoginEmailIpLimiter,
  adminLoginEmailLimiter,
  adminTurnstileFallbackIpLimiter,
  adminTurnstileFallbackEmailIpLimiter,
} from "../middleware/rateLimiters";
import { requireTurnstile, honeypotCheck } from "../services/turnstile";

const adminTurnstileFallbackLimiters = [
  adminTurnstileFallbackIpLimiter,
  adminTurnstileFallbackEmailIpLimiter,
];
import { idPhotoStorage } from "../services/idPhotoStorage";
import { invalidateRoom, disconnectUserSockets } from "../websocket/chatHub";
import { invalidateAuthUser } from "../services/authUserCache";
import { invalidatePublicFeedCache } from "./confession.routes";
import { recordAuditLog, getRecentAuditLogs } from "../services/auditLog";
import {
  adminChatParticipantSelect,
  adminUserSelect,
  publicAuthorSelect,
} from "../db/userSelects";
import { sendServerError } from "../utils/errorHandler";
import {
  parseBody,
  adminLoginSchema,
  adminUpdateUserSchema,
  adminCreateUserSchema,
  adminUserStatusSchema,
  adminPromoteSchema,
  adminVerificationPatchSchema,
  adminVerificationReviewSchema,
  adminModerateConfessionSchema,
  adminPostConfessionSchema,
  adminChatMessageSchema,
  adminChatStatusSchema,
} from "../validation/schemas";

function toAdminChatThreadDto(r: any) {
  const u1Name = r.user1?.anonymousUsername || "User 1";
  const u2Name = r.user2?.anonymousUsername || "User 2";
  const name = `${u1Name} & ${u2Name}`;
  const messages = Array.isArray(r.messages) ? r.messages : [];
  const lastMsg = messages[messages.length - 1];
  const messageCount =
    typeof r._count?.messages === "number" ? r._count.messages : messages.length;

  return {
    id: r.id,
    name,
    letter: name.charAt(0).toUpperCase(),
    status: r.isActive ? "active" : "frozen",
    lastMessage: lastMsg ? lastMsg.content : "No messages yet",
    messageCount,
    time: lastMsg ? new Date(lastMsg.sentAt).toISOString() : new Date(r.createdAt).toISOString(),
    unread: 0,
    user1: r.user1
      ? {
          id: r.user1.id,
          name: u1Name,
          realName: r.user1.realName || "",
          email: r.user1.email || "",
          role: r.user1.role,
          isActive: r.user1.isActive,
          isVerifiedBadge: r.user1.isVerifiedBadge,
        }
      : { id: r.user1Id, name: u1Name },
    user2: r.user2
      ? {
          id: r.user2.id,
          name: u2Name,
          realName: r.user2.realName || "",
          email: r.user2.email || "",
          role: r.user2.role,
          isActive: r.user2.isActive,
          isVerifiedBadge: r.user2.isVerifiedBadge,
        }
      : { id: r.user2Id, name: u2Name },
    messages: messages.map((m: any) => {
      const isUser1 = m.senderId === r.user1Id;
      const senderHandle = m.sender?.anonymousUsername || (isUser1 ? u1Name : u2Name);
      return {
        id: m.id,
        senderId: m.senderId,
        sender: isUser1 ? "me" : "them",
        senderName: senderHandle,
        senderRealName: m.sender?.realName || "",
        senderEmail: m.sender?.email || "",
        text: m.content,
        time: new Date(m.sentAt).toISOString(),
      };
    }),
  };
}

export const adminRouter = Router();

// Constant random-plaintext bcrypt hash so missing/ineligible accounts still pay compare cost
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(crypto.randomBytes(32).toString("hex"), 10);

// POST /api/admin/auth/login
adminRouter.post("/auth/login", adminLoginIpLimiter, adminLoginEmailIpLimiter, adminLoginEmailLimiter, honeypotCheck, requireTurnstile("fallback", undefined, adminTurnstileFallbackLimiters), async (req: Request, res: Response) => {
  try {
    const parsed = parseBody(adminLoginSchema, req, res);
    if (!parsed) return;
    const { username, password, email } = parsed;
    const loginEmail = String(email || username || "").trim().toLowerCase();
    const pass = typeof password === "string" ? password : "";

    if (!loginEmail || !pass) {
      return res.status(401).json({ error: "Invalid admin credentials." });
    }

    const user = await prisma.user.findFirst({
      where: {
        email: { equals: loginEmail, mode: "insensitive" },
      },
    });

    const hashToCompare = user?.passwordHash || DUMMY_PASSWORD_HASH;
    const passwordMatches = await bcrypt.compare(pass, hashToCompare);
    const isAuthorizedAdmin =
      Boolean(user) &&
      user!.isActive === true &&
      (user!.role === "Admin" || user!.role === "Super Admin");

    if (!isAuthorizedAdmin || !passwordMatches) {
      return res.status(401).json({ error: "Invalid admin credentials." });
    }

    const adminUser = user!;
    const tv =
      typeof adminUser.tokenVersion === "number" && Number.isInteger(adminUser.tokenVersion)
        ? adminUser.tokenVersion
        : 0;
    const token = jwt.sign(
      {
        uid: adminUser.id,
        id: adminUser.id,
        role: adminUser.role,
        email: adminUser.email,
        mystery_name: adminUser.anonymousUsername,
        tv,
      },
      JWT_SECRET,
      { algorithm: "HS256", expiresIn: "12h" }
    );
    return res.json({
      token,
      accessToken: token,
      user: {
        id: adminUser.id,
        name: adminUser.realName || adminUser.anonymousUsername,
        role: adminUser.role,
        email: adminUser.email,
      },
    });
  } catch (err: any) {
    return sendServerError(res, "admin_login", err);
  }
});

// Admin Route Protection Middleware (reuses requireAdmin -> token purpose check + DB isActive + fresh role)
adminRouter.use((req: Request, res: Response, next) => {
  if (req.path === "/auth/login") return next();
  return requireAdmin(req, res, next);
});

// Super Admin-only Sponsorships management routes
adminRouter.use("/sponsors", requireSuperAdmin, adminSponsorsRouter);

// GET /api/admin/me — authoritative live admin identity & role (replaces localStorage trust)
adminRouter.get("/me", async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized." });
    }
    const dbUser = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        realName: true,
        anonymousUsername: true,
        role: true,
        email: true,
        isActive: true,
      },
    });
    if (!dbUser || !dbUser.isActive || (dbUser.role !== "Admin" && dbUser.role !== "Super Admin")) {
      return res.status(403).json({ error: "Forbidden. Admin access required." });
    }
    return res.json({
      id: dbUser.id,
      name: dbUser.realName || dbUser.anonymousUsername || "Admin",
      role: dbUser.role,
      email: dbUser.email,
    });
  } catch (err: any) {
    return sendServerError(res, "admin_me", err);
  }
});

// GET /api/admin/debug/client-ip (disabled unless ENABLE_DEBUG_ENDPOINTS=true)
adminRouter.get("/debug/client-ip", (req: Request, res: Response) => {
  if (!env.ENABLE_DEBUG_ENDPOINTS) {
    return res.status(404).json({ error: "Not found" });
  }
  return res.json(getClientIpDiagnostics(req));
});

// GET /api/admin/stats & /api/admin/stats/overview
const handleGetStats = async (_req: Request, res: Response) => {
  try {
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);

    const [
      totalUsers,
      totalConfessions,
      openReports,
      pendingVerifications,
      bannedUsers,
      activeAdmins,
      confessionsToday,
    ] = await Promise.all([
      prisma.user.count(),
      prisma.confession.count(),
      prisma.report.count({ where: { status: "pending" } }),
      prisma.studentVerification.count({ where: { status: "Pending" } }),
      prisma.user.count({ where: { isActive: false } }),
      prisma.user.count({ where: { isActive: true, role: { in: ["Admin", "Super Admin"] } } }),
      prisma.confession.count({ where: { createdAt: { gte: today } } }),
    ]);

    return res.json({
      totalUsers,
      totalConfessions,
      openReports,
      pendingVerifications,
      confessionsToday,
      bannedUsers,
      activeAdmins,
      dbStatus: "ok",
    });
  } catch (err: any) {
    return sendServerError(res, "admin_stats", err);
  }
};

adminRouter.get("/stats", handleGetStats);
adminRouter.get("/stats/overview", handleGetStats);

// GET /api/admin/users
adminRouter.get("/users", async (req: Request, res: Response) => {
  try {
    const { status, search } = req.query;
    const where: any = {};

    if (status) {
      if (status === "active") where.isActive = true;
      else if (status === "suspended") where.isActive = false;
    }
    if (search) {
      where.OR = [
        { anonymousUsername: { contains: String(search), mode: "insensitive" } },
        { realName: { contains: String(search), mode: "insensitive" } },
        { email: { contains: String(search), mode: "insensitive" } },
      ];
    }

    const users = await prisma.user.findMany({
      where,
      select: adminUserSelect,
      orderBy: { createdAt: "desc" },
    });

    const mapped = users.map((u) => ({
      id: u.id,
      status: !u.isActive ? "suspended" : u.isVerifiedBadge ? "active" : "pending_verification",
      createdAt: u.createdAt.toISOString(),
      lastActiveAt: u.lastActiveAt.toISOString(),
      secretName: u.anonymousUsername,
      gender: u.gender ? u.gender.substring(0, 1) : "M",
      name: u.realName || u.anonymousUsername,
      semester: u.yearSemester || "1",
      mobile: u.mobileNumber || "",
      email: u.email,
      dob: u.dateOfBirth ? u.dateOfBirth.toISOString().split("T")[0] : "2000-01-01",
      hasIdPhoto: Boolean(u.studentIdPhotoKey),
      isSetupComplete: u.isSetupComplete,
      isVerifiedBadge: u.isVerifiedBadge,
      role: u.role,
    }));

    return res.json({ users: mapped, total: mapped.length });
  } catch (err: any) {
    return sendServerError(res, "admin_users", err);
  }
});

// PATCH /api/admin/users/:id
adminRouter.patch("/users/:id", async (req: Request, res: Response) => {
  try {
    const userId = String(req.params.id);
    const parsed = parseBody(adminUpdateUserSchema, req, res);
    if (!parsed) return;
    const {
      isVerifiedBadge,
      status,
      name,
      secretName,
      email,
      mobile,
      college,
      branch,
      semester,
      isActive,
    } = parsed;

    const dataToUpdate: any = {};
    if (typeof isVerifiedBadge === "boolean") {
      dataToUpdate.isVerifiedBadge = isVerifiedBadge;
    }
    if (typeof isActive === "boolean") {
      dataToUpdate.isActive = isActive;
    }
    if (status) {
      if (status === "active") {
        dataToUpdate.isActive = true;
      } else if (status === "suspended") {
        dataToUpdate.isActive = false;
      }
    }
    if (dataToUpdate.isActive === false) {
      dataToUpdate.tokenVersion = { increment: 1 };
    }
    if (name !== undefined) dataToUpdate.realName = name;
    if (secretName !== undefined) dataToUpdate.anonymousUsername = secretName;
    if (email !== undefined) dataToUpdate.email = email;
    if (mobile !== undefined) dataToUpdate.mobileNumber = mobile;
    if (college !== undefined) dataToUpdate.collegeName = college;
    if (branch !== undefined) dataToUpdate.branch = branch;
    if (semester !== undefined) dataToUpdate.yearSemester = semester;

    const user = await prisma.user.update({
      where: { id: userId },
      data: dataToUpdate,
      select: adminUserSelect,
    });
    invalidateAuthUser(user.id);

    if (typeof dataToUpdate.isActive === "boolean") {
      disconnectUserSockets(user.id, "Account status updated");
    }

    // If verified badge is granted, also approve any pending StudentVerification record
    if (isVerifiedBadge === true) {
      try {
        const ver = await prisma.studentVerification.findFirst({ where: { userId: user.id } });
        if (ver) {
          await prisma.studentVerification.update({
            where: { id: ver.id },
            data: { status: "Approved", reviewedAt: new Date() },
          });
        }
      } catch (_) {}
    }

    const mapped = {
      id: user.id,
      status: !user.isActive ? "suspended" : user.isVerifiedBadge ? "active" : "pending_verification",
      createdAt: user.createdAt.toISOString(),
      lastActiveAt: user.lastActiveAt.toISOString(),
      secretName: user.anonymousUsername,
      gender: user.gender ? user.gender.substring(0, 1) : "M",
      name: user.realName || user.anonymousUsername,
      semester: user.yearSemester || "1",
      branch: user.branch || "CS",
      college: user.collegeName || "Campus",
      mobile: user.mobileNumber || "",
      email: user.email,
      dob: user.dateOfBirth ? user.dateOfBirth.toISOString().split("T")[0] : "2000-01-01",
      hasIdPhoto: Boolean(user.studentIdPhotoKey),
      isSetupComplete: user.isSetupComplete,
      isVerifiedBadge: user.isVerifiedBadge,
      role: user.role,
    };

    return res.json(mapped);
  } catch (err: any) {
    return sendServerError(res, "admin_route", err);
  }
});

// DELETE /api/admin/users/:id — deletes B2 objects FIRST; returns 502 and keeps DB rows if B2 delete fails
adminRouter.delete("/users/:id", async (req: Request, res: Response) => {
  try {
    const userId = String(req.params.id);
    if (userId === req.user!.id) {
      return res.status(400).json({ error: "You cannot delete your own admin account." });
    }

    const [user, verifications] = await Promise.all([
      prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, role: true, studentIdPhotoKey: true },
      }),
      prisma.studentVerification.findMany({
        where: { userId },
        select: { studentIdPhotoKey: true },
      }),
    ]);

    if (!user) {
      return res.status(404).json({ error: "User not found." });
    }

    if (user.role === "Super Admin") {
      const superAdminCount = await prisma.user.count({
        where: { role: "Super Admin" },
      });
      if (superAdminCount <= 1) {
        return res.status(400).json({ error: "Cannot delete the last remaining Super Admin account." });
      }
    }

    const keysToDelete = Array.from(
      new Set(
        [
          user.studentIdPhotoKey,
          ...verifications.map((v) => v.studentIdPhotoKey),
        ].filter((k): k is string => Boolean(k))
      )
    );

    if (keysToDelete.length > 0) {
      if (!idPhotoStorage.isConfigured()) {
        return res.status(502).json({
          error: "Failed to delete stored ID photo. Account was not removed.",
        });
      }
      for (const key of keysToDelete) {
        try {
          await idPhotoStorage.deletePhoto(key);
        } catch {
          return res.status(502).json({
            error: "Failed to delete stored ID photo. Account was not removed.",
          });
        }
      }
    }

    await prisma.user.delete({
      where: { id: userId },
      select: { id: true },
    });
    invalidateAuthUser(userId);
    disconnectUserSockets(userId, "Account removed");
    await recordAuditLog({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: "user_deleted",
      targetType: "user",
      targetId: userId,
      type: "user",
    });
    return res.json({ success: true, id: userId });
  } catch {
    return res.status(500).json({ error: "Failed to delete user account." });
  }
});

// PATCH /api/admin/users/:id/status
adminRouter.patch("/users/:id/status", async (req: Request, res: Response) => {
  try {
    const userId = String(req.params.id);
    const parsed = parseBody(adminUserStatusSchema, req, res);
    if (!parsed) return;
    const { status } = parsed;
    const isActive = status === "active" || status === "Approved" || status === "approved";
    const user = await prisma.user.update({
      where: { id: userId },
      data: isActive ? { isActive } : { isActive, tokenVersion: { increment: 1 } },
    });
    invalidateAuthUser(user.id);
    if (!user.isActive) {
      disconnectUserSockets(user.id, "Account deactivated");
    }
    await recordAuditLog({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: user.isActive ? "user_reactivated" : "user_deactivated",
      targetType: "user",
      targetId: user.id,
      type: "user",
    });
    return res.json({ id: user.id, status, isActive: user.isActive });
  } catch (err: any) {
    return sendServerError(res, "admin_route", err);
  }
});

// POST /api/admin/users/:id/promote
adminRouter.post("/users/:id/promote", async (req: Request, res: Response) => {
  try {
    const userId = String(req.params.id);
    const parsed = parseBody(adminPromoteSchema, req, res);
    if (!parsed) return;
    const { isAdmin } = parsed;
    if (!isAdmin && userId === req.user!.id) {
      return res.status(400).json({ error: "You cannot demote your own admin account." });
    }
    if (!isAdmin) {
      const target = await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, role: true },
      });
      if (!target) {
        return res.status(404).json({ error: "User not found." });
      }
      if (target.role === "Super Admin") {
        const superAdminCount = await prisma.user.count({
          where: { role: "Super Admin" },
        });
        if (superAdminCount <= 1) {
          return res.status(400).json({ error: "Cannot demote the last remaining Super Admin account." });
        }
      }
    }
    await prisma.user.update({
      where: { id: userId },
      data: {
        role: isAdmin ? "Admin" : "User",
        tokenVersion: { increment: 1 },
      },
      select: { id: true },
    });
    invalidateAuthUser(userId);
    disconnectUserSockets(userId, "Account role updated");
    await recordAuditLog({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: isAdmin ? "user_promoted" : "user_demoted",
      targetType: "user",
      targetId: userId,
      type: "security",
    });
    return res.json({ success: true });
  } catch (err: any) {
    return sendServerError(res, "admin_route", err);
  }
});

// GET /api/admin/verifications & /api/admin/verifications/pending
const handleGetVerifications = async (req: Request, res: Response) => {
  try {
    const { status } = req.query;
    const where: any = {};
    if (status && status !== "All") {
      where.status = String(status);
    }

    const records = await prisma.studentVerification.findMany({
      where,
      include: { user: { select: adminUserSelect } },
      orderBy: { submittedAt: "desc" },
    });

    const mapped = records.map((r) => ({
      id: r.id,
      userId: r.userId,
      userRealName: r.user?.realName || r.user?.anonymousUsername || "Student",
      anonymousUsername: r.user?.anonymousUsername || "Anonymous",
      userEmail: r.user?.email || "",
      college: r.user?.collegeName || "Campus",
      branch: r.user?.branch || "CS",
      semester: r.user?.yearSemester || "1",
      hasIdPhoto: Boolean(r.studentIdPhotoKey || r.user?.studentIdPhotoKey),
      status: r.status,
      submittedAt: r.submittedAt.toISOString(),
      adminNotes: r.adminNotes || "",
    }));

    return res.json(mapped);
  } catch (err: any) {
    return sendServerError(res, "admin_verifications", err);
  }
};

adminRouter.get("/verifications", handleGetVerifications);
adminRouter.get("/verifications/pending", handleGetVerifications);

// GET /api/admin/verifications/:id/photo-url (admin-only, 5m presigned URL, no-store, never logged)
adminRouter.get("/verifications/:id/photo-url", async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const verificationId = String(req.params.id);
    const rec = await prisma.studentVerification.findUnique({
      where: { id: verificationId },
      select: {
        studentIdPhotoKey: true,
        user: { select: { studentIdPhotoKey: true } },
      },
    });
    const key = rec?.studentIdPhotoKey || rec?.user?.studentIdPhotoKey || null;
    if (!rec || !key) {
      return res.status(404).json({ error: "ID photo not available." });
    }
    if (!idPhotoStorage.isConfigured()) {
      return res.status(503).json({ error: "Object storage is temporarily unavailable." });
    }
    const signed = await idPhotoStorage.createAdminPresignedUrl(key);
    return res.json(signed);
  } catch {
    return res.status(502).json({ error: "Failed to generate photo URL." });
  }
});

// GET /api/admin/users/:id/photo-url (admin-only, 5m presigned URL, no-store, never logged)
adminRouter.get("/users/:id/photo-url", async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const userId = String(req.params.id);
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { studentIdPhotoKey: true },
    });
    if (!user || !user.studentIdPhotoKey) {
      return res.status(404).json({ error: "ID photo not available." });
    }
    if (!idPhotoStorage.isConfigured()) {
      return res.status(503).json({ error: "Object storage is temporarily unavailable." });
    }
    const signed = await idPhotoStorage.createAdminPresignedUrl(user.studentIdPhotoKey);
    return res.json(signed);
  } catch {
    return res.status(502).json({ error: "Failed to generate photo URL." });
  }
});

// PATCH /api/admin/verifications/:id
adminRouter.patch("/verifications/:id", async (req: Request, res: Response) => {
  try {
    const verificationId = String(req.params.id);
    const parsed = parseBody(adminVerificationPatchSchema, req, res);
    if (!parsed) return;
    const { status, adminNotes } = parsed;
    const isApproved = status === "Approved" || status === "approved";
    const verification = await prisma.studentVerification.update({
      where: { id: verificationId },
      data: {
        status: isApproved ? "Approved" : "Rejected",
        adminNotes: adminNotes || null,
        reviewedAt: new Date(),
      },
      include: { user: { select: adminUserSelect } },
    });

    if (isApproved) {
      await prisma.user.update({
        where: { id: verification.userId },
        data: { isVerifiedBadge: true },
        select: { id: true },
      });
      invalidateAuthUser(verification.userId);
    }

    await recordAuditLog({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: isApproved ? "verification_approved" : "verification_rejected",
      targetType: "verification",
      targetId: verification.id,
      type: "user",
    });

    return res.json({ success: true, verification });
  } catch (err: any) {
    return sendServerError(res, "admin_route", err);
  }
});

// POST /api/admin/verifications/review
adminRouter.post("/verifications/review", async (req: Request, res: Response) => {
  try {
    const parsed = parseBody(adminVerificationReviewSchema, req, res);
    if (!parsed) return;
    const { verificationId, status, adminNotes } = parsed;
    const verification = await prisma.studentVerification.findUnique({
      where: { id: verificationId },
    });
    if (!verification) return res.status(404).json({ error: "Verification not found." });

    const isApproved = status === "Approved" || status === "approved";
    await prisma.studentVerification.update({
      where: { id: verificationId },
      data: {
        status: isApproved ? "Approved" : "Rejected",
        adminNotes: adminNotes || null,
        reviewedAt: new Date(),
      },
    });

    if (isApproved) {
      await prisma.user.update({
        where: { id: verification.userId },
        data: { isVerifiedBadge: true },
      });
      invalidateAuthUser(verification.userId);
    }

    await recordAuditLog({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: isApproved ? "verification_approved" : "verification_rejected",
      targetType: "verification",
      targetId: verificationId,
      type: "user",
    });

    return res.json({ success: true });
  } catch (err: any) {
    return sendServerError(res, "admin_route", err);
  }
});

// GET /api/admin/activity-log
adminRouter.get("/activity-log", async (_req: Request, res: Response) => {
  try {
    const logs = await getRecentAuditLogs(50);
    return res.json(logs);
  } catch (err: any) {
    return sendServerError(res, "admin_activity_log", err);
  }
});

// GET /api/admin/confessions
adminRouter.get("/confessions", async (req: Request, res: Response) => {
  try {
    const { status } = req.query;
    const where: any = {};
    if (status) where.status = String(status);

    const confessions = await prisma.confession.findMany({
      where,
      include: {
        author: { select: publicAuthorSelect },
        likes: { select: { userId: true } },
      },
      orderBy: { createdAt: "desc" },
    });

    const mapped = confessions.map((c) => ({
      id: c.id,
      status: c.status,
      reportCount: c.reportCount,
      author: c.author?.anonymousUsername || "Anonymous",
      time: c.createdAt.toISOString(),
      content: c.content,
      likes: c.likes.length,
      likedByMe: false,
      isRequested: false,
      type: c.type,
      targetPerson: c.targetPerson,
      isPinned: c.isPinned,
    }));

    return res.json({ confessions: mapped, total: mapped.length });
  } catch (err: any) {
    return sendServerError(res, "admin_confessions", err);
  }
});

// PATCH /api/admin/confessions/:id/moderate
adminRouter.patch("/confessions/:id/moderate", async (req: Request, res: Response) => {
  try {
    const confId = String(req.params.id);
    const parsed = parseBody(adminModerateConfessionSchema, req, res);
    if (!parsed) return;
    const { status } = parsed;
    const conf = await prisma.confession.update({
      where: { id: confId },
      data: { status },
    });
    invalidatePublicFeedCache();
    await recordAuditLog({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: `confession_moderated_${status}`,
      targetType: "confession",
      targetId: conf.id,
      type: "content",
    });
    return res.json(conf);
  } catch (err: any) {
    return sendServerError(res, "admin_route", err);
  }
});

// GET /api/admin/reports
adminRouter.get("/reports", async (req: Request, res: Response) => {
  try {
    const reports = await prisma.report.findMany({
      include: {
        reporter: { select: { id: true, anonymousUsername: true, avatarUrl: true } },
      },
      orderBy: { createdAt: "desc" },
    });
    const mapped = reports.map((r) => ({
      id: r.id,
      fromUser: r.reporter?.anonymousUsername || "Anonymous",
      avatarUrl: r.reporter?.avatarUrl || null,
      status: r.status,
      reason: r.reason,
      timestamp: r.createdAt.toISOString(),
    }));
    return res.json({ requests: mapped, total: mapped.length });
  } catch (err: any) {
    return sendServerError(res, "admin_reports", err);
  }
});

// GET /api/admin/chats — capped: returns latest message and message count per thread (not full history)
adminRouter.get("/chats", async (req: Request, res: Response) => {
  try {
    const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : 50;
    const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.floor(rawLimit))) : 50;
    const rooms = await prisma.chatRoom.findMany({
      include: {
        user1: { select: adminChatParticipantSelect },
        user2: { select: adminChatParticipantSelect },
        _count: { select: { messages: true } },
        messages: {
          include: { sender: { select: adminChatParticipantSelect } },
          orderBy: { sentAt: "desc" },
          take: 1,
        },
      },
      orderBy: { createdAt: "desc" },
      take: limit,
    });

    const threads = rooms.map(toAdminChatThreadDto);
    return res.json({ threads, total: threads.length });
  } catch (err: any) {
    return sendServerError(res, "admin_chats", err);
  }
});

// GET & PATCH /api/admin/settings (not yet backed by persistent config)
adminRouter.get("/settings", (_req: Request, res: Response) => {
  return res.status(501).json({ error: "Not available yet" });
});

adminRouter.patch("/settings", (_req: Request, res: Response) => {
  return res.status(501).json({ error: "Not available yet" });
});

// POST /api/admin/users
adminRouter.post("/users", async (req: Request, res: Response) => {
  try {
    const parsed = parseBody(adminCreateUserSchema, req, res);
    if (!parsed) return;
    const { secretName, name, email, semester, mobile, gender, dob, isVerifiedBadge } = parsed;
    const randomPasswordHash = await bcrypt.hash(crypto.randomBytes(32).toString("base64url"), 10);
    const user = await prisma.user.create({
      data: {
        anonymousUsername: secretName || `User_${Date.now().toString(36)}`,
        realName: name || "New User",
        email: email || `user_${Date.now()}@finding.app`,
        passwordHash: randomPasswordHash,
        yearSemester: semester || "1",
        mobileNumber: mobile || "",
        gender: gender || "M",
        dateOfBirth: dob ? new Date(dob) : new Date("2000-01-01"),
        isVerifiedBadge: Boolean(isVerifiedBadge),
        isSetupComplete: true,
        isActive: true,
      },
    });

    return res.status(201).json({
      id: user.id,
      status: "active",
      createdAt: user.createdAt.toISOString(),
      lastActiveAt: user.lastActiveAt.toISOString(),
      secretName: user.anonymousUsername,
      gender: user.gender,
      name: user.realName,
      semester: user.yearSemester,
      mobile: user.mobileNumber,
      email: user.email,
      dob: user.dateOfBirth?.toISOString().split("T")[0] || "2000-01-01",
      hasIdPhoto: false,
      isSetupComplete: true,
      isVerifiedBadge: user.isVerifiedBadge,
    });
  } catch (err: any) {
    return sendServerError(res, "admin_route", err);
  }
});

// POST /api/admin/confessions/admin-post
adminRouter.post("/confessions/admin-post", async (req: Request, res: Response) => {
  try {
    const parsed = parseBody(adminPostConfessionSchema, req, res);
    if (!parsed) return;
    const { content, type, targetPerson } = parsed;
    const authorId = req.user!.id;

    const conf = await prisma.confession.create({
      data: {
        authorId,
        content: content || "",
        type: type || "public",
        targetPerson: targetPerson || null,
        isPinned: true,
        isApproved: true,
        status: "visible",
      },
    });
    invalidatePublicFeedCache();

    return res.status(201).json({
      id: conf.id,
      status: "visible",
      reportCount: 0,
      author: "👑 Official Admin",
      time: conf.createdAt.toISOString(),
      content: conf.content,
      likes: 0,
      likedByMe: false,
      isRequested: false,
      type: conf.type,
      targetPerson: conf.targetPerson,
      isPinned: true,
    });
  } catch (err: any) {
    return sendServerError(res, "admin_route", err);
  }
});

// DELETE /api/admin/confessions/:id
adminRouter.delete("/confessions/:id", async (req: Request, res: Response) => {
  try {
    const confId = String(req.params.id);
    await prisma.confession.delete({ where: { id: confId } });
    invalidatePublicFeedCache();
    await recordAuditLog({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: "confession_deleted",
      targetType: "confession",
      targetId: confId,
      type: "content",
    });
    return res.json({ success: true });
  } catch (err: any) {
    return sendServerError(res, "admin_route", err);
  }
});

// POST /api/admin/confessions/purge
adminRouter.post("/confessions/purge", async (req: Request, res: Response) => {
  try {
    const hidden = await prisma.confession.findMany({
      where: { OR: [{ status: "hidden" }, { status: "removed" }] },
    });
    for (const c of hidden) {
      await prisma.confession.delete({ where: { id: c.id } });
    }
    if (hidden.length > 0) {
      invalidatePublicFeedCache();
    }
    await recordAuditLog({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: "confessions_purged",
      targetType: "confession",
      targetId: `count:${hidden.length}`,
      type: "content",
    });
    return res.json({ purgedCount: hidden.length });
  } catch (err: any) {
    return sendServerError(res, "admin_route", err);
  }
});

// GET /api/admin/interaction-requests
adminRouter.get("/interaction-requests", async (req: Request, res: Response) => {
  try {
    const requests = await prisma.interactionRequest.findMany({
      include: {
        targetUser: { select: publicAuthorSelect },
        confessor: { select: publicAuthorSelect },
        confession: { select: { content: true } },
      },
      orderBy: { createdAt: "desc" },
    });
    const mapped = requests.map((r: any) => ({
      id: r.id,
      fromUser: r.targetUser?.anonymousUsername || "Anonymous",
      toUser: r.confessor?.anonymousUsername || "Author",
      confessionContent: r.confession?.content || "",
      status: r.confessorAction.toLowerCase(),
      createdAt: r.createdAt.toISOString(),
    }));
    return res.json({ requests: mapped, total: mapped.length });
  } catch (err: any) {
    return sendServerError(res, "admin_interaction_requests", err);
  }
});

// POST /api/admin/interaction-requests/:id/approve
adminRouter.post("/interaction-requests/:id/approve", async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id);
    await prisma.interactionRequest.update({
      where: { id },
      data: { confessorAction: "Accepted" },
    });
    return res.json({ success: true });
  } catch (err: any) {
    return sendServerError(res, "admin_route", err);
  }
});

// POST /api/admin/interaction-requests/:id/decline
adminRouter.post("/interaction-requests/:id/decline", async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id);
    await prisma.interactionRequest.update({
      where: { id },
      data: { confessorAction: "Declined" },
    });
    return res.json({ success: true });
  } catch (err: any) {
    return sendServerError(res, "admin_route", err);
  }
});

// DELETE /api/admin/interaction-requests/:id
adminRouter.delete("/interaction-requests/:id", async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id);
    await prisma.interactionRequest.delete({ where: { id } });
    return res.json({ success: true });
  } catch (err: any) {
    return sendServerError(res, "admin_route", err);
  }
});

// POST /api/admin/chats/:threadId/messages
adminRouter.post("/chats/:threadId/messages", async (req: Request, res: Response) => {
  try {
    const threadId = String(req.params.threadId);
    const parsed = parseBody(adminChatMessageSchema, req, res);
    if (!parsed) return;
    const { text } = parsed;
    const senderId = req.user!.id;

    await prisma.chatMessage.create({
      data: {
        chatRoomId: threadId,
        senderId,
        content: `[ADMIN NOTICE]: ${text}`,
        sentAt: new Date(),
      },
    });

    const thread = await prisma.chatRoom.findUnique({
      where: { id: threadId },
      include: {
        user1: { select: adminChatParticipantSelect },
        user2: { select: adminChatParticipantSelect },
        messages: {
          include: { sender: { select: adminChatParticipantSelect } },
          orderBy: { sentAt: "asc" },
        },
      },
    });

    if (!thread) {
      return res.status(404).json({ error: "Chat room not found." });
    }

    return res.json(toAdminChatThreadDto(thread));
  } catch (err: any) {
    return sendServerError(res, "admin_route", err);
  }
});

// PATCH /api/admin/chats/:threadId/status
adminRouter.patch("/chats/:threadId/status", async (req: Request, res: Response) => {
  try {
    const threadId = String(req.params.threadId);
    const parsed = parseBody(adminChatStatusSchema, req, res);
    if (!parsed) return;
    const { status } = parsed;
    const room = await prisma.chatRoom.update({
      where: { id: threadId },
      data: { isActive: status === "active" },
      include: {
        user1: { select: adminChatParticipantSelect },
        user2: { select: adminChatParticipantSelect },
        messages: {
          include: { sender: { select: adminChatParticipantSelect } },
          orderBy: { sentAt: "asc" },
        },
      },
    });
    if (!room.isActive) {
      invalidateRoom(room.id);
    }
    await recordAuditLog({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: room.isActive ? "chat_unfrozen" : "chat_frozen",
      targetType: "chat",
      targetId: room.id,
      type: "security",
    });
    return res.json(toAdminChatThreadDto(room));
  } catch (err: any) {
    return sendServerError(res, "admin_route", err);
  }
});

// GET, POST & PATCH /api/admin/staff (not yet backed by separate RBAC store)
adminRouter.get("/staff", (_req: Request, res: Response) => {
  return res.status(501).json({ error: "Not available yet" });
});

adminRouter.post("/staff", (_req: Request, res: Response) => {
  return res.status(501).json({ error: "Not available yet" });
});

adminRouter.patch("/staff/:id/status", (_req: Request, res: Response) => {
  return res.status(501).json({ error: "Not available yet" });
});

// GET /api/admin/audit-logs
adminRouter.get("/audit-logs", async (_req: Request, res: Response) => {
  try {
    const logs = await getRecentAuditLogs(50);
    return res.json(logs);
  } catch (err: any) {
    return sendServerError(res, "admin_audit_logs", err);
  }
});

