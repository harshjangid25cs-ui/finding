/**
 * Retention purge script for reviewed student ID photos.
 *
 * Uses `getPurgeEnv()` so scheduled jobs only need DATABASE_URL, S3_*, and
 * optional ID_PHOTO_RETENTION_DAYS (no JWT_SECRET, email, Turnstile, or admin keys).
 *
 * Deletes B2 objects for BOTH Approved and Rejected StudentVerification rows
 * reviewed more than ID_PHOTO_RETENTION_DAYS (default: 7) ago, clears the
 * object key, and stamps `studentIdPhotoDeletedAt`.
 *
 * Usage:
 *   cd backend
 *   npx tsx scripts/purge-expired-id-photos.ts           # dry-run (default)
 *   npx tsx scripts/purge-expired-id-photos.ts --apply   # delete expired objects
 *
 * Never logs emails, IDs, object keys, URLs, or image bytes.
 */
import { PrismaClient } from "@prisma/client";
import { S3Client, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { getPurgeEnv } from "../src/config/env";

async function main() {
  const apply = process.argv.includes("--apply");
  const cfg = getPurgeEnv(apply);

  const prisma = new PrismaClient({
    datasources: { db: { url: cfg.DATABASE_URL } },
    log: ["error"],
  });

  const s3Client =
    apply && cfg.S3_ENDPOINT && cfg.S3_REGION && cfg.S3_BUCKET && cfg.S3_ACCESS_KEY_ID && cfg.S3_SECRET_ACCESS_KEY
      ? new S3Client({
          endpoint: cfg.S3_ENDPOINT,
          region: cfg.S3_REGION,
          forcePathStyle: true,
          requestChecksumCalculation: "WHEN_REQUIRED",
          responseChecksumValidation: "WHEN_REQUIRED",
          credentials: {
            accessKeyId: cfg.S3_ACCESS_KEY_ID,
            secretAccessKey: cfg.S3_SECRET_ACCESS_KEY,
          },
        })
      : null;

  const cutoff = new Date(Date.now() - cfg.ID_PHOTO_RETENTION_DAYS * 24 * 60 * 60 * 1000);

  let expired: { id: string; userId: string; studentIdPhotoKey: string | null }[] = [];
  let deletedCount = 0;
  let failedCount = 0;

  try {
    expired = await prisma.studentVerification.findMany({
      where: {
        status: { in: ["Approved", "Rejected"] },
        reviewedAt: { lte: cutoff },
        studentIdPhotoDeletedAt: null,
        OR: [
          { studentIdPhotoKey: { not: null } },
          { studentIdPhotoUrl: { not: null } },
        ],
      },
      select: {
        id: true,
        userId: true,
        studentIdPhotoKey: true,
      },
    });

    if (apply && s3Client && cfg.S3_BUCKET) {
      for (const rec of expired) {
        try {
          if (rec.studentIdPhotoKey) {
            await s3Client.send(
              new DeleteObjectCommand({
                Bucket: cfg.S3_BUCKET,
                Key: rec.studentIdPhotoKey,
              })
            );
          }
          await prisma.studentVerification.update({
            where: { id: rec.id },
            data: {
              studentIdPhotoKey: null,
              studentIdPhotoUrl: null,
              studentIdPhotoDeletedAt: new Date(),
            },
            select: { id: true },
          });
          if (rec.studentIdPhotoKey) {
            await prisma.user.updateMany({
              where: { id: rec.userId, studentIdPhotoKey: rec.studentIdPhotoKey },
              data: { studentIdPhotoKey: null, studentIdPhotoUrl: null },
            });
          }
          deletedCount += 1;
        } catch {
          failedCount += 1;
        }
      }
    }
  } finally {
    await prisma.$disconnect();
  }

  console.log("========== ID PHOTO RETENTION PURGE ==========");
  console.log(`Mode                : ${apply ? "APPLY" : "DRY-RUN (no changes)"}`);
  console.log(`Retention days      : ${cfg.ID_PHOTO_RETENTION_DAYS}`);
  console.log(`Expired matched     : ${expired.length}`);
  if (apply) {
    console.log(`Expired deleted     : ${deletedCount}`);
    console.log(`Expired failed      : ${failedCount}`);
  }
  console.log("==============================================");

  if (failedCount > 0) process.exit(1);
}

main().catch(() => {
  console.error("purge-expired-id-photos failed.");
  process.exit(1);
});
