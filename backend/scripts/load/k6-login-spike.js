import http from "k6/http";
import { check, sleep } from "k6";
import { SharedArray } from "k6/data";
import { Counter } from "k6/metrics";

/**
 * Controlled login/bcrypt CPU spike test (local/staging with Turnstile unset).
 * Does NOT hit OTP/email endpoints.
 */

if (__ENV.LOADTEST_CONFIRM !== "YES_STAGING_ONLY") {
  throw new Error("Refusing to run: set -e LOADTEST_CONFIRM=YES_STAGING_ONLY.");
}

const BASE_URL = (__ENV.BASE_URL || "http://127.0.0.1:5000/api").replace(/\/+$/, "");
const FIXTURES_PATH = __ENV.FIXTURES_PATH || "./.generated/fixtures.json";
const fixturesData = new SharedArray("fixtures", () => [JSON.parse(open(FIXTURES_PATH))]);

const status429 = new Counter("status_429");
const status5xx = new Counter("status_5xx");

export const options = {
  stages: [
    { duration: "10s", target: 5 },
    { duration: "20s", target: 15 },
    { duration: "10s", target: 0 },
  ],
  thresholds: {
    status_5xx: ["count==0"],
    http_req_duration: ["p(95)<2000"],
  },
};

export default function () {
  const fx = fixturesData[0];
  const user = fx.users[(__VU - 1) % fx.users.length];

  // Intentionally wrong password to measure bcrypt compare CPU + event-loop cost
  const res = http.post(
    `${BASE_URL}/auth/login`,
    JSON.stringify({ email: user.email, password: "wrong-password-bench" }),
    { headers: { "Content-Type": "application/json" } }
  );
  if (res.status === 429) status429.add(1);
  if (res.status >= 500) status5xx.add(1);
  check(res, { "login returned 401 or 429 (not 5xx)": (r) => r.status === 401 || r.status === 429 });
  sleep(1);
}
