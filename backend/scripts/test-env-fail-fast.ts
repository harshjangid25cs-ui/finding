import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const backendRoot = path.resolve(__dirname, "..");
const entryPoint = path.join(backendRoot, "dist", "index.js");

if (!fs.existsSync(entryPoint)) {
  console.error("Build output missing. Run `npm run build` inside backend/ first.");
  process.exit(1);
}

// Define every env var read by config/env.ts (as "" when unset) so neither
// dotenv nor Prisma Client's generated .env loader can pull values from backend/.env.
const VALID_BASE_ENV: Record<string, string> = {
  PATH: process.env.PATH || "",
  SystemRoot: process.env.SystemRoot || "",
  NODE_ENV: "development",
  PORT: "",
  DATABASE_URL: "postgresql://placeholder:placeholder@127.0.0.1:5432/nonexistent",
  DIRECT_URL: "",
  JWT_SECRET: "test-only-placeholder-secret-min-32-chars",
  ADMIN_SEED_EMAIL: "test-admin@example.com",
  ADMIN_SEED_PASSWORD: "TestOnly-Placeholder-Secret-99!",
  BREVO_API_KEY: "",
  MAILJET_API_KEY: "",
  MAILJET_API_SECRET: "",
  EMAIL_FROM: "",
  EMAIL_FROM_NAME: "",
  EMAIL_SINK: "",
  TRUST_PROXY_HOPS: "0",
  FRONTEND_ORIGINS: "",
  TURNSTILE_SECRET_KEY: "",
  ENABLE_DEBUG_ENDPOINTS: "",
  RENDER: "",
  VERCEL: "",
  S3_ENDPOINT: "",
  S3_REGION: "",
  S3_BUCKET: "",
  S3_ACCESS_KEY_ID: "",
  S3_SECRET_ACCESS_KEY: "",
  ID_PHOTO_RETENTION_DAYS: "",
};

interface TestCase {
  name: string;
  env: Record<string, string>;
  expectedErrorSubstring: string;
}

const PROD_S3_ENV: Record<string, string> = {
  S3_ENDPOINT: "https://s3.us-west-004.backblazeb2.com",
  S3_REGION: "us-west-004",
  S3_BUCKET: "test-bucket",
  S3_ACCESS_KEY_ID: "test-key-id",
  S3_SECRET_ACCESS_KEY: "test-secret-key",
};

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
  {
    name: "production without email provider or EMAIL_FROM",
    env: {
      ...VALID_BASE_ENV,
      NODE_ENV: "production",
      FRONTEND_ORIGINS: "https://app.example.com",
      TURNSTILE_SECRET_KEY: "test-turnstile-secret",
      ...PROD_S3_ENV,
    },
    expectedErrorSubstring: "At least one email provider",
  },
  {
    name: "production without FRONTEND_ORIGINS",
    env: {
      ...VALID_BASE_ENV,
      NODE_ENV: "production",
      BREVO_API_KEY: "test-brevo-key",
      EMAIL_FROM: "no-reply@example.com",
      TURNSTILE_SECRET_KEY: "test-turnstile-secret",
      ...PROD_S3_ENV,
    },
    expectedErrorSubstring: "FRONTEND_ORIGINS is required in production",
  },
  {
    name: "production without TURNSTILE_SECRET_KEY",
    env: {
      ...VALID_BASE_ENV,
      NODE_ENV: "production",
      BREVO_API_KEY: "test-brevo-key",
      EMAIL_FROM: "no-reply@example.com",
      FRONTEND_ORIGINS: "https://app.example.com",
      ...PROD_S3_ENV,
    },
    expectedErrorSubstring: "TURNSTILE_SECRET_KEY is required in production",
  },
  {
    name: "production without S3_* object storage env vars",
    env: {
      ...VALID_BASE_ENV,
      NODE_ENV: "production",
      BREVO_API_KEY: "test-brevo-key",
      EMAIL_FROM: "no-reply@example.com",
      FRONTEND_ORIGINS: "https://app.example.com",
      TURNSTILE_SECRET_KEY: "test-turnstile-secret",
    },
    expectedErrorSubstring: "S3_ENDPOINT",
  },
  {
    name: "production with EMAIL_SINK=console",
    env: {
      ...VALID_BASE_ENV,
      NODE_ENV: "production",
      BREVO_API_KEY: "test-brevo-key",
      EMAIL_FROM: "no-reply@example.com",
      FRONTEND_ORIGINS: "https://app.example.com",
      TURNSTILE_SECRET_KEY: "test-turnstile-secret",
      EMAIL_SINK: "console",
      ...PROD_S3_ENV,
    },
    expectedErrorSubstring: "EMAIL_SINK is forbidden",
  },
  {
    name: "hosted platform (RENDER=true) with NODE_ENV=development and EMAIL_SINK=console",
    env: {
      ...VALID_BASE_ENV,
      NODE_ENV: "development",
      RENDER: "true",
      EMAIL_SINK: "console",
    },
    expectedErrorSubstring: "EMAIL_SINK is forbidden on hosted platforms",
  },
  {
    name: "hosted platform (VERCEL=1) with NODE_ENV=development and EMAIL_SINK=console",
    env: {
      ...VALID_BASE_ENV,
      NODE_ENV: "development",
      VERCEL: "1",
      EMAIL_SINK: "console",
    },
    expectedErrorSubstring: "EMAIL_SINK is forbidden on hosted platforms",
  },
];

// Run from an isolated temp directory so dotenv never loads the developer's local .env
const isolatedCwd = fs.mkdtempSync(path.join(os.tmpdir(), "finding-env-test-"));
try {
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
    if (tc.env.RENDER || tc.env.VERCEL) {
      assert.ok(
        combinedOutput.includes("running on a hosted platform while NODE_ENV is not \"production\""),
        `Case "${tc.name}" did not emit hosted-platform NODE_ENV warning. Output:\n${combinedOutput}`
      );
    }
    console.log(`PASS: refuses to boot on ${tc.name} (exit ${result.status})`);
  }
} finally {
  fs.rmSync(isolatedCwd, { recursive: true, force: true });
}

console.log(`All ${cases.length} fail-fast boot checks passed.`);
