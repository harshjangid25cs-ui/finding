import dotenv from "dotenv";

// Load .env before any module reads process.env
dotenv.config();

interface EnvConfig {
  DATABASE_URL: string;
  DIRECT_URL?: string;
  JWT_SECRET: string;
  ADMIN_SEED_EMAIL: string;
  ADMIN_SEED_PASSWORD: string;
  PORT: number;
  NODE_ENV: string;
}

const MIN_JWT_SECRET_LENGTH = 32;
const MIN_ADMIN_PASSWORD_LENGTH = 12;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const POSTGRES_URL_REGEX = /^postgres(?:ql)?:\/\//i;

function validateEnv(): EnvConfig {
  const errors: string[] = [];

  const databaseUrl = (process.env.DATABASE_URL || "").trim();
  if (!databaseUrl) {
    errors.push("DATABASE_URL is required");
  } else if (!POSTGRES_URL_REGEX.test(databaseUrl)) {
    errors.push("DATABASE_URL must start with postgres:// or postgresql://");
  }

  const directUrl = (process.env.DIRECT_URL || "").trim() || undefined;

  const jwtSecret = process.env.JWT_SECRET || "";
  if (!jwtSecret.trim()) {
    errors.push("JWT_SECRET is required");
  } else if (jwtSecret.length < MIN_JWT_SECRET_LENGTH) {
    errors.push(`JWT_SECRET must be at least ${MIN_JWT_SECRET_LENGTH} characters long`);
  }

  const adminSeedEmail = (process.env.ADMIN_SEED_EMAIL || "").trim().toLowerCase();
  if (!adminSeedEmail) {
    errors.push("ADMIN_SEED_EMAIL is required");
  } else if (!EMAIL_REGEX.test(adminSeedEmail)) {
    errors.push("ADMIN_SEED_EMAIL must be a valid email address");
  }

  const adminSeedPassword = process.env.ADMIN_SEED_PASSWORD || "";
  if (!adminSeedPassword) {
    errors.push("ADMIN_SEED_PASSWORD is required");
  } else if (adminSeedPassword.length < MIN_ADMIN_PASSWORD_LENGTH) {
    errors.push(`ADMIN_SEED_PASSWORD must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters long`);
  }

  const rawPort = (process.env.PORT || "5000").trim();
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    errors.push("PORT must be an integer between 1 and 65535");
  }

  const nodeEnv = (process.env.NODE_ENV || "development").trim() || "development";

  if (errors.length > 0) {
    throw new Error(
      `Invalid or missing environment configuration:\n  - ${errors.join("\n  - ")}`
    );
  }

  return {
    DATABASE_URL: databaseUrl,
    DIRECT_URL: directUrl,
    JWT_SECRET: jwtSecret,
    ADMIN_SEED_EMAIL: adminSeedEmail,
    ADMIN_SEED_PASSWORD: adminSeedPassword,
    PORT: port,
    NODE_ENV: nodeEnv,
  };
}

export const env: EnvConfig = validateEnv();
