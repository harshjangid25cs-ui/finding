/**
 * Returns the URL string only if it parses cleanly as an `https:` URL.
 * Rejects `javascript:`, `data:`, `http:`, and malformed values.
 */
export function toSafeHttpsUrl(raw?: string | null, fallback = ""): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" ? parsed.toString() : fallback;
  } catch {
    return fallback;
  }
}
