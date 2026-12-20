import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { PrismaClient } from "@prisma/client";
import dotenv from "dotenv";
import {
  LOADTEST_EMAIL_DOMAIN,
  assertLoadTestEnv,
  assertNoRealUsersPresent,
  readGuardEnvFromProcess,
} from "./guard";

// Load backend/.env when run manually (does not overwrite explicitly set env vars)
dotenv.config({ path: path.resolve(__dirname, "../../.env") });

const GENERATED_DIR = path.resolve(__dirname, ".generated");
const DEFAULT_OUTPUT = path.join(GENERATED_DIR, "fixtures.json");

function parseCountArg(): number {
  const idx = process.argv.indexOf("--count");
  const raw = idx >= 0 ? process.argv[idx + 1] : process.env.LOADTEST_USER_COUNT;
  const n = raw ? Number(raw) : 20;
  if (!Number.isInteger(n) || n < 2 || n > 500) {
    throw new Error("--count must be an integer between 2 and 500.");
  }
  return n;
}

async function main() {
  const guardInput = readGuardEnvFromProcess();
  const { dbHost } = assertLoadTestEnv(guardInput);

  const jwtSecret = process.env.JWT_SECRET || "";
  if (jwtSecret.length < 32) {
    throw new Error("Refusing to run: JWT_SECRET must be set and at least 32 characters.");
  }

  const count = parseCountArg();
  const runId = crypto.randomBytes(4).toString("hex");
  const prisma = new PrismaClient();

  try {
    await assertNoRealUsersPresent(
      () =>
        prisma.user.count({
          where: {
            NOT: { email: { endsWith: LOADTEST_EMAIL_DOMAIN } },
          },
        }),
      guardInput.allowRealUsers
    );

    // One shared CSPRNG password hash per seed run so seeding N users is fast.
    const samplePassword = crypto.randomBytes(18).toString("base64url");
    const passwordHash = await bcrypt.hash(samplePassword, 10);

    const createdUsers: Array<{
      id: string;
      email: string;
      secretName: string;
      token: string;
    }> = [];

    for (let i = 0; i < count; i++) {
      const email = `loadtest_${runId}_${i}${LOADTEST_EMAIL_DOMAIN}`;
      const secretName = `lt_${runId}_${i}`;
      const user = await prisma.user.create({
        data: {
          anonymousUsername: secretName,
          email,
          passwordHash,
          realName: `Load User ${i}`,
          collegeName: "LoadTest Campus",
          branch: "CS",
          yearSemester: String((i % 8) + 1),
          mobileNumber: "",
          gender: i % 2 === 0 ? "Male" : "Female",
          role: "User",
          tokenVersion: 0,
          isActive: true,
          isSetupComplete: true,
          isVerifiedBadge: true,
        },
        select: {
          id: true,
          email: true,
          anonymousUsername: true,
          role: true,
          tokenVersion: true,
        },
      });

      const token = jwt.sign(
        {
          uid: user.id,
          id: user.id,
          sub: user.id,
          email: user.email,
          mystery_name: user.anonymousUsername,
          mysteryName: user.anonymousUsername,
          role: user.role,
          tv: user.tokenVersion ?? 0,
        },
        jwtSecret,
        { algorithm: "HS256", expiresIn: "7d" }
      );

      createdUsers.push({
        id: user.id,
        email: user.email,
        secretName: user.anonymousUsername,
        token,
      });
    }

    // Seed public confessions for feed/like/comment load
    const confessionIds: string[] = [];
    const confessionCount = Math.min(20, Math.max(5, Math.floor(count / 2)));
    for (let i = 0; i < confessionCount; i++) {
      const author = createdUsers[i % createdUsers.length];
      const conf = await prisma.confession.create({
        data: {
          authorId: author.id,
          content: `Synthetic load test story #${i} (${runId})`,
          type: "public",
          status: "visible",
          isApproved: true,
          collegeName: "LoadTest Campus",
          branch: "CS",
          yearSemester: "4",
        },
        select: { id: true },
      });
      confessionIds.push(conf.id);
    }

    // Seed pairwise chat rooms for WS & REST chat load
    const rooms: Array<{ id: string; user1Index: number; user2Index: number }> = [];
    for (let i = 0; i + 1 < createdUsers.length; i += 2) {
      const room = await prisma.chatRoom.create({
        data: {
          user1Id: createdUsers[i].id,
          user2Id: createdUsers[i + 1].id,
          isActive: true,
        },
        select: { id: true },
      });
      rooms.push({ id: room.id, user1Index: i, user2Index: i + 1 });
    }

    fs.mkdirSync(GENERATED_DIR, { recursive: true });
    fs.writeFileSync(
      DEFAULT_OUTPUT,
      JSON.stringify(
        {
          runId,
          createdAt: new Date().toISOString(),
          dbHost,
          users: createdUsers,
          rooms,
          confessionIds,
        },
        null,
        2
      ),
      { encoding: "utf8", mode: 0o600 }
    );

    console.log(
      `Seeded ${createdUsers.length} load-test users, ${confessionIds.length} confessions, ${rooms.length} chat rooms on host "${dbHost}".`
    );
    console.log("Fixtures written to backend/scripts/load/.generated/fixtures.json (git-ignored).");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("LOAD SEED ABORTED:", err?.message || "Unexpected error");
  process.exit(1);
});
