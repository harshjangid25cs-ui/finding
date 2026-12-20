/**
 * Shared IST (Asia/Kolkata, UTC+5:30) timestamp formatter.
 *
 * All API timestamps are UTC ISO-8601 strings ending in "Z".
 * Every display string renders in `Asia/Kolkata` via `Intl.DateTimeFormat("en-IN")`,
 * independent of the user's device time zone.
 */
import { useState, useEffect } from "react";

export const IST_TIME_ZONE = "Asia/Kolkata";
export const IST_LOCALE = "en-IN";

const DAY_KEY_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: IST_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const DATE_PART_FMT = new Intl.DateTimeFormat(IST_LOCALE, {
  timeZone: IST_TIME_ZONE,
  day: "numeric",
  month: "short",
  year: "numeric",
});

const TIME_PART_FMT = new Intl.DateTimeFormat(IST_LOCALE, {
  timeZone: IST_TIME_ZONE,
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

const FULL_TIME_PART_FMT = new Intl.DateTimeFormat(IST_LOCALE, {
  timeZone: IST_TIME_ZONE,
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  hour12: true,
});

function normalizeAmPm(raw: string): string {
  return raw
    .replace(/\bAM\b/g, "am")
    .replace(/\bPM\b/g, "pm")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Safely parses Date, epoch ms, ISO-8601 with Z/offset, or timezone-less ISO strings.
 * Timezone-less strings (e.g. "2026-12-20T10:15:00") are explicitly treated as UTC.
 */
export function parseUtcTimestamp(input: Date | number | string | null | undefined): Date | null {
  if (input === null || input === undefined || input === "") return null;
  if (input instanceof Date) {
    return Number.isNaN(input.getTime()) ? null : input;
  }
  if (typeof input === "number") {
    const d = new Date(input);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  let raw = input.trim();
  if (!raw) return null;

  // Replace SQL-style space separator with "T"
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(raw)) {
    raw = raw.replace(" ", "T");
  }

  // If ISO date-time lacks a timezone designator (Z or ±HH:MM / ±HHMM), assume UTC ("Z")
  if (
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(raw)
  ) {
    raw = `${raw}Z`;
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    raw = `${raw}T00:00:00Z`;
  }

  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

function getIstDayKey(date: Date): string {
  return DAY_KEY_FMT.format(date);
}

/**
 * Returns a 12-hour IST time string, e.g. "3:45 pm IST".
 */
export function formatTimeIst(input: Date | number | string | null | undefined): string {
  const d = parseUtcTimestamp(input);
  if (!d) return "";
  return `${normalizeAmPm(TIME_PART_FMT.format(d))} IST`;
}

/**
 * Returns a 12-hour IST clock with seconds, e.g. "3:45:12 pm IST".
 */
export function formatClockIst(input: Date | number | string | null | undefined = Date.now()): string {
  const d = parseUtcTimestamp(input);
  if (!d) return "";
  return `${normalizeAmPm(FULL_TIME_PART_FMT.format(d))} IST`;
}

/**
 * Returns an absolute IST date + 12-hour time string, e.g. "20 Dec 2026, 3:45 pm IST".
 */
export function formatDateTimeIst(input: Date | number | string | null | undefined): string {
  const d = parseUtcTimestamp(input);
  if (!d) return "";
  const datePart = DATE_PART_FMT.format(d);
  const timePart = normalizeAmPm(TIME_PART_FMT.format(d));
  return `${datePart}, ${timePart} IST`;
}

/**
 * Returns a full IST timestamp with seconds for tooltips and detail views,
 * e.g. "20 Dec 2026, 3:45:12 pm IST".
 */
export function formatFullIst(input: Date | number | string | null | undefined): string {
  const d = parseUtcTimestamp(input);
  if (!d) return "";
  const datePart = DATE_PART_FMT.format(d);
  const timePart = normalizeAmPm(FULL_TIME_PART_FMT.format(d));
  return `${datePart}, ${timePart} IST`;
}

/**
 * Returns a relative timestamp for recent events ("just now", "5 min ago",
 * "2 hours ago", "yesterday") and an absolute IST date+time for older items.
 * Negative/future differences from small clock skew are clamped to "just now".
 */
export function formatRelativeIst(
  input: Date | number | string | null | undefined,
  nowMs: number = Date.now()
): string {
  const d = parseUtcTimestamp(input);
  if (!d) return "";

  const diffMs = Math.max(0, nowMs - d.getTime());
  const diffMinutes = Math.floor(diffMs / 60_000);
  if (diffMinutes < 1) return "just now";
  if (diffMinutes < 60) return `${diffMinutes} min ago`;

  const nowDate = new Date(nowMs);
  const todayIst = getIstDayKey(nowDate);
  const yesterdayIst = getIstDayKey(new Date(nowMs - 24 * 60 * 60_000));
  const targetIst = getIstDayKey(d);

  if (targetIst === todayIst) {
    const hours = Math.floor(diffMinutes / 60);
    return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  }

  if (targetIst === yesterdayIst) {
    return "yesterday";
  }

  return formatDateTimeIst(d);
}

/**
 * React hook that triggers a re-render every `intervalMs` (default 60s)
 * so relative timestamps stay fresh without reloading the page.
 */
export function useNowTick(intervalMs = 60_000): number {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return nowMs;
}
