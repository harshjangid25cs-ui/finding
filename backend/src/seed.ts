import bcrypt from "bcryptjs";
import { env } from "./config/env";
import { prisma } from "./prisma";
import { logSafeError } from "./utils/errorHandler";

export async function seedDatabase() {
  try {
    const email = env.ADMIN_SEED_EMAIL;
    const existingAdmin = await prisma.user.findFirst({
      where: {
        email: { equals: email, mode: "insensitive" },
      },
      select: {
        id: true,
        role: true,
        isActive: true,
      },
    });

    if (!existingAdmin) {
      const salt = await bcrypt.genSalt(10);
      const passwordHash = await bcrypt.hash(env.ADMIN_SEED_PASSWORD, salt);
      await prisma.user.create({
        data: {
          anonymousUsername: "SuperAdmin",
          email,
          passwordHash,
          realName: "System Administrator",
          role: "Super Admin",
          collegeName: "Arya (MAIN), kukas",
          branch: "Computer Science",
          yearSemester: "8",
          isActive: true,
          isVerifiedBadge: true,
          isSetupComplete: true,
        },
      });
      console.log("Admin account provisioned from environment configuration.");
    } else if (
      (existingAdmin.role !== "Admin" && existingAdmin.role !== "Super Admin") ||
      !existingAdmin.isActive
    ) {
      console.warn(
        "Database seed notice: account matching ADMIN_SEED_EMAIL exists but is inactive or lacks Admin/Super Admin role; leaving record unchanged."
      );
    }
  } catch (err: any) {
    logSafeError("seed_database", undefined, err);
  }
}

if (require.main === module) {
  seedDatabase().finally(async () => {
    await prisma.$disconnect();
  });
}
