import React, { useRef, useState } from "react";
import { Coffee, ChevronsRight, Check } from "lucide-react";

export interface GenderChatTheme {
  label: string;
  primary: string;
  mid: string;
  end: string;
  gradient: string;
}

/**
 * Option 07 (Midnight Indigo & Cyber Blue) for Male,
 * Option 09 (Crimson Berry & Rose Gold) for Female.
 */
export function getGenderChatTheme(gender?: string | null): GenderChatTheme {
  if ((gender || "").toLowerCase().trim() === "female") {
    return {
      label: "Crimson Berry & Rose Gold",
      primary: "#6B0F1A",
      mid: "#9E0031",
      end: "#FFD3E8",
      gradient: "linear-gradient(90deg, #6B0F1A 0%, #9E0031 58%, #FFD3E8 100%)",
    };
  }
  return {
    label: "Midnight Indigo & Cyber Blue",
    primary: "#14213D",
    mid: "#0077B6",
    end: "#48CAE4",
    gradient: "linear-gradient(90deg, #14213D 0%, #0077B6 55%, #48CAE4 100%)",
  };
}

interface ReadyToMeetSliderProps {
  theme: GenderChatTheme;
  myReadyToMeet: boolean;
  isMutualReady: boolean;
  disabled?: boolean;
  onToggle: (nextReady: boolean) => void;
  onOpenPerk?: () => void;
}

export function ReadyToMeetSlider({
  theme,
  myReadyToMeet,
  isMutualReady,
  disabled = false,
  onToggle,
  onOpenPerk,
}: ReadyToMeetSliderProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const startXRef = useRef<number | null>(null);
  const movedRef = useRef<boolean>(false);
  const [dragRatio, setDragRatio] = useState<number | null>(null);

  const activeRatio = dragRatio !== null ? dragRatio : myReadyToMeet ? 1 : 0;

  const computeRatioFromClientX = (clientX: number): number => {
    const el = trackRef.current;
    if (!el) return myReadyToMeet ? 1 : 0;
    const rect = el.getBoundingClientRect();
    const usableWidth = Math.max(1, rect.width - 44); // track width minus thumb & padding
    const rel = (clientX - rect.left - 22) / usableWidth;
    return Math.min(1, Math.max(0, rel));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    startXRef.current = e.clientX;
    movedRef.current = false;
    setDragRatio(myReadyToMeet ? 1 : 0);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRatio === null || disabled) return;
    if (startXRef.current !== null && Math.abs(e.clientX - startXRef.current) > 6) {
      movedRef.current = true;
    }
    setDragRatio(computeRatioFromClientX(e.clientX));
  };

  const handlePointerUp = () => {
    if (dragRatio === null) return;
    const finalRatio = dragRatio;
    const wasMoved = movedRef.current;
    setDragRatio(null);
    startXRef.current = null;
    movedRef.current = false;
    if (disabled) return;

    if (!wasMoved) {
      // Tap/click fallback toggles cleanly
      onToggle(!myReadyToMeet);
      return;
    }

    if (!myReadyToMeet && finalRatio >= 0.55) {
      onToggle(true);
    } else if (myReadyToMeet && finalRatio <= 0.45) {
      onToggle(false);
    }
  };

  const labelText = isMutualReady
    ? "Both Ready to Meet"
    : myReadyToMeet
    ? "Waiting for them"
    : "Slide to meet";

  return (
    <div className="w-full px-4 pt-2.5 pb-1.5 bg-surface/95 border-b border-outline-variant/30 shrink-0">
      <div className="max-w-md mx-auto flex items-center gap-2">
        <div
          ref={trackRef}
          role="switch"
          aria-checked={myReadyToMeet}
          aria-label={labelText}
          tabIndex={0}
          onKeyDown={(e) => {
            if ((e.key === "Enter" || e.key === " ") && !disabled) {
              e.preventDefault();
              onToggle(!myReadyToMeet);
            }
          }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className={`relative flex-1 h-11 rounded-full p-1 shadow-md select-none touch-none overflow-hidden flex items-center transition-opacity ${
            disabled ? "opacity-60 cursor-not-allowed" : "cursor-pointer"
          }`}
          style={{ background: theme.gradient }}
        >
          {/* Thumb */}
          <div
            className="w-9 h-9 rounded-full bg-white shadow-md flex items-center justify-center shrink-0 z-10 transition-transform duration-200 ease-out"
            style={{
              transform:
                trackRef.current && activeRatio > 0
                  ? `translateX(${Math.round(activeRatio * Math.max(0, trackRef.current.clientWidth - 44))}px)`
                  : activeRatio === 1
                  ? "translateX(calc(100% + 160px))"
                  : "translateX(0px)",
            }}
          >
            {isMutualReady ? (
              <Check className="w-4 h-4" style={{ color: theme.primary }} />
            ) : (
              <Coffee className="w-4 h-4" style={{ color: theme.primary }} />
            )}
          </div>

          {/* Chevrons & Label */}
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none px-12">
            {!myReadyToMeet && (
              <ChevronsRight className="w-4 h-4 text-white/80 mr-1.5 animate-pulse shrink-0" />
            )}
            <span className="text-xs sm:text-sm font-bold text-white tracking-wide drop-shadow-xs truncate">
              {labelText}
            </span>
          </div>
        </div>

        {isMutualReady && onOpenPerk && (
          <button
            type="button"
            onClick={onOpenPerk}
            className="h-11 px-3.5 rounded-full text-xs font-bold text-white shadow-md shrink-0 cursor-pointer active:scale-95 transition-transform"
            style={{ backgroundColor: theme.primary }}
          >
            View Perk
          </button>
        )}
      </div>
    </div>
  );
}
