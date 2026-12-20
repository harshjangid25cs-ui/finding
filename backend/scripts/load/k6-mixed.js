import http from "k6/http";
import { check, sleep } from "k6";
import { SharedArray } from "k6/data";
import { Counter } from "k6/metrics";

/**
 * Mixed HTTP load test for Finding backend.
 *
 * Usage:
 *   LOADTEST_CONFIRM=YES_STAGING_ONLY k6 run \
 *     -e BASE_URL=http://127.0.0.1:5000/api \
 *     -e FIXTURES_PATH=./backend/scripts/load/.generated/fixtures.json \
 *     -e PROFILE=current \        # "current" | "optimized"
 *     -e MAX_VUS=200 \
 *     backend/scripts/load/k6-mixed.js
 *
 * Never hits email/OTP, Turnstile, or Backblaze upload endpoints.
 */

if (__ENV.LOADTEST_CONFIRM !== "YES_STAGING_ONLY") {
  throw new Error("Refusing to run: set -e LOADTEST_CONFIRM=YES_STAGING_ONLY (staging/local only).");
}

const BASE_URL = (__ENV.BASE_URL || "http://127.0.0.1:5000/api").replace(/\/+$/, "");
const PROFILE = (__ENV.PROFILE || "current").toLowerCase(); // "current" | "optimized"
const MAX_VUS = Number(__ENV.MAX_VUS || 200);
const FIXTURES_PATH = __ENV.FIXTURES_PATH || "./.generated/fixtures.json";

const fixturesData = new SharedArray("fixtures", () => [JSON.parse(open(FIXTURES_PATH))]);

const status429 = new Counter("status_429");
const status5xx = new Counter("status_5xx");

export const options = {
  stages:
    MAX_VUS <= 20
      ? [
          { duration: "15s", target: MAX_VUS },
          { duration: "45s", target: MAX_VUS },
          { duration: "10s", target: 0 },
        ]
      : [
          { duration: "30s", target: 10 },
          { duration: "1m", target: 50 },
          { duration: "1m", target: 100 },
          { duration: "2m", target: MAX_VUS },
          { duration: "30s", target: 0 },
        ],
  thresholds: {
    http_req_duration: ["p(95)<800"],
    http_req_failed: ["rate<0.01"],
    status_5xx: ["count==0"],
  },
};

function recordStatus(res) {
  if (res.status === 429) status429.add(1);
  if (res.status >= 500) status5xx.add(1);
}

function getWithAuth(path, headers, tag) {
  const res = http.get(`${BASE_URL}${path}`, { headers, tags: { endpoint: tag } });
  recordStatus(res);
  check(res, { [`${tag} not 5xx`]: (r) => r.status < 500 });
  return res;
}

export default function () {
  const fx = fixturesData[0];
  const userIdx = (__VU - 1) % fx.users.length;
  const user = fx.users[userIdx];
  const room =
    fx.rooms.find((r) => r.user1Index === userIdx || r.user2Index === userIdx) || null;
  const confId = fx.confessionIds.length > 0 ? fx.confessionIds[(__ITER + __VU) % fx.confessionIds.length] : null;

  const headers = {
    Authorization: `Bearer ${user.token}`,
    "Content-Type": "application/json",
  };

  if (PROFILE === "current") {
    // Models the actual frontend polling intervals simultaneously active in the app:
    // Feed (3s), Activity/Interaction (3s), Chat messages (3s), Chat list (3.5s),
    // Profile (4s), Verification status (60s), plus occasional actions.
    getWithAuth("/confession/feed", headers, "feed");
    getWithAuth("/interaction/my", headers, "interaction");
    getWithAuth("/notifications", headers, "notifications");
    if (room) getWithAuth(`/chatroom/${room.id}/messages`, headers, "chat_messages");
    if (__ITER % 2 === 0) getWithAuth("/chatroom", headers, "chat_list");
    if (__ITER % 2 === 0) getWithAuth("/profile/me", headers, "profile");
    if (__ITER % 20 === 0) getWithAuth("/verification/status", headers, "verification_status");

    // Occasional user interaction (stays well under per-user caps)
    if (confId && __ITER % 10 === 3) {
      const r = http.post(`${BASE_URL}/confession/${confId}/like`, null, { headers, tags: { endpoint: "like" } });
      recordStatus(r);
    }
    if (confId && __ITER % 30 === 7) {
      const r = http.post(
        `${BASE_URL}/confession/${confId}/comments`,
        JSON.stringify({ content: `Load test comment ${__ITER}` }),
        { headers, tags: { endpoint: "comment" } }
      );
      recordStatus(r);
    }
    if (__ITER % 60 === 11) {
      const r = http.post(
        `${BASE_URL}/confession`,
        JSON.stringify({ content: `Load test story ${__VU}-${__ITER}`, type: "public" }),
        { headers, tags: { endpoint: "create_confession" } }
      );
      recordStatus(r);
    }
    sleep(3);
  } else {
    // "optimized": 30-60s polling, skips polling on simulated hidden tabs (~30% hidden)
    const isVisible = (__VU + __ITER) % 10 >= 3;
    if (isVisible) {
      const roll = Math.random();
      if (roll < 0.50) {
        getWithAuth("/confession/feed", headers, "feed");
      } else if (roll < 0.65) {
        getWithAuth("/notifications", headers, "notifications");
      } else if (roll < 0.75) {
        getWithAuth("/profile/me", headers, "profile");
      } else if (roll < 0.85) {
        getWithAuth("/verification/status", headers, "verification_status");
      } else if (roll < 0.92 && confId) {
        const r = http.post(`${BASE_URL}/confession/${confId}/like`, null, { headers, tags: { endpoint: "like" } });
        recordStatus(r);
      } else if (roll < 0.97 && confId) {
        getWithAuth(`/confession/${confId}/comments`, headers, "comments_get");
      } else if (confId && __ITER % 4 === 0) {
        const r = http.post(
          `${BASE_URL}/confession/${confId}/comments`,
          JSON.stringify({ content: `Optimized load comment ${__ITER}` }),
          { headers, tags: { endpoint: "comment" } }
        );
        recordStatus(r);
      } else {
        getWithAuth("/chatroom", headers, "chat_list");
      }
    }
    sleep(30 + Math.random() * 30);
  }
}
