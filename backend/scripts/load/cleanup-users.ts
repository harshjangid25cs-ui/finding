import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import dotenv from "dotenv";
import {
  LOADTEST_EMAIL_DOMAIN,
  assertLoadTestEnv,
  assertNoRealUsersPresent,
  readGuardEnvFromProcess,
} from "./guard";

dotenv.config({ path: path.resolve(__dirname, "../../.env") });

const GENERATED_FIXTURES = path.resolve(__dirname, ".generated/fixtures.json");

async function main() {
  const apply = process.argv.includes("--apply");
  const guardInput = readGuardEnvFromProcess();
  const { dbHost } = assertLoadTestEnv(guardInput);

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

    const markedUsers = await prisma.user.findMany({
      where: { email: { endsWith: LOADTEST_EMAIL_DOMAIN } },
      select: { id: true },
    });
    const userIds = markedUsers.map((u) => u.id);

    const [confCount, roomCount] = userIds.length
      ? await Promise.all([
          prisma.confession.count({ where: { authorId: { in: userIds } } }),
          prisma.chatRoom.count({
            where: {
              OR: [{ user1Id: { in: userIds } }, { user2Id: { in: userIds } }],
            },
          }),
        ])
      : [0, 0];

    if (!apply) {
      console.log(
        `[DRY-RUN] Host "${dbHost}": would delete ${userIds.length} ${LOADTEST_EMAIL_DOMAIN} users (cascading ~${confCount} confessions, ~${roomCount} chat rooms). Re-run with --apply to execute.`
      );
      return;
    }

    const deleted = await prisma.user.deleteMany({
      where: { email: { endsWith: LOADTEST_EMAIL_DOMAIN } },
    });

    if (fs.existsSync(GENERATED_FIXTURES)) {
      fs.unlinkSync(GENERATED_FIXTURES);
    }

    console.log(
      `[APPLY] Host "${dbHost}": deleted ${deleted.count} ${LOADTEST_EMAIL_DOMAIN} users and removed local fixtures file.`
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("LOAD CLEANUP ABORTED:", err?.message || "Unexpected error");
  process.exit(1);
});
