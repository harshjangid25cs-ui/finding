/**
 * Regression test for W-01:
 * - No plaintext password may ever be written to localStorage.
 * - Legacy persisted state containing user.password is stripped immediately on load.
 * - SetupStep2 keeps password only in component memory and clears it after register.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  sanitizeAppStateForStorage,
  hydrateAndSanitizeAppState,
} from "../src/utils/session.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, "..");

// 1. sanitizeAppStateForStorage strips password and capturedIdImage without mutating input
const inputState = {
  user: {
    secretName: "Anon_Test",
    email: "student@example.edu",
    password: "NotARealPassword!123",
    capturedIdImage: "data:image/jpeg;base64,/9j/fake",
  },
  confessions: [],
};
const { sanitized, strippedSensitiveField } = sanitizeAppStateForStorage(inputState);
assert.equal(strippedSensitiveField, true);
assert.equal("password" in sanitized.user!, false);
assert.equal(sanitized.user!.capturedIdImage, null);
assert.equal(inputState.user.password, "NotARealPassword!123", "must not mutate original input");
const serialized = JSON.stringify(sanitized);
assert.equal(serialized.includes("NotARealPassword"), false);
assert.equal(serialized.includes("password"), false);

// 2. Clean state is untouched with strippedSensitiveField === false
const clean = sanitizeAppStateForStorage({ user: { secretName: "Anon_Clean", capturedIdImage: null } });
assert.equal(clean.strippedSensitiveField, false);

// 3. Legacy persisted localStorage JSON containing password is stripped and flagged for rewrite
const legacyRaw = JSON.stringify({
  user: {
    secretName: "LegacyUser",
    password: "OldStoredPassword#9",
    capturedIdImage: "data:image/png;base64,abc",
  },
  confessions: [],
});
const hydrated = hydrateAndSanitizeAppState<typeof inputState>(legacyRaw);
assert.equal(hydrated.needsRewrite, true);
assert.ok(hydrated.state?.user);
assert.equal("password" in hydrated.state!.user!, false);
assert.equal(hydrated.state!.user!.capturedIdImage, null);
assert.equal(JSON.stringify(hydrated.state).includes("OldStoredPassword"), false);

// 4. Corrupt JSON fails safely
const corrupt = hydrateAndSanitizeAppState("{not-json");
assert.equal(corrupt.state, null);
assert.equal(corrupt.needsRewrite, false);

// 5. Static guard on SetupStep2.tsx and AppContext.tsx
const setupStep2 = fs.readFileSync(path.join(frontendRoot, "src/pages/SetupStep2.tsx"), "utf8");
assert.equal(
  /dispatch\([^)]*field:\s*["']password["']/.test(setupStep2),
  false,
  "SetupStep2 must not dispatch password into AppContext"
);
assert.equal(
  /useState\([^)]*user\?\.password/.test(setupStep2),
  false,
  "SetupStep2 must not initialize password from persisted user state"
);
assert.equal(
  setupStep2.includes('setPassword("")'),
  true,
  "SetupStep2 must clear password from component memory after register"
);

const appContext = fs.readFileSync(path.join(frontendRoot, "src/store/AppContext.tsx"), "utf8");
assert.equal(
  /\bpassword\??:\s*string/.test(appContext),
  false,
  "UserProfile in AppContext must not include a password field"
);
assert.equal(
  appContext.includes("sanitizeAppStateForStorage"),
  true,
  "AppContext must sanitize state before writing to localStorage"
);
assert.equal(
  appContext.includes("hydrateAndSanitizeAppState"),
  true,
  "AppContext must sanitize legacy state when loading from localStorage"
);

console.log("PASS: W-01 password persistence checks (5/5)");
