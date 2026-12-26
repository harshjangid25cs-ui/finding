import { prisma } from "../prisma";
import type { AuthenticatedUser } from "../middleware/auth";

export interface AuthorizedChatRoom {
  id: string;
  user1Id: string;
  user2Id: string;
  isActive: boolean;
  user1ReadyToMeet: boolean;
  user2ReadyToMeet: boolean;
  readyMatchedAt: Date | null;
}

export type ChatRoomAuthResult =
  | { ok: true; room: AuthorizedChatRoom }
  | { ok: false; reason: "not_found" | "inactive" | "forbidden" };

export interface ChatRoomAuthOptions {
  allowInactiveRead?: boolean;
}

export function isAdminRole(role?: string): boolean {
  return role === "Admin" || role === "Super Admin";
}

export async function getAuthorizedChatRoom(
  roomId: string,
  user: Pick<AuthenticatedUser, "id" | "role">,
  options?: ChatRoomAuthOptions
): Promise<ChatRoomAuthResult> {
  const cleanRoomId = typeof roomId === "string" ? roomId.trim() : "";
  if (!cleanRoomId) {
    return { ok: false, reason: "not_found" };
  }

  const room = await prisma.chatRoom.findUnique({
    where: { id: cleanRoomId },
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
    return { ok: false, reason: "not_found" };
  }

  const admin = isAdminRole(user.role);
  const participant = room.user1Id === user.id || room.user2Id === user.id;

  if (!participant && !admin) {
    return { ok: false, reason: "forbidden" };
  }

  if (!room.isActive && !admin && !options?.allowInactiveRead) {
    return { ok: false, reason: "inactive" };
  }

  return { ok: true, room };
}
