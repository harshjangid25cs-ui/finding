/**
 * Manual, one-off, idempotent script to disable legacy auto-registered guest
 * accounts (`guest_*@finding.app`) and optionally count (NEVER modify) non-guest
 * accounts whose password hash still matches the legacy default value.
 *
 * Usage:
 *   npx tsx scripts/harden-guest-accounts.ts           # dry-run (default, read-only)
 *   npx tsx scripts/harden-guest-accounts.ts --apply   # deactivate guest accounts
 *
 * Never auto-run at server startup. Never logs emails, IDs, hashes, or passwords.
 */
import crypto from "node:crypto";
import dotenv from "dotenv";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";

dotenv.config();

// Internal check constant (never logged, never printed, never accepted via CLI)
const LEGACY_DEFAULT_CHECK = ["Pass", "word", "123"].join("");

async function main() {
  const apply = process.argv.includes("--apply");
  const databaseUrl = (process.env.DATABASE_URL || "").trim();
  if (!databaseUrl) {
    console.error("ERROR: DATABASE_URL is required to run harden-guest-accounts.");
    process.exit(1);
  }

  const prisma = new PrismaClient({
    datasources: {
      db: { url: databaseUrl },
    },
  });

  try {
    // 1. Identify legacy auto-registered guest accounts ONLY (never Admin/Super Admin)
    const guestAccounts = await prisma.user.findMany({
      where: {
        role: "User",
        email: {
          startsWith: "guest_",
          endsWith: "@finding.app",
          mode: "insensitive",
        },
      },
      select: {
        id: true,
        isActive: true,
        passwordHash: true,
      },
    });

    let alreadyInactiveCount = 0;
    const toHardenIds: string[] = [];

    for (const acct of guestAccounts) {
      if (!acct.isActive) {
        alreadyInactiveCount += 1;
        continue;
      }
      toHardenIds.push(acct.id);
    }

    let updatedCount = 0;
    if (apply && toHardenIds.length > 0) {
      for (const id of toHardenIds) {
        const unrecoverableHash = await bcrypt.hash(crypto.randomBytes(32).toString("hex"), 10);
        await prisma.user.update({
          where: { id },
          data: {
            isActive: false,
            passwordHash: unrecoverableHash,
          },
          select: { id: true },
        });
        updatedCount += 1;
      }
    }

    // 2. Read-only count of non-guest accounts matching the legacy default hash (NEVER modified)
    const nonGuestUsers = await prisma.user.findMany({
      where: {
        isActive: true,
        NOT: {
          AND: [
            { role: "User" },
            { email: { startsWith: "guest_", endsWith: "@finding.app", mode: "insensitive" } },
          ],
        },
      },
      select: {
        passwordHash: true,
      },
    });

    let nonGuestLegacyMatchCount = 0;
    for (const u of nonGuestUsers) {
      if (!u.passwordHash || u.passwordHash === "auto_hash") continue;
      try {
        if (await bcrypt.compare(LEGACY_DEFAULT_CHECK, u.passwordHash)) {
          nonGuestLegacyMatchCount += 1;
        }
      } catch {
        // ignore malformed hashes
      }
    }

    console.log("========== GUEST ACCOUNT HARDENING SUMMARY ==========");
    console.log(`Mode                                : ${apply ? "APPLY" : "DRY-RUN (no changes written)"}`);
    console.log(`Guest accounts matched              : ${guestAccounts.length}`);
    console.log(`Guest accounts already inactive     : ${alreadyInactiveCount}`);
    console.log(`Guest accounts pending deactivation : ${toHardenIds.length}`);
    if (apply) {
      console.log(`Guest accounts deactivated          : ${updatedCount}`);
    }
    console.log(`Non-guest active accounts checked   : ${nonGuestUsers.length}`);
    console.log(`Non-guest matching legacy default   : ${nonGuestLegacyMatchCount} (count only, unmodified)`);
    console.log("=====================================================");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("harden-guest-accounts failed:", err?.message || "Unexpected error");
  process.exit(1);
});
