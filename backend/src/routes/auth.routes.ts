import { Router, Request, Response } from "express";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { OAuth2Client } from "google-auth-library";
import { env } from "../config/env";
import { prisma } from "../prisma";
import { authenticateJwt, requireVerified, JWT_SECRET } from "../middleware/auth";
import { publicUserSelect, selfProfileSelect } from "../db/userSelects";
import { defaultEmailService } from "../services/email/emailService";
import { disconnectUserSockets } from "../websocket/chatHub";
import { invalidateAuthUser } from "../services/authUserCache";
import {
  defaultOtpService,
  buildOtpEmail,
  OTP_TTL_MINUTES,
} from "../services/otpService";
import {
  normalizeEmailForDelivery,
  isValidEmailFormat,
  isDisposableEmailDomain,
  findUserByCanonicalEmail,
} from "../utils/email";
import { resolveClientIp } from "../utils/clientIp";
import { requireJsonContentType } from "../utils/idPhoto";
import { idPhotoStorage, validateAndReencodeIdPhoto } from "../services/idPhotoStorage";
import { requireTurnstile, honeypotCheck, minFillTimeCheck } from "../services/turnstile";
import { sendServerError } from "../utils/errorHandler";
import {
  parseBody,
  registerSchema,
  loginSchema,
  emailOnlySchema,
  verifyOtpSchema,
  resetPasswordSchema,
  googleAuthSchema,
} from "../validation/schemas";
import {
  loginIpLimiter,
  loginEmailIpLimiter,
  loginEmailLimiter,
  registerIpLimiter,
  registerEmailLimiter,
  otpSendIpLimiter,
  otpVerifyIpLimiter,
  otpVerifyEmailIpLimiter,
  otpVerifyEmailLimiter,
  resetPasswordIpLimiter,
  resetPasswordEmailLimiter,
  turnstileFallbackIpLimiter,
  turnstileFallbackEmailLimiter,
  authIpSafetyLimiter,
  uploadIdUserLimiter,
} from "../middleware/rateLimiters";

const turnstileFallbackLimiters = [turnstileFallbackIpLimiter, turnstileFallbackEmailLimiter];

export const authRouter = Router();

const GENERIC_OTP_SENT_MESSAGE =
  "If this email can be registered, a verification code has been sent. Please check your inbox and spam folder.";
const MIN_PASSWORD_LENGTH = 8;
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(crypto.randomBytes(32).toString("hex"), 10);

const generateToken = (user: any) => {
  const role = user.role || "User";
  const isAdmin = role === "Admin" || role === "Super Admin";
  const tv = typeof user.tokenVersion === "number" && Number.isInteger(user.tokenVersion)
    ? user.tokenVersion
    : 0;
  return jwt.sign(
    {
      uid: user.id,
      id: user.id,
      sub: user.id,
      email: user.email,
      mystery_name: user.anonymousUsername,
      mysteryName: user.anonymousUsername,
      role,
      tv,
    },
    JWT_SECRET,
    { algorithm: "HS256", expiresIn: isAdmin ? "12h" : "7d" }
  );
};

// POST /api/auth/register
authRouter.post("/register", registerIpLimiter, registerEmailLimiter, honeypotCheck, minFillTimeCheck, requireTurnstile("fallback", undefined, turnstileFallbackLimiters), async (req: Request, res: Response) => {
  try {
    const parsed = parseBody(registerSchema, req, res);
    if (!parsed) return;
    const {
      mysteryName,
      email,
      password,
      gender,
      dateOfBirth,
      realName,
      college,
      yearSemester,
      branch,
      mobileNumber,
      capturedIdImage,
      studentIdPhotoUrl,
      avatarUrl,
      bio,
      interests,
      emailVerificationToken,
    } = parsed;

    const cleanEmail = normalizeEmailForDelivery(email);
    if (!cleanEmail || !isValidEmailFormat(cleanEmail)) {
      return res.status(400).json({ error: "A valid email address is required." });
    }
    if (isDisposableEmailDomain(cleanEmail)) {
      return res.status(400).json({ error: "Please use a permanent email address." });
    }
    if (!password || typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.` });
    }

    // Server-side verification proof check (single-use, exact email match, domain-separated key)
    const proofValid = defaultOtpService.consumeVerificationProof(
      emailVerificationToken,
      "email_verified",
      cleanEmail
    );
    if (!proofValid) {
      return res.status(403).json({ error: "Email verification is required." });
    }

    // Check canonical email uniqueness (handles Gmail dots & +tag aliases)
    const existingEmail = await findUserByCanonicalEmail(prisma, cleanEmail, { id: true });

    if (existingEmail) {
      return res.status(400).json({
        error: "An account with this email address already exists. Please sign in instead.",
      });
    }

    // Check if mobile number already exists
    if (mobileNumber && mobileNumber.trim()) {
      const cleanMobile = mobileNumber.trim();
      const existingMobile = await prisma.user.findFirst({
        where: { mobileNumber: cleanMobile },
      });

      if (existingMobile) {
        return res.status(400).json({
          error: "An account with this mobile number already exists. Please sign in or use a different number.",
        });
      }
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);
    const idPhoto = capturedIdImage || studentIdPhotoUrl || null;
    let photoKey: string | null = null;
    if (idPhoto) {
      const processed = await validateAndReencodeIdPhoto(idPhoto);
      if (!processed.ok) {
        return res.status(processed.status).json({ error: processed.error });
      }
      if (!idPhotoStorage.isConfigured()) {
        return res.status(503).json({ error: "ID photo storage is temporarily unavailable." });
      }
      photoKey = await idPhotoStorage.uploadProcessedPhoto(processed.buffer);
    }

    const user = await prisma.user.create({
      data: {
        anonymousUsername: mysteryName || `Anon_${Date.now().toString(36)}`,
        email: cleanEmail,
        passwordHash,
        gender: gender || "Male",
        dateOfBirth: dateOfBirth ? new Date(dateOfBirth) : new Date("2002-01-15"),
        realName: realName || "",
        collegeName: college || "Arya (MAIN), kukas",
        branch: branch || "CS",
        yearSemester: yearSemester || "1",
        mobileNumber: mobileNumber ? mobileNumber.trim() : "",
        bio: bio || (interests ? (Array.isArray(interests) ? interests.join(", ") : String(interests)) : ""),
        studentIdPhotoKey: photoKey,
        studentIdPhotoUrl: null,
        avatarUrl: avatarUrl || null,
        isSetupComplete: true,
      },
    });

    // Auto-create Student Verification record
    if (photoKey) {
      try {
        await prisma.studentVerification.create({
          data: {
            userId: user.id,
            studentIdPhotoKey: photoKey,
            studentIdPhotoUrl: null,
            status: "Pending",
          },
        });
      } catch (_) {}
    }

    const token = generateToken(user);

    return res.json({
      accessToken: token,
      token,
      user: {
        id: user.id,
        name: user.realName || user.anonymousUsername,
        secretName: user.anonymousUsername,
        email: user.email,
        semester: user.yearSemester,
        mobile: user.mobileNumber,
        gender: user.gender,
        hasIdPhoto: Boolean(user.studentIdPhotoKey),
        isVerifiedBadge: user.isVerifiedBadge,
        college: user.collegeName,
        branch: user.branch,
      },
    });
  } catch (err: any) {
    return sendServerError(res, "auth_register", err);
  }
});

// POST /api/auth/login
authRouter.post("/login", loginIpLimiter, loginEmailIpLimiter, loginEmailLimiter, honeypotCheck, requireTurnstile("open"), async (req: Request, res: Response) => {
  try {
    const parsed = parseBody(loginSchema, req, res);
    if (!parsed) return;
    const { email, password } = parsed;

    const rawInput = email.trim();
    const loginSelect = {
      id: true,
      email: true,
      passwordHash: true,
      anonymousUsername: true,
      realName: true,
      yearSemester: true,
      mobileNumber: true,
      gender: true,
      studentIdPhotoKey: true,
      isVerifiedBadge: true,
      collegeName: true,
      branch: true,
      role: true,
      tokenVersion: true,
      isActive: true,
    };

    let user: any = null;
    if (rawInput.includes("@")) {
      user = await findUserByCanonicalEmail(prisma, rawInput, loginSelect);
    } else {
      user = await prisma.user.findFirst({
        where: { anonymousUsername: rawInput },
        select: loginSelect,
      });
    }

    // Always run bcrypt.compare (dummy hash when user missing) to keep timing uniform.
    const hashToCompare = user?.passwordHash || DUMMY_PASSWORD_HASH;
    const isValid = await bcrypt.compare(password, hashToCompare);
    if (!user || !isValid) {
      return res.status(401).json({ error: "Invalid email or password." });
    }

    // Check isActive ONLY after password verification succeeds (no account enumeration).
    if (!user.isActive) {
      return res.status(403).json({ error: "Account is deactivated." });
    }

    // Non-blocking activity timestamp update (never delays login response).
    prisma.user
      .update({
        where: { id: user.id },
        data: { lastActiveAt: new Date() },
        select: { id: true },
      })
      .catch(() => {});

    const token = generateToken(user);

    return res.json({
      accessToken: token,
      token,
      user: {
        id: user.id,
        name: user.realName || user.anonymousUsername,
        secretName: user.anonymousUsername,
        mysteryName: user.anonymousUsername,
        email: user.email,
        semester: user.yearSemester,
        mobile: user.mobileNumber,
        gender: user.gender,
        hasIdPhoto: Boolean(user.studentIdPhotoKey),
        isVerifiedBadge: user.isVerifiedBadge,
        college: user.collegeName,
        branch: user.branch,
      },
    });
  } catch (err: any) {
    return sendServerError(res, "auth_login", err);
  }
});

// POST /api/auth/google — smart Google Sign-In (login if exists, else return email verification proof)
authRouter.post("/google", authIpSafetyLimiter, loginIpLimiter, async (req: Request, res: Response) => {
  try {
    if (!env.GOOGLE_CLIENT_ID) {
      return res.status(503).json({ error: "Google Sign-In is not configured." });
    }

    const parsed = parseBody(googleAuthSchema, req, res);
    if (!parsed) return;

    const googleClient = new OAuth2Client(env.GOOGLE_CLIENT_ID);
    let payload: any;
    try {
      const ticket = await googleClient.verifyIdToken({
        idToken: parsed.idToken,
        audience: env.GOOGLE_CLIENT_ID,
      });
      payload = ticket.getPayload();
    } catch {
      return res.status(401).json({ error: "Invalid or expired Google credential." });
    }

    if (!payload?.email || payload.email_verified !== true) {
      return res.status(401).json({ error: "Google account email is not verified." });
    }

    const cleanEmail = normalizeEmailForDelivery(String(payload.email));
    if (!cleanEmail || !isValidEmailFormat(cleanEmail)) {
      return res.status(401).json({ error: "Invalid Google email address." });
    }

    const userSelect = {
      id: true,
      email: true,
      anonymousUsername: true,
      realName: true,
      yearSemester: true,
      mobileNumber: true,
      gender: true,
      studentIdPhotoKey: true,
      isVerifiedBadge: true,
      collegeName: true,
      branch: true,
      role: true,
      tokenVersion: true,
      isActive: true,
    };

    const user = await findUserByCanonicalEmail(prisma, cleanEmail, userSelect);
    if (user) {
      if (!user.isActive) {
        return res.status(403).json({ error: "Account is deactivated." });
      }
      // Non-blocking activity timestamp update (never delays Google sign-in response).
      prisma.user
        .update({
          where: { id: user.id },
          data: { lastActiveAt: new Date() },
          select: { id: true },
        })
        .catch(() => {});

      const token = generateToken(user);
      return res.json({
        mode: "login",
        accessToken: token,
        token,
        user: {
          id: user.id,
          name: user.realName || user.anonymousUsername,
          secretName: user.anonymousUsername,
          mysteryName: user.anonymousUsername,
          email: user.email,
          semester: user.yearSemester,
          mobile: user.mobileNumber,
          gender: user.gender,
          hasIdPhoto: Boolean(user.studentIdPhotoKey),
          isVerifiedBadge: user.isVerifiedBadge,
          college: user.collegeName,
          branch: user.branch,
        },
      });
    }

    // Account does NOT exist yet: never auto-create; issue single-use email proof for onboarding.
    const emailVerificationToken = defaultOtpService.issueVerificationProof(
      "email_verified",
      cleanEmail
    );
    return res.json({
      mode: "register",
      email: cleanEmail,
      emailVerificationToken,
    });
  } catch (err: any) {
    return sendServerError(res, "auth_google", err);
  }
});

// GET /api/auth/me
authRouter.get("/me", authenticateJwt, async (req: Request, res: Response) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user!.id },
      select: selfProfileSelect,
    });

    if (!user) return res.status(404).json({ error: "User not found." });

    return res.json({
      id: user.id,
      name: user.realName || user.anonymousUsername,
      secretName: user.anonymousUsername,
      email: user.email,
      semester: user.yearSemester,
      mobile: user.mobileNumber,
      gender: user.gender,
      hasIdPhoto: Boolean(user.studentIdPhotoKey),
      isVerifiedBadge: user.isVerifiedBadge,
      college: user.collegeName,
      branch: user.branch,
    });
  } catch (err: any) {
    return sendServerError(res, "auth_me", err);
  }
});

// POST /api/auth/send-email-verification (alias: /send-otp)
const handleSendEmailVerification = async (req: Request, res: Response) => {
  try {
    const parsed = parseBody(emailOnlySchema, req, res);
    if (!parsed) return;
    const cleanEmail = normalizeEmailForDelivery(parsed.email);
    if (!cleanEmail || !isValidEmailFormat(cleanEmail)) {
      return res.status(400).json({ error: "A valid email address is required." });
    }
    if (isDisposableEmailDomain(cleanEmail)) {
      return res.status(400).json({ error: "Please use a permanent email address." });
    }

    const clientIp = resolveClientIp(req);
    const limit = defaultOtpService.checkSendLimits("email_verified", cleanEmail, clientIp);
    if (!limit.allowed) {
      res.setHeader("Retry-After", String(limit.retryAfterSeconds));
      return res.status(429).json({ error: limit.message });
    }

    if (!defaultEmailService.hasProviders()) {
      return res.status(503).json({ error: "Verification is temporarily unavailable. Please try again later." });
    }

    // Record attempt for rate-limiting before branch so timing/limits stay uniform
    defaultOtpService.recordSendAttempt("email_verified", cleanEmail, clientIp);

    const existingUser = await findUserByCanonicalEmail(prisma, cleanEmail, { id: true });
    if (existingUser) {
      // Never reveal whether an email is already registered
      return res.json({
        success: true,
        message: GENERIC_OTP_SENT_MESSAGE,
        expiresInMinutes: OTP_TTL_MINUTES,
      });
    }

    const otp = defaultOtpService.createOtp("email_verified", cleanEmail);
    const emailPayload = buildOtpEmail(otp, "email_verified");
    const sendResult = await defaultEmailService.sendOtpEmail({
      to: cleanEmail,
      ...emailPayload,
    });

    if (!sendResult.ok) {
      defaultOtpService.deleteOtp("email_verified", cleanEmail);
      if (sendResult.budgetExhausted) {
        return res.status(503).json({
          error: "Verification is temporarily busy, please try again later",
        });
      }
      return res.status(503).json({
        error: "Verification is temporarily unavailable. Please try again later.",
      });
    }

    return res.json({
      success: true,
      message: GENERIC_OTP_SENT_MESSAGE,
      expiresInMinutes: OTP_TTL_MINUTES,
    });
  } catch {
    return res.status(500).json({ error: "Failed to send verification code." });
  }
};

authRouter.post("/send-email-verification", otpSendIpLimiter, honeypotCheck, minFillTimeCheck, requireTurnstile("fallback", undefined, turnstileFallbackLimiters), handleSendEmailVerification);
authRouter.post("/send-otp", otpSendIpLimiter, honeypotCheck, minFillTimeCheck, requireTurnstile("fallback", undefined, turnstileFallbackLimiters), handleSendEmailVerification);

// POST /api/auth/verify-email-otp
authRouter.post("/verify-email-otp", otpVerifyIpLimiter, otpVerifyEmailIpLimiter, otpVerifyEmailLimiter, async (req: Request, res: Response) => {
  try {
    const parsed = parseBody(verifyOtpSchema, req, res);
    if (!parsed) return;
    const cleanEmail = normalizeEmailForDelivery(parsed.email);
    const otp = parsed.otp;
    if (!cleanEmail || !isValidEmailFormat(cleanEmail) || !otp) {
      return res.status(400).json({ error: "Email and verification code are required." });
    }

    const result = defaultOtpService.verifyOtp("email_verified", cleanEmail, String(otp));
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }

    const emailVerificationToken = defaultOtpService.issueVerificationProof(
      "email_verified",
      cleanEmail
    );

    return res.json({
      success: true,
      verified: true,
      emailVerificationToken,
      message: "Email successfully verified!",
    });
  } catch {
    return res.status(500).json({ error: "Failed to verify code." });
  }
});

// GET /api/auth/profile/:username
authRouter.get("/profile/:username", authenticateJwt, requireVerified, async (req: Request, res: Response) => {
  try {
    const rawUsername = decodeURIComponent(String(req.params.username || "")).replace(/^@/, "").trim();
    const user = await prisma.user.findFirst({
      where: {
        OR: [
          { anonymousUsername: { equals: rawUsername, mode: "insensitive" } },
          { id: rawUsername },
        ],
      },
      select: {
        ...publicUserSelect,
        _count: {
          select: { confessions: true, confessionLikes: true },
        },
      },
    });

    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    let interests: string[] = [];
    if (user.bio && user.bio.includes(",")) {
      interests = user.bio.split(",").map((s) => s.trim()).filter(Boolean);
    } else if (user.bio && user.bio.trim()) {
      interests = [user.bio.trim()];
    } else {
      const b = (user.branch || "").toUpperCase();
      if (b.includes("CS") || b.includes("IT") || b.includes("AI")) {
        interests = ["Coding", "Gaming", "Night Walks", "AI Tech", "Music"];
      } else if (b.includes("EE") || b.includes("EC")) {
        interests = ["Robotics", "Lo-Fi Music", "Coffee", "Chess", "Anime"];
      } else if (b.includes("ME") || b.includes("CIVIL")) {
        interests = ["Fitness", "Gym", "Travel", "Cars", "Football"];
      } else {
        interests = ["Music", "Photography", "Midnight Talks", "Reading", "Poetry"];
      }
    }

    return res.json({
      id: user.id,
      anonymousUsername: user.anonymousUsername,
      name: user.anonymousUsername,
      avatarUrl: user.avatarUrl || `https://api.dicebear.com/7.x/fun-emoji/svg?seed=${user.anonymousUsername}&backgroundColor=ffd5dc`,
      collegeName: user.collegeName || "Arya (MAIN), kukas",
      branch: user.branch || "CS",
      yearSemester: user.yearSemester || "1",
      interests,
      storiesCount: user._count.confessions,
      likesReceived: user._count.confessionLikes,
      joinedAt: user.createdAt,
    });
  } catch (err: any) {
    return sendServerError(res, "auth_profile_username", err);
  }
});

// POST /api/auth/upload-id
authRouter.post("/upload-id", authIpSafetyLimiter, authenticateJwt, uploadIdUserLimiter, requireJsonContentType, async (req: Request, res: Response) => {
  try {
    const { capturedIdImage, studentIdPhotoUrl } = req.body ?? {};
    const processed = await validateAndReencodeIdPhoto(capturedIdImage || studentIdPhotoUrl);
    if (!processed.ok) {
      return res.status(processed.status).json({ error: processed.error });
    }

    if (!idPhotoStorage.isConfigured()) {
      return res.status(503).json({ error: "ID photo storage is temporarily unavailable." });
    }

    // Always bind upload strictly to the verified JWT subject; never trust body email/mysteryName.
    const userId = req.user!.id;
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });

    if (!user) {
      return res.status(404).json({ error: "User account not found." });
    }

    const photoKey = await idPhotoStorage.uploadProcessedPhoto(processed.buffer);

    // Store only the random object key (never base64 data URLs)
    await prisma.user.update({
      where: { id: user.id },
      data: { studentIdPhotoKey: photoKey, studentIdPhotoUrl: null },
      select: { id: true },
    });

    // Create or update StudentVerification record
    const existingVer = await prisma.studentVerification.findFirst({
      where: { userId: user.id },
      select: { id: true },
    });

    if (existingVer) {
      await prisma.studentVerification.update({
        where: { id: existingVer.id },
        data: {
          studentIdPhotoKey: photoKey,
          studentIdPhotoUrl: null,
          studentIdPhotoDeletedAt: null,
          status: "Pending",
          submittedAt: new Date(),
        },
        select: { id: true },
      });
    } else {
      await prisma.studentVerification.create({
        data: {
          userId: user.id,
          studentIdPhotoKey: photoKey,
          studentIdPhotoUrl: null,
          status: "Pending",
        },
        select: { id: true },
      });
    }

    return res.json({
      success: true,
      hasIdPhoto: true,
      message: "ID photo submitted successfully for verification.",
    });
  } catch {
    return res.status(500).json({ error: "Failed to submit ID photo." });
  }
});

const GENERIC_RESET_SENT_MESSAGE =
  "If an account exists for this email, a password reset code has been sent. Please check your inbox and spam folder.";

// POST /api/auth/forgot-password
authRouter.post("/forgot-password", otpSendIpLimiter, honeypotCheck, requireTurnstile("fallback", undefined, turnstileFallbackLimiters), async (req: Request, res: Response) => {
  try {
    const parsed = parseBody(emailOnlySchema, req, res);
    if (!parsed) return;
    const cleanEmail = normalizeEmailForDelivery(parsed.email);
    if (!cleanEmail || !isValidEmailFormat(cleanEmail)) {
      return res.status(400).json({ error: "A valid email address is required." });
    }

    const clientIp = resolveClientIp(req);
    const limit = defaultOtpService.checkSendLimits("password_reset", cleanEmail, clientIp);
    if (!limit.allowed) {
      res.setHeader("Retry-After", String(limit.retryAfterSeconds));
      return res.status(429).json({ error: limit.message });
    }

    if (!defaultEmailService.hasProviders()) {
      return res.status(503).json({
        error: "Password reset service is temporarily unavailable. Please try again later.",
      });
    }

    defaultOtpService.recordSendAttempt("password_reset", cleanEmail, clientIp);

    const existingUser = await findUserByCanonicalEmail(prisma, cleanEmail, {
      id: true,
      email: true,
      isActive: true,
    });
    if (!existingUser || !existingUser.isActive) {
      // Uniform response regardless of whether account exists or is active
      return res.json({
        success: true,
        message: GENERIC_RESET_SENT_MESSAGE,
        expiresInMinutes: OTP_TTL_MINUTES,
      });
    }

    const otp = defaultOtpService.createOtp("password_reset", cleanEmail);
    const emailPayload = buildOtpEmail(otp, "password_reset");
    const sendResult = await defaultEmailService.sendOtpEmail({
      to: cleanEmail,
      ...emailPayload,
    });

    if (!sendResult.ok) {
      defaultOtpService.deleteOtp("password_reset", cleanEmail);
      if (sendResult.budgetExhausted) {
        return res.status(503).json({
          error: "Verification is temporarily busy, please try again later",
        });
      }
      return res.status(503).json({
        error: "Password reset service is temporarily unavailable. Please try again later.",
      });
    }

    return res.json({
      success: true,
      message: GENERIC_RESET_SENT_MESSAGE,
      expiresInMinutes: OTP_TTL_MINUTES,
    });
  } catch {
    return res.status(500).json({ error: "Failed to process password reset request." });
  }
});

// POST /api/auth/verify-reset-otp
authRouter.post("/verify-reset-otp", otpVerifyIpLimiter, otpVerifyEmailIpLimiter, otpVerifyEmailLimiter, async (req: Request, res: Response) => {
  try {
    const parsed = parseBody(verifyOtpSchema, req, res);
    if (!parsed) return;
    const cleanEmail = normalizeEmailForDelivery(parsed.email);
    const otp = parsed.otp;
    if (!cleanEmail || !isValidEmailFormat(cleanEmail) || !otp) {
      return res.status(400).json({ error: "Email and verification code are required." });
    }

    const result = defaultOtpService.verifyOtp("password_reset", cleanEmail, String(otp));
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }

    const passwordResetToken = defaultOtpService.issueVerificationProof(
      "password_reset",
      cleanEmail
    );

    return res.json({
      success: true,
      verified: true,
      passwordResetToken,
      message: "Reset code verified.",
    });
  } catch {
    return res.status(500).json({ error: "Failed to verify reset code." });
  }
});

// POST /api/auth/reset-password
authRouter.post("/reset-password", resetPasswordIpLimiter, resetPasswordEmailLimiter, async (req: Request, res: Response) => {
  try {
    const parsed = parseBody(resetPasswordSchema, req, res);
    if (!parsed) return;
    const cleanEmail = normalizeEmailForDelivery(parsed.email);
    const { passwordResetToken, newPassword } = parsed;
    if (!cleanEmail || !isValidEmailFormat(cleanEmail)) {
      return res.status(400).json({ error: "A valid email address is required." });
    }
    if (!newPassword || typeof newPassword !== "string" || newPassword.length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({
        error: `New password must be at least ${MIN_PASSWORD_LENGTH} characters long.`,
      });
    }

    const proofValid = defaultOtpService.consumeVerificationProof(
      passwordResetToken,
      "password_reset",
      cleanEmail
    );
    if (!proofValid) {
      return res.status(403).json({ error: "Valid password reset verification is required." });
    }

    const user = await findUserByCanonicalEmail(prisma, cleanEmail, {
      id: true,
      isActive: true,
    });
    if (!user || !user.isActive) {
      return res.status(400).json({ error: "Unable to reset password." });
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(newPassword, salt);
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash, tokenVersion: { increment: 1 } },
      select: { id: true },
    });
    invalidateAuthUser(user.id);

    disconnectUserSockets(user.id, "Password reset");

    return res.json({
      success: true,
      message: "Password updated successfully. Please sign in.",
    });
  } catch {
    return res.status(500).json({ error: "Failed to reset password." });
  }
});

// POST /api/auth/logout-all — revokes all existing sessions/JWTs for the authenticated user
authRouter.post("/logout-all", authenticateJwt, async (req: Request, res: Response) => {
  try {
    const userId = req.user!.id;
    await prisma.user.update({
      where: { id: userId },
      data: { tokenVersion: { increment: 1 } },
      select: { id: true },
    });
    invalidateAuthUser(userId);
    disconnectUserSockets(userId, "Logged out of all devices");
    return res.json({ success: true, message: "Signed out of all devices." });
  } catch {
    return res.status(500).json({ error: "Failed to sign out of all devices." });
  }
});

