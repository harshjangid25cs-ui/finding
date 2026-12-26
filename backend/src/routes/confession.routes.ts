import { Router, Request, Response } from "express";
import { prisma } from "../prisma";
import {
  authenticateJwt,
  requireVerified,
  isVerifiedOrAdmin,
  VERIFICATION_REQUIRED_PAYLOAD,
} from "../middleware/auth";
import { emitToUser, broadcastGlobal } from "../websocket/chatHub";
import { publicAuthorSelect, userSearchSelect } from "../db/userSelects";
import { TtlCache } from "../services/ttlCache";
import { sendServerError, logSafeError } from "../utils/errorHandler";
import type { AuthenticatedUser } from "../middleware/auth";
import { parseBody, createConfessionSchema, createCommentSchema } from "../validation/schemas";
import {
  authIpSafetyLimiter,
  searchUserLimiter,
  postConfessionUserLimiter,
  commentUserLimiter,
  likeUserLimiter,
} from "../middleware/rateLimiters";

export const confessionRouter = Router();

const LIKE_NOTIF_WS_COOLDOWN_MS = 60_000;
const LIKE_NOTIF_MAP_MAX = 5_000;
const lastLikeNotifEmit = new Map<string, number>();

export function shouldEmitLikeNotification(authorId: string, confessionId: string, now = Date.now()): boolean {
  if (lastLikeNotifEmit.size > LIKE_NOTIF_MAP_MAX) {
    for (const [k, ts] of lastLikeNotifEmit) {
      if (now - ts >= LIKE_NOTIF_WS_COOLDOWN_MS) {
        lastLikeNotifEmit.delete(k);
      }
    }
    if (lastLikeNotifEmit.size > LIKE_NOTIF_MAP_MAX) {
      const oldest = lastLikeNotifEmit.keys().next().value;
      if (oldest) lastLikeNotifEmit.delete(oldest);
    }
  }
  const key = `${authorId}:${confessionId}`;
  const prev = lastLikeNotifEmit.get(key);
  if (prev !== undefined && now - prev < LIKE_NOTIF_WS_COOLDOWN_MS) {
    return false;
  }
  lastLikeNotifEmit.set(key, now);
  return true;
}

export function resetLikeNotificationThrottleForTest() {
  lastLikeNotifEmit.clear();
}

/**
 * Checks whether an authenticated user is allowed to view/interact with a confession.
 * - Admins/Super Admins can access any confession.
 * - Public visible/approved confessions are accessible to all authenticated users.
 * - Tagged confessions require verification and must match author, targetPerson, or an existing InteractionRequest.
 */
export async function canAccessConfession(
  user: AuthenticatedUser,
  confession: { id: string; type: string; authorId: string; targetPerson: string | null; status: string; isApproved: boolean }
): Promise<{ ok: true } | { ok: false; status: number; payload: Record<string, string> }> {
  const isAdmin = user.role === "Admin" || user.role === "Super Admin";
  if (isAdmin) return { ok: true };

  if (confession.status !== "visible" || !confession.isApproved) {
    return { ok: false, status: 404, payload: { error: "Confession not found." } };
  }

  if (confession.type === "public") return { ok: true };

  if (!isVerifiedOrAdmin(user)) {
    return { ok: false, status: 403, payload: VERIFICATION_REQUIRED_PAYLOAD };
  }

  if (confession.authorId === user.id) return { ok: true };

  const dbUser = await prisma.user.findUnique({
    where: { id: user.id },
    select: { id: true, anonymousUsername: true, realName: true, email: true },
  });
  const target = (confession.targetPerson || "").trim().toLowerCase();
  if (dbUser && target) {
    const candidates = [dbUser.id, dbUser.anonymousUsername, dbUser.realName, dbUser.email]
      .filter((v): v is string => Boolean(v && v.trim()))
      .map((v) => v.trim().toLowerCase());
    if (candidates.includes(target)) return { ok: true };
  }

  const linkedInteraction = await prisma.interactionRequest.findFirst({
    where: { confessionId: confession.id, targetUserId: user.id },
    select: { id: true },
  });
  if (linkedInteraction) return { ok: true };

  return { ok: false, status: 403, payload: { error: "Forbidden. You cannot access this tagged confession." } };
}

const FEED_DEFAULT_LIMIT = 30;
const FEED_MAX_LIMIT = 50;
const PUBLIC_FEED_CACHE_TTL_MS = 15_000;

interface CachedPublicFeedPage {
  items: Array<{
    id: string;
    authorId: string;
    content: string;
    author: string;
    createdAt: string;
    likes: number;
    type: string;
    isPinned: boolean;
    reportCount: number;
  }>;
  hasMore: boolean;
  nextCursor: string | null;
}

// Strictly caches ONLY pure public, approved first-page confessions (never tagged stories or per-user flags).
const publicFeedCache = new TtlCache<CachedPublicFeedPage>({
  defaultTtlMs: PUBLIC_FEED_CACHE_TTL_MS,
  maxEntries: 32,
});

export function invalidatePublicFeedCache(): void {
  publicFeedCache.clear();
}

interface FeedCursor {
  p: boolean;
  t: string;
  id: string;
}

function encodeFeedCursor(item: { isPinned: boolean; createdAt: Date; id: string }): string {
  const payload: FeedCursor = {
    p: Boolean(item.isPinned),
    t: item.createdAt.toISOString(),
    id: item.id,
  };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeFeedCursor(raw: unknown): FeedCursor | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw.trim(), "base64url").toString("utf8"));
    if (
      parsed &&
      typeof parsed.p === "boolean" &&
      typeof parsed.t === "string" &&
      !Number.isNaN(Date.parse(parsed.t)) &&
      typeof parsed.id === "string" &&
      parsed.id.trim().length > 0
    ) {
      return { p: parsed.p, t: new Date(parsed.t).toISOString(), id: parsed.id };
    }
  } catch {}
  return null;
}

// GET /api/confession & /api/confession/feed
const handleGetFeed = async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    const rawLimit = req.query.limit ?? req.query.pageSize;
    const parsedLimit = rawLimit !== undefined ? Number(rawLimit) : FEED_DEFAULT_LIMIT;
    const limit = Number.isFinite(parsedLimit)
      ? Math.min(FEED_MAX_LIMIT, Math.max(1, Math.floor(parsedLimit)))
      : FEED_DEFAULT_LIMIT;

    let cursor: FeedCursor | null = null;
    if (req.query.cursor !== undefined && String(req.query.cursor).trim() !== "") {
      cursor = decodeFeedCursor(req.query.cursor);
      if (!cursor) {
        return res.status(400).json({ error: "Invalid cursor parameter." });
      }
    }

    const userRole = req.user?.role;
    const isAdmin = userRole === "Admin" || userRole === "Super Admin";
    const isVerified = isVerifiedOrAdmin(req.user);

    const { college, branch, year, search } = req.query;
    const hasCollegeFilter = Boolean(college && college !== "All" && college !== "All Colleges");
    const hasBranchFilter = Boolean(branch);
    const hasYearFilter = Boolean(year);
    const hasSearchFilter = Boolean(search && String(search).trim());
    const userMysteryName = (req.user?.mysteryName || "").trim();
    const userEmail = (req.user?.email || "").trim();

    // Fast path for unverified users on first page of pure public feed (no search, no cursor):
    // reuse shared 15s public base rows, then overlay fresh per-user likedByMe/isRequested/isMine in parallel.
    const canUsePublicCache =
      !isAdmin &&
      !isVerified &&
      !cursor &&
      !hasSearchFilter;

    if (canUsePublicCache) {
      const cacheKey = `pub:${limit}:${hasCollegeFilter ? String(college) : ""}:${hasBranchFilter ? String(branch) : ""}:${hasYearFilter ? String(year) : ""}`;
      let basePage = publicFeedCache.get(cacheKey);
      if (!basePage) {
        const publicWhere: any = {
          status: "visible",
          isApproved: true,
          type: "public",
        };
        if (hasCollegeFilter) whereFilter(publicWhere, "collegeName", String(college));
        if (hasBranchFilter) whereFilter(publicWhere, "branch", String(branch));
        if (hasYearFilter) whereFilter(publicWhere, "yearSemester", String(year));

        const rows = await prisma.confession.findMany({
          where: publicWhere,
          select: {
            id: true,
            authorId: true,
            content: true,
            createdAt: true,
            type: true,
            isPinned: true,
            reportCount: true,
            author: { select: publicAuthorSelect },
            _count: { select: { likes: true } },
          },
          orderBy: [{ isPinned: "desc" }, { createdAt: "desc" }, { id: "desc" }],
          take: limit + 1,
        });

        const hasMore = rows.length > limit;
        const pageRows = hasMore ? rows.slice(0, limit) : rows;
        const nextCursor =
          hasMore && pageRows.length > 0
            ? encodeFeedCursor(pageRows[pageRows.length - 1])
            : null;
        basePage = {
          items: pageRows.map((c) => ({
            id: c.id,
            authorId: c.authorId,
            content: c.content,
            author: c.author?.anonymousUsername || "Anonymous",
            createdAt: c.createdAt.toISOString(),
            likes: typeof c._count?.likes === "number" ? c._count.likes : 0,
            type: c.type,
            isPinned: c.isPinned,
            reportCount: c.reportCount,
          })),
          hasMore,
          nextCursor,
        };
        publicFeedCache.set(cacheKey, basePage);
      }

      const itemIds = basePage.items.map((item) => item.id);
      const [userLikes, userInteractions] =
        userId && itemIds.length > 0
          ? await Promise.all([
              prisma.confessionLike.findMany({
                where: { userId, confessionId: { in: itemIds } },
                select: { confessionId: true },
              }),
              prisma.interactionRequest.findMany({
                where: {
                  OR: [{ targetUserId: userId }, { confessorId: userId }],
                  confessionId: { in: itemIds },
                },
                select: { confessionId: true, confessorAction: true },
              }),
            ])
          : [[], []];

      const likedSet = new Set(userLikes.map((l) => l.confessionId));
      const inactiveActions = new Set(["Declined", "declined", "Rejected", "rejected"]);
      const requestedSet = new Set(
        userInteractions
          .filter((r) => r.confessionId && !inactiveActions.has(r.confessorAction))
          .map((r) => r.confessionId)
      );

      res.setHeader("X-Has-More", basePage.hasMore ? "true" : "false");
      if (basePage.nextCursor) {
        res.setHeader("X-Next-Cursor", basePage.nextCursor);
      }

      return res.json(
        basePage.items.map((item) => ({
          id: item.id,
          content: item.content,
          author: item.author,
          createdAt: item.createdAt,
          likes: item.likes,
          likedByMe: userId ? likedSet.has(item.id) : false,
          isRequested: userId ? requestedSet.has(item.id) : false,
          isMine: userId ? item.authorId === userId : false,
          type: item.type,
          targetPerson: null,
          isPinned: item.isPinned,
          reportCount: item.reportCount,
        }))
      );
    }

    // Keep realName OUT of req.user; fetch only for verified non-admin tagged matching.
    // Run independent reads (realName + InteractionRequests) in parallel.
    const [targetMatchUser, allMyInteractions] = await Promise.all([
      userId && !isAdmin && isVerified
        ? prisma.user.findUnique({
            where: { id: userId },
            select: { realName: true },
          })
        : Promise.resolve(null),
      userId
        ? prisma.interactionRequest.findMany({
            where: {
              OR: [{ targetUserId: userId }, { confessorId: userId }],
            },
            select: { confessionId: true, targetUserId: true, confessorAction: true },
          })
        : Promise.resolve([]),
    ]);
    const userRealName = (targetMatchUser?.realName || "").trim();

    const baseFilter: any = {
      status: "visible",
      isApproved: true,
    };

    if (hasCollegeFilter) {
      whereFilter(baseFilter, "collegeName", String(college));
    }
    if (hasBranchFilter) whereFilter(baseFilter, "branch", String(branch));
    if (hasYearFilter) whereFilter(baseFilter, "yearSemester", String(year));
    if (hasSearchFilter) {
      const s = String(search).trim();
      baseFilter.OR = [
        { content: { contains: s, mode: "insensitive" } },
        { targetPerson: { contains: s, mode: "insensitive" } },
        { author: { anonymousUsername: { contains: s, mode: "insensitive" } } },
      ];
    }

    // Single merged InteractionRequest query covers both tagged-visibility and isRequested badges.
    const userRequestsSet = new Set<string>();
    const myTaggedConfessionIds: string[] = [];
    const inactiveActions = new Set(["Declined", "declined", "Rejected", "rejected"]);
    for (const r of allMyInteractions) {
      if (!r.confessionId) continue;
      if (r.targetUserId === userId) {
        myTaggedConfessionIds.push(r.confessionId);
      }
      if (!inactiveActions.has(r.confessorAction)) {
        userRequestsSet.add(r.confessionId);
      }
    }

    // Visibility rules:
    // 1. Admins/Super Admins see all approved stories.
    // 2. Verified users see public stories PLUS tagged stories where they are author, tagged recipient, or linked in interaction.
    // 3. Unverified users see public stories only.
    let visibilityFilter: any;
    if (isAdmin) {
      visibilityFilter = {};
    } else if (userId && isVerified) {
      const taggedConditions: any[] = [{ authorId: userId }, { targetPerson: { equals: userId } }];
      if (userMysteryName) {
        taggedConditions.push({ targetPerson: { equals: userMysteryName, mode: "insensitive" } });
      }
      if (userRealName) {
        taggedConditions.push({ targetPerson: { equals: userRealName, mode: "insensitive" } });
      }
      if (userEmail) {
        taggedConditions.push({ targetPerson: { equals: userEmail, mode: "insensitive" } });
      }
      if (myTaggedConfessionIds.length > 0) {
        taggedConditions.push({ id: { in: myTaggedConfessionIds } });
      }

      visibilityFilter = {
        OR: [
          { type: "public" },
          {
            type: "tagged",
            OR: taggedConditions,
          },
        ],
      };
    } else {
      visibilityFilter = { type: "public" };
    }

    const andConditions: any[] = [baseFilter, visibilityFilter];
    if (cursor) {
      const cursorDate = new Date(cursor.t);
      const afterInUnpinned = {
        isPinned: false,
        OR: [
          { createdAt: { lt: cursorDate } },
          { createdAt: cursorDate, id: { lt: cursor.id } },
        ],
      };
      if (cursor.p) {
        andConditions.push({
          OR: [
            {
              isPinned: true,
              OR: [
                { createdAt: { lt: cursorDate } },
                { createdAt: cursorDate, id: { lt: cursor.id } },
              ],
            },
            { isPinned: false },
          ],
        });
      } else {
        andConditions.push(afterInUnpinned);
      }
    }

    const rows = await prisma.confession.findMany({
      where: { AND: andConditions },
      include: {
        author: { select: publicAuthorSelect },
        _count: { select: { likes: true, comments: true } },
        likes: userId
          ? { where: { userId }, select: { userId: true }, take: 1 }
          : { select: { userId: true }, take: 0 },
      },
      orderBy: [{ isPinned: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
    });

    const hasMore = rows.length > limit;
    const confessions = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor =
      hasMore && confessions.length > 0
        ? encodeFeedCursor(confessions[confessions.length - 1])
        : null;

    res.setHeader("X-Has-More", hasMore ? "true" : "false");
    if (nextCursor) {
      res.setHeader("X-Next-Cursor", nextCursor);
    }

    const mapped = confessions.map((c: any) => {
      const isLiked = userId
        ? Array.isArray(c.likes) && c.likes.some((l: any) => l.userId === userId)
        : false;
      const likeCount =
        typeof c._count?.likes === "number"
          ? c._count.likes
          : Array.isArray(c.likes)
          ? c.likes.length
          : 0;
      const isRequested = userId ? userRequestsSet.has(c.id) : false;
      const isMine = userId
        ? c.authorId === userId
        : Boolean(userMysteryName && c.author?.anonymousUsername?.toLowerCase() === userMysteryName.toLowerCase());

      return {
        id: c.id,
        content: c.content,
        author: c.author?.anonymousUsername || "Anonymous",
        createdAt: c.createdAt.toISOString(),
        likes: likeCount,
        likedByMe: isLiked,
        isRequested: isRequested,
        isMine: Boolean(isMine),
        type: c.type,
        targetPerson: isVerifiedOrAdmin(req.user) ? c.targetPerson : null,
        isPinned: c.isPinned,
        reportCount: c.reportCount,
      };
    });

    return res.json(mapped);
  } catch (err: any) {
    return sendServerError(res, "confession_feed", err);
  }
};

function whereFilter(filterObj: any, field: string, value: string) {
  filterObj[field] = value;
}

confessionRouter.get("/", authenticateJwt, handleGetFeed);
confessionRouter.get("/feed", authenticateJwt, handleGetFeed);
confessionRouter.get("/search", authenticateJwt, handleGetFeed);

// GET /api/confession/targeted
confessionRouter.get("/targeted", authenticateJwt, requireVerified, async (req: Request, res: Response) => {
  try {
    const userId = req.user!.id;
    const dbUser = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, anonymousUsername: true, realName: true },
    });

    const myName = (dbUser?.anonymousUsername || req.user?.mysteryName || "").trim();
    const myReal = (dbUser?.realName || "").trim();

    const conditions: any[] = [{ targetPerson: { equals: userId } }];
    if (myName) conditions.push({ targetPerson: { contains: myName, mode: "insensitive" } });
    if (myReal) conditions.push({ targetPerson: { contains: myReal, mode: "insensitive" } });

    const confessions = await prisma.confession.findMany({
      where: {
        type: "tagged",
        OR: conditions,
      },
      include: {
        author: { select: publicAuthorSelect },
        likes: { select: { userId: true } },
      },
      orderBy: { createdAt: "desc" },
    });

    return res.json(
      confessions.map((c) => ({
        id: c.id,
        content: c.content,
        author: c.author?.anonymousUsername || "Anonymous",
        createdAt: c.createdAt.toISOString(),
        likes: c.likes.length,
        likedByMe: c.likes.some((l) => l.userId === userId),
        isMine: c.authorId === userId,
        type: c.type,
        targetPerson: c.targetPerson,
        isPinned: c.isPinned,
        reportCount: c.reportCount,
      }))
    );
  } catch (err: any) {
    return sendServerError(res, "confession_targeted", err);
  }
});

// GET /api/confession/my
confessionRouter.get("/my", authenticateJwt, async (req: Request, res: Response) => {
  try {
    const userId = req.user!.id;
    const where: any = isVerifiedOrAdmin(req.user)
      ? { authorId: userId }
      : { authorId: userId, type: "public" };
    const confessions = await prisma.confession.findMany({
      where,
      include: {
        author: { select: publicAuthorSelect },
        likes: { select: { userId: true } },
      },
      orderBy: { createdAt: "desc" },
    });
    return res.json(
      confessions.map((c) => ({
        id: c.id,
        content: c.content,
        author: c.author?.anonymousUsername || "Me",
        createdAt: c.createdAt.toISOString(),
        likes: c.likes.length,
        likesCount: c.likes.length,
        type: c.type,
        targetPerson: isVerifiedOrAdmin(req.user) ? c.targetPerson : null,
        isMine: true,
      }))
    );
  } catch (err: any) {
    return sendServerError(res, "confession_my", err);
  }
});

// GET /api/confession/users/search
confessionRouter.get("/users/search", authIpSafetyLimiter, authenticateJwt, requireVerified, searchUserLimiter, async (req: Request, res: Response) => {
  try {
    const query = String(req.query.q || req.query.search || "").trim();
    if (!query) return res.json([]);

    const users = await prisma.user.findMany({
      where: {
        isActive: true,
        OR: [
          { anonymousUsername: { contains: query, mode: "insensitive" } },
          { collegeName: { contains: query, mode: "insensitive" } },
        ],
      },
      select: userSearchSelect,
      take: 10,
    });

    return res.json(
      users.map((u) => ({
        id: u.id,
        secretName: u.anonymousUsername,
        college: u.collegeName || "Campus",
        branch: u.branch || "Student",
        isVerifiedBadge: u.isVerifiedBadge || false,
      }))
    );
  } catch (err: any) {
    return sendServerError(res, "confession_user_search", err);
  }
});

// POST /api/confession
confessionRouter.post("/", authIpSafetyLimiter, authenticateJwt, postConfessionUserLimiter, async (req: Request, res: Response) => {
  try {
    const parsed = parseBody(createConfessionSchema, req, res);
    if (!parsed) return;
    const { content, targetPerson, type, college, branch, semester, authorMysteryName } = parsed;
    const userId = req.user!.id;

    let user: any = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, anonymousUsername: true, realName: true, collegeName: true, branch: true, yearSemester: true },
    });
    if (!user) {
      return res.status(401).json({ error: "Unauthorized." });
    }
    // Profile fields must only be changed via PUT /api/profile (not during confession creation).

    const isTagged = type === "tagged" || type === 2 || Boolean(targetPerson);
    if (isTagged && !isVerifiedOrAdmin(req.user)) {
      return res.status(403).json(VERIFICATION_REQUIRED_PAYLOAD);
    }
    const confessionType = isTagged ? "tagged" : "public";

    const confession = await prisma.confession.create({
      data: {
        authorId: user.id,
        content: content ? content.trim() : "",
        targetPerson: targetPerson ? String(targetPerson).trim() : null,
        type: confessionType,
        collegeName: college || user.collegeName || "Arya (MAIN), kukas",
        branch: branch || user.branch || "CS",
        yearSemester: semester || user.yearSemester || "1",
        isApproved: true,
        status: "visible",
      },
      include: {
        author: { select: publicAuthorSelect },
      },
    });

    const authorDisplayName = authorMysteryName || confession.author?.anonymousUsername || user.anonymousUsername || "Anonymous";

    if (confession.type === "public") {
      invalidatePublicFeedCache();
    }

    // Fire-and-forget non-critical tagged notification & WS push after the confession is saved.
    if (isTagged && confession.targetPerson) {
      const cleanTarget = confession.targetPerson.trim();
      const createdConfessionId = confession.id;
      const createdContent = confession.content;
      const authorId = user.id;

      void (async () => {
        const targetUser = await prisma.user.findFirst({
          where: {
            OR: [
              { id: cleanTarget },
              { realName: { equals: cleanTarget, mode: "insensitive" } },
              { anonymousUsername: { equals: cleanTarget, mode: "insensitive" } },
              { email: { equals: cleanTarget, mode: "insensitive" } },
            ],
          },
          select: { id: true },
        });

        if (targetUser && targetUser.id !== authorId) {
          // Create InteractionRequest with explicit semantics: User A (Author) = confessorId, User B (Tagged) = targetUserId
          const interaction = await prisma.interactionRequest.create({
            data: {
              confessionId: createdConfessionId,
              confessorId: authorId,
              targetUserId: targetUser.id,
              targetResponse: "TaggedAlert",
              confessorAction: "Pending",
            },
          });

          // Create persistent notification for targetUser
          const notif = await prisma.notification.create({
            data: {
              userId: targetUser.id,
              type: "TaggedConfession",
              title: "Someone tagged you in a secret story! 💌",
              body: `You were tagged in a campus story: "${createdContent.substring(0, 45)}..."`,
              data: JSON.stringify({
                confessionId: createdConfessionId,
                interactionRequestId: interaction.id,
                authorName: authorDisplayName,
              }),
            },
          });

          // Emit real-time WebSocket events to recipient
          emitToUser(targetUser.id, "NotificationReceived", notif);
          emitToUser(targetUser.id, "InteractionRequestReceived", {
            id: interaction.id,
            fromUser: authorDisplayName,
            requesterId: authorId,
            confessionId: createdConfessionId,
            confessionContent: createdContent,
            status: "pending",
            createdAt: interaction.createdAt,
          });
        }
      })().catch((notifErr) => {
        logSafeError("confession_tagged_notification", req.requestId, notifErr);
      });
    }

    broadcastGlobal("AdminActivity", {
      type: "confession",
      event: "created",
      category: confession.type,
      timestamp: new Date().toISOString(),
    });

    return res.status(201).json({
      id: confession.id,
      content: confession.content,
      author: authorDisplayName,
      createdAt: confession.createdAt.toISOString(),
      likes: 0,
      likedByMe: false,
      isRequested: false,
      type: confession.type,
      targetPerson: confession.targetPerson,
      isPinned: false,
    });
  } catch (err: any) {
    return sendServerError(res, "confession_create", err);
  }
});

// POST /api/confession/:id/like
confessionRouter.post("/:id/like", authIpSafetyLimiter, authenticateJwt, likeUserLimiter, async (req: Request, res: Response) => {
  try {
    const confessionId = String(req.params.id);
    const userId = req.user!.id;

    // Fetch confession and existing like record in parallel to cut round-trip latency.
    const [confession, existing] = await Promise.all([
      prisma.confession.findUnique({
        where: { id: confessionId },
        include: { author: { select: publicAuthorSelect } },
      }),
      prisma.confessionLike.findUnique({
        where: {
          confessionId_userId: {
            confessionId,
            userId,
          },
        },
        select: { id: true },
      }),
    ]);

    if (!confession) {
      return res.status(404).json({ error: "Confession not found." });
    }
    if (confession.type !== "public" && !isVerifiedOrAdmin(req.user)) {
      return res.status(403).json(VERIFICATION_REQUIRED_PAYLOAD);
    }

    let liked = false;
    if (existing) {
      await prisma.confessionLike.delete({
        where: { id: existing.id },
      });
      liked = false;
    } else {
      await prisma.confessionLike.create({
        data: {
          confessionId,
          userId,
        },
      });
      liked = true;

      // Coalesced in-app notification for story author (ignores self-likes).
      if (confession.authorId && confession.authorId !== userId) {
        try {
          const actorHandle = (req.user?.mysteryName || "Someone").trim() || "Someone";
          const snippet = confession.content.substring(0, 40);
          const matchToken = `"confessionId":${JSON.stringify(confessionId)}`;

          const unreadExisting = await prisma.notification.findFirst({
            where: {
              userId: confession.authorId,
              type: "StoryLiked",
              isRead: false,
              data: { contains: matchToken },
            },
            orderBy: { createdAt: "desc" },
            select: { id: true, data: true },
          });

          let notif: any;
          if (unreadExisting) {
            let prevCount = 1;
            try {
              const parsed = JSON.parse(unreadExisting.data || "{}");
              if (typeof parsed.count === "number" && parsed.count >= 1) {
                prevCount = parsed.count;
              }
            } catch {}
            const nextCount = prevCount + 1;
            const others = nextCount - 1;
            const body =
              others === 1
                ? `${actorHandle} and 1 other liked your story: "${snippet}..."`
                : `${actorHandle} and ${others} others liked your story: "${snippet}..."`;

            notif = await prisma.notification.update({
              where: { id: unreadExisting.id },
              data: {
                title: "New Likes on your Story! ❤️",
                body,
                data: JSON.stringify({ confessionId, count: nextCount }),
                createdAt: new Date(),
              },
            });
          } else {
            notif = await prisma.notification.create({
              data: {
                userId: confession.authorId,
                type: "StoryLiked",
                title: "New Like on your Story! ❤️",
                body: `${actorHandle} liked your story: "${snippet}..."`,
                data: JSON.stringify({ confessionId, count: 1 }),
              },
            });
          }

          if (shouldEmitLikeNotification(confession.authorId, confessionId)) {
            emitToUser(confession.authorId, "NotificationReceived", notif);
          }
        } catch (notifErr) {
          logSafeError("confession_like_notification", req.requestId, notifErr);
        }
      }
    }

    const totalLikes = await prisma.confessionLike.count({ where: { confessionId } });

    // Real-time broadcast updated like count to everyone
    broadcastGlobal("ConfessionLiked", { id: confessionId, likes: totalLikes, likedByMe: liked });

    return res.json({ id: confessionId, liked, likes: totalLikes, likesCount: totalLikes });
  } catch (err: any) {
    return sendServerError(res, "confession_like", err);
  }
});

// GET /api/confession/:id/comments
confessionRouter.get("/:id/comments", authenticateJwt, async (req: Request, res: Response) => {
  try {
    const confessionId = String(req.params.id);
    const confession = await prisma.confession.findUnique({
      where: { id: confessionId },
      select: { id: true, type: true, authorId: true, targetPerson: true, status: true, isApproved: true },
    });
    if (!confession) {
      return res.status(404).json({ error: "Confession not found." });
    }
    const access = await canAccessConfession(req.user!, confession);
    if (!access.ok) {
      return res.status(access.status).json(access.payload);
    }
    const comments = await prisma.confessionComment.findMany({
      where: { confessionId },
      include: { author: { select: publicAuthorSelect } },
      orderBy: { createdAt: "asc" },
    });
    return res.json(
      comments.map((c) => ({
        id: c.id,
        content: c.content,
        author: c.author?.anonymousUsername || "Anonymous",
        createdAt: c.createdAt.toISOString(),
      }))
    );
  } catch (err: any) {
    return sendServerError(res, "confession_comments_list", err);
  }
});

// POST /api/confession/:id/comments
confessionRouter.post("/:id/comments", authIpSafetyLimiter, authenticateJwt, requireVerified, commentUserLimiter, async (req: Request, res: Response) => {
  try {
    const confessionId = String(req.params.id);
    const userId = req.user!.id;
    const parsed = parseBody(createCommentSchema, req, res);
    if (!parsed) return;
    const rawContent = parsed.content;
    const confession = await prisma.confession.findUnique({
      where: { id: confessionId },
      select: { id: true, type: true, authorId: true, targetPerson: true, status: true, isApproved: true },
    });
    if (!confession) {
      return res.status(404).json({ error: "Confession not found." });
    }
    const access = await canAccessConfession(req.user!, confession);
    if (!access.ok) {
      return res.status(access.status).json(access.payload);
    }

    const comment = await prisma.confessionComment.create({
      data: {
        confessionId,
        authorId: userId,
        content: rawContent,
      },
      include: { author: { select: publicAuthorSelect } },
    });
    return res.json({
      id: comment.id,
      content: comment.content,
      author: comment.author?.anonymousUsername || "Anonymous",
      createdAt: comment.createdAt.toISOString(),
    });
  } catch (err: any) {
    return sendServerError(res, "confession_comment_create", err);
  }
});

