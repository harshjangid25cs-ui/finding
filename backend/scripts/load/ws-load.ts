import fs from "node:fs";
import path from "node:path";
import { WebSocket } from "ws";
import { assertLoadTargetAllowed } from "./guard";

/**
 * WebSocket chat hub load script using the app's real SignalR JSON protocol
 * (0x1e record separator, Authorization: Bearer header).
 *
 * Logs aggregate metrics only — never tokens, emails, or message bodies.
 */

const RECORD_SEPARATOR = String.fromCharCode(0x1e);

interface Fixtures {
  users: Array<{ id: string; secretName: string; token: string }>;
  rooms: Array<{ id: string; user1Index: number; user2Index: number }>;
}

function getArg(flag: string, fallback?: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  return fallback;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(1));
}

function sendFrame(ws: WebSocket, payload: Record<string, any>) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload) + RECORD_SEPARATOR);
  }
}

async function main() {
  const wsUrl = (getArg("--url", process.env.WS_URL) || "ws://127.0.0.1:5000/hubs/chat").replace(/\/+$/, "");
  assertLoadTargetAllowed(
    wsUrl,
    process.env.LOADTEST_CONFIRM,
    process.env.LOADTEST_ALLOWED_TARGET_HOSTS
  );

  const durationSec = Math.max(5, Math.min(600, Number(getArg("--duration", "20"))));
  const maxRooms = Math.max(1, Number(getArg("--rooms", "10")));
  const paceMs = Math.max(1000, Number(getArg("--pace-ms", "5000")));
  const fixturesPath =
    getArg("--fixtures", process.env.FIXTURES_PATH) ||
    path.resolve(__dirname, ".generated/fixtures.json");

  const fx: Fixtures = JSON.parse(fs.readFileSync(fixturesPath, "utf8"));
  const selectedRooms = fx.rooms.slice(0, maxRooms);
  if (selectedRooms.length === 0) {
    throw new Error("Fixtures file contains no chat rooms.");
  }

  let connected = 0;
  let connectFailed = 0;
  let droppedUnexpectedly = 0;
  let messagesSent = 0;
  let messagesReceived = 0;
  const hubErrors = new Map<string, number>();
  const deliveryLatencies: number[] = [];
  const sentTimestamps = new Map<string, number>();

  const sockets: WebSocket[] = [];
  const timers: NodeJS.Timeout[] = [];
  let shuttingDown = false;

  const openClient = (userIdx: number, roomId: string) =>
    new Promise<void>((resolve) => {
      const user = fx.users[userIdx];
      if (!user) {
        connectFailed += 1;
        return resolve();
      }
      const ws = new WebSocket(wsUrl, {
        headers: {
          Authorization: `Bearer ${user.token}`,
        },
      });
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      const timeout = setTimeout(() => {
        if (!settled) {
          connectFailed += 1;
          try { ws.terminate(); } catch {}
          done();
        }
      }, 10_000);

      ws.on("open", () => {
        clearTimeout(timeout);
        connected += 1;
        sockets.push(ws);
        // SignalR JSON handshake
        sendFrame(ws, { protocol: "json", version: 1 });
        sendFrame(ws, {
          type: 1,
          invocationId: `join-${userIdx}`,
          target: "JoinRoom",
          arguments: [roomId],
        });

        let seq = 0;
        const sendTimer = setInterval(() => {
          if (shuttingDown || ws.readyState !== WebSocket.OPEN) return;
          seq += 1;
          const marker = `lt:${userIdx}:${seq}`;
          sentTimestamps.set(marker, Date.now());
          messagesSent += 1;
          sendFrame(ws, {
            type: 1,
            invocationId: `msg-${userIdx}-${seq}`,
            target: "SendMessage",
            arguments: [roomId, user.id, user.secretName, marker],
          });
        }, paceMs + (userIdx % 5) * 400);
        timers.push(sendTimer);

        done();
      });

      ws.on("message", (raw) => {
        const parts = raw.toString().split(RECORD_SEPARATOR).filter(Boolean);
        for (const part of parts) {
          let frame: any;
          try {
            frame = JSON.parse(part);
          } catch {
            continue;
          }
          if (frame.type === 1 && frame.target === "ReceiveMessage") {
            const payload = frame.arguments?.[0];
            const content = typeof payload?.content === "string" ? payload.content : "";
            const sentAt = sentTimestamps.get(content);
            if (sentAt !== undefined && payload?.senderId !== user.id) {
              deliveryLatencies.push(Date.now() - sentAt);
              messagesReceived += 1;
            }
          } else if (frame.type === 1 && frame.target === "HubError") {
            const code = String(frame.arguments?.[0]?.code || "UNKNOWN");
            hubErrors.set(code, (hubErrors.get(code) || 0) + 1);
          }
        }
      });

      ws.on("error", () => {
        if (!settled) {
          clearTimeout(timeout);
          connectFailed += 1;
          done();
        }
      });

      ws.on("close", () => {
        if (!shuttingDown && settled) {
          droppedUnexpectedly += 1;
        }
      });
    });

  const tasks: Array<Promise<void>> = [];
  for (const room of selectedRooms) {
    tasks.push(openClient(room.user1Index, room.id));
    tasks.push(openClient(room.user2Index, room.id));
  }
  await Promise.all(tasks);

  await new Promise((r) => setTimeout(r, durationSec * 1000));

  shuttingDown = true;
  for (const t of timers) clearInterval(t);
  for (const ws of sockets) {
    try { ws.close(1000, "Load test complete"); } catch {}
  }

  deliveryLatencies.sort((a, b) => a - b);
  const summary = {
    rooms: selectedRooms.length,
    targetConnections: selectedRooms.length * 2,
    connected,
    connectFailed,
    droppedUnexpectedly,
    durationSec,
    messagesSent,
    messagesReceived,
    deliveryLatencyMs: {
      p50: percentile(deliveryLatencies, 50),
      p95: percentile(deliveryLatencies, 95),
      p99: percentile(deliveryLatencies, 99),
      max: deliveryLatencies.length ? deliveryLatencies[deliveryLatencies.length - 1] : 0,
    },
    hubErrors: Object.fromEntries(hubErrors),
  };

  console.log(JSON.stringify(summary, null, 2));
  if (connectFailed > 0 || droppedUnexpectedly > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("WS LOAD ABORTED:", err?.message || "Unexpected error");
  process.exit(1);
});
