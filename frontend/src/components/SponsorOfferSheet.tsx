import React, { useEffect, useState } from "react";
import { MapPin, Globe, Ticket, Check, X, Sparkles } from "lucide-react";
import { sponsorService, type StudentSponsor } from "../services/apiClient";

interface SponsorOfferSheetProps {
  sponsor: StudentSponsor | null;
  chatRoomId?: string | null;
  onClose: () => void;
  onSponsorUpdated?: (updated: StudentSponsor) => void;
}

function isSafeHttpsUrl(raw: string | null | undefined): raw is string {
  if (!raw || typeof raw !== "string") return false;
  try {
    return new URL(raw).protocol === "https:";
  } catch {
    return false;
  }
}

export function SponsorOfferSheet({
  sponsor,
  chatRoomId,
  onClose,
  onSponsorUpdated,
}: SponsorOfferSheetProps) {
  const [localSponsor, setLocalSponsor] = useState<StudentSponsor | null>(sponsor);
  const [claiming, setClaiming] = useState(false);
  const [copiedJustNow, setCopiedJustNow] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);

  useEffect(() => {
    setLocalSponsor(sponsor);
    setClaimError(null);
    setCopiedJustNow(false);
  }, [sponsor]);

  if (!localSponsor) return null;

  const canShowDirections =
    localSponsor.showDirections && isSafeHttpsUrl(localSponsor.directionsUrl);
  const canShowWebsite =
    localSponsor.showWebsite && isSafeHttpsUrl(localSponsor.websiteUrl);
  const campaignHasCoupon =
    localSponsor.hasCoupon ?? Boolean(localSponsor.couponCode);
  const hasAvailableCoupon =
    campaignHasCoupon && !localSponsor.couponExhausted;
  const isRevealed = Boolean(localSponsor.claimedByMe && localSponsor.couponCode);

  const handleClaimAndCopy = async () => {
    if (claiming || !hasAvailableCoupon) return;
    setClaiming(true);
    setClaimError(null);
    try {
      const res = await sponsorService.claim(localSponsor.id, chatRoomId);
      if (res?.couponExhausted || !res?.claimed) {
        const updated: StudentSponsor = {
          ...localSponsor,
          couponCode: null,
          couponExhausted: true,
          claimedByMe: false,
          claimedCount:
            typeof res?.claimedCount === "number"
              ? res.claimedCount
              : localSponsor.claimedCount,
        };
        setLocalSponsor(updated);
        onSponsorUpdated?.(updated);
        return;
      }

      const codeToCopy = res.couponCode || localSponsor.couponCode;
      if (codeToCopy && typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(codeToCopy);
        } catch {}
      }

      const updated: StudentSponsor = {
        ...localSponsor,
        couponCode: codeToCopy,
        hasCoupon: true,
        couponExhausted: false,
        claimedByMe: true,
        claimedCount:
          typeof res?.claimedCount === "number"
            ? res.claimedCount
            : localSponsor.claimedCount,
      };
      setLocalSponsor(updated);
      setCopiedJustNow(true);
      onSponsorUpdated?.(updated);
    } catch (err: any) {
      if (err?.code === "VERIFICATION_REQUIRED" || err?.status === 403 && /verif/i.test(String(err?.message))) {
        setClaimError("Verify your Student ID to claim campus perks");
      } else {
        setClaimError(err?.message || "Could not claim coupon right now.");
      }
    } finally {
      setClaiming(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/45 backdrop-blur-xs p-0 sm:p-4 animate-in fade-in duration-200"
      role="dialog"
      aria-modal="true"
      aria-label={localSponsor.popupTitle}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md bg-surface rounded-t-3xl sm:rounded-3xl p-5 sm:p-6 shadow-2xl border border-white/60 max-h-[85vh] overflow-y-auto space-y-4">
        {/* Top Handle & Close */}
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-0.5 min-w-0">
            <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-widest text-primary">
              <Sparkles className="w-3 h-3" /> Campus Perk
            </span>
            <h2 className="text-lg font-extrabold text-on-surface leading-snug">
              {localSponsor.popupTitle}
            </h2>
            {localSponsor.popupSubtitle && (
              <p className="text-xs text-on-surface-variant">{localSponsor.popupSubtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close offer"
            className="w-8 h-8 rounded-full flex items-center justify-center bg-surface-container-high text-on-surface-variant hover:text-primary shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Framed Sponsor Card with Super Admin Colors */}
        <div
          className="rounded-2xl p-4 border shadow-xs space-y-3"
          style={{
            backgroundColor: localSponsor.bgColor,
            color: localSponsor.textColor,
            borderColor: localSponsor.accentColor,
          }}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              {localSponsor.iconEmojiOrUrl && isSafeHttpsUrl(localSponsor.iconEmojiOrUrl) ? (
                <img
                  src={localSponsor.iconEmojiOrUrl}
                  alt={localSponsor.sponsorName}
                  className="w-10 h-10 rounded-xl object-cover shrink-0 border border-black/10"
                />
              ) : (
                <div className="w-10 h-10 rounded-xl bg-black/10 flex items-center justify-center text-xl shrink-0">
                  {localSponsor.iconEmojiOrUrl || "🎁"}
                </div>
              )}
              <div className="min-w-0">
                <h3 className="text-sm font-extrabold truncate">{localSponsor.sponsorName}</h3>
                {localSponsor.locationSubtitle && (
                  <p className="text-[11px] opacity-80 truncate">
                    {localSponsor.locationSubtitle}
                  </p>
                )}
              </div>
            </div>

            {localSponsor.discountLabel && (
              <span
                className="px-2.5 py-1 rounded-full text-[10px] font-extrabold text-white shrink-0"
                style={{ backgroundColor: localSponsor.accentColor }}
              >
                {localSponsor.discountLabel}
              </span>
            )}
          </div>

          <p className="text-xs leading-relaxed opacity-95">{localSponsor.offerDescription}</p>

          {/* Coupon Block — masked teaser until claimed; completely hidden if exhausted or unset */}
          {hasAvailableCoupon && (
            <div
              className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl border border-dashed bg-black/5"
              style={{ borderColor: localSponsor.accentColor }}
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <Ticket className="w-4 h-4 shrink-0" />
                {isRevealed ? (
                  <code className="text-xs font-mono font-extrabold tracking-wide truncate">
                    {localSponsor.couponCode}
                  </code>
                ) : (
                  <span className="text-xs font-semibold opacity-85 truncate">
                    Tap below to unlock &amp; copy code
                  </span>
                )}
              </div>

              <button
                type="button"
                onClick={() => void handleClaimAndCopy()}
                disabled={claiming}
                className="px-3 py-1.5 rounded-xl text-[11px] font-bold text-white inline-flex items-center gap-1 cursor-pointer disabled:opacity-60 active:scale-95 transition-transform"
                style={{ backgroundColor: localSponsor.accentColor }}
              >
                {copiedJustNow ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    Claimed &amp; Copied!
                  </>
                ) : isRevealed ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    Claimed
                  </>
                ) : claiming ? (
                  "Claiming..."
                ) : (
                  "Claim & Copy Code"
                )}
              </button>
            </div>
          )}

          {claimError && (
            <p className="text-[11px] font-semibold text-rose-600">{claimError}</p>
          )}
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {canShowDirections && (
            <a
              href={localSponsor.directionsUrl!}
              target="_blank"
              rel="noopener noreferrer"
              className="flex-1 min-w-[140px] py-2.5 px-4 rounded-2xl text-xs font-bold text-white inline-flex items-center justify-center gap-1.5 shadow-xs hover:opacity-95 transition-opacity"
              style={{ backgroundColor: localSponsor.accentColor }}
            >
              <MapPin className="w-3.5 h-3.5" /> Get Directions
            </a>
          )}

          {canShowWebsite && (
            <a
              href={localSponsor.websiteUrl!}
              target="_blank"
              rel="noopener noreferrer"
              className="flex-1 min-w-[140px] py-2.5 px-4 rounded-2xl text-xs font-bold border border-outline-variant bg-surface-container-high text-on-surface inline-flex items-center justify-center gap-1.5 hover:bg-surface-container-highest transition-colors"
            >
              <Globe className="w-3.5 h-3.5" /> Visit Website
            </a>
          )}

          <button
            type="button"
            onClick={onClose}
            className="py-2.5 px-4 rounded-2xl text-xs font-bold text-on-surface-variant hover:bg-surface-container-high transition-colors cursor-pointer ml-auto"
          >
            Maybe Later
          </button>
        </div>
      </div>
    </div>
  );
}
