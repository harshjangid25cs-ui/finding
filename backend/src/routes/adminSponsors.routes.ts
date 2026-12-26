import { Router, Request, Response } from "express";
import { prisma } from "../prisma";
import { recordAuditLog } from "../services/auditLog";
import { invalidateActiveSponsorsCache } from "../services/sponsorService";
import { sendServerError } from "../utils/errorHandler";
import {
  parseBody,
  sponsorCreateSchema,
  sponsorPatchSchema,
} from "../validation/schemas";

export const adminSponsorsRouter = Router();

function toAdminSponsorDto(c: any) {
  return {
    id: c.id,
    sponsorName: c.sponsorName,
    locationSubtitle: c.locationSubtitle || "",
    bannerMessage: c.bannerMessage,
    popupTitle: c.popupTitle,
    popupSubtitle: c.popupSubtitle || "",
    offerDescription: c.offerDescription,
    iconEmojiOrUrl: c.iconEmojiOrUrl ?? null,
    bgColor: c.bgColor,
    textColor: c.textColor,
    accentColor: c.accentColor,
    couponCode: c.couponCode ?? null,
    discountLabel: c.discountLabel || "",
    maxClaims: c.maxClaims ?? null,
    claimedCount: c.claimedCount ?? 0,
    totalClaimRows: typeof c._count?.claims === "number" ? c._count.claims : c.claimedCount ?? 0,
    directionsUrl: c.directionsUrl ?? null,
    showDirections: Boolean(c.showDirections),
    websiteUrl: c.websiteUrl ?? null,
    showWebsite: Boolean(c.showWebsite),
    showInStickyBar: Boolean(c.showInStickyBar),
    showInFeed: Boolean(c.showInFeed),
    feedInterval: c.feedInterval ?? 3,
    showInReadyToMeet: Boolean(c.showInReadyToMeet),
    priority: c.priority ?? 0,
    isActive: Boolean(c.isActive),
    startsAt: c.startsAt ? new Date(c.startsAt).toISOString() : null,
    endsAt: c.endsAt ? new Date(c.endsAt).toISOString() : null,
    createdAt: new Date(c.createdAt).toISOString(),
    updatedAt: new Date(c.updatedAt).toISOString(),
  };
}

// GET /api/admin/sponsors — list all campaigns with claim stats (Super Admin only)
adminSponsorsRouter.get("/", async (_req: Request, res: Response) => {
  try {
    const rows = await prisma.sponsorCampaign.findMany({
      include: { _count: { select: { claims: true } } },
      orderBy: [{ priority: "desc" }, { createdAt: "desc" }],
    });
    return res.json({ campaigns: rows.map(toAdminSponsorDto) });
  } catch (err) {
    return sendServerError(res, "admin_sponsors_list", err);
  }
});

// POST /api/admin/sponsors — create campaign (Super Admin only)
adminSponsorsRouter.post("/", async (req: Request, res: Response) => {
  try {
    const parsed = parseBody(sponsorCreateSchema, req, res);
    if (!parsed) return;

    const created = await prisma.sponsorCampaign.create({
      data: {
        sponsorName: parsed.sponsorName,
        locationSubtitle: parsed.locationSubtitle,
        bannerMessage: parsed.bannerMessage,
        popupTitle: parsed.popupTitle,
        popupSubtitle: parsed.popupSubtitle,
        offerDescription: parsed.offerDescription,
        iconEmojiOrUrl: parsed.iconEmojiOrUrl ?? null,
        bgColor: parsed.bgColor,
        textColor: parsed.textColor,
        accentColor: parsed.accentColor,
        couponCode: parsed.couponCode ?? null,
        discountLabel: parsed.discountLabel,
        maxClaims: parsed.maxClaims ?? null,
        directionsUrl: parsed.directionsUrl ?? null,
        showDirections: parsed.showDirections,
        websiteUrl: parsed.websiteUrl ?? null,
        showWebsite: parsed.showWebsite,
        showInStickyBar: parsed.showInStickyBar,
        showInFeed: parsed.showInFeed,
        feedInterval: parsed.feedInterval,
        showInReadyToMeet: parsed.showInReadyToMeet,
        priority: parsed.priority,
        isActive: parsed.isActive,
        startsAt: parsed.startsAt ? new Date(parsed.startsAt) : null,
        endsAt: parsed.endsAt ? new Date(parsed.endsAt) : null,
      },
      include: { _count: { select: { claims: true } } },
    });

    invalidateActiveSponsorsCache();
    await recordAuditLog({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: "sponsor_created",
      targetType: "sponsor",
      targetId: created.id,
      type: "content",
    });

    return res.status(201).json({ campaign: toAdminSponsorDto(created) });
  } catch (err) {
    return sendServerError(res, "admin_sponsors_create", err);
  }
});

// PATCH /api/admin/sponsors/:id — update campaign (Super Admin only)
adminSponsorsRouter.patch("/:id", async (req: Request, res: Response) => {
  try {
    const campaignId = String(req.params.id);
    const parsed = parseBody(sponsorPatchSchema, req, res);
    if (!parsed) return;

    const existing = await prisma.sponsorCampaign.findUnique({
      where: { id: campaignId },
      select: { id: true },
    });
    if (!existing) {
      return res.status(404).json({ error: "Sponsor campaign not found." });
    }

    const updateData: Record<string, any> = { ...parsed };
    if ("startsAt" in parsed) {
      updateData.startsAt = parsed.startsAt ? new Date(parsed.startsAt) : null;
    }
    if ("endsAt" in parsed) {
      updateData.endsAt = parsed.endsAt ? new Date(parsed.endsAt) : null;
    }

    const updated = await prisma.sponsorCampaign.update({
      where: { id: campaignId },
      data: updateData,
      include: { _count: { select: { claims: true } } },
    });

    invalidateActiveSponsorsCache();
    await recordAuditLog({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: "sponsor_updated",
      targetType: "sponsor",
      targetId: updated.id,
      type: "content",
    });

    return res.json({ campaign: toAdminSponsorDto(updated) });
  } catch (err) {
    return sendServerError(res, "admin_sponsors_update", err);
  }
});

// DELETE /api/admin/sponsors/:id — delete campaign (Super Admin only)
adminSponsorsRouter.delete("/:id", async (req: Request, res: Response) => {
  try {
    const campaignId = String(req.params.id);
    const existing = await prisma.sponsorCampaign.findUnique({
      where: { id: campaignId },
      select: { id: true },
    });
    if (!existing) {
      return res.status(404).json({ error: "Sponsor campaign not found." });
    }

    await prisma.sponsorCampaign.delete({ where: { id: campaignId } });
    invalidateActiveSponsorsCache();

    await recordAuditLog({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: "sponsor_deleted",
      targetType: "sponsor",
      targetId: campaignId,
      type: "content",
    });

    return res.json({ success: true, id: campaignId });
  } catch (err) {
    return sendServerError(res, "admin_sponsors_delete", err);
  }
});

// POST /api/admin/sponsors/:id/reset-claims — reset claim count & claims (Super Admin only)
adminSponsorsRouter.post("/:id/reset-claims", async (req: Request, res: Response) => {
  try {
    const campaignId = String(req.params.id);
    const existing = await prisma.sponsorCampaign.findUnique({
      where: { id: campaignId },
      select: { id: true },
    });
    if (!existing) {
      return res.status(404).json({ error: "Sponsor campaign not found." });
    }

    const updated = await prisma.$transaction(async (tx) => {
      await tx.sponsorClaim.deleteMany({ where: { campaignId } });
      return tx.sponsorCampaign.update({
        where: { id: campaignId },
        data: { claimedCount: 0 },
        include: { _count: { select: { claims: true } } },
      });
    });
    invalidateActiveSponsorsCache();

    await recordAuditLog({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: "sponsor_claims_reset",
      targetType: "sponsor",
      targetId: campaignId,
      type: "security",
    });

    return res.json({ campaign: toAdminSponsorDto(updated) });
  } catch (err) {
    return sendServerError(res, "admin_sponsors_reset_claims", err);
  }
});
