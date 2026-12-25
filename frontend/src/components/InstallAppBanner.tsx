import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { Download, X } from "lucide-react";

const DISMISSED_AT_KEY = "finding_pwa_dismissed_at";
const DISMISS_DURATION_MS = 7 * 24 * 60 * 60 * 1000;

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

type StandaloneNavigator = Navigator & {
  standalone?: boolean;
};

function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (window.matchMedia?.("(display-mode: standalone)").matches) {
      return true;
    }
  } catch {
    // Ignore matchMedia errors
  }
  return Boolean((window.navigator as StandaloneNavigator).standalone);
}

function isDismissedRecently(): boolean {
  try {
    const raw = window.localStorage.getItem(DISMISSED_AT_KEY);
    if (!raw) return false;
    const timestamp = Number(raw);
    if (!Number.isFinite(timestamp)) return false;
    return Date.now() - timestamp < DISMISS_DURATION_MS;
  } catch {
    return false;
  }
}

function markDismissed(): void {
  try {
    window.localStorage.setItem(DISMISSED_AT_KEY, String(Date.now()));
  } catch {
    // Ignore storage errors
  }
}

function detectIosSafari(): boolean {
  if (typeof window === "undefined" || typeof window.navigator === "undefined") return false;
  const ua = window.navigator.userAgent || "";
  const isIosDevice =
    /iPad|iPhone|iPod/.test(ua) ||
    (window.navigator.platform === "MacIntel" && window.navigator.maxTouchPoints > 1);
  if (!isIosDevice) return false;
  // Exclude third-party iOS browsers that do not show Safari's Add to Home Screen share option
  const isOtherIosBrowser = /CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo/.test(ua);
  const isSafari = /Safari/.test(ua);
  return isSafari && !isOtherIosBrowser;
}

export function InstallAppBanner() {
  const location = useLocation();
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [showIosTip, setShowIosTip] = useState(false);

  useEffect(() => {
    if (isStandalone() || isDismissedRecently()) {
      return;
    }

    if (detectIosSafari()) {
      setShowIosTip(true);
      return;
    }

    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      if (isStandalone() || isDismissedRecently()) return;
      setDeferredPrompt(event as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setDeferredPrompt(null);
      setShowIosTip(false);
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.addEventListener("appinstalled", handleAppInstalled);

    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
      window.removeEventListener("appinstalled", handleAppInstalled);
    };
  }, []);

  if (location.pathname.startsWith("/admin") || (!deferredPrompt && !showIosTip)) {
    return null;
  }

  const hasBottomNav =
    !["/", "/login", "/setup/1", "/setup/2", "/setup/3"].includes(location.pathname) &&
    !location.pathname.startsWith("/chat/");

  const handleDismiss = () => {
    markDismissed();
    setDeferredPrompt(null);
    setShowIosTip(false);
  };

  const handleInstall = async () => {
    if (!deferredPrompt) return;
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === "dismissed") {
        markDismissed();
      }
    } catch {
      // Ignore canceled or failed prompt calls
    } finally {
      setDeferredPrompt(null);
    }
  };

  return (
    <div
      className={`fixed left-1/2 -translate-x-1/2 z-[60] w-[calc(100%-24px)] max-w-[380px] ${
        hasBottomNav ? "bottom-24 md:bottom-5" : "bottom-5"
      }`}
      style={{ marginBottom: "env(safe-area-inset-bottom)" }}
      role="status"
      aria-live="polite"
    >
      <div className="bg-white/95 backdrop-blur-md border border-[#E5DDD2] shadow-[0_12px_30px_-12px_rgba(61,53,41,0.28)] rounded-full pl-4 pr-2 py-2 flex items-center justify-between gap-2">
        {deferredPrompt ? (
          <>
            <p className="text-[12px] font-medium text-[#3D3529] leading-tight truncate">
              Install Finding for full-screen app experience
            </p>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => void handleInstall()}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#635744] hover:bg-[#524634] text-white text-[11.5px] font-semibold active:scale-95 transition-all cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Install</span>
              </button>
              <button
                type="button"
                onClick={handleDismiss}
                aria-label="Dismiss install banner"
                className="w-7 h-7 rounded-full flex items-center justify-center text-[#7D766C] hover:text-[#3D3529] hover:bg-[#F3EDE4] transition-colors cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="text-[12px] font-medium text-[#3D3529] leading-tight truncate">
              Install Finding: tap Share ↑ then &apos;Add to Home Screen&apos;
            </p>
            <button
              type="button"
              onClick={handleDismiss}
              aria-label="Dismiss install tip"
              className="w-7 h-7 rounded-full flex items-center justify-center text-[#7D766C] hover:text-[#3D3529] hover:bg-[#F3EDE4] transition-colors cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
