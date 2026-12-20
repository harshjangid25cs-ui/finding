import { useEffect, useRef } from "react";

export const SMART_POLL_MAX_BACKOFF_MS = 5 * 60 * 1000;
export const SMART_POLL_JITTER_RATIO = 0.2;

/** Returns baseDelayMs +/- 20% random jitter (deterministic when randomFn is injected). */
export function computeJitteredDelayMs(
  baseDelayMs: number,
  randomFn: () => number = Math.random
): number {
  const safeBase = Math.max(1000, baseDelayMs);
  const factor = 1 - SMART_POLL_JITTER_RATIO + randomFn() * (SMART_POLL_JITTER_RATIO * 2);
  return Math.round(safeBase * factor);
}

/** Exponential backoff: base -> 2x -> 4x ..., capped at 5 minutes. */
export function computeBackoffDelayMs(
  baseDelayMs: number,
  consecutiveErrors: number,
  maxDelayMs = SMART_POLL_MAX_BACKOFF_MS
): number {
  const safeBase = Math.max(1000, baseDelayMs);
  if (consecutiveErrors <= 0) return Math.min(safeBase, maxDelayMs);
  const exp = Math.min(consecutiveErrors, 10);
  return Math.min(safeBase * Math.pow(2, exp), maxDelayMs);
}

export function isStopPollingError(err: any): boolean {
  const status = err?.status;
  if (status === 401 || status === 403) return true;
  const msg = String(err?.message || "");
  return /\b(401|403)\b/.test(msg);
}

export function isBackoffError(err: any): boolean {
  if (!err || err.name === "AbortError") return false;
  const status = err?.status;
  if (status === 429 || (typeof status === "number" && status >= 500)) return true;
  // Network/fetch failures typically have no HTTP status
  return status === undefined || status === 0;
}

/**
 * SignalR reconnect delay with random jitter (+/- 25%) and hard 30s cap so
 * clients do not stampede the backend simultaneously after a restart.
 */
const RECONNECT_BASE_MS = [1000, 2000, 5000, 10_000, 20_000, 30_000];
export const RECONNECT_MAX_DELAY_MS = 30_000;

export function computeReconnectDelayMs(
  previousRetryCount: number,
  randomFn: () => number = Math.random
): number {
  const idx = Math.min(Math.max(0, previousRetryCount), RECONNECT_BASE_MS.length - 1);
  const base = RECONNECT_BASE_MS[idx];
  const jittered = Math.round(base * (0.75 + randomFn() * 0.5));
  return Math.min(jittered, RECONNECT_MAX_DELAY_MS);
}

export interface UseSmartPollOptions {
  enabled?: boolean;
  runImmediately?: boolean;
  pauseWhenHidden?: boolean;
}

/**
 * Smart polling hook:
 * - Never overlaps in-flight requests.
 * - Aborts in-flight requests via AbortController on unmount or when disabled.
 * - Pauses when document.visibilityState === "hidden" and refreshes once when visible.
 * - Applies +/- 20% random jitter to every scheduled interval.
 * - Applies exponential backoff on 429 / 5xx / network errors (resets on success).
 * - Stops polling completely on 401 / 403.
 */
export function useSmartPoll(
  fn: (signal: AbortSignal) => Promise<any> | void,
  baseIntervalMs: number,
  options: UseSmartPollOptions = {}
) {
  const { enabled = true, runImmediately = true, pauseWhenHidden = true } = options;
  const fnRef = useRef(fn);
  fnRef.current = fn;

  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    let stopped = false;
    let inFlight = false;
    let consecutiveErrors = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let activeController: AbortController | null = null;

    const clearScheduled = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const isHidden = () =>
      pauseWhenHidden &&
      typeof document !== "undefined" &&
      document.visibilityState === "hidden";

    const scheduleNext = () => {
      clearScheduled();
      if (cancelled || stopped || isHidden()) return;
      const baseWithBackoff = computeBackoffDelayMs(baseIntervalMs, consecutiveErrors);
      const delay = computeJitteredDelayMs(baseWithBackoff);
      timer = setTimeout(() => {
        void runOnce();
      }, delay);
    };

    const runOnce = async () => {
      if (cancelled || stopped || inFlight || isHidden()) return;
      clearScheduled();
      inFlight = true;
      const controller = new AbortController();
      activeController = controller;
      try {
        await fnRef.current(controller.signal);
        if (!cancelled && !controller.signal.aborted) {
          consecutiveErrors = 0;
        }
      } catch (err: any) {
        if (cancelled || controller.signal.aborted || err?.name === "AbortError") {
          return;
        }
        if (isStopPollingError(err)) {
          stopped = true;
          clearScheduled();
          return;
        }
        if (isBackoffError(err)) {
          consecutiveErrors += 1;
        }
      } finally {
        if (activeController === controller) {
          activeController = null;
        }
        inFlight = false;
        if (!cancelled && !stopped) {
          scheduleNext();
        }
      }
    };

    const onVisibilityChange = () => {
      if (cancelled || stopped) return;
      if (isHidden()) {
        clearScheduled();
      } else {
        void runOnce();
      }
    };

    const onFocus = () => {
      if (cancelled || stopped || isHidden()) return;
      void runOnce();
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("focus", onFocus);
    }

    if (runImmediately && !isHidden()) {
      void runOnce();
    } else if (!isHidden()) {
      scheduleNext();
    }

    return () => {
      cancelled = true;
      clearScheduled();
      if (activeController) {
        try {
          activeController.abort();
        } catch {}
        activeController = null;
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", onFocus);
      }
    };
  }, [enabled, baseIntervalMs, runImmediately, pauseWhenHidden]);
}
