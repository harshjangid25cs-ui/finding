/**
 * Single source of truth for the backend API and WebSocket URLs.
 * Reads ONLY `import.meta.env.VITE_API_URL` (no fallbacks, no aliases).
 */

function resolveApiBaseUrl(rawValue: string | undefined): string {
  if (typeof rawValue !== "string" || rawValue.trim() === "") {
    throw new Error("VITE_API_URL is required and must be configured in your environment.");
  }

  const trimmed = rawValue.trim();
  if (trimmed !== rawValue) {
    console.warn("[API CONFIG] VITE_API_URL had leading/trailing whitespace and was trimmed.");
  }

  if (/\s/.test(trimmed)) {
    throw new Error("VITE_API_URL must not contain internal whitespace.");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("VITE_API_URL must be a valid absolute URL ending in /api.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("VITE_API_URL must use http:// or https://.");
  }

  if (parsed.search || parsed.hash) {
    throw new Error("VITE_API_URL must not include query parameters or hash fragments.");
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  if (!cleanPath.endsWith("/api")) {
    throw new Error("VITE_API_URL must end with /api.");
  }

  return `${parsed.origin}${cleanPath}`;
}

export function deriveAdminApiBaseUrl(apiBaseUrl: string): string {
  return `${apiBaseUrl.replace(/\/+$/, "")}/admin`;
}

export function deriveChatHubUrl(apiBaseUrl: string): string {
  const parsed = new URL(apiBaseUrl);
  const basePath = parsed.pathname.replace(/\/+$/, "").replace(/\/api$/, "");
  return `${parsed.origin}${basePath}/hubs/chat`;
}

const metaEnv = (import.meta as { env?: Record<string, string | undefined> }).env;
const rawViteApiUrl = metaEnv
  ? metaEnv.VITE_API_URL
  : (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.VITE_API_URL;

export const API_BASE_URL: string = resolveApiBaseUrl(rawViteApiUrl);
export const ADMIN_API_BASE_URL: string = deriveAdminApiBaseUrl(API_BASE_URL);
export const CHAT_HUB_URL: string = deriveChatHubUrl(API_BASE_URL);
