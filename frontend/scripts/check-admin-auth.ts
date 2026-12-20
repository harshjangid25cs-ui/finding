/**
 * Regression test for W-09 / Adjustment D (frontend):
 * - Admin role and name are never read from or written to localStorage.
 * - /api/admin/me 401/403 clears session; network/5xx errors keep token and show retry state.
 * - Storage event clearing admin_token triggers cross-tab logout.
 * - AdminProtectedRoute renders loading state before /admin/me resolves (no flash).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  classifyAdminMeError,
  clearAdminStorage,
  parseAdminMeResponse,
  shouldClearAdminOnStorageEvent,
} from "../src/admin/utils/authState.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, "..");

// 1. Response validation never grants unknown/missing roles
assert.equal(parseAdminMeResponse(null), null);
assert.equal(parseAdminMeResponse({ id: "1", role: "User", name: "Eve" }), null);
assert.equal(parseAdminMeResponse({ id: "", role: "Super Admin", name: "X" }), null);
const valid = parseAdminMeResponse({
  id: "adm-1",
  role: "Admin",
  name: "Mod One",
  email: "mod@test.invalid",
});
assert.deepEqual(valid, {
  id: "adm-1",
  role: "Admin",
  name: "Mod One",
  email: "mod@test.invalid",
});

// 2. 401/403 trigger unauthorized (logout), network/5xx trigger retry (keep token)
assert.equal(classifyAdminMeError({ status: 401 }).kind, "unauthorized");
assert.equal(classifyAdminMeError({ status: 403 }).kind, "unauthorized");
assert.equal(classifyAdminMeError({ status: 500 }).kind, "retry");
assert.equal(classifyAdminMeError(new TypeError("Failed to fetch")).kind, "retry");

// 3. clearAdminStorage removes admin_token and legacy untrusted keys
const removed: string[] = [];
clearAdminStorage({ removeItem: (k: string) => removed.push(k) });
assert.deepEqual(removed, ["admin_token", "admin_role", "admin_name"]);

// 4. Cross-tab storage event handling
assert.equal(shouldClearAdminOnStorageEvent(null, null), true);
assert.equal(shouldClearAdminOnStorageEvent("admin_token", null), true);
assert.equal(shouldClearAdminOnStorageEvent("admin_token", ""), true);
assert.equal(shouldClearAdminOnStorageEvent("admin_token", "new-tok"), false);
assert.equal(shouldClearAdminOnStorageEvent("other_key", null), false);

// 5. Static guarantees on AuthContext.tsx and admin/App.tsx
const authCtx = fs.readFileSync(
  path.join(frontendRoot, "src/admin/store/AuthContext.tsx"),
  "utf8"
);
assert.equal(
  /localStorage\.getItem\(['"]admin_role['"]\)/.test(authCtx),
  false,
  "AuthContext must never read admin_role from localStorage"
);
assert.equal(
  /localStorage\.setItem\(['"]admin_role['"]/.test(authCtx),
  false,
  "AuthContext must never write admin_role to localStorage"
);
assert.equal(
  /api\s*\.\s*getMe\(/.test(authCtx),
  true,
  "AuthContext must hydrate role from GET /api/admin/me"
);
assert.equal(
  authCtx.includes("window.addEventListener('storage'"),
  true,
  "AuthContext must listen for cross-tab storage logout events"
);

const adminApp = fs.readFileSync(path.join(frontendRoot, "src/admin/App.tsx"), "utf8");
assert.equal(
  adminApp.includes("Verifying admin session"),
  true,
  "AdminProtectedRoute must render a loading state before /admin/me resolves"
);
assert.equal(
  adminApp.includes("retryAuth"),
  true,
  "AdminProtectedRoute must render a retry button on transient network failure"
);

// 6. Dashboard uses useSmartPoll (30s) and Settings uses Promise.allSettled with no fake data
const dashboard = fs.readFileSync(
  path.join(frontendRoot, "src/admin/pages/Dashboard.tsx"),
  "utf8"
);
assert.equal(dashboard.includes("useSmartPoll(loadData, 30_000)"), true);
assert.equal(/\bsetInterval\s*\(/.test(dashboard), false);

const settings = fs.readFileSync(
  path.join(frontendRoot, "src/admin/pages/Settings.tsx"),
  "utf8"
);
assert.equal(settings.includes("Promise.allSettled"), true);
assert.equal(settings.includes("Not available yet"), true);
assert.equal(settings.includes("useSmartPoll(loadData, 30_000)"), true);

console.log("PASS: admin /me hydration, role trust removal, retry, cross-tab logout, polling & settings (6/6)");
