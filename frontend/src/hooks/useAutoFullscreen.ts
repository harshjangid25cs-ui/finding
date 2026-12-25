import { useEffect } from "react";

const FULLSCREEN_ATTEMPTED_KEY = "finding_fullscreen_attempted";

type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
};

type FullscreenElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

type StandaloneNavigator = Navigator & {
  standalone?: boolean;
};

function hasAttemptedFullscreen(): boolean {
  try {
    return window.sessionStorage.getItem(FULLSCREEN_ATTEMPTED_KEY) === "1";
  } catch {
    return false;
  }
}

function markAttemptedFullscreen(): void {
  try {
    window.sessionStorage.setItem(FULLSCREEN_ATTEMPTED_KEY, "1");
  } catch {
    // Ignore storage errors (e.g. restricted browsing modes)
  }
}

function isAlreadyFullscreen(): boolean {
  const doc = document as FullscreenDocument;
  return Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
}

function isStandaloneMode(): boolean {
  try {
    if (window.matchMedia?.("(display-mode: standalone)").matches) {
      return true;
    }
  } catch {
    // Ignore matchMedia errors
  }
  return Boolean((window.navigator as StandaloneNavigator).standalone);
}

/**
 * Requests browser fullscreen once per session on the first non-blocking
 * user click/tap. Silently no-ops on unsupported browsers (such as iOS Safari),
 * when already fullscreen, or when launched as a standalone PWA.
 */
export function useAutoFullscreen(enabled = true): void {
  useEffect(() => {
    if (!enabled || typeof window === "undefined" || typeof document === "undefined") {
      return;
    }
    if (hasAttemptedFullscreen() || isAlreadyFullscreen() || isStandaloneMode()) {
      return;
    }

    const handleFirstInteraction = () => {
      window.removeEventListener("click", handleFirstInteraction);

      if (hasAttemptedFullscreen() || isAlreadyFullscreen() || isStandaloneMode()) {
        return;
      }

      markAttemptedFullscreen();

      const el = document.documentElement as FullscreenElement | null;
      if (!el) return;

      try {
        const result =
          typeof el.requestFullscreen === "function"
            ? el.requestFullscreen()
            : typeof el.webkitRequestFullscreen === "function"
              ? el.webkitRequestFullscreen()
              : undefined;

        if (result && typeof (result as Promise<void>).catch === "function") {
          (result as Promise<void>).catch(() => {});
        }
      } catch {
        // Silently ignore unsupported or blocked fullscreen requests
      }
    };

    window.addEventListener("click", handleFirstInteraction, { passive: true });

    return () => {
      window.removeEventListener("click", handleFirstInteraction);
    };
  }, [enabled]);
}
