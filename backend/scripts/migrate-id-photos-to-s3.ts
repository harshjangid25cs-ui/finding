/**
 * Manual, one-off, idempotent migration script to move legacy base64 ID photos
 * from PostgreSQL (`studentIdPhotoUrl`) to private S3-compatible storage
 * (`studentIdPhotoKey`), clearing `studentIdPhotoUrl` after upload succeeds.
 *
 * Usage:
 *   cd backend
 *   npx tsx scripts/migrate-id-photos-to-s3.ts           # dry-run (default)
 *   npx tsx scripts/migrate-id-photos-to-s3.ts --apply   # upload & clear columns
 *
 * Never prints emails, IDs, object keys, URLs, or image bytes.
 */
import { prisma } from "../src/prisma";
import { idPhotoStorage, validateAndReencodeIdPhoto } from "../src/services/idPhotoStorage";

async function main() {
  const apply = process.argv.includes("--apply");
  if (apply && !idPhotoStorage.isConfigured()) {
    console.error("ERROR: S3_* environment variables must be configured to run --apply.");
    process.exit(1);
  }

  const users = await prisma.user.findMany({
    where: {
      studentIdPhotoUrl: { not: null },
      studentIdPhotoKey: null,
    },
    select: {
      id: true,
      studentIdPhotoUrl: true,
    },
  });

  const verifications = await prisma.studentVerification.findMany({
    where: {
      studentIdPhotoUrl: { not: null },
      studentIdPhotoKey: null,
    },
    select: {
      id: true,
      studentIdPhotoUrl: true,
    },
  });

  let userMigrated = 0;
  let userSkipped = 0;
  for (const u of users) {
    if (!u.studentIdPhotoUrl?.startsWith("data:")) {
      userSkipped += 1;
      continue;
    }
    const processed = await validateAndReencodeIdPhoto(u.studentIdPhotoUrl);
    if (!processed.ok) {
      userSkipped += 1;
      continue;
    }
    if (apply) {
      const key = await idPhotoStorage.uploadProcessedPhoto(processed.buffer);
      await prisma.user.update({
        where: { id: u.id },
        data: { studentIdPhotoKey: key, studentIdPhotoUrl: null },
        select: { id: true },
      });
    }
    userMigrated += 1;
  }

  let verMigrated = 0;
  let verSkipped = 0;
  for (const v of verifications) {
    if (!v.studentIdPhotoUrl?.startsWith("data:")) {
      verSkipped += 1;
      continue;
    }
    const processed = await validateAndReencodeIdPhoto(v.studentIdPhotoUrl);
    if (!processed.ok) {
      verSkipped += 1;
      continue;
    }
    if (apply) {
      const key = await idPhotoStorage.uploadProcessedPhoto(processed.buffer);
      await prisma.studentVerification.update({
        where: { id: v.id },
        data: { studentIdPhotoKey: key, studentIdPhotoUrl: null },
        select: { id: true },
      });
    }
    verMigrated += 1;
  }

  console.log("========== ID PHOTO MIGRATION SUMMARY ==========");
  console.log(`Mode                          : ${apply ? "APPLY" : "DRY-RUN (no changes)"}`);
  console.log(`Users matched                 : ${users.length}`);
  console.log(`Users ${apply ? "migrated" : "ready to migrate"}      : ${userMigrated}`);
  console.log(`Users skipped                 : ${userSkipped}`);
  console.log(`Verifications matched         : ${verifications.length}`);
  console.log(`Verifications ${apply ? "migrated" : "ready"}  : ${verMigrated}`);
  console.log(`Verifications skipped         : ${verSkipped}`);
  console.log("================================================");
  await prisma.$disconnect();
}

main().catch(() => {
  console.error("migrate-id-photos-to-s3 failed.");
  process.exit(1);
});
