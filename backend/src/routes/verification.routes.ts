import { Router, Request, Response } from "express";
import { prisma } from "../prisma";
import { authenticateJwt } from "../middleware/auth";
import { authIpSafetyLimiter, uploadIdUserLimiter } from "../middleware/rateLimiters";
import { requireJsonContentType } from "../utils/idPhoto";
import { idPhotoStorage, validateAndReencodeIdPhoto } from "../services/idPhotoStorage";

export const verificationRouter = Router();

// POST /api/verification/upload
verificationRouter.post(
  "/upload",
  authIpSafetyLimiter,
  authenticateJwt,
  uploadIdUserLimiter,
  requireJsonContentType,
  async (req: Request, res: Response) => {
    try {
      // Act strictly on the verified JWT subject; ignore any client-supplied identity.
      const userId = req.user!.id;
      const { studentIdPhotoUrl, capturedIdImage } = req.body ?? {};
      const processed = await validateAndReencodeIdPhoto(studentIdPhotoUrl || capturedIdImage);
      if (!processed.ok) {
        return res.status(processed.status).json({ error: processed.error });
      }

      if (!idPhotoStorage.isConfigured()) {
        return res.status(503).json({ error: "ID photo storage is temporarily unavailable." });
      }

      const photoKey = await idPhotoStorage.uploadProcessedPhoto(processed.buffer);

      await prisma.user.update({
        where: { id: userId },
        data: { studentIdPhotoKey: photoKey, studentIdPhotoUrl: null },
        select: { id: true },
      });

      const verification = await prisma.studentVerification.create({
        data: {
          userId,
          studentIdPhotoKey: photoKey,
          studentIdPhotoUrl: null,
          status: "Pending",
        },
        select: { id: true },
      });

      return res.json({ success: true, verificationId: verification.id, hasIdPhoto: true });
    } catch {
      return res.status(500).json({ error: "Failed to upload ID photo." });
    }
  }
);

// GET /api/verification/status
verificationRouter.get("/status", authenticateJwt, async (req: Request, res: Response) => {
  try {
    const userId = req.user!.id;

    const [user, verification] = await Promise.all([
      prisma.user.findUnique({
        where: { id: userId },
        select: { isVerifiedBadge: true },
      }),
      prisma.studentVerification.findFirst({
        where: { userId },
        orderBy: { submittedAt: "desc" },
        select: { status: true },
      }),
    ]);

    return res.json({
      status: verification ? verification.status : user?.isVerifiedBadge ? "Approved" : "None",
      isVerifiedBadge: Boolean(user?.isVerifiedBadge),
    });
  } catch {
    return res.status(500).json({ error: "Failed to fetch verification status." });
  }
});
