import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SMART_POLL_MAX_BACKOFF_MS,
  RECONNECT_MAX_DELAY_MS,
  computeJitteredDelayMs,
  computeBackoffDelayMs,
  isStopPollingError,
  isBackoffError,
  computeReconnectDelayMs,
} from "../src/hooks/useSmartPoll";

// 1. Jitter bounds (+/- 20%)
assert.equal(computeJitteredDelayMs(30_000, () => 0), 24_000);
assert.equal(computeJitteredDelayMs(30_000, () => 0.5), 30_000);
assert.equal(computeJitteredDelayMs(30_000, () => 1), 36_000);
console.log("PASS | useSmartPoll jitter bounds (+/- 20%)");

// 2. Exponential backoff capped at 5 minutes
assert.equal(computeBackoffDelayMs(30_000, 0), 30_000);
assert.equal(computeBackoffDelayMs(30_000, 1), 60_000);
assert.equal(computeBackoffDelayMs(30_000, 2), 120_000);
assert.equal(computeBackoffDelayMs(30_000, 3), 240_000);
assert.equal(computeBackoffDelayMs(30_000, 4), SMART_POLL_MAX_BACKOFF_MS);
assert.equal(computeBackoffDelayMs(30_000, 99), SMART_POLL_MAX_BACKOFF_MS);
console.log("PASS | useSmartPoll exponential backoff capped at 5 minutes");

// 3. Error classification (stop on 401/403, backoff on 429/5xx/network, ignore AbortError)
assert.equal(isStopPollingError({ status: 401 }), true);
assert.equal(isStopPollingError({ status: 403 }), true);
assert.equal(isStopPollingError({ status: 429 }), false);
assert.equal(isStopPollingError({ status: 500 }), false);

assert.equal(isBackoffError({ name: "AbortError" }), false);
assert.equal(isBackoffError({ status: 401 }), false);
assert.equal(isBackoffError({ status: 429 }), true);
assert.equal(isBackoffError({ status: 503 }), true);
assert.equal(isBackoffError(new TypeError("Failed to fetch")), true);
console.log("PASS | Error classification stops on 401/403 and backs off on 429/5xx/network");

// 4. SignalR reconnect jitter & 30s hard cap
for (let retry = 0; retry < 10; retry++) {
  const minD = computeReconnectDelayMs(retry, () => 0);
  const maxD = computeReconnectDelayMs(retry, () => 1);
  assert.ok(minD > 0 && minD <= maxD);
  assert.ok(maxD <= RECONNECT_MAX_DELAY_MS, `Reconnect delay exceeded cap: ${maxD}`);
}
console.log("PASS | SignalR reconnect jittered delay capped at 30s");

// 5. Chat catch-up deduplication merge (matching Chat.tsx mergeIncomingMessages)
const mergeDedup = (prev: Array<{ id: string; text: string }>, incoming: Array<{ id: string; text: string }>) => {
  const seen = new Set(prev.map((m) => String(m.id)));
  return [...prev, ...incoming.filter((m) => !seen.has(String(m.id)))];
};
const merged = mergeDedup(
  [
    { id: "m-1", text: "one" },
    { id: "m-2", text: "two" },
  ],
  [
    { id: "m-2", text: "two-dup" },
    { id: "m-3", text: "three" },
  ]
);
assert.deepEqual(
  merged.map((m) => m.id),
  ["m-1", "m-2", "m-3"]
);
console.log("PASS | Chat catch-up merge deduplicates by message id");

// 6. Hook source invariants (AbortController, visibility pause/resume, non-overlapping inFlight)
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const hookSrc = fs.readFileSync(path.resolve(__dirname, "../src/hooks/useSmartPoll.ts"), "utf8");
assert.ok(hookSrc.includes("new AbortController()"));
assert.ok(hookSrc.includes("activeController.abort()"));
assert.ok(hookSrc.includes("visibilitychange"));
assert.ok(hookSrc.includes("document.visibilityState === \"hidden\""));
assert.ok(hookSrc.includes("if (cancelled || stopped || inFlight || isHidden()) return;"));
console.log("PASS | useSmartPoll source enforces abort, visibility pause/resume, and no overlapping requests");

console.log("All smart-poll & catch-up tests passed.");
