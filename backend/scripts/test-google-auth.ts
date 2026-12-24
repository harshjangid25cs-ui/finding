/**
 * Unit test for POST /api/auth/google:
 * 1. Missing GOOGLE_CLIENT_ID -> 503 (verified in clean child process)
 * 2. Too-short idToken -> 400
 * 3. Invalid Google credential -> 401
 * 4. Google email_verified !== true -> 401
 * 5. Existing deactivated user -> 403
 * 6. Existing active user -> 200 mode="login", returns JWT + user, updates lastActiveAt
 * 7. New email -> 200 mode="register", no DB create, returns valid single-use emailVerificationToken
 */
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { OAuth2Client } from "google-auth-library";

const isMissingConfigMode = process.argv.includes("--missing-config");

process.env.NODE_ENV = "test";
process.env.EMAIL_SINK = "";
process.env.TURNSTILE_SECRET_KEY = "";
process.env.GOOGLE_CLIENT_ID = isMissingConfigMode
  ? ""
  : "test-client-id.apps.googleusercontent.com";
process.env.DATABASE_URL = "postgresql://stub:stub@127.0.0.1:5432/stub";
process.env.DIRECT_URL = process.env.DATABASE_URL;
process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
process.env.ADMIN_SEED_EMAIL = "seed-admin@test.invalid";
process.env.ADMIN_SEED_PASSWORD = crypto.randomBytes(18).toString("base64url");
process.env.FRONTEND_ORIGINS = "http://localhost:5173";

async function main() {
  const { prisma } = await import("../src/prisma");
  const { authRouter } = await import("../src/routes/auth.routes");
  const { defaultOtpService } = await import("../src/services/otpService");

  const fakeToken = "fake-google-id-token-value-1234567890";

  if (isMissingConfigMode) {
    const app = express();
    app.use(express.json());
    app.use("/api/auth", authRouter);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/auth/google`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken: fakeToken }),
      });
      assert.equal(res.status, 503);
      return;
    } finally {
      server.close();
    }
  }

  // 1. Missing GOOGLE_CLIENT_ID -> 503 (clean child process)
  const child = spawnSync(
    process.execPath,
    [...process.execArgv, __filename, "--missing-config"],
    { stdio: "inherit" }
  );
  assert.equal(child.status, 0, "Missing GOOGLE_CLIENT_ID check must exit 0 (503)");

  let createdCount = 0;
  let lastActiveUpdatedFor: string | null = null;

  const existingUsers: Record<string, any> = {
    "active@example.com": {
      id: "u-active",
      email: "active@example.com",
      anonymousUsername: "ActiveCat",
      realName: "Active Student",
      yearSemester: "4",
      mobileNumber: "",
      gender: "Male",
      studentIdPhotoKey: null,
      isVerifiedBadge: true,
      collegeName: "Arya (MAIN), kukas",
      branch: "CS",
      role: "User",
      tokenVersion: 2,
      isActive: true,
    },
    "banned@example.com": {
      id: "u-banned",
      email: "banned@example.com",
      anonymousUsername: "BannedCat",
      realName: "Banned Student",
      yearSemester: "2",
      mobileNumber: "",
      gender: "Female",
      studentIdPhotoKey: null,
      isVerifiedBadge: false,
      collegeName: "JEC, kukas",
      branch: "IT",
      role: "User",
      tokenVersion: 0,
      isActive: false,
    },
  };

  const orig = {
    findFirst: prisma.user.findFirst,
    findMany: prisma.user.findMany,
    update: prisma.user.update,
    create: prisma.user.create,
    verifyIdToken: OAuth2Client.prototype.verifyIdToken,
  };

  (prisma.user as any).findFirst = async (args: any) => {
    const orList = args?.where?.OR || [];
    for (const c of orList) {
      const candidate = typeof c?.email === "string" ? c.email : c?.email?.equals;
      if (typeof candidate === "string" && existingUsers[candidate.toLowerCase()]) {
        return existingUsers[candidate.toLowerCase()];
      }
    }
    const eq = args?.where?.email?.equals;
    if (typeof eq === "string") return existingUsers[eq.toLowerCase()] ?? null;
    return null;
  };
  (prisma.user as any).findMany = async (args: any) => {
    const conds = args?.where?.OR || [];
    for (const c of conds) {
      const e = c?.email?.equals;
      if (typeof e === "string" && existingUsers[e.toLowerCase()]) {
        return [existingUsers[e.toLowerCase()]];
      }
    }
    return [];
  };
  (prisma.user as any).update = async ({ where }: any) => {
    lastActiveUpdatedFor = where?.id ?? null;
    return { id: where?.id };
  };
  (prisma.user as any).create = async () => {
    createdCount += 1;
    throw new Error("Must never auto-create user on /auth/google");
  };

  const app = express();
  app.use(express.json());
  app.use("/api/auth", authRouter);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const url = `http://127.0.0.1:${port}/api/auth/google`;

  try {
    // 2. Too-short token -> 400
    let res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: "short" }),
    });
    assert.equal(res.status, 400);

    // 3. Invalid Google token -> 401
    (OAuth2Client.prototype as any).verifyIdToken = async () => {
      throw new Error("Invalid token signature");
    };
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: fakeToken }),
    });
    assert.equal(res.status, 401);

    // 4. Unverified Google email -> 401
    (OAuth2Client.prototype as any).verifyIdToken = async () => ({
      getPayload: () => ({ email: "new@example.com", email_verified: false }),
    });
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: fakeToken }),
    });
    assert.equal(res.status, 401);

    // 5. Existing deactivated user -> 403
    (OAuth2Client.prototype as any).verifyIdToken = async () => ({
      getPayload: () => ({ email: "banned@example.com", email_verified: true }),
    });
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: fakeToken }),
    });
    assert.equal(res.status, 403);

    // 6. Existing active user -> 200 mode="login"
    (OAuth2Client.prototype as any).verifyIdToken = async () => ({
      getPayload: () => ({ email: "ACTIVE@example.com", email_verified: true }),
    });
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: fakeToken }),
    });
    assert.equal(res.status, 200);
    const loginBody = await res.json();
    assert.equal(loginBody.mode, "login");
    assert.ok(loginBody.accessToken);
    assert.equal(loginBody.token, loginBody.accessToken);
    assert.equal(loginBody.user?.id, "u-active");
    assert.equal(lastActiveUpdatedFor, "u-active");

    // 7. New email -> 200 mode="register", zero DB writes, valid single-use proof token
    (OAuth2Client.prototype as any).verifyIdToken = async () => ({
      getPayload: () => ({ email: "NewStudent@gmail.com", email_verified: true }),
    });
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: fakeToken }),
    });
    assert.equal(res.status, 200);
    const regBody = await res.json();
    assert.equal(regBody.mode, "register");
    assert.equal(regBody.email, "newstudent@gmail.com");
    assert.ok(regBody.emailVerificationToken);
    assert.equal(createdCount, 0, "Must not auto-create DB row for unknown Google email");
    assert.equal(
      defaultOtpService.consumeVerificationProof(
        regBody.emailVerificationToken,
        "email_verified",
        "newstudent@gmail.com"
      ),
      true
    );

    console.log(
      "PASS: POST /api/auth/google (503 missing config, 400, 401, unverified, 403, login, register proof) (7/7)"
    );
  } finally {
    (prisma.user as any).findFirst = orig.findFirst;
    (prisma.user as any).findMany = orig.findMany;
    (prisma.user as any).update = orig.update;
    (prisma.user as any).create = orig.create;
    (OAuth2Client.prototype as any).verifyIdToken = orig.verifyIdToken;
    server.close();
  }
}

main().catch((err) => {
  console.error("FAIL:", err?.message || err);
  process.exit(1);
});
