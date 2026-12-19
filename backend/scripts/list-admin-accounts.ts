import dotenv from "dotenv";
import { PrismaClient } from "@prisma/client";

dotenv.config();

function maskEmail(email: string): string {
  const atIndex = email.indexOf("@");
  if (atIndex <= 0) {
    return "***";
  }
  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);
  const visible = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

async function main() {
  const databaseUrl = (process.env.DATABASE_URL || "").trim();
  if (!databaseUrl) {
    console.error("ERROR: DATABASE_URL is required to run list-admin-accounts.");
    process.exit(1);
  }

  const prisma = new PrismaClient({
    datasources: {
      db: {
        url: databaseUrl,
      },
    },
  });

  try {
    const admins = await prisma.user.findMany({
      where: {
        role: { in: ["Admin", "Super Admin"] },
      },
      select: {
        id: true,
        email: true,
        role: true,
        isActive: true,
        createdAt: true,
      },
      orderBy: { createdAt: "asc" },
    });

    if (admins.length === 0) {
      console.log("No users with role Admin or Super Admin found.");
      return;
    }

    const rows = admins.map((admin) => ({
      id: admin.id,
      email: maskEmail(admin.email),
      role: admin.role,
      isActive: admin.isActive,
      createdAt: admin.createdAt.toISOString(),
    }));

    console.table(rows);
    console.log(`Total privileged accounts: ${rows.length}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("Failed to list admin accounts:", err?.message || err);
  process.exit(1);
});
