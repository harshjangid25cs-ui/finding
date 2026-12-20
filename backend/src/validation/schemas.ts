import { z } from "zod";
import type { Request, Response } from "express";

/**
 * Shared Zod schemas (default strip mode — NOT `.strict()` — so clients
 * sending extra fields continue to work while unknown fields are discarded).
 */

const safeHttpsUrl = z
  .string()
  .trim()
  .max(2048, "URL is too long.")
  .refine(
    (val) => {
      if (!val) return true;
      try {
        const parsed = new URL(val);
        return parsed.protocol === "https:";
      } catch {
        return false;
      }
    },
    { message: "Avatar URL must use https://." }
  );

const optionalShortString = (max: number) => z.string().trim().max(max).optional().nullable();

// --- Auth & Profile ---
export const registerSchema = z.object({
  mysteryName: optionalShortString(60),
  email: z.string().trim().min(1, "A valid email address is required.").max(254),
  password: z.string().max(200),
  gender: optionalShortString(30),
  dateOfBirth: z.string().trim().max(40).optional().nullable(),
  realName: optionalShortString(100),
  college: optionalShortString(120),
  yearSemester: optionalShortString(40),
  branch: optionalShortString(80),
  mobileNumber: optionalShortString(20),
  capturedIdImage: z.string().max(8 * 1024 * 1024).optional().nullable(),
  studentIdPhotoUrl: z.string().max(8 * 1024 * 1024).optional().nullable(),
  avatarUrl: safeHttpsUrl.optional().nullable(),
  bio: optionalShortString(1000),
  interests: z
    .union([z.string().max(1000), z.array(z.string().trim().max(60)).max(30)])
    .optional()
    .nullable(),
  emailVerificationToken: z.string().trim().max(2048).optional().nullable(),
});

export const loginSchema = z.object({
  email: z.string().trim().min(1, "Email is required.").max(254),
  password: z.string().min(1, "Password is required.").max(200),
});

export const emailOnlySchema = z.object({
  email: z.string().trim().min(1, "A valid email address is required.").max(254),
});

export const verifyOtpSchema = z.object({
  email: z.string().trim().min(1, "Email and verification code are required.").max(254),
  otp: z.union([z.string().trim().min(1).max(16), z.number()]),
});

export const resetPasswordSchema = z.object({
  email: z.string().trim().min(1, "A valid email address is required.").max(254),
  passwordResetToken: z.string().trim().min(1, "Valid password reset verification is required.").max(2048),
  newPassword: z.string().max(200),
});

export const profileUpdateSchema = z.object({
  name: z.string().trim().max(100).optional(),
  secretName: z.string().trim().max(60).optional(),
  gender: z.string().trim().max(30).optional(),
  dob: z.string().trim().max(40).optional().nullable(),
  college: z.string().trim().max(120).optional(),
  branch: z.string().trim().max(80).optional(),
  semester: z.string().trim().max(40).optional(),
  mobile: z.string().trim().max(20).optional(),
  avatarUrl: safeHttpsUrl.optional().nullable(),
});

// --- Confessions, Comments, Chat, Interactions ---
export const createConfessionSchema = z.object({
  content: z.string().max(5000, "Confession exceeds maximum length of 5000 characters.").optional(),
  targetPerson: optionalShortString(120),
  type: z.union([z.string().trim().max(30), z.number()]).optional().nullable(),
  college: optionalShortString(120),
  branch: optionalShortString(80),
  semester: optionalShortString(40),
  authorMysteryName: optionalShortString(60),
});

export const createCommentSchema = z.object({
  content: z
    .string()
    .trim()
    .min(1, "Comment content is required.")
    .max(2000, "Comment exceeds maximum length of 2000 characters."),
});

export const chatMessageSchema = z.object({
  content: z
    .string()
    .max(4000, "Message exceeds maximum length of 4000 characters.")
    .refine((v) => v.trim().length > 0, { message: "Message content is required." }),
});

export const interactionRespondSchema = z.object({
  confessionId: z.string().trim().min(1, "Confession ID is required.").max(128),
  response: z.union([z.number(), z.string().trim().max(40)]).optional(),
});

export const interactionActionSchema = z.object({
  interactionRequestId: z.string().trim().min(1, "Interaction request ID is required.").max(128),
  action: z.union([z.number(), z.string().trim().max(40)]),
});

// --- Admin Write Routes ---
export const adminLoginSchema = z.object({
  email: z.string().trim().max(254).optional(),
  username: z.string().trim().max(254).optional(),
  password: z.string().max(200).optional(),
});

export const adminUpdateUserSchema = z.object({
  isVerifiedBadge: z.boolean().optional(),
  isActive: z.boolean().optional(),
  status: z.string().trim().max(40).optional(),
  name: z.string().trim().max(100).optional(),
  secretName: z.string().trim().max(60).optional(),
  email: z.string().trim().max(254).optional(),
  mobile: z.string().trim().max(20).optional(),
  college: z.string().trim().max(120).optional(),
  branch: z.string().trim().max(80).optional(),
  semester: z.string().trim().max(40).optional(),
});

export const adminCreateUserSchema = z.object({
  secretName: optionalShortString(60),
  name: optionalShortString(100),
  email: optionalShortString(254),
  semester: optionalShortString(40),
  mobile: optionalShortString(20),
  gender: optionalShortString(30),
  dob: optionalShortString(40),
  isVerifiedBadge: z.boolean().optional(),
});

export const adminUserStatusSchema = z.object({
  status: z.string().trim().min(1).max(40),
});

export const adminPromoteSchema = z.object({
  isAdmin: z.boolean(),
});

export const adminVerificationPatchSchema = z.object({
  status: z.string().trim().min(1).max(40),
  adminNotes: optionalShortString(500),
});

export const adminVerificationReviewSchema = z.object({
  verificationId: z.string().trim().min(1).max(128),
  status: z.string().trim().min(1).max(40),
  adminNotes: optionalShortString(500),
});

export const adminModerateConfessionSchema = z.object({
  status: z.enum(["visible", "hidden", "removed", "flagged"]),
});

export const adminPostConfessionSchema = z.object({
  content: z.string().max(5000, "Confession exceeds maximum length of 5000 characters."),
  type: z.enum(["public", "tagged"]).optional(),
  targetPerson: optionalShortString(120),
});

export const adminChatMessageSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, "Message text is required.")
    .max(4000, "Message exceeds maximum length of 4000 characters."),
});

export const adminChatStatusSchema = z.object({
  status: z.enum(["active", "frozen"]),
});

export function parseBody<T extends z.ZodTypeAny>(
  schema: T,
  req: Request,
  res: Response
): z.infer<T> | null {
  const result = schema.safeParse(req.body ?? {});
  if (!result.success) {
    const firstIssue = result.error.issues[0];
    res.status(400).json({ error: firstIssue?.message || "Invalid request payload." });
    return null;
  }
  return result.data;
}
