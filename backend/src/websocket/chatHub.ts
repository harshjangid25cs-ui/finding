import { WebSocketServer, WebSocket } from "ws";
import { IncomingMessage, Server as HttpServer } from "http";
import type { AuthenticatedUser } from "../middleware/auth";
import { getAuthorizedChatRoom, isAdminRole } from "../services/chatRoomAuth";

interface ExtendedWebSocket extends WebSocket {
  isAlive?: boolean;
  rooms?: Set<string>;
  authorizedRooms?: Set<string>;
  queue?: Promise<void>;
  messageTimestamps?: number[];
  messageFloodCount?: number;
  lastTypingAt?: number;
  user?: AuthenticatedUser;
  userId?: string;
  userName?: string;
  role?: string;
}

const RECORD_SEPARATOR = String.fromCharCode(0x1e);
const MAX_CHAT_MESSAGE_LENGTH = 4000;
const WS_MAX_PAYLOAD_BYTES = 64 * 1024;
const MESSAGE_RATE_LIMIT_MAX = 60;
const MESSAGE_RATE_LIMIT_WINDOW_MS = 60_000;
const MESSAGE_FLOOD_CLOSE_EXTRA = 60;
const TYPING_THROTTLE_MS = 1000;
const HEARTBEAT_INTERVAL_MS = 30_000;

let wss: WebSocketServer | null = null;
const roomSubscribers = new Map<string, Set<ExtendedWebSocket>>();
const userSockets = new Map<string, Set<ExtendedWebSocket>>();

function sendRawFrame(ws: WebSocket, payload: Record<string, any>) {
  if (ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify(payload) + RECORD_SEPARATOR);
  } catch {
    // ignore send failures on closing sockets
  }
}

function sendHubError(
  ws: ExtendedWebSocket,
  code: string,
  message: string,
  roomId?: string,
  invocationId?: string
) {
  sendRawFrame(ws, {
    type: 1,
    target: "HubError",
    arguments: [{ code, message, ...(roomId ? { roomId } : {}) }],
  });
  if (invocationId !== undefined) {
    sendRawFrame(ws, {
      type: 3,
      invocationId,
      error: message,
    });
  }
}

function sendInvocationOk(ws: ExtendedWebSocket, invocationId?: string) {
  if (invocationId !== undefined) {
    sendRawFrame(ws, {
      type: 3,
      invocationId,
    });
  }
}

async function ensureRoomAuthorized(
  ws: ExtendedWebSocket,
  rawRoomId: unknown,
  invocationId?: string
): Promise<string | null> {
  if (!ws.user || !ws.userId) {
    sendHubError(ws, "UNAUTHORIZED", "Unauthorized.", undefined, invocationId);
    return null;
  }

  const roomId = typeof rawRoomId === "string" ? rawRoomId.trim() : "";
  if (!roomId) {
    sendHubError(ws, "INVALID_ROOM_ID", "Invalid chat room ID.", undefined, invocationId);
    return null;
  }

  if (ws.authorizedRooms?.has(roomId)) {
    return roomId;
  }

  const authResult = await getAuthorizedChatRoom(roomId, ws.user);
  if (!authResult.ok) {
    if (authResult.reason === "not_found") {
      sendHubError(ws, "ROOM_NOT_FOUND", "Chat room not found.", roomId, invocationId);
    } else if (authResult.reason === "inactive") {
      sendHubError(ws, "ROOM_INACTIVE", "Chat room is inactive.", roomId, invocationId);
    } else {
      sendHubError(
        ws,
        "ROOM_ACCESS_DENIED",
        "Access forbidden. You are not a participant in this room.",
        roomId,
        invocationId
      );
    }
    return null;
  }

  if (!ws.authorizedRooms) ws.authorizedRooms = new Set<string>();
  ws.authorizedRooms.add(roomId);
  return roomId;
}

export function setupChatHub(server: HttpServer) {
  wss = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD_BYTES });

  wss.on("connection", (ws: ExtendedWebSocket, _req: IncomingMessage, user?: AuthenticatedUser) => {
    if (!user || !user.id) {
      ws.close(1008, "Unauthorized");
      return;
    }

    ws.isAlive = true;
    ws.rooms = new Set<string>();
    ws.authorizedRooms = new Set<string>();
    ws.queue = Promise.resolve();
    ws.messageTimestamps = [];
    ws.messageFloodCount = 0;
    ws.lastTypingAt = 0;
    ws.user = user;
    ws.userId = user.id;
    ws.userName = user.mysteryName || user.email || "";
    ws.role = user.role || "User";

    if (!userSockets.has(ws.userId)) {
      userSockets.set(ws.userId, new Set());
    }
    userSockets.get(ws.userId)!.add(ws);

    ws.on("pong", () => {
      ws.isAlive = true;
    });

    ws.on("error", () => {
      // Prevent protocol/maxPayload errors from crashing the process.
      // `ws` already sends the appropriate close frame (e.g. 1009) before emitting error.
    });

    ws.on("message", (raw: string | Buffer) => {
      try {
        const text = raw.toString();
        const parts = text.split(RECORD_SEPARATOR).filter(Boolean);

        for (const part of parts) {
          let data: any;
          try {
            data = JSON.parse(part);
          } catch {
            continue;
          }

          // SignalR Handshake Request
          if (data.protocol === "json") {
            ws.send(`{}` + RECORD_SEPARATOR);
            continue;
          }

          // SignalR Ping (type: 6)
          if (data.type === 6) {
            ws.send(`{"type":6}` + RECORD_SEPARATOR);
            continue;
          }

          // SignalR Invocation (type: 1), serialized per socket
          if (data.type === 1 && typeof data.target === "string") {
            const target = data.target;
            const args = Array.isArray(data.arguments) ? data.arguments : [];
            const invocationId =
              typeof data.invocationId === "string" ? data.invocationId : undefined;
            ws.queue = (ws.queue || Promise.resolve())
              .then(() => handleHubInvocation(ws, target, args, invocationId))
              .catch(() => {
                sendHubError(ws, "INTERNAL_ERROR", "Request failed.", undefined, invocationId);
              });
          }
        }
      } catch {
        console.warn("WebSocket frame processing error.");
      }
    });

    ws.on("close", () => {
      if (ws.userId) {
        const set = userSockets.get(ws.userId);
        if (set) {
          set.delete(ws);
          if (set.size === 0) userSockets.delete(ws.userId);
        }
      }
      if (ws.rooms) {
        for (const roomId of ws.rooms) {
          const set = roomSubscribers.get(roomId);
          if (set) {
            set.delete(ws);
            if (set.size === 0) roomSubscribers.delete(roomId);
          }
        }
        ws.rooms.clear();
      }
      ws.authorizedRooms?.clear();
    });
  });

  // Heartbeat keepalive (terminates dead sockets; cleaned up on server close)
  const heartbeat = setInterval(() => {
    if (!wss) return;
    wss.clients.forEach((ws: WebSocket) => {
      const extWs = ws as ExtendedWebSocket;
      if (!extWs.isAlive) return extWs.terminate();
      extWs.isAlive = false;
      extWs.ping();
    });
  }, HEARTBEAT_INTERVAL_MS);

  heartbeat.unref?.();

  wss.on("close", () => {
    clearInterval(heartbeat);
  });

  return wss;
}

export function closeChatHub(): Promise<void> {
  return new Promise((resolve) => {
    if (!wss) return resolve();
    for (const client of wss.clients) {
      try {
        client.close(1001, "Server shutting down");
      } catch {
        try {
          client.terminate();
        } catch {}
      }
    }
    roomSubscribers.clear();
    userSockets.clear();
    const current = wss;
    wss = null;
    current.close(() => resolve());
  });
}

async function handleHubInvocation(
  ws: ExtendedWebSocket,
  target: string,
  args: any[],
  invocationId?: string
) {
  if (!ws.userId) {
    sendHubError(ws, "UNAUTHORIZED", "Unauthorized.", undefined, invocationId);
    return;
  }

  if (target === "Identify" || target === "RegisterUser") {
    // Identity and role come strictly from the verified JWT attached during upgrade.
    sendInvocationOk(ws, invocationId);
    return;
  }

  if (target === "JoinRoom") {
    const roomId = await ensureRoomAuthorized(ws, args[0], invocationId);
    if (!roomId) return;

    if (!ws.rooms) ws.rooms = new Set<string>();
    ws.rooms.add(roomId);

    if (!roomSubscribers.has(roomId)) {
      roomSubscribers.set(roomId, new Set());
    }
    roomSubscribers.get(roomId)!.add(ws);
    sendInvocationOk(ws, invocationId);
    return;
  }

  if (target === "LeaveRoom") {
    const roomId = typeof args[0] === "string" ? args[0].trim() : "";
    if (roomId) {
      ws.rooms?.delete(roomId);
      ws.authorizedRooms?.delete(roomId);
      const set = roomSubscribers.get(roomId);
      if (set) {
        set.delete(ws);
        if (set.size === 0) roomSubscribers.delete(roomId);
      }
    }
    sendInvocationOk(ws, invocationId);
    return;
  }

  if (target === "SendMessage") {
    const roomId = await ensureRoomAuthorized(ws, args[0], invocationId);
    if (!roomId) return;

    // Rate limit SendMessage only (60 messages / 60s sliding window per socket)
    const now = Date.now();
    const cutoff = now - MESSAGE_RATE_LIMIT_WINDOW_MS;
    const recent = (ws.messageTimestamps || []).filter((ts) => ts > cutoff);
    if (recent.length >= MESSAGE_RATE_LIMIT_MAX) {
      ws.messageTimestamps = recent;
      ws.messageFloodCount = (ws.messageFloodCount || 0) + 1;
      sendHubError(
        ws,
        "RATE_LIMIT_EXCEEDED",
        "Too many messages sent. Please slow down.",
        roomId,
        invocationId
      );
      if (ws.messageFloodCount >= MESSAGE_FLOOD_CLOSE_EXTRA) {
        try {
          ws.close(1008, "Rate limit exceeded");
        } catch {
          ws.terminate();
        }
      }
      return;
    }
    recent.push(now);
    ws.messageTimestamps = recent;
    ws.messageFloodCount = 0;

    const message = typeof args[3] === "string" ? args[3] : "";
    if (!message.trim()) {
      sendHubError(ws, "INVALID_MESSAGE", "Message cannot be empty.", roomId, invocationId);
      return;
    }
    if (message.length > MAX_CHAT_MESSAGE_LENGTH) {
      sendHubError(
        ws,
        "MESSAGE_TOO_LONG",
        `Message exceeds maximum length of ${MAX_CHAT_MESSAGE_LENGTH} characters.`,
        roomId,
        invocationId
      );
      return;
    }

    const payload = {
      id: "msg-" + Date.now(),
      chatRoomId: roomId,
      senderId: ws.userId,
      senderName: ws.userName || "",
      content: message,
      text: message,
      sentAt: new Date().toISOString(),
    };
    broadcastToChatRoom(roomId, "ReceiveMessage", payload);
    sendInvocationOk(ws, invocationId);
    return;
  }

  if (target === "SendTyping") {
    const roomId = await ensureRoomAuthorized(ws, args[0], invocationId);
    if (!roomId) return;

    // Separate throttle for SendTyping (~1 event/sec/socket; extra events silently dropped)
    const now = Date.now();
    if (now - (ws.lastTypingAt || 0) < TYPING_THROTTLE_MS) {
      sendInvocationOk(ws, invocationId);
      return;
    }
    ws.lastTypingAt = now;

    const isTyping = Boolean(args[3]);
    const payload = {
      chatRoomId: roomId,
      senderId: ws.userId,
      senderName: ws.userName || "",
      isTyping,
    };
    broadcastToChatRoom(roomId, "UserTyping", payload, ws);
    sendInvocationOk(ws, invocationId);
  }
}

export function invalidateRoom(roomId: string) {
  const cleanRoomId = typeof roomId === "string" ? roomId.trim() : "";
  if (!cleanRoomId) return;

  const subscribers = roomSubscribers.get(cleanRoomId);
  if (subscribers) {
    for (const client of [...subscribers]) {
      if (isAdminRole(client.role)) continue;
      client.rooms?.delete(cleanRoomId);
      client.authorizedRooms?.delete(cleanRoomId);
      subscribers.delete(client);
      sendHubError(client, "ROOM_INACTIVE", "Chat room is inactive.", cleanRoomId);
    }
    if (subscribers.size === 0) {
      roomSubscribers.delete(cleanRoomId);
    }
  }

  if (wss) {
    wss.clients.forEach((client) => {
      const extClient = client as ExtendedWebSocket;
      if (isAdminRole(extClient.role)) return;
      if (extClient.authorizedRooms?.delete(cleanRoomId)) {
        extClient.rooms?.delete(cleanRoomId);
      }
    });
  }
}

export function disconnectUserSockets(userId: string, reason = "Account updated") {
  const cleanUserId = typeof userId === "string" ? userId.trim() : "";
  if (!cleanUserId) return;

  const clients = userSockets.get(cleanUserId);
  if (!clients) return;

  for (const client of [...clients]) {
    if (client.rooms) {
      for (const roomId of client.rooms) {
        const set = roomSubscribers.get(roomId);
        if (set) {
          set.delete(client);
          if (set.size === 0) roomSubscribers.delete(roomId);
        }
      }
      client.rooms.clear();
    }
    client.authorizedRooms?.clear();
    clients.delete(client);
    try {
      client.close(1008, reason);
    } catch {
      client.terminate();
    }
  }
  userSockets.delete(cleanUserId);
}

export function emitToUser(userId: string, target: string, payload: any) {
  const clients = userSockets.get(String(userId));
  if (!clients || clients.size === 0) return;

  const signalRMsg =
    JSON.stringify({
      type: 1,
      target,
      arguments: [payload],
    }) + RECORD_SEPARATOR;

  clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      try {
        client.send(signalRMsg);
      } catch {}
    }
  });
}

export function broadcastGlobal(target: string, payload: any) {
  if (!wss) return;
  const signalRMsg =
    JSON.stringify({
      type: 1,
      target,
      arguments: [payload],
    }) + RECORD_SEPARATOR;

  const adminOnly = target === "AdminActivity";

  wss.clients.forEach((client) => {
    const extClient = client as ExtendedWebSocket;
    if (adminOnly && !isAdminRole(extClient.role)) {
      return;
    }
    if (client.readyState === WebSocket.OPEN) {
      try {
        client.send(signalRMsg);
      } catch {}
    }
  });
}

export function broadcastToChatRoom(
  roomId: string,
  target: string,
  payload: any,
  senderWs?: ExtendedWebSocket
) {
  const clients = roomSubscribers.get(String(roomId));
  if (!clients || clients.size === 0) return;

  const signalRMsg =
    JSON.stringify({
      type: 1,
      target,
      arguments: [payload],
    }) + RECORD_SEPARATOR;

  clients.forEach((client) => {
    if (senderWs && client === senderWs && target === "UserTyping") {
      return;
    }
    if (client.readyState === WebSocket.OPEN) {
      try {
        client.send(signalRMsg);
      } catch {}
    }
  });
}
