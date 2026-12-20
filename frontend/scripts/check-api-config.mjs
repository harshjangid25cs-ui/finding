import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  validateViteApiUrl,
  scanDirForDisallowedBackendHosts,
} from "../vite/apiGuard.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, "..");

// 1. validateViteApiUrl rules
assert.equal(validateViteApiUrl("", { isProdBuild: false }).ok, false, "empty dev URL must fail");
assert.equal(validateViteApiUrl(undefined, { isProdBuild: true }).ok, false, "missing prod URL must fail");
assert.equal(
  validateViteApiUrl("http://localhost:5000", { isProdBuild: false }).ok,
  false,
  "URL missing /api must fail"
);
assert.equal(
  validateViteApiUrl("http://localhost:5000/ api", { isProdBuild: false }).ok,
  false,
  "URL with internal space must fail"
);
assert.equal(
  validateViteApiUrl("http://localhost:5173/api", { isProdBuild: false, devPort: 5173 }).ok,
  false,
  "URL pointing to Vite dev server port 5173 must fail"
);
assert.equal(
  validateViteApiUrl("http://api.example.com/api", { isProdBuild: true }).ok,
  false,
  "non-HTTPS prod URL must fail"
);

const trimmed = validateViteApiUrl("  http://localhost:5000/api/  ", {
  isProdBuild: false,
  devPort: 5173,
});
assert.equal(trimmed.ok, true);
assert.equal(trimmed.normalizedUrl, "http://localhost:5000/api");
assert.ok(
  trimmed.warnings.some((w) => w.includes("whitespace") && w.includes("trimmed")),
  "leading/trailing whitespace must warn that it was trimmed"
);

const validProd = validateViteApiUrl("https://api.example.com/api", { isProdBuild: true });
assert.equal(validProd.ok, true);
assert.equal(validProd.normalizedUrl, "https://api.example.com/api");
console.log("PASS | validateViteApiUrl covers missing, /api, internal space, dev port, https, and trim warning");

// 2. Host scanner catches disallowed backend hosts and ignores legitimate third-party hosts
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "finding-host-scan-"));
try {
  fs.writeFileSync(
    path.join(tmpDir, "bad.ts"),
    [
      'const a = "https://demo.onrender.com/api";',
      'const b = "https://demo.railway.app/api";',
      'const c = "https://demo.fly.dev/api";',
      'const d = "https://demo.herokuapp.com/api";',
      'const e = "https://demo.azurewebsites.net/api";',
      'const f = "http://localhost:5000/api";',
    ].join("\n")
  );
  fs.writeFileSync(
    path.join(tmpDir, "good.ts"),
    [
      'const t = "https://challenges.cloudflare.com/turnstile/v0/api.js";',
      'const g = "https://fonts.googleapis.com/css2?family=Manrope";',
      'const i = "https://images.unsplash.com/photo-123";',
    ].join("\n")
  );

  const findings = scanDirForDisallowedBackendHosts(tmpDir);
  assert.equal(findings.length, 6, `Expected 6 bad findings, got ${findings.length}`);
  assert.ok(findings.every((f) => f.file === "bad.ts"), "good.ts third-party hosts must never be flagged");
  console.log("PASS | Host scanner catches all 6 disallowed backend host patterns and ignores Turnstile/Fonts/CDN");
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

// 3. Real frontend/src has zero disallowed backend hosts
const realFindings = scanDirForDisallowedBackendHosts(path.join(frontendRoot, "src"));
assert.equal(
  realFindings.length,
  0,
  `Disallowed backend hosts found in frontend/src: ${JSON.stringify(realFindings)}`
);
console.log("PASS | Real frontend/src contains zero disallowed backend host literals");

// 4. Real admin/services/api.ts never falls back to mock data on HTTP 500 or network error
const adminApiCheck = spawnSync(
  process.execPath,
  [
    "--import",
    "tsx",
    "-e",
    `
import assert from "node:assert/strict";
import { createAdminApi } from "./src/admin/services/api.ts";

const memStore = { getItem: () => "tok", removeItem: () => {} };
const fail500Api = createAdminApi({
  baseUrl: "http://127.0.0.1:9/api/admin",
  storage: memStore,
  fetchImpl: async () => new Response(JSON.stringify({ error: "boom-500" }), { status: 500, headers: { "Content-Type": "application/json" } }),
});
await assert.rejects(() => fail500Api.login("a@example.com", "pw"), /boom-500/);
await assert.rejects(() => fail500Api.getUsers(), /boom-500/);
await assert.rejects(() => fail500Api.getStats(), /boom-500/);
await assert.rejects(() => fail500Api.getConfessions(), /boom-500/);
await assert.rejects(() => fail500Api.reviewVerification("v1", "Approved"), /boom-500/);

const netFailApi = createAdminApi({
  baseUrl: "http://127.0.0.1:9/api/admin",
  storage: memStore,
  fetchImpl: async () => { throw new Error("network down"); },
});
await assert.rejects(() => netFailApi.login("a@example.com", "pw"), /network down/);
await assert.rejects(() => netFailApi.getUsers(), /network down/);
await assert.rejects(() => netFailApi.getStats(), /network down/);
console.log("PASS | Admin API rejects explicitly on HTTP 500 and network errors (no mock fallback)");
`,
  ],
  {
    cwd: frontendRoot,
    env: {
      PATH: process.env.PATH || "",
      SystemRoot: process.env.SystemRoot || "",
      VITE_API_URL: "http://127.0.0.1:9/api",
    },
    encoding: "utf8",
    timeout: 15000,
  }
);
// Also run with tsx CLI via npx if node --import tsx fails on older/strict import syntax
if (adminApiCheck.status !== 0) {
  const tsxBin = path.join(frontendRoot, "node_modules", "tsx", "dist", "cli.mjs");
  const fallbackRun = spawnSync(
    process.execPath,
    [
      tsxBin,
      "-e",
      `
import assert from "node:assert/strict";
import { createAdminApi } from "./src/admin/services/api.ts";

const memStore = { getItem: () => "tok", removeItem: () => {} };
const fail500Api = createAdminApi({
  baseUrl: "http://127.0.0.1:9/api/admin",
  storage: memStore,
  fetchImpl: async () => new Response(JSON.stringify({ error: "boom-500" }), { status: 500, headers: { "Content-Type": "application/json" } }),
});
await assert.rejects(() => fail500Api.login("a@example.com", "pw"), /boom-500/);
await assert.rejects(() => fail500Api.getUsers(), /boom-500/);
await assert.rejects(() => fail500Api.getStats(), /boom-500/);
await assert.rejects(() => fail500Api.getConfessions(), /boom-500/);
await assert.rejects(() => fail500Api.reviewVerification("v1", "Approved"), /boom-500/);

const netFailApi = createAdminApi({
  baseUrl: "http://127.0.0.1:9/api/admin",
  storage: memStore,
  fetchImpl: async () => { throw new Error("network down"); },
});
await assert.rejects(() => netFailApi.login("a@example.com", "pw"), /network down/);
await assert.rejects(() => netFailApi.getUsers(), /network down/);
await assert.rejects(() => netFailApi.getStats(), /network down/);
console.log("PASS | Admin API rejects explicitly on HTTP 500 and network errors (no mock fallback)");
`,
    ],
    {
      cwd: frontendRoot,
      env: {
        PATH: process.env.PATH || "",
        SystemRoot: process.env.SystemRoot || "",
        VITE_API_URL: "http://127.0.0.1:9/api",
      },
      encoding: "utf8",
      timeout: 15000,
    }
  );
  if (fallbackRun.status !== 0) {
    console.error(fallbackRun.stdout, fallbackRun.stderr);
    process.exit(1);
  }
  process.stdout.write(fallbackRun.stdout);
} else {
  process.stdout.write(adminApiCheck.stdout);
}

// 5. Vite production build fails fast when VITE_API_URL is missing
const viteBin = path.join(frontendRoot, "node_modules", "vite", "bin", "vite.js");
const badBuild = spawnSync(process.execPath, [viteBin, "build"], {
  cwd: frontendRoot,
  env: {
    PATH: process.env.PATH || "",
    SystemRoot: process.env.SystemRoot || "",
    VITE_API_URL: "",
    VITE_TURNSTILE_SITE_KEY: "test-key",
  },
  encoding: "utf8",
  timeout: 20000,
});
assert.notEqual(badBuild.status, 0, "Vite production build must fail when VITE_API_URL is empty");
assert.ok(
  `${badBuild.stdout}${badBuild.stderr}`.includes("VITE_API_URL is required"),
  `Expected missing VITE_API_URL error, got:\n${badBuild.stdout}${badBuild.stderr}`
);
console.log("PASS | Vite build fails fast when VITE_API_URL is empty");

// 6. Vite dev-server config resolution fails when VITE_API_URL points to port 5173
const badDev = spawnSync(
  process.execPath,
  [
    "-e",
    `
import { resolveConfig } from "vite";
try {
  await resolveConfig({}, "serve", "development");
  console.error("UNEXPECTED PASS");
  process.exit(1);
} catch (err) {
  console.log("CAUGHT:", err.message);
}
`,
  ],
  {
    cwd: frontendRoot,
    env: {
      PATH: process.env.PATH || "",
      SystemRoot: process.env.SystemRoot || "",
      VITE_API_URL: "http://localhost:5173/api",
    },
    encoding: "utf8",
    timeout: 15000,
  }
);
assert.equal(badDev.status, 0, `Vite serve check crashed: ${badDev.stderr}`);
assert.ok(
  badDev.stdout.includes("Vite dev server port (5173)"),
  `Expected dev port 5173 error, got:\n${badDev.stdout}${badDev.stderr}`
);
console.log("PASS | Vite dev start fails fast when VITE_API_URL points to dev server port 5173");

console.log("All frontend API config checks passed.");
