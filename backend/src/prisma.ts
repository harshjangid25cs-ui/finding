import { PrismaClient } from "@prisma/client";
import { env } from "./config/env";

export const prisma = new PrismaClient({
  datasources: {
    db: {
      url: env.DATABASE_URL,
    },
  },
  log: env.NODE_ENV === "development" ? ["query", "error", "warn"] : ["error"],
});

prisma.$connect()
  .then(() => {
    console.log("Connected to PostgreSQL / Supabase successfully via Prisma");
  })
  .catch((err) => {
    console.error("Prisma Database Connection Error:", err.message);
  });

