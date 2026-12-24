import { Router, Request, Response } from "express";
import { authenticateJwt, requireVerified } from "../middleware/auth";
import { authIpSafetyLimiter, sponsorClaimUserLimiter } from "../middleware/rateLimiters";
import { claimSponsorCoupon, getActiveSponsorsForStudent } from "../services/sponsorService";
import { sendServerError } from "../utils/errorHandler";
import { parseBody, sponsorClaimBodySchema } from "../validation/schemas";

export const sponsorRouter = Router();

// GET /api/sponsors/active — active within-schedule sponsors split by placement
sponsorRouter.get(
  "/active",
  authIpSafetyLimiter,
  authenticateJwt,
  async (req: Request, res: Response) => {
    try {
      const userId = req.user!.id;
      const payload = await getActiveSponsorsForStudent(userId);
      return res.json(payload);
    } catch (err) {
      return sendServerError(res, "sponsors_active", err);
    }
  }
);

// POST /api/sponsors/:id/claim — verified students only, atomic capped coupon claim
sponsorRouter.post(
  "/:id/claim",
  authIpSafetyLimiter,
  authenticateJwt,
  requireVerified,
  sponsorClaimUserLimiter,
  async (req: Request, res: Response) => {
    try {
      const userId = req.user!.id;
      const campaignId = String(req.params.id);
      const parsed = parseBody(sponsorClaimBodySchema, req, res);
      if (!parsed) return;

      const result = await claimSponsorCoupon(campaignId, userId, parsed.chatRoomId ?? null);
      if (result.status === "forbidden_room") {
        return res.status(403).json({ error: "Forbidden. Invalid or unauthorized chat room." });
      }
      if (result.status === "not_found") {
        return res.status(404).json({ error: "Sponsor campaign not found or inactive." });
      }
      if (result.status === "no_coupon") {
        return res.status(400).json({ error: "This campaign does not have a coupon code." });
      }
      if (result.status === "exhausted") {
        return res.json({
          claimed: false,
          couponExhausted: true,
          couponCode: null,
          claimedCount: result.claimedCount,
          maxClaims: result.maxClaims,
        });
      }

      return res.json({
        claimed: true,
        alreadyClaimed: result.alreadyClaimed,
        couponExhausted: false,
        couponCode: result.couponCode,
        claimedCount: result.claimedCount,
        maxClaims: result.maxClaims,
        claimedAt: result.claimedAt,
      });
    } catch (err) {
      return sendServerError(res, "sponsors_claim", err);
    }
  }
);
