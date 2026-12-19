import http from "node:http";
import crypto from "node:crypto";
import { WebSocket } from "ws";
import jwt from "jsonwebtoken";

const RECORD_SEPARATOR = String.fromCharCode(0x1e);

const ROOM_ID = "room-ab-test";
const USER_A = { id: "user-a", email: "a@example.com", mystery_name: "Alice", role: "User" };
const USER_B = { id: "user-b", email: "b@example.com", mystery_name: "Bob", role: "User" };
const USER_C = { id: "user-c", email: "c@example.com", mystery_name: "Eve", role: "User" };

interface ClientHandle {
  ws: WebSocket;
  messages: any[];
  close: () => void;
}

function connectClient(wsUrl: string): Promise<ClientHandle> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const messages: any[] = [];
    ws.on("message", (raw) => {
      const parts = raw.toString().split(RECORD_SEPARATOR).filter(Boolean);
      for (const part of parts) {
        try {
          messages.push(JSON.parse(part));
        } catch {
          // ignore non-JSON frames
        }
      }
    });
    ws.on("open", () => {
      ws.send(JSON.stringify({ protocol: "json", version: 1 }) + RECORD_SEPARATOR);
      resolve({ ws, messages, close: () => ws.close() });
    });
    ws.on("error", reject);
  });
}

function sendInvoke(client: ClientHandle, target: string, args: any[]) {
  client.ws.send(JSON.stringify({ type: 1, target, arguments: args }) + RECORD_SEPARATOR);
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  // Configure ephemeral test-only env BEFORE dynamically importing backend modules
  if (!process.env.DATABASE_URL) {
    process.env.DATABASE_URL = "postgresql://placeholder:placeholder@127.0.0.1:5432/testdb";
  }
  if (!process.env.JWT_SECRET) {
    process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
  }
  if (!process.env.ADMIN_SEED_EMAIL) {
    process.env.ADMIN_SEED_EMAIL = "repro-admin@example.com";
  }
  if (!process.env.ADMIN_SEED_PASSWORD) {
    process.env.ADMIN_SEED_PASSWORD = crypto.randomBytes(18).toString("base64url");
  }

  const { prisma } = await import("../src/prisma");
  const { extractJwtToken, verifyJwtToken, JWT_SECRET } = await import("../src/middleware/auth");
  const { setupChatHub } = await import("../src/websocket/chatHub");
  // Stub Prisma lookups for self-contained execution (no live DB required)
  const originalFindUniqueRoom = prisma.chatRoom.findUnique;
  const originalFindUniqueUser = prisma.user.findUnique;

  (prisma.chatRoom as any).findUnique = async (args: any) => {
    if (args?.where?.id === ROOM_ID) {
      return {
        id: ROOM_ID,
        user1Id: USER_A.id,
        user2Id: USER_B.id,
        isActive: true,
      };
    }
    return null;
  };

  (prisma.user as any).findUnique = async (args: any) => {
    const id = args?.where?.id;
    if (id === USER_A.id) return { id: USER_A.id, isActive: true, role: USER_A.role };
    if (id === USER_B.id) return { id: USER_B.id, isActive: true, role: USER_B.role };
    if (id === USER_C.id) return { id: USER_C.id, isActive: true, role: USER_C.role };
    return null;
  };

  const server = http.createServer();
  const wss = setupChatHub(server);

  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url || "/", "http://localhost");
    if (url.pathname === "/hubs/chat" || url.pathname.startsWith("/hubs/chat/")) {
      const token = extractJwtToken(
        request.headers.authorization,
        url.searchParams.get("access_token")
      );
      if (!token) {
        socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      try {
        const user = verifyJwtToken(token);
        if (!user.id) {
          socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
          socket.destroy();
          return;
        }
        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit("connection", ws, request, user);
        });
      } catch {
        socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        socket.destroy();
      }
    } else {
      socket.destroy();
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  const baseWs = `ws://127.0.0.1:${address.port}/hubs/chat`;

  const tokenA = jwt.sign({ uid: USER_A.id, ...USER_A }, JWT_SECRET, { expiresIn: "15m" });
  const tokenB = jwt.sign({ uid: USER_B.id, ...USER_B }, JWT_SECRET, { expiresIn: "15m" });
  const tokenC = jwt.sign({ uid: USER_C.id, ...USER_C }, JWT_SECRET, { expiresIn: "15m" });

  let clientA: ClientHandle | undefined;
  let clientB: ClientHandle | undefined;
  let clientC: ClientHandle | undefined;

  try {
    clientA = await connectClient(`${baseWs}?access_token=${tokenA}`);
    clientB = await connectClient(`${baseWs}?access_token=${tokenB}`);
    clientC = await connectClient(`${baseWs}?access_token=${tokenC}`);
    await sleep(60);

    // Legitimate participants A and B join room-ab
    sendInvoke(clientA, "JoinRoom", [ROOM_ID]);
    sendInvoke(clientB, "JoinRoom", [ROOM_ID]);
    // Attacker C (not a participant) attempts to join room-ab
    sendInvoke(clientC, "JoinRoom", [ROOM_ID]);
    await sleep(80);

    // Legitimate message from A to B
    const legitMarker = "LEGIT_AB_MESSAGE_CHECK";
    sendInvoke(clientA, "SendMessage", [ROOM_ID, USER_A.id, USER_A.mystery_name, legitMarker]);
    await sleep(80);

    // Attack (b): Attacker C attempts to inject a message into room-ab
    const injectedMarker = "INJECTED_BY_OUTSIDER_C";
    sendInvoke(clientC, "SendMessage", [ROOM_ID, USER_C.id, USER_C.mystery_name, injectedMarker]);
    await sleep(80);

    const bReceivedLegit = clientB.messages.some(
      (m) => m.target === "ReceiveMessage" && m.arguments?.[0]?.content === legitMarker
    );
    const cEavesdropped = clientC.messages.some(
      (m) => m.target === "ReceiveMessage" && m.arguments?.[0]?.content === legitMarker
    );
    const bReceivedInjection = clientB.messages.some(
      (m) => m.target === "ReceiveMessage" && m.arguments?.[0]?.content === injectedMarker
    );
    const cSawError = clientC.messages.some((m) => m.target === "HubError");

    console.log("========== WS AUTHORIZATION ATTACK CHECK ==========");
    console.log(`Legitimate A -> B delivered : ${bReceivedLegit ? "YES" : "NO"}`);
    console.log(`Attack (a) C eavesdropped   : ${cEavesdropped ? "SUCCEEDED (VULNERABLE)" : "BLOCKED"}`);
    console.log(`Attack (b) C injected msg   : ${bReceivedInjection ? "SUCCEEDED (VULNERABLE)" : "BLOCKED"}`);
    console.log(`Error frame sent to C       : ${cSawError ? "YES" : "NO"}`);
    console.log("===================================================");
  } finally {
    clientA?.close();
    clientB?.close();
    clientC?.close();
    (prisma.chatRoom as any).findUnique = originalFindUniqueRoom;
    (prisma.user as any).findUnique = originalFindUniqueUser;
    server.close();
    await prisma.$disconnect().catch(() => {});
  }
  process.exit(0);
}

main().catch((err) => {
  console.error("ws-attack-check error:", err?.message || err);
  process.exit(1);
});
