/**
 * Pure session & route-guard helpers shared by apiClient, AppContext, App, and tests.
 */

const PUBLIC_AUTH_ENDPOINTS = [
  "/auth/login",
  "/auth/google",
  "/auth/register",
  "/auth/send-email-verification",
  "/auth/send-otp",
  "/auth/verify-email-otp",
  "/auth/verify-otp",
  "/auth/forgot-password",
  "/auth/verify-reset-otp",
  "/auth/reset-password",
];

export const STATE_KEY_PREFIX = "finding_app_state";
export const AUTH_STORAGE_KEYS = ["accessToken", "token", "user"] as const;

export function isPublicAuthEndpoint(endpoint: string): boolean {
  const cleanPath = endpoint.split("?")[0].replace(/\/+$/, "").toLowerCase();
  return PUBLIC_AUTH_ENDPOINTS.some((p) => cleanPath === p || cleanPath.endsWith(p));
}

/**
 * Client-side token structural & `exp` hint ONLY — the server remains authoritative.
 */
export function isTokenUsableHint(token: string | null | undefined, nowMs = Date.now()): boolean {
  if (!token || typeof token !== "string") return false;
  if (token.includes("dummy_token")) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const json =
      typeof atob === "function"
        ? atob(padded)
        : Buffer.from(padded, "base64").toString("utf8");
    const payload = JSON.parse(json);
    if (typeof payload?.exp === "number" && payload.exp * 1000 <= nowMs) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function clearSessionKeys(storage: {
  removeItem: (key: string) => void;
  length: number;
  key: (index: number) => string | null;
}) {
  for (const key of AUTH_STORAGE_KEYS) {
    storage.removeItem(key);
  }
  const toRemove: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (k && k.startsWith(STATE_KEY_PREFIX)) {
      toRemove.push(k);
    }
  }
  for (const k of toRemove) {
    storage.removeItem(k);
  }
}

export type SessionClearReason = "expired" | "deactivated" | "logout" | null;

export function shouldClearSessionOnResponse(
  status: number,
  errorCode: string | undefined,
  errorMessage: string | undefined,
  endpoint: string
): SessionClearReason {
  // Never clear or reload on public auth endpoints (wrong password, OTP failure, etc.)
  if (isPublicAuthEndpoint(endpoint)) {
    return null;
  }
  // 403 VERIFICATION_REQUIRED must keep the session intact.
  if (status === 403 && errorCode === "VERIFICATION_REQUIRED") {
    return null;
  }
  // 403 deactivated account must clear session and inform user on login page.
  if (
    status === 403 &&
    typeof errorMessage === "string" &&
    /account is deactivated/i.test(errorMessage)
  ) {
    return "deactivated";
  }
  if (status === 401) {
    return "expired";
  }
  return null;
}

export function isAuthFailureError(err: unknown): boolean {
  const anyErr = err as any;
  const status = anyErr?.statusCode ?? anyErr?.status;
  if (status === 401 || status === 403) return true;
  const msg = String(anyErr?.message || err || "");
  return /\b(401|403)\b|unauthorized|forbidden/i.test(msg);
}

export function shouldReconnectRealtime(hasValidToken: boolean, err?: unknown): boolean {
  if (!hasValidToken) return false;
  if (err && isAuthFailureError(err)) return false;
  return true;
}

export function computeRouteRedirect(
  pathname: string,
  hasValidToken: boolean,
  isSetupComplete: boolean
): string | null {
  if (pathname.startsWith("/admin")) {
    return null;
  }

  const isPublicEntry =
    pathname === "/" || pathname === "/login" || pathname.startsWith("/setup");

  if (!hasValidToken) {
    if (isPublicEntry) return null;
    return "/login";
  }

  // Only redirect authenticated entry routes to /feed when BOTH token hint and setup are complete
  if (isSetupComplete && (pathname === "/" || pathname === "/login" || pathname.startsWith("/setup"))) {
    return "/feed";
  }

  return null;
}

/**
 * Removes secrets and large ephemeral binary strings from persisted AppState.
 * Never allows `user.password` or raw `user.capturedIdImage` into localStorage.
 */
export function sanitizeAppStateForStorage<T extends { user?: Record<string, any> | null }>(
  state: T
): { sanitized: T; strippedSensitiveField: boolean } {
  if (!state || !state.user || typeof state.user !== "object") {
    return { sanitized: state, strippedSensitiveField: false };
  }
  const hasPassword = "password" in state.user && state.user.password !== undefined;
  const hasImage = Boolean(state.user.capturedIdImage);
  if (!hasPassword && !hasImage) {
    return { sanitized: state, strippedSensitiveField: false };
  }
  const cleanUser: Record<string, any> = { ...state.user };
  delete cleanUser.password;
  if (hasImage) {
    cleanUser.capturedIdImage = null;
  }
  return {
    sanitized: { ...state, user: cleanUser },
    strippedSensitiveField: true,
  };
}

/**
 * Hydrates persisted AppState JSON and strips any legacy password / ID photo fields.
 * Returns `needsRewrite: true` when legacy sensitive fields were found so the caller
 * immediately overwrites localStorage with the sanitized copy.
 */
export function hydrateAndSanitizeAppState<T extends { user?: Record<string, any> | null }>(
  raw: string | null
): { state: T | null; needsRewrite: boolean } {
  if (!raw) return { state: null, needsRewrite: false };
  try {
    const parsed = JSON.parse(raw) as T;
    const { sanitized, strippedSensitiveField } = sanitizeAppStateForStorage(parsed);
    return { state: sanitized, needsRewrite: strippedSensitiveField };
  } catch {
    return { state: null, needsRewrite: false };
  }
}
