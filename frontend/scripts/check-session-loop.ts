import assert from "node:assert/strict";
import {
  clearSessionKeys,
  isTokenUsableHint,
  shouldClearSessionOnResponse,
  shouldReconnectRealtime,
  computeRouteRedirect,
} from "../src/utils/session";

function makeMemoryStorage(initial: Record<string, string>) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      map.set(k, v);
    },
    removeItem(k: string) {
      map.delete(k);
    },
  };
}

function makeFakeJwt(expOffsetSeconds: number): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const exp = Math.floor(Date.now() / 1000) + expOffsetSeconds;
  const payload = Buffer.from(JSON.stringify({ uid: "u-1", exp })).toString("base64url");
  return `${header}.${payload}.signature`;
}

// 1. Reproduce loop condition vs fix: stale finding_app_state_v2 without token MUST NOT redirect /login -> /feed
assert.equal(
  computeRouteRedirect("/login", false, true),
  null,
  "Unauthenticated /login must stay on /login even if stale isSetupComplete=true"
);
assert.equal(
  computeRouteRedirect("/feed", false, true),
  "/login",
  "Unauthenticated /feed must redirect to /login"
);
assert.equal(
  computeRouteRedirect("/login", true, true),
  "/feed",
  "Authenticated /login with valid token and setupComplete=true redirects to /feed"
);
assert.equal(
  computeRouteRedirect("/admin/users", false, false),
  null,
  "Admin routes handle their own auth"
);
console.log("PASS | Route guards prevent /login <-> /feed loop when token is missing");

// 2. clearSessionKeys removes accessToken, token, user, and ALL finding_app_state* keys
const storage = makeMemoryStorage({
  accessToken: makeFakeJwt(3600),
  token: "legacy",
  user: '{"id":"u-1"}',
  finding_app_state_v1: '{"old":true}',
  finding_app_state_v2: '{"user":{"isSetupComplete":true}}',
  admin_token: "keep-separate-admin-session",
});
clearSessionKeys(storage);
assert.equal(storage.getItem("accessToken"), null);
assert.equal(storage.getItem("token"), null);
assert.equal(storage.getItem("user"), null);
assert.equal(storage.getItem("finding_app_state_v1"), null);
assert.equal(storage.getItem("finding_app_state_v2"), null);
assert.equal(storage.getItem("admin_token"), "keep-separate-admin-session");
console.log("PASS | clearSessionKeys removes all user auth/state keys cleanly");

// 3. Token expiry hint (client-side hint only; server remains authoritative)
assert.equal(isTokenUsableHint(makeFakeJwt(3600)), true);
assert.equal(isTokenUsableHint(makeFakeJwt(-60)), false);
assert.equal(isTokenUsableHint("dummy_token.abc.def"), false);
assert.equal(isTokenUsableHint("not-a-jwt"), false);
console.log("PASS | isTokenUsableHint detects expired/malformed tokens");

// 4. 401 & 403 session-clear rules (Adjustments A & B)
assert.equal(shouldClearSessionOnResponse(401, undefined, "Invalid email or password.", "/auth/login"), null);
assert.equal(shouldClearSessionOnResponse(401, undefined, "Bad OTP", "/auth/verify-email-otp"), null);
assert.equal(shouldClearSessionOnResponse(401, undefined, "Denied", "/auth/register"), null);
assert.equal(shouldClearSessionOnResponse(401, undefined, "Denied", "/auth/forgot-password"), null);
assert.equal(shouldClearSessionOnResponse(401, undefined, "Denied", "/auth/reset-password"), null);
assert.equal(shouldClearSessionOnResponse(401, undefined, "Unauthorized.", "/confession/feed"), "expired");
assert.equal(shouldClearSessionOnResponse(403, "VERIFICATION_REQUIRED", "Verify ID", "/discover"), null);
assert.equal(shouldClearSessionOnResponse(403, undefined, "Account is deactivated.", "/confession/feed"), "deactivated");
console.log("PASS | 401 skipped on public auth routes, 403 VERIFICATION_REQUIRED preserved, deactivated clears session");

// 5. SignalR reconnect policy stops on missing token or 401/403
assert.equal(shouldReconnectRealtime(false), false);
assert.equal(shouldReconnectRealtime(true, { statusCode: 401 }), false);
assert.equal(shouldReconnectRealtime(true, new Error("WebSocket failed with status code '403'")), false);
assert.equal(shouldReconnectRealtime(true, new Error("Network reset")), true);
console.log("PASS | SignalR reconnect stops immediately on missing token or 401/403");

console.log("All session & redirect-loop regression tests passed.");
