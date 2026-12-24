import { Router, Request, Response } from "express";
import { prisma } from "../prisma";
import { authenticateJwt, requireVerified } from "../middleware/auth";
import { broadcastToChatRoom, emitToUser } from "../websocket/chatHub";
import { getAuthorizedChatRoom } from "../services/chatRoomAuth";
import { getTopReadyToMeetSponsor } from "../services/sponsorService";
import { publicAuthorSelect } from "../db/userSelects";
import { sendServerError, logSafeError } from "../utils/errorHandler";
import { authIpSafetyLimiter, chatMessageUserLimiter, readyToMeetUserLimiter } from "../middleware/rateLimiters";
import { parseBody, chatMessageSchema, readyToMeetToggleSchema } from "../validation/schemas";

export const chatRoomRouter = Router();

// GET /api/chatroom — Get all active chat rooms for current user
chatRoomRouter.get("/", authenticateJwt, requireVerified, async (req: Request, res: Response) => {
  try {
    const userId = req.user!.id;
    const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : 50;
    const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.floor(rawLimit))) : 50;

    const rooms = await prisma.chatRoom.findMany({
      where: {
        OR: [{ user1Id: userId }, { user2Id: userId }],
      },
      include: {
        user1: { select: publicAuthorSelect },
        user2: { select: publicAuthorSelect },
        messages: { orderBy: { sentAt: "desc" }, take: 1 },
      },
      orderBy: { createdAt: "desc" },
      take: limit,
    });

    const mapped = rooms.map((r) => {
      const isUser1 = r.user1Id === userId;
      const partner = isUser1 ? r.user2 : r.user1;
      const partnerName = partner?.anonymousUsername || (isUser1 ? "User 2" : "User 1");
      const lastMsg = r.messages[0];
      const lastActiveTime = lastMsg ? new Date(lastMsg.sentAt).getTime() : new Date(r.createdAt).getTime();

      const user1Ready = Boolean(r.user1ReadyToMeet);
      const user2Ready = Boolean(r.user2ReadyToMeet);
      const myReadyToMeet = isUser1 ? user1Ready : user2Ready;
      const partnerReadyToMeet = isUser1 ? user2Ready : user1Ready;
      const isMutualReady = user1Ready && user2Ready;

      return {
        id: r.id,
        partnerId: partner?.id,
        name: partnerName,
        partnerName,
        letter: partnerName ? partnerName.charAt(0).toUpperCase() : "A",
        status: "Online",
        lastMessage: lastMsg ? lastMsg.content : "Connected! Say hello 👋",
        lastSenderId: lastMsg?.senderId,
        lastMessageAt: lastMsg ? lastMsg.sentAt.toISOString() : null,
        lastActiveTime,
        unread: lastMsg ? (!lastMsg.isRead && lastMsg.senderId !== userId) : false,
        isActive: r.isActive,
        myReadyToMeet,
        partnerReadyToMeet,
        isMutualReady,
        readyMatchedAt: r.readyMatchedAt ? new Date(r.readyMatchedAt).toISOString() : null,
        createdAt: r.createdAt.toISOString(),
        user1: { id: r.user1Id, name: r.user1?.anonymousUsername },
        user2: { id: r.user2Id, name: r.user2?.anonymousUsername },
      };
    });

    mapped.sort((a, b) => b.lastActiveTime - a.lastActiveTime);

    return res.json(mapped);
  } catch (err: any) {
    logSafeError("chatroom_list", req.requestId, err);
    return res.json([]);
  }
});

// GET /api/chatroom/:id
chatRoomRouter.get("/:id", authenticateJwt, requireVerified, async (req: Request, res: Response) => {
  try {
    const chatRoomId = String(req.params.id);
    const currentUserId = req.user!.id;
    const userRole = req.user?.role;

    const authResult = await getAuthorizedChatRoom(chatRoomId, req.user!, { allowInactiveRead: true });
    if (!authResult.ok) {
      if (authResult.reason === "not_found") {
        return res.status(404).json({ error: "Room not found" });
      }
      return res.status(403).json({ error: "Access forbidden. You are not a participant in this room." });
    }

    const room = await prisma.chatRoom.findUnique({
      where: { id: chatRoomId },
      include: {
        user1: { select: publicAuthorSelect },
        user2: { select: publicAuthorSelect },
      },
    });

    if (!room) return res.status(404).json({ error: "Room not found" });

    const isUser1 = room.user1Id === currentUserId;
    const partner = isUser1 ? room.user2 : room.user1;
    const partnerName = partner?.anonymousUsername || (isUser1 ? "Student 2" : "Student 1");
    const user1Ready = Boolean(room.user1ReadyToMeet);
    const user2Ready = Boolean(room.user2ReadyToMeet);
    const myReadyToMeet = isUser1 ? user1Ready : user2Ready;
    const partnerReadyToMeet = isUser1 ? user2Ready : user1Ready;
    const isMutualReady = user1Ready && user2Ready;

    return res.json({
      id: room.id,
      partnerId: partner?.id,
      partnerName,
      name: partnerName,
      status: "Online",
      letter: partnerName ? partnerName.charAt(0).toUpperCase() : "A",
      isActive: room.isActive,
      myReadyToMeet,
      partnerReadyToMeet,
      isMutualReady,
      readyMatchedAt: room.readyMatchedAt ? new Date(room.readyMatchedAt).toISOString() : null,
      user1: { id: room.user1Id, name: room.user1?.anonymousUsername },
      user2: { id: room.user2Id, name: room.user2?.anonymousUsername },
    });
  } catch (err: any) {
    return sendServerError(res, "chatroom_get", err);
  }
});

interface ChatCursor {
  t: string;
  id: string | null;
}

export function encodeChatCursor(msg: { sentAt: Date | string; id: string }): string {
  const iso = msg.sentAt instanceof Date ? msg.sentAt.toISOString() : new Date(msg.sentAt).toISOString();
  return Buffer.from(JSON.stringify({ t: iso, id: msg.id }), "utf8").toString("base64url");
}

function decodeChatCursor(raw: unknown): ChatCursor | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const trimmed = raw.trim();
  // Try opaque base64url { t, id } first
  try {
    const parsed = JSON.parse(Buffer.from(trimmed, "base64url").toString("utf8"));
    if (
      parsed &&
      typeof parsed.t === "string" &&
      !Number.isNaN(Date.parse(parsed.t)) &&
      typeof parsed.id === "string" &&
      parsed.id.trim().length > 0
    ) {
      return { t: new Date(parsed.t).toISOString(), id: parsed.id };
    }
  } catch {}
  // Fallback: plain ISO timestamp for backwards compatibility
  const asDate = new Date(trimmed);
  if (!Number.isNaN(asDate.getTime())) {
    return { t: asDate.toISOString(), id: null };
  }
  return null;
}

// GET /api/chatroom/:id/messages
chatRoomRouter.get("/:id/messages", authenticateJwt, requireVerified, async (req: Request, res: Response) => {
  try {
    const chatRoomId = String(req.params.id);
    const currentUserId = req.user!.id;

    const authResult = await getAuthorizedChatRoom(chatRoomId, req.user!, { allowInactiveRead: true });
    if (!authResult.ok) {
      if (authResult.reason === "not_found") {
        return res.status(404).json({ error: "Room not found" });
      }
      return res.status(403).json({ error: "Access forbidden. You are not a participant in this room." });
    }

    const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : 50;
    const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.floor(rawLimit))) : 50;

    const rawBefore = req.query.before !== undefined ? String(req.query.before).trim() : "";
    const rawAfter = req.query.after !== undefined ? String(req.query.after).trim() : "";
    if (rawBefore && rawAfter) {
      return res.status(400).json({ error: "Provide only one of 'before' or 'after' cursors." });
    }

    let chronological: any[];
    let hasMore: boolean;
    let nextCursor: string | null = null;

    if (rawAfter) {
      const after = decodeChatCursor(rawAfter);
      if (!after) {
        return res.status(400).json({ error: "Invalid after cursor." });
      }
      const afterDate = new Date(after.t);
      const where: any = after.id
        ? {
            chatRoomId,
            OR: [
              { sentAt: { gt: afterDate } },
              { sentAt: afterDate, id: { gt: after.id } },
            ],
          }
        : { chatRoomId, sentAt: { gt: afterDate } };

      const rows = await prisma.chatMessage.findMany({
        where,
        include: { sender: { select: publicAuthorSelect } },
        orderBy: [{ sentAt: "asc" }, { id: "asc" }],
        take: limit + 1,
      });

      hasMore = rows.length > limit;
      chronological = hasMore ? rows.slice(0, limit) : rows;
      if (hasMore && chronological.length > 0) {
        nextCursor = encodeChatCursor(chronological[chronological.length - 1]);
      }
    } else {
      const where: any = { chatRoomId };
      if (rawBefore) {
        const before = decodeChatCursor(rawBefore);
        if (!before) {
          return res.status(400).json({ error: "Invalid before cursor." });
        }
        const beforeDate = new Date(before.t);
        if (before.id) {
          where.OR = [
            { sentAt: { lt: beforeDate } },
            { sentAt: beforeDate, id: { lt: before.id } },
          ];
        } else {
          where.sentAt = { lt: beforeDate };
        }
      }

      // Fetch newest first with limit + 1 and stable (sentAt, id) tie-breaker, then reverse to chronological order.
      const rows = await prisma.chatMessage.findMany({
        where,
        include: { sender: { select: publicAuthorSelect } },
        orderBy: [{ sentAt: "desc" }, { id: "desc" }],
        take: limit + 1,
      });

      hasMore = rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;
      chronological = [...pageRows].reverse();
      if (hasMore && chronological.length > 0) {
        nextCursor = encodeChatCursor(chronological[0]);
      }
    }

    const roomFlags = await prisma.chatRoom.findUnique({
      where: { id: chatRoomId },
      select: { user1Id: true, user1ReadyToMeet: true, user2ReadyToMeet: true },
    });
    if (roomFlags) {
      const isUser1 = roomFlags.user1Id === currentUserId;
      const u1Ready = Boolean(roomFlags.user1ReadyToMeet);
      const u2Ready = Boolean(roomFlags.user2ReadyToMeet);
      res.setHeader("X-My-Ready-To-Meet", (isUser1 ? u1Ready : u2Ready) ? "true" : "false");
      res.setHeader("X-Partner-Ready-To-Meet", (isUser1 ? u2Ready : u1Ready) ? "true" : "false");
      res.setHeader("X-Mutual-Ready", u1Ready && u2Ready ? "true" : "false");
    }

    res.setHeader("X-Has-More", hasMore ? "true" : "false");
    if (nextCursor) {
      res.setHeader("X-Next-Cursor", nextCursor);
    }

    return res.json(
      chronological.map((m: any) => ({
        id: m.id,
        senderId: m.senderId,
        sender: currentUserId && m.senderId === currentUserId ? "me" : "them",
        senderName: m.sender?.anonymousUsername || "Anonymous",
        content: m.content,
        text: m.content,
        sentAt: new Date(m.sentAt).toISOString(),
        isRead: m.isRead,
      }))
    );
  } catch (err: any) {
    return res.json([]);
  }
});

// POST /api/chatroom/:id/messages
chatRoomRouter.post("/:id/messages", authIpSafetyLimiter, authenticateJwt, requireVerified, chatMessageUserLimiter, async (req: Request, res: Response) => {
  try {
    const chatRoomId = String(req.params.id);
    const senderId = req.user!.id;
    const parsed = parseBody(chatMessageSchema, req, res);
    if (!parsed) return;
    const content = parsed.content;

    const authResult = await getAuthorizedChatRoom(chatRoomId, req.user!);
    if (!authResult.ok) {
      if (authResult.reason === "not_found") {
        return res.status(404).json({ error: "Chat room not found." });
      }
      if (authResult.reason === "inactive") {
        return res.status(403).json({ error: "Chat room is inactive." });
      }
      return res.status(403).json({ error: "Forbidden. You cannot send messages to this chat room." });
    }

    const sender = await prisma.user.findUnique({
      where: { id: senderId },
      select: publicAuthorSelect,
    });
    if (!sender) {
      return res.status(404).json({ error: "Sender account not found." });
    }

    const message = await prisma.chatMessage.create({
      data: {
        chatRoomId,
        senderId: sender.id,
        content: content || "",
        sentAt: new Date(),
      },
      include: { sender: { select: publicAuthorSelect } },
    });

    const payload = {
      id: message.id,
      chatRoomId,
      senderId: message.senderId,
      sender: "them",
      senderName: sender.anonymousUsername || "Anonymous",
      content: message.content,
      text: message.content,
      sentAt: message.sentAt.toISOString(),
    };

    // Broadcast to SignalR/WebSocket chat room
    try {
      broadcastToChatRoom(chatRoomId, "ReceiveMessage", payload);
    } catch (_) {}

    return res.json({
      id: message.id,
      senderId: message.senderId,
      sender: "me",
      senderName: sender.anonymousUsername || "Anonymous",
      content: message.content,
      text: message.content,
      sentAt: message.sentAt.toISOString(),
    });
  } catch (err: any) {
    return sendServerError(res, "chatroom_send_message", err);
  }
});

// PATCH /api/chatroom/:id/ready-to-meet — per-participant mutual Ready-to-Meet toggle
chatRoomRouter.patch(
  "/:id/ready-to-meet",
  authIpSafetyLimiter,
  authenticateJwt,
  requireVerified,
  readyToMeetUserLimiter,
  async (req: Request, res: Response) => {
    try {
      const chatRoomId = String(req.params.id);
      const userId = req.user!.id;
      const parsed = parseBody(readyToMeetToggleSchema, req, res);
      if (!parsed) return;

      const authResult = await getAuthorizedChatRoom(chatRoomId, req.user!);
      if (!authResult.ok) {
        if (authResult.reason === "not_found") {
          return res.status(404).json({ error: "Chat room not found." });
        }
        if (authResult.reason === "inactive") {
          return res.status(403).json({ error: "Chat room is frozen." });
        }
        return res.status(403).json({ error: "Forbidden. You are not a participant in this room." });
      }

      const room = await prisma.chatRoom.findUnique({
        where: { id: chatRoomId },
        select: {
          id: true,
          user1Id: true,
          user2Id: true,
          isActive: true,
          user1ReadyToMeet: true,
          user2ReadyToMeet: true,
          readyMatchedAt: true,
        },
      });
      if (!room) {
        return res.status(404).json({ error: "Chat room not found." });
      }

      const isUser1 = room.user1Id === userId;
      const isUser2 = room.user2Id === userId;
      if (!isUser1 && !isUser2) {
        return res.status(403).json({ error: "Forbidden. Only room participants can toggle Ready to Meet." });
      }

      const wasMutual = Boolean(room.user1ReadyToMeet && room.user2ReadyToMeet);
      const nextUser1Ready = isUser1 ? parsed.ready : Boolean(room.user1ReadyToMeet);
      const nextUser2Ready = isUser2 ? parsed.ready : Boolean(room.user2ReadyToMeet);
      const isMutualReady = nextUser1Ready && nextUser2Ready;
      // Only trigger auto-popup once per room (when readyMatchedAt was previously null)
      const justMatched = !wasMutual && isMutualReady && !room.readyMatchedAt;

      const updateData: Record<string, any> = isUser1
        ? { user1ReadyToMeet: parsed.ready }
        : { user2ReadyToMeet: parsed.ready };
      if (justMatched) {
        updateData.readyMatchedAt = new Date();
      }

      const updated = await prisma.chatRoom.update({
        where: { id: room.id },
        data: updateData,
        select: {
          id: true,
          user1Id: true,
          user2Id: true,
          user1ReadyToMeet: true,
          user2ReadyToMeet: true,
          readyMatchedAt: true,
        },
      });

      const finalU1 = Boolean(updated.user1ReadyToMeet);
      const finalU2 = Boolean(updated.user2ReadyToMeet);
      const finalMutual = finalU1 && finalU2;
      const matchedAtIso = updated.readyMatchedAt ? updated.readyMatchedAt.toISOString() : null;

      let sponsorForCaller: any = null;
      let sponsorForPartner: any = null;
      if (justMatched) {
        const partnerId = isUser1 ? updated.user2Id : updated.user1Id;
        [sponsorForCaller, sponsorForPartner] = await Promise.all([
          getTopReadyToMeetSponsor(userId),
          getTopReadyToMeetSponsor(partnerId),
        ]);
      }

      try {
        const callerSponsor = isUser1 ? sponsorForCaller : sponsorForPartner;
        const partnerSponsor = isUser1 ? sponsorForPartner : sponsorForCaller;

        emitToUser(updated.user1Id, "ReadyToMeetUpdated", {
          roomId: updated.id,
          user1Ready: finalU1,
          user2Ready: finalU2,
          myReadyToMeet: finalU1,
          partnerReadyToMeet: finalU2,
          isMutualReady: finalMutual,
          justMatched,
          readyMatchedAt: matchedAtIso,
          ...(justMatched && callerSponsor ? { sponsor: callerSponsor } : {}),
        });

        emitToUser(updated.user2Id, "ReadyToMeetUpdated", {
          roomId: updated.id,
          user1Ready: finalU1,
          user2Ready: finalU2,
          myReadyToMeet: finalU2,
          partnerReadyToMeet: finalU1,
          isMutualReady: finalMutual,
          justMatched,
          readyMatchedAt: matchedAtIso,
          ...(justMatched && partnerSponsor ? { sponsor: partnerSponsor } : {}),
        });
      } catch (_) {}

      return res.json({
        roomId: updated.id,
        myReadyToMeet: isUser1 ? finalU1 : finalU2,
        partnerReadyToMeet: isUser1 ? finalU2 : finalU1,
        isMutualReady: finalMutual,
        justMatched,
        readyMatchedAt: matchedAtIso,
        ...(justMatched && sponsorForCaller ? { sponsor: sponsorForCaller } : {}),
      });
    } catch (err: any) {
      return sendServerError(res, "chatroom_ready_to_meet", err);
    }
  }
);

