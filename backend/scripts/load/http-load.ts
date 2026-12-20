import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { assertLoadTargetAllowed } from "./guard";

/**
 * Lightweight Node HTTP load runner (fallback when `k6` is not installed).
 * Supports PROFILE=current | PROFILE=optimized and periodic RSS memory sampling
 * (flags monotonic RSS growth).
 *
 * Logs aggregate metrics only — never tokens, emails, or response bodies.
 */

interface Fixtures {
  users: Array<{ id: string; token: string }>;
  rooms: Array<{ id: string; user1Index: number; user2Index: number }>;
  confessionIds: string[];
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

function detectMonotonicIncrease(samples: number[]): boolean {
  if (samples.length < 4) return false;
  let nonDecreasingSteps = 0;
  for (let i = 1; i < samples.length; i++) {
    if (samples[i] >= samples[i - 1]) nonDecreasingSteps += 1;
  }
  const grew = samples[samples.length - 1] - samples[0] > 10; // >10 MB net growth
  return grew && nonDecreasingSteps === samples.length - 1;
}

function readLocalRssMb(pid?: number): number | null {
  if (!pid) return Number((process.memoryUsage().rss / 1048576).toFixed(1));
  return null; // External PID sampling via optional platform check happens in soak mode.
}

async function main() {
  const baseUrl = (getArg("--url", process.env.BASE_URL) || "http://127.0.0.1:5000/api").replace(/\/+$/, "");
  assertLoadTargetAllowed(
    baseUrl,
    process.env.LOADTEST_CONFIRM,
    process.env.LOADTEST_ALLOWED_TARGET_HOSTS
  );

  const profile = (getArg("--profile", process.env.PROFILE) || "current").toLowerCase();
  if (profile !== "current" && profile !== "optimized") {
    throw new Error("--profile must be 'current' or 'optimized'.");
  }
  const vus = Math.max(1, Math.min(500, Number(getArg("--vus", process.env.MAX_VUS) || 20)));
  const durationSec = Math.max(5, Math.min(600, Number(getArg("--duration", "20"))));
  const fixturesPath =
    getArg("--fixtures", process.env.FIXTURES_PATH) ||
    path.resolve(__dirname, ".generated/fixtures.json");

  const fx: Fixtures = JSON.parse(fs.readFileSync(fixturesPath, "utf8"));
  if (!fx.users?.length) throw new Error("Fixtures file contains no users.");

  const latencies: number[] = [];
  const statusCounts = new Map<number, number>();
  let networkErrors = 0;
  let totalRequests = 0;

  const rssSamplesMb: number[] = [];
  const rssSampler = setInterval(() => {
    const rss = readLocalRssMb();
    if (rss !== null) rssSamplesMb.push(rss);
  }, 5000);
  rssSampler.unref?.();

  const endAt = Date.now() + durationSec * 1000;

  const timedFetch = async (urlPath: string, token: string, method = "GET", body?: string) => {
    const t0 = performance.now();
    try {
      const res = await fetch(`${baseUrl}${urlPath}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body,
      });
      await res.arrayBuffer();
      latencies.push(performance.now() - t0);
      totalRequests += 1;
      statusCounts.set(res.status, (statusCounts.get(res.status) || 0) + 1);
    } catch {
      networkErrors += 1;
      totalRequests += 1;
    }
  };

  const runVu = async (vuIndex: number) => {
    const userIdx = vuIndex % fx.users.length;
    const user = fx.users[userIdx];
    const room =
      fx.rooms.find((r) => r.user1Index === userIdx || r.user2Index === userIdx) || null;
    const confId = fx.confessionIds.length ? fx.confessionIds[vuIndex % fx.confessionIds.length] : null;
    let iter = 0;

    // Slight jitter so VUs don't lockstep on t=0
    await new Promise((r) => setTimeout(r, (vuIndex % 10) * 150));

    while (Date.now() < endAt) {
      if (profile === "current") {
        // Real frontend polling model: feed(3s), interaction(3s), notifications(3s),
        // chat messages(3s), chat list(3.5s), profile(4s), verification status(60s)
        const jobs: Array<Promise<void>> = [
          timedFetch("/confession/feed", user.token),
          timedFetch("/interaction/my", user.token),
          timedFetch("/notifications", user.token),
        ];
        if (room) jobs.push(timedFetch(`/chatroom/${room.id}/messages`, user.token));
        if (iter % 2 === 0) jobs.push(timedFetch("/chatroom", user.token));
        if (iter % 2 === 0) jobs.push(timedFetch("/profile/me", user.token));
        if (iter % 20 === 0) jobs.push(timedFetch("/verification/status", user.token));
        if (confId && iter % 10 === 3) {
          jobs.push(timedFetch(`/confession/${confId}/like`, user.token, "POST"));
        }
        await Promise.all(jobs);
        iter += 1;
        await new Promise((r) => setTimeout(r, 3000));
      } else {
        // Optimized model: 30-60s intervals, skip ~30% hidden tabs
        const isVisible = (vuIndex + iter) % 10 >= 3;
        if (isVisible) {
          const roll = iter % 5;
          if (roll === 0) await timedFetch("/confession/feed", user.token);
          else if (roll === 1) await timedFetch("/notifications", user.token);
          else if (roll === 2) await timedFetch("/profile/me", user.token);
          else if (roll === 3 && confId) await timedFetch(`/confession/${confId}/like`, user.token, "POST");
          else await timedFetch("/verification/status", user.token);
        }
        iter += 1;
        await new Promise((r) => setTimeout(r, Math.min(30000, durationSec * 500)));
      }
    }
  };

  rssSamplesMb.push(readLocalRssMb() || 0);
  const startWall = performance.now();
  await Promise.all(Array.from({ length: vus }, (_, i) => runVu(i)));
  const elapsedSec = (performance.now() - startWall) / 1000;
  clearInterval(rssSampler);
  rssSamplesMb.push(readLocalRssMb() || 0);

  latencies.sort((a, b) => a - b);
  const count429 = statusCounts.get(429) || 0;
  let count5xx = 0;
  for (const [st, c] of statusCounts) {
    if (st >= 500) count5xx += c;
  }

  const summary = {
    profile,
    vus,
    durationSec: Number(elapsedSec.toFixed(1)),
    totalRequests,
    rps: Number((totalRequests / Math.max(0.1, elapsedSec)).toFixed(1)),
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99),
    statusCounts: Object.fromEntries(statusCounts),
    status429: count429,
    status5xx: count5xx,
    networkErrors,
    runnerRssSamplesMb: rssSamplesMb,
    runnerRssMonotonicGrowth: detectMonotonicIncrease(rssSamplesMb),
  };

  console.log(JSON.stringify(summary, null, 2));
  if (count5xx > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("HTTP LOAD ABORTED:", err?.message || "Unexpected error");
  process.exit(1);
});
