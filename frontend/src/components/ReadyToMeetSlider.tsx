import React, { useEffect, useRef, useState } from "react";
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

const THUMB_LOCK_THRESHOLD = 0.9;
const THUMB_AND_PADDING_PX = 44;

export function ReadyToMeetSlider({
  theme,
  myReadyToMeet,
  isMutualReady,
  disabled = false,
  onToggle,
  onOpenPerk,
}: ReadyToMeetSliderProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [trackWidth, setTrackWidth] = useState<number>(0);
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const isDragging = dragRatio !== null;

  // Measure actual track width via ResizeObserver for exact 1:1 thumb travel
  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const updateWidth = () => setTrackWidth(el.clientWidth);
    updateWidth();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, [myReadyToMeet, isMutualReady]);

  const maxTravel = Math.max(0, trackWidth - THUMB_AND_PADDING_PX);
  const activeRatio = myReadyToMeet ? 1 : dragRatio !== null ? dragRatio : 0;
  const thumbX = Math.round(activeRatio * maxTravel);

  const computeRatioFromClientX = (clientX: number): number => {
    const el = trackRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const usable = Math.max(1, rect.width - THUMB_AND_PADDING_PX);
    const rel = (clientX - rect.left - 22) / usable;
    return Math.min(1, Math.max(0, rel));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // Once locked ON, stay permanently ON until user explicitly clicks Cancel
    if (disabled || myReadyToMeet) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragRatio(computeRatioFromClientX(e.clientX));
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRatio === null || disabled || myReadyToMeet) return;
    setDragRatio(computeRatioFromClientX(e.clientX));
  };

  const handlePointerUp = () => {
    if (dragRatio === null) return;
    const finalRatio = dragRatio;
    setDragRatio(null);
    if (disabled || myReadyToMeet) return;
    // Require full slide (>= 90%) to lock ON; otherwise spring back smoothly to 0
    if (finalRatio >= THUMB_LOCK_THRESHOLD) {
      onToggle(true);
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
            if ((e.key === "Enter" || e.key === " ") && !disabled && !myReadyToMeet) {
              e.preventDefault();
              onToggle(true);
            }
          }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className={`relative flex-1 h-11 rounded-full p-1 shadow-md select-none touch-none overflow-hidden flex items-center transition-opacity ${
            disabled
              ? "opacity-60 cursor-not-allowed"
              : myReadyToMeet
              ? "cursor-default"
              : "cursor-grab active:cursor-grabbing"
          }`}
          style={{ background: theme.gradient }}
        >
          {/* Progressive fill sheen as user slides toward the lock point */}
          <div
            className={`absolute inset-y-0 left-0 bg-white/15 pointer-events-none ${
              isDragging ? "transition-none" : "transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
            }`}
            style={{ width: `${Math.round(activeRatio * 100)}%` }}
          />

          {/* Thumb */}
          <div
            className={`w-9 h-9 rounded-full bg-white shadow-md flex items-center justify-center shrink-0 z-10 will-change-transform ${
              isDragging
                ? "transition-none"
                : "transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
            }`}
            style={{ transform: `translateX(${thumbX}px)` }}
          >
            {isMutualReady ? (
              <Check className="w-4 h-4" style={{ color: theme.primary }} />
            ) : (
              <Coffee className="w-4 h-4" style={{ color: theme.primary }} />
            )}
          </div>

          {/* Chevrons & Label */}
          <div
            className="absolute inset-0 flex items-center justify-center pointer-events-none px-12"
            style={{
              opacity: myReadyToMeet ? 1 : Math.max(0.35, 1 - activeRatio * 0.55),
            }}
          >
            {!myReadyToMeet && (
              <ChevronsRight className="w-4 h-4 text-white/80 mr-1.5 animate-pulse shrink-0" />
            )}
            <span className="text-xs sm:text-sm font-bold text-white tracking-wide drop-shadow-xs truncate">
              {labelText}
            </span>
          </div>
        </div>

        {myReadyToMeet && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onToggle(false)}
            className="h-11 px-3 rounded-full text-xs font-bold border border-outline-variant bg-surface-container-high text-on-surface-variant hover:text-on-surface shrink-0 cursor-pointer disabled:opacity-60 active:scale-95 transition-transform"
          >
            Cancel
          </button>
        )}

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
