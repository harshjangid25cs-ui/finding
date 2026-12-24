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

export const googleAuthSchema = z.object({
  idToken: z.string().trim().min(20, "Invalid Google token.").max(4096, "Invalid Google token."),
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

// --- Sponsorships ---
const hexColorSchema = z
  .string()
  .trim()
  .regex(/^#[0-9A-Fa-f]{6}$/, "Color must be a valid 6-digit hex code (#RRGGBB).");

const optionalHttpsUrl = z
  .union([z.string(), z.null()])
  .optional()
  .transform((val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    const trimmed = val.trim();
    return trimmed === "" ? null : trimmed;
  })
  .refine(
    (val) => {
      if (val === undefined || val === null) return true;
      if (val.length > 2048) return false;
      try {
        const parsed = new URL(val);
        return parsed.protocol === "https:";
      } catch {
        return false;
      }
    },
    { message: "URL must be a valid https:// URL." }
  );

const optionalIconEmojiOrHttpsUrl = z
  .union([z.string(), z.null()])
  .optional()
  .transform((val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    const trimmed = val.trim();
    return trimmed === "" ? null : trimmed;
  })
  .refine(
    (val) => {
      if (val === undefined || val === null) return true;
      if (val.length > 300) return false;
      // Reject non-https URLs / scriptable schemes if it looks like a URI or scheme
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(val)) {
        try {
          const parsed = new URL(val);
          return parsed.protocol === "https:";
        } catch {
          return false;
        }
      }
      return true;
    },
    { message: "Icon must be an emoji/short label or a valid https:// URL." }
  );

const optionalCouponCode = z
  .union([z.string(), z.null()])
  .optional()
  .transform((val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    const trimmed = val.trim();
    return trimmed === "" ? null : trimmed;
  })
  .refine((val) => val === undefined || val === null || val.length <= 40, {
    message: "Coupon code exceeds 40 characters.",
  });

const optionalIsoDate = z
  .union([z.string(), z.null()])
  .optional()
  .transform((val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    const trimmed = val.trim();
    return trimmed === "" ? null : trimmed;
  })
  .refine((val) => val === undefined || val === null || !Number.isNaN(Date.parse(val)), {
    message: "Invalid date/time value.",
  });

const sponsorBaseFields = {
  sponsorName: z.string().trim().min(1, "Sponsor name is required.").max(100),
  locationSubtitle: z.string().trim().max(120).optional().default(""),
  bannerMessage: z.string().trim().min(1, "Banner message is required.").max(160),
  popupTitle: z.string().trim().min(1, "Popup title is required.").max(120),
  popupSubtitle: z.string().trim().max(160).optional().default(""),
  offerDescription: z.string().trim().min(1, "Offer description is required.").max(1000),
  iconEmojiOrUrl: optionalIconEmojiOrHttpsUrl,
  bgColor: hexColorSchema.optional().default("#FFF8F0"),
  textColor: hexColorSchema.optional().default("#2B1E1A"),
  accentColor: hexColorSchema.optional().default("#6B3E2E"),
  couponCode: optionalCouponCode,
  discountLabel: z.string().trim().max(40).optional().default(""),
  maxClaims: z
    .union([z.number().int().min(0).max(1_000_000), z.null()])
    .optional(),
  directionsUrl: optionalHttpsUrl,
  showDirections: z.boolean().optional().default(true),
  websiteUrl: optionalHttpsUrl,
  showWebsite: z.boolean().optional().default(false),
  showInStickyBar: z.boolean().optional().default(true),
  showInFeed: z.boolean().optional().default(true),
  feedInterval: z.number().int().min(1, "feedInterval must be between 1 and 20.").max(20, "feedInterval must be between 1 and 20.").optional().default(3),
  showInReadyToMeet: z.boolean().optional().default(true),
  priority: z.number().int().min(-1000).max(1000).optional().default(0),
  isActive: z.boolean().optional().default(true),
  startsAt: optionalIsoDate,
  endsAt: optionalIsoDate,
};

export const sponsorCreateSchema = z.object(sponsorBaseFields).refine(
  (data) => {
    if (data.startsAt && data.endsAt) {
      return new Date(data.startsAt).getTime() < new Date(data.endsAt).getTime();
    }
    return true;
  },
  { message: "End date must be after start date." }
);
export const sponsorPatchSchema = z.object({
  sponsorName: z.string().trim().min(1, "Sponsor name cannot be empty.").max(100).optional(),
  locationSubtitle: z.string().trim().max(120).optional(),
  bannerMessage: z.string().trim().min(1, "Banner message cannot be empty.").max(160).optional(),
  popupTitle: z.string().trim().min(1, "Popup title cannot be empty.").max(120).optional(),
  popupSubtitle: z.string().trim().max(160).optional(),
  offerDescription: z.string().trim().min(1, "Offer description cannot be empty.").max(1000).optional(),
  iconEmojiOrUrl: optionalIconEmojiOrHttpsUrl,
  bgColor: hexColorSchema.optional(),
  textColor: hexColorSchema.optional(),
  accentColor: hexColorSchema.optional(),
  couponCode: optionalCouponCode,
  discountLabel: z.string().trim().max(40).optional(),
  maxClaims: z
    .union([z.number().int().min(0).max(1_000_000), z.null()])
    .optional(),
  directionsUrl: optionalHttpsUrl,
  showDirections: z.boolean().optional(),
  websiteUrl: optionalHttpsUrl,
  showWebsite: z.boolean().optional(),
  showInStickyBar: z.boolean().optional(),
  showInFeed: z.boolean().optional(),
  feedInterval: z.number().int().min(1, "feedInterval must be between 1 and 20.").max(20, "feedInterval must be between 1 and 20.").optional(),
  showInReadyToMeet: z.boolean().optional(),
  priority: z.number().int().min(-1000).max(1000).optional(),
  isActive: z.boolean().optional(),
  startsAt: optionalIsoDate,
  endsAt: optionalIsoDate,
}).refine(
  (data) => {
    if (data.startsAt && data.endsAt) {
      return new Date(data.startsAt).getTime() < new Date(data.endsAt).getTime();
    }
    return true;
  },
  { message: "End date must be after start date." }
);

export const sponsorClaimBodySchema = z.object({
  chatRoomId: z.string().trim().max(128).optional().nullable(),
});

export const readyToMeetToggleSchema = z.object({
  ready: z.boolean(),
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
