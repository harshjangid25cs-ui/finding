import { prisma } from "../prisma";
import { TtlCache } from "./ttlCache";

const ACTIVE_SPONSORS_CACHE_KEY = "active_campaigns";
const ACTIVE_SPONSORS_TTL_MS = 30_000;
const activeSponsorsCache = new TtlCache<any[]>({
  defaultTtlMs: ACTIVE_SPONSORS_TTL_MS,
  maxEntries: 8,
});

export function invalidateActiveSponsorsCache(): void {
  activeSponsorsCache.invalidate(ACTIVE_SPONSORS_CACHE_KEY);
}

export interface StudentSponsorDto {
  id: string;
  sponsorName: string;
  locationSubtitle: string;
  bannerMessage: string;
  popupTitle: string;
  popupSubtitle: string;
  offerDescription: string;
  iconEmojiOrUrl: string | null;
  bgColor: string;
  textColor: string;
  accentColor: string;
  couponCode: string | null;
  hasCoupon: boolean;
  couponExhausted: boolean;
  claimedByMe: boolean;
  discountLabel: string;
  maxClaims: number | null;
  claimedCount: number;
  directionsUrl: string | null;
  showDirections: boolean;
  websiteUrl: string | null;
  showWebsite: boolean;
  showInStickyBar: boolean;
  showInFeed: boolean;
  feedInterval: number;
  showInReadyToMeet: boolean;
  priority: number;
}

function sanitizeHttpsUrlOrNull(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function isCampaignWithinSchedule(
  campaign: { isActive: boolean; startsAt: Date | null; endsAt: Date | null },
  now = new Date()
): boolean {
  if (!campaign.isActive) return false;
  if (campaign.startsAt && campaign.startsAt > now) return false;
  if (campaign.endsAt && campaign.endsAt < now) return false;
  return true;
}

export function toStudentSponsorDto(campaign: any, claimedByMe: boolean): StudentSponsorDto {
  const maxClaims =
    typeof campaign.maxClaims === "number" ? campaign.maxClaims : null;
  const claimedCount = typeof campaign.claimedCount === "number" ? campaign.claimedCount : 0;
  const capReached = maxClaims !== null && claimedCount >= maxClaims;
  const couponExhausted = Boolean(campaign.couponCode) && capReached && !claimedByMe;

  return {
    id: campaign.id,
    sponsorName: campaign.sponsorName,
    locationSubtitle: campaign.locationSubtitle || "",
    bannerMessage: campaign.bannerMessage,
    popupTitle: campaign.popupTitle,
    popupSubtitle: campaign.popupSubtitle || "",
    offerDescription: campaign.offerDescription,
    iconEmojiOrUrl: campaign.iconEmojiOrUrl ?? null,
    bgColor: campaign.bgColor,
    textColor: campaign.textColor,
    accentColor: campaign.accentColor,
    // Reveal plaintext couponCode ONLY after the student has claimed it.
    hasCoupon: Boolean(campaign.couponCode),
    couponCode: claimedByMe ? (campaign.couponCode ?? null) : null,
    couponExhausted,
    claimedByMe,
    discountLabel: campaign.discountLabel || "",
    maxClaims,
    claimedCount,
    directionsUrl: campaign.showDirections ? sanitizeHttpsUrlOrNull(campaign.directionsUrl) : null,
    showDirections: Boolean(campaign.showDirections && sanitizeHttpsUrlOrNull(campaign.directionsUrl)),
    websiteUrl: campaign.showWebsite ? sanitizeHttpsUrlOrNull(campaign.websiteUrl) : null,
    showWebsite: Boolean(campaign.showWebsite && sanitizeHttpsUrlOrNull(campaign.websiteUrl)),
    showInStickyBar: Boolean(campaign.showInStickyBar),
    showInFeed: Boolean(campaign.showInFeed),
    feedInterval: Math.min(20, Math.max(1, Number(campaign.feedInterval) || 3)),
    showInReadyToMeet: Boolean(campaign.showInReadyToMeet),
    priority: Number(campaign.priority) || 0,
  };
}

export async function getActiveSponsorsForStudent(userId: string) {
  const now = new Date();
  // Cache ONLY the shared raw SponsorCampaign rows; never cache per-user claimedByMe or revealed couponCode.
  let rows = activeSponsorsCache.get(ACTIVE_SPONSORS_CACHE_KEY, now.getTime());
  if (!rows) {
    rows = await prisma.sponsorCampaign.findMany({
      where: {
        isActive: true,
        OR: [{ startsAt: null }, { startsAt: { lte: now } }],
        AND: [{ OR: [{ endsAt: null }, { endsAt: { gte: now } }] }],
      },
      orderBy: [{ priority: "desc" }, { createdAt: "desc" }],
    });
    activeSponsorsCache.set(ACTIVE_SPONSORS_CACHE_KEY, rows, ACTIVE_SPONSORS_TTL_MS, now.getTime());
  }

  const activeRows = rows.filter((r) => isCampaignWithinSchedule(r, now));
  const ids = activeRows.map((r) => r.id);

  const userClaims =
    ids.length > 0
      ? await prisma.sponsorClaim.findMany({
          where: { userId, campaignId: { in: ids } },
          select: { campaignId: true },
        })
      : [];
  const claimedSet = new Set(userClaims.map((c) => c.campaignId));

  const dtos = activeRows.map((r) => toStudentSponsorDto(r, claimedSet.has(r.id)));
  return {
    stickyBar: dtos.filter((d) => d.showInStickyBar),
    inFeed: dtos.filter((d) => d.showInFeed),
    readyToMeet: dtos.filter((d) => d.showInReadyToMeet),
    campaigns: dtos,
  };
}

export async function getTopReadyToMeetSponsor(userId: string): Promise<StudentSponsorDto | null> {
  const active = await getActiveSponsorsForStudent(userId);
  return active.readyToMeet[0] ?? null;
}

export type ClaimSponsorResult =
  | {
      status: "ok";
      claimed: true;
      alreadyClaimed: boolean;
      couponExhausted: false;
      couponCode: string | null;
      claimedCount: number;
      maxClaims: number | null;
      claimedAt: string;
    }
  | {
      status: "exhausted";
      claimed: false;
      couponExhausted: true;
      couponCode: null;
      claimedCount: number;
      maxClaims: number | null;
    }
  | { status: "not_found" }
  | { status: "no_coupon" }
  | { status: "forbidden_room" };

export async function claimSponsorCoupon(
  campaignId: string,
  userId: string,
  chatRoomId?: string | null
): Promise<ClaimSponsorResult> {
  try {
    return await prisma.$transaction(async (tx) => {
      const cleanChatRoomId =
        typeof chatRoomId === "string" && chatRoomId.trim() ? chatRoomId.trim() : null;
      if (cleanChatRoomId) {
        const room = await tx.chatRoom.findUnique({
          where: { id: cleanChatRoomId },
          select: { id: true, user1Id: true, user2Id: true },
        });
        if (!room || (room.user1Id !== userId && room.user2Id !== userId)) {
          return { status: "forbidden_room" };
        }
      }

      const campaign = await tx.sponsorCampaign.findUnique({
        where: { id: campaignId },
      });
      if (!campaign || !isCampaignWithinSchedule(campaign)) {
        return { status: "not_found" };
      }

      const existing = await tx.sponsorClaim.findUnique({
        where: { campaignId_userId: { campaignId, userId } },
      });
      if (existing) {
        return {
          status: "ok",
          claimed: true,
          alreadyClaimed: true,
          couponExhausted: false,
          couponCode: campaign.couponCode ?? null,
          claimedCount: campaign.claimedCount,
          maxClaims: campaign.maxClaims ?? null,
          claimedAt: new Date(existing.claimedAt).toISOString(),
        };
      }

      if (!campaign.couponCode) {
        return { status: "no_coupon" };
      }

      if (campaign.maxClaims !== null) {
        const updated = await tx.sponsorCampaign.updateMany({
          where: {
            id: campaignId,
            isActive: true,
            claimedCount: { lt: campaign.maxClaims },
          },
          data: { claimedCount: { increment: 1 } },
        });
        if (updated.count === 0) {
          return {
            status: "exhausted",
            claimed: false,
            couponExhausted: true,
            couponCode: null,
            claimedCount: campaign.claimedCount,
            maxClaims: campaign.maxClaims,
          };
        }
      } else {
        await tx.sponsorCampaign.update({
          where: { id: campaignId },
          data: { claimedCount: { increment: 1 } },
        });
      }

      const created = await tx.sponsorClaim.create({
        data: {
          campaignId,
          userId,
          chatRoomId: cleanChatRoomId,
        },
      });

      const refreshed = await tx.sponsorCampaign.findUnique({
        where: { id: campaignId },
        select: { claimedCount: true, maxClaims: true, couponCode: true },
      });

      // Invalidate shared campaign rows so updated claimedCount reflects promptly.
      invalidateActiveSponsorsCache();

      return {
        status: "ok",
        claimed: true,
        alreadyClaimed: false,
        couponExhausted: false,
        couponCode: refreshed?.couponCode ?? campaign.couponCode ?? null,
        claimedCount: refreshed?.claimedCount ?? campaign.claimedCount + 1,
        maxClaims: refreshed?.maxClaims ?? campaign.maxClaims ?? null,
        claimedAt: new Date(created.claimedAt).toISOString(),
      };
    });
  } catch (err: any) {
    // Handle concurrent duplicate claim by the same user idempotently.
    if (err?.code === "P2002") {
      const [campaign, existing] = await Promise.all([
        prisma.sponsorCampaign.findUnique({ where: { id: campaignId } }),
        prisma.sponsorClaim.findUnique({ where: { campaignId_userId: { campaignId, userId } } }),
      ]);
      if (campaign && existing) {
        return {
          status: "ok",
          claimed: true,
          alreadyClaimed: true,
          couponExhausted: false,
          couponCode: campaign.couponCode ?? null,
          claimedCount: campaign.claimedCount,
          maxClaims: campaign.maxClaims ?? null,
          claimedAt: new Date(existing.claimedAt).toISOString(),
        };
      }
    }
    throw err;
  }
}
