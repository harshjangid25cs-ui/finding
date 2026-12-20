import { PrismaClient } from "@prisma/client";
import { env } from "./config/env";
import { logSafeError } from "./utils/errorHandler";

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
    console.log("Connected to PostgreSQL successfully via Prisma");
  })
  .catch((err) => {
    logSafeError("prisma_connect", undefined, err);
  });

