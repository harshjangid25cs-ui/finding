import { Router, Request, Response } from "express";
import { prisma } from "../prisma";
import { authenticateJwt, requireVerified } from "../middleware/auth";
import { discoverUserSelect } from "../db/userSelects";
import { authIpSafetyLimiter, discoverUserLimiter } from "../middleware/rateLimiters";

export const discoverRouter = Router();

// GET /api/discover — Verified authenticated anonymous student discovery
discoverRouter.get("/", authIpSafetyLimiter, authenticateJwt, requireVerified, discoverUserLimiter, async (req: Request, res: Response) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(50, Math.max(1, Number(req.query.pageSize) || 10));
    const skip = (page - 1) * pageSize;

    const users = await prisma.user.findMany({
      where: { isActive: true },
      select: discoverUserSelect,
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
        yearSemester: u.yearSemester || "1",
        isVerifiedBadge: u.isVerifiedBadge,
        interests,
      };
    });

    return res.json({ items, page, pageSize, total: items.length });
  } catch {
    return res.json({ items: [], page: 1, pageSize: 10, total: 0 });
  }
});
