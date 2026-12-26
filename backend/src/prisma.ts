import { PrismaClient } from "@prisma/client";
import { env } from "./config/env";
import { logSafeError } from "./utils/errorHandler";

// Gentle startup warning if production Neon URL looks unpooled (never logs the URL itself).
if (env.NODE_ENV === "production") {
  try {
    const parsedDb = new URL(env.DATABASE_URL);
    const isNeonHost = parsedDb.hostname.endsWith(".neon.tech");
    const isPooledHost = parsedDb.hostname.includes("-pooler");
    const hasPgBouncerFlag = parsedDb.searchParams.get("pgbouncer") === "true";
    if (isNeonHost && (!isPooledHost || !hasPgBouncerFlag)) {
      console.warn(
        "[DB] Warning: DATABASE_URL points to neon.tech without both '-pooler' host and 'pgbouncer=true'. Use Neon's pooled URL in production to avoid connection exhaustion."
      );
    }
  } catch {
    // Ignore malformed URL here; env validation handles startup requirements.
  }
}

const globalForPrisma = globalThis as unknown as {
  __findingPrismaClient?: PrismaClient;
};

export const prisma =
  globalForPrisma.__findingPrismaClient ??
  new PrismaClient({
    datasources: {
      db: {
        url: env.DATABASE_URL,
      },
    },
    log: env.NODE_ENV === "development" ? ["query", "error", "warn"] : ["error"],
  });

if (!globalForPrisma.__findingPrismaClient) {
  globalForPrisma.__findingPrismaClient = prisma;
  prisma.$connect()
    .then(() => {
      console.log("Connected to PostgreSQL successfully via Prisma");
    })
    .catch((err) => {
      logSafeError("prisma_connect", undefined, err);
    });
}

