import { ShieldAlert, ArrowRight } from "lucide-react";
import { useNavigate } from "react-router-dom";

interface VerificationPendingBannerProps {
  message?: string;
  compact?: boolean;
}

export function VerificationPendingBanner({
  message = "Your student ID verification is pending admin review. You can browse and like public stories while you wait.",
  compact = false,
}: VerificationPendingBannerProps) {
  const navigate = useNavigate();

  return (
    <div
      className={`w-full rounded-2xl border border-amber-300/80 bg-amber-50/90 text-amber-950 ${
        compact ? "p-3" : "p-4"
      } flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs`}
      role="status"
    >
      <div className="flex items-start gap-3">
        <ShieldAlert className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" />
        <div className="space-y-0.5">
          <p className="text-xs font-bold uppercase tracking-wider text-amber-800">
            Verification Pending
          </p>
          <p className="text-xs sm:text-sm font-medium text-amber-950/90">
            {message}
          </p>
        </div>
      </div>

      <button
        type="button"
        onClick={() => navigate("/setup/3")}
        className="self-start sm:self-center inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-600 text-white text-xs font-bold hover:bg-amber-700 transition-colors flex-shrink-0 cursor-pointer"
      >
        <span>Upload ID</span>
        <ArrowRight className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}
