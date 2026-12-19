import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const backendRoot = path.resolve(__dirname, "..");
const entryPoint = path.join(backendRoot, "dist", "index.js");

if (!fs.existsSync(entryPoint)) {
  console.error("Build output missing. Run `npm run build` inside backend/ first.");
  process.exit(1);
}

const VALID_BASE_ENV: Record<string, string> = {
  PATH: process.env.PATH || "",
  SystemRoot: process.env.SystemRoot || "",
  DATABASE_URL: "postgresql://placeholder:placeholder@127.0.0.1:5432/nonexistent",
  JWT_SECRET: "test-only-placeholder-secret-min-32-chars",
  ADMIN_SEED_EMAIL: "test-admin@example.com",
  ADMIN_SEED_PASSWORD: "TestOnly-Placeholder-Secret-99!",
};

interface TestCase {
  name: string;
  env: Record<string, string>;
  expectedErrorSubstring: string;
}

const cases: TestCase[] = [
  {
    name: "missing DATABASE_URL",
    env: { ...VALID_BASE_ENV, DATABASE_URL: "" },
    expectedErrorSubstring: "DATABASE_URL is required",
  },
  {
    name: "missing JWT_SECRET",
    env: { ...VALID_BASE_ENV, JWT_SECRET: "" },
    expectedErrorSubstring: "JWT_SECRET is required",
  },
  {
    name: "short JWT_SECRET (< 32 chars)",
    env: { ...VALID_BASE_ENV, JWT_SECRET: "too-short" },
    expectedErrorSubstring: "JWT_SECRET must be at least 32 characters long",
  },
  {
    name: "missing ADMIN_SEED_EMAIL",
    env: { ...VALID_BASE_ENV, ADMIN_SEED_EMAIL: "" },
    expectedErrorSubstring: "ADMIN_SEED_EMAIL is required",
  },
  {
    name: "short ADMIN_SEED_PASSWORD (< 12 chars)",
    env: { ...VALID_BASE_ENV, ADMIN_SEED_PASSWORD: "short" },
    expectedErrorSubstring: "ADMIN_SEED_PASSWORD must be at least 12 characters long",
  },
];

// Run from a temp empty cwd so dotenv does not load any local .env file
const isolatedCwd = path.join(backendRoot, "dist");

for (const tc of cases) {
  const result = spawnSync(process.execPath, [entryPoint], {
    cwd: isolatedCwd,
    env: tc.env,
    encoding: "utf8",
    timeout: 10000,
  });

  assert.notEqual(
    result.status,
    0,
    `Expected non-zero exit for case "${tc.name}", got status=${result.status}`
  );
  const combinedOutput = `${result.stdout || ""}\n${result.stderr || ""}`;
  assert.ok(
    combinedOutput.includes(tc.expectedErrorSubstring),
    `Case "${tc.name}" did not report "${tc.expectedErrorSubstring}". Output:\n${combinedOutput}`
  );
  console.log(`PASS: refuses to boot on ${tc.name} (exit ${result.status})`);
}

console.log(`All ${cases.length} fail-fast boot checks passed.`);
