import { URL } from "node:url";

export const LOADTEST_EMAIL_DOMAIN = "@loadtest.invalid";
export const REQUIRED_CONFIRM_VALUE = "YES_STAGING_ONLY";

export interface GuardEnvInput {
  loadtestConfirm?: string;
  nodeEnv?: string;
  allowStagingProdEnv?: string;
  allowedDbHosts?: string;
  databaseUrl?: string;
  allowRealUsers?: string;
}

export function extractDbHostname(databaseUrl: string): string {
  const parsed = new URL(databaseUrl);
  return parsed.hostname.toLowerCase();
}

export function parseAllowedHosts(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Pure static environment guard. Throws a safe error message (never printing
 * DATABASE_URL, credentials, or secrets) if any safety condition is missing.
 */
export function assertLoadTestEnv(input: GuardEnvInput): { dbHost: string } {
  if (input.loadtestConfirm !== REQUIRED_CONFIRM_VALUE) {
    throw new Error(
      `Refusing to run: set LOADTEST_CONFIRM=${REQUIRED_CONFIRM_VALUE} to confirm this is a staging/local environment.`
    );
  }

  const nodeEnv = (input.nodeEnv || "development").trim().toLowerCase();
  if (nodeEnv === "production" && input.allowStagingProdEnv !== "true") {
    throw new Error(
      "Refusing to run when NODE_ENV=production unless LOADTEST_ALLOW_STAGING_PROD_ENV=true is explicitly set."
    );
  }

  const allowedHosts = parseAllowedHosts(input.allowedDbHosts);
  if (allowedHosts.length === 0) {
    throw new Error(
      "Refusing to run: LOADTEST_ALLOWED_DB_HOSTS must list one or more exact database hostnames."
    );
  }

  if (!input.databaseUrl || !input.databaseUrl.trim()) {
    throw new Error("Refusing to run: DATABASE_URL is missing.");
  }

  let dbHost: string;
  try {
    dbHost = extractDbHostname(input.databaseUrl.trim());
  } catch {
    throw new Error("Refusing to run: DATABASE_URL could not be parsed.");
  }

  if (!allowedHosts.includes(dbHost)) {
    throw new Error(
      `Refusing to run: database host "${dbHost}" is not in LOADTEST_ALLOWED_DB_HOSTS.`
    );
  }

  return { dbHost };
}

/**
 * Target-URL guard for HTTP/WS load runners. Never runs against a host not on
 * LOADTEST_ALLOWED_TARGET_HOSTS (defaults to localhost/127.0.0.1 only).
 */
export function assertLoadTargetAllowed(
  targetUrl: string,
  loadtestConfirm?: string,
  allowedTargetHostsRaw?: string
): { targetHost: string } {
  if (loadtestConfirm !== REQUIRED_CONFIRM_VALUE) {
    throw new Error(
      `Refusing to run: set LOADTEST_CONFIRM=${REQUIRED_CONFIRM_VALUE} to confirm this is a staging/local environment.`
    );
  }
  const allowedHosts = parseAllowedHosts(
    allowedTargetHostsRaw || "localhost,127.0.0.1"
  );
  let targetHost: string;
  try {
    targetHost = new URL(targetUrl).hostname.toLowerCase();
  } catch {
    throw new Error("Refusing to run: target URL could not be parsed.");
  }
  if (!allowedHosts.includes(targetHost)) {
    throw new Error(
      `Refusing to run: target host "${targetHost}" is not in LOADTEST_ALLOWED_TARGET_HOSTS.`
    );
  }
  return { targetHost };
}

/**
 * Live-database guard: refuses to run if ANY user exists without the
 * `@loadtest.invalid` marker, unless LOADTEST_ALLOW_REAL_USERS=YES is set.
 */
export async function assertNoRealUsersPresent(
  countNonLoadtestUsers: () => Promise<number>,
  allowRealUsers?: string
): Promise<number> {
  const realUserCount = await countNonLoadtestUsers();
  if (realUserCount > 0 && allowRealUsers !== "YES") {
    throw new Error(
      `Refusing to run: database contains ${realUserCount} user(s) without the ${LOADTEST_EMAIL_DOMAIN} marker. ` +
        `Run load tests only before launch (empty DB) or set LOADTEST_ALLOW_REAL_USERS=YES on a non-production staging copy.`
    );
  }
  return realUserCount;
}

export function readGuardEnvFromProcess(): GuardEnvInput {
  return {
    loadtestConfirm: process.env.LOADTEST_CONFIRM,
    nodeEnv: process.env.NODE_ENV,
    allowStagingProdEnv: process.env.LOADTEST_ALLOW_STAGING_PROD_ENV,
    allowedDbHosts: process.env.LOADTEST_ALLOWED_DB_HOSTS,
    databaseUrl: process.env.DATABASE_URL,
    allowRealUsers: process.env.LOADTEST_ALLOW_REAL_USERS,
  };
}
