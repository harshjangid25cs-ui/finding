import http from "k6/http";
import { check, sleep } from "k6";
import { SharedArray } from "k6/data";

/**
 * OPTIONAL small ID-upload test (manual only — writes real objects to Backblaze B2!).
 * Kept intentionally tiny (2 VUs, 1x1 PNG) to measure sharp RAM/latency without
 * consuming B2 storage/transactions.
 */

if (__ENV.LOADTEST_CONFIRM !== "YES_STAGING_ONLY" || __ENV.ALLOW_B2_UPLOAD_TEST !== "YES") {
  throw new Error(
    "OPTIONAL test disabled by default. Set -e LOADTEST_CONFIRM=YES_STAGING_ONLY -e ALLOW_B2_UPLOAD_TEST=YES to run."
  );
}

const BASE_URL = (__ENV.BASE_URL || "http://127.0.0.1:5000/api").replace(/\/+$/, "");
const FIXTURES_PATH = __ENV.FIXTURES_PATH || "./.generated/fixtures.json";
const fixturesData = new SharedArray("fixtures", () => [JSON.parse(open(FIXTURES_PATH))]);

// Tiny valid 1x1 PNG data URL (< 100 bytes)
const TINY_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export const options = {
  vus: 2,
  iterations: 4,
};

export default function () {
  const fx = fixturesData[0];
  const user = fx.users[(__VU - 1) % fx.users.length];
  const res = http.post(
    `${BASE_URL}/auth/upload-id`,
    JSON.stringify({ capturedIdImage: TINY_PNG_DATA_URL }),
    {
      headers: {
        Authorization: `Bearer ${user.token}`,
        "Content-Type": "application/json",
      },
    }
  );
  check(res, { "upload ok or 429": (r) => r.status === 200 || r.status === 429 });
  sleep(2);
}
