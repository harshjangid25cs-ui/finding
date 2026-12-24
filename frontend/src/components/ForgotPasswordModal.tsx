import React, { useCallback, useEffect, useState } from "react";
import { X, Mail, KeyRound, Lock, Eye, EyeOff, ShieldCheck } from "lucide-react";
import { authService } from "../services/apiClient";
import { TurnstileWidget } from "./TurnstileWidget";

interface ForgotPasswordModalProps {
  isOpen: boolean;
  initialEmail?: string;
  onClose: () => void;
  onResetSuccess: (email: string, message: string) => void;
}

export function ForgotPasswordModal({
  isOpen,
  initialEmail = "",
  onClose,
  onResetSuccess,
}: ForgotPasswordModalProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [email, setEmail] = useState(initialEmail);
  const [otp, setOtp] = useState("");
  const [passwordResetToken, setPasswordResetToken] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileReset, setTurnstileReset] = useState(0);
  const [contactPref, setContactPref] = useState("");
  const [resendCooldown, setResendCooldown] = useState(0);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const handleTurnstileToken = useCallback((token: string) => setTurnstileToken(token), []);

  useEffect(() => {
    if (isOpen) {
      setStep(1);
      setEmail(initialEmail);
      setOtp("");
      setPasswordResetToken("");
      setNewPassword("");
      setConfirmPassword("");
      setShowNewPassword(false);
      setNotice("");
      setError("");
      setLoading(false);
      setResendCooldown(0);
      setTurnstileReset((n) => n + 1);
    }
  }, [isOpen, initialEmail]);

  useEffect(() => {
    if (!isOpen || resendCooldown <= 0) return;
    const timer = setInterval(() => {
      setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [isOpen, resendCooldown]);

  if (!isOpen) return null;

  const handleClose = () => {
    setOtp("");
    setPasswordResetToken("");
    setNewPassword("");
    setConfirmPassword("");
    setError("");
    setNotice("");
    onClose();
  };

  const handleSendCode = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const cleanEmail = email.trim();
    if (!cleanEmail || !cleanEmail.includes("@")) {
      setError("Please enter a valid email address.");
      return;
    }
    setLoading(true);
    setError("");
    setNotice("");
    try {
      const res = await authService.forgotPassword(
        cleanEmail,
        turnstileToken || undefined,
        { contact_pref_x1: contactPref }
      );
      setTurnstileReset((n) => n + 1);
      setNotice(
        res?.message ||
          "If an account exists for that email, a password reset code has been sent."
      );
      setOtp("");
      setResendCooldown(60);
      setStep(2);
    } catch (err: any) {
      setTurnstileReset((n) => n + 1);
      setError(err?.message || "Failed to send reset code. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (otp.trim().length !== 6) {
      setError("Please enter the 6-digit reset code from your email.");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await authService.verifyResetOtp(email.trim(), otp.trim());
      if (!res?.passwordResetToken) {
        throw new Error("Verification token missing. Please request a new code.");
      }
      setPasswordResetToken(res.passwordResetToken);
      setOtp("");
      setNotice("");
      setStep(3);
    } catch (err: any) {
      setError(err?.message || "Invalid or expired reset code.");
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 8) {
      setError("New password must be at least 8 characters long.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }
    setLoading(true);
    setError("");
    const cleanEmail = email.trim();
    try {
      const res = await authService.resetPassword(cleanEmail, passwordResetToken, newPassword);
      setNewPassword("");
      setConfirmPassword("");
      setPasswordResetToken("");
      onResetSuccess(
        cleanEmail,
        res?.message || "Password updated successfully. Please sign in."
      );
    } catch (err: any) {
      setError(err?.message || "Failed to reset password. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/45 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Reset Password"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div className="w-full max-w-md bg-surface rounded-3xl p-6 shadow-2xl border border-white/60 space-y-5 relative">
        <div className="flex items-start justify-between gap-3">
          <div>
            <span className="text-[10px] font-bold uppercase tracking-widest text-primary">
              Step {step} of 3
            </span>
            <h3 className="text-xl font-bold text-on-surface tracking-tight">
              {step === 1
                ? "Reset Your Password"
                : step === 2
                ? "Enter Verification Code"
                : "Set a New Password"}
            </h3>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close reset password modal"
            className="w-8 h-8 rounded-full flex items-center justify-center bg-surface-container-high text-on-surface-variant hover:text-primary cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Honeypot */}
        <input
          type="text"
          name="contact_pref_x1"
          value={contactPref}
          onChange={(e) => setContactPref(e.target.value)}
          tabIndex={-1}
          autoComplete="off"
          aria-hidden="true"
          style={{ position: "absolute", left: "-9999px", opacity: 0, pointerEvents: "none" }}
        />

        {step === 1 && (
          <form onSubmit={handleSendCode} className="space-y-4">
            <p className="text-xs text-on-surface-variant">
              Enter your registered email address and we'll send you a 6-digit verification code.
            </p>
            <div className="neo-inset rounded-2xl p-3.5 bg-surface flex flex-col gap-1">
              <label className="text-[11px] font-bold uppercase tracking-widest text-tertiary flex items-center gap-1.5">
                <Mail className="w-3.5 h-3.5" /> Registered Email
              </label>
              <input
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (error) setError("");
                }}
                placeholder="e.g. yourname@example.com"
                className="bg-transparent border-none focus:ring-0 text-sm text-on-surface w-full p-1 outline-none"
                autoComplete="email"
                required
              />
            </div>

            <TurnstileWidget onToken={handleTurnstileToken} resetSignal={turnstileReset} />

            {error && (
              <p className="text-xs font-bold text-red-500 text-center bg-red-500/10 py-2.5 px-3 rounded-xl border border-red-500/20">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={loading}
              className="neo-button w-full bg-primary text-on-primary rounded-full py-3.5 text-sm font-bold cursor-pointer disabled:opacity-50"
            >
              {loading ? "Sending Code..." : "Send Reset Code"}
            </button>
          </form>
        )}

        {step === 2 && (
          <form onSubmit={handleVerifyCode} className="space-y-4">
            {notice && (
              <p className="text-xs font-medium text-primary bg-primary/10 py-2.5 px-3 rounded-xl border border-primary/20">
                {notice}
              </p>
            )}
            <p className="text-xs text-on-surface-variant">
              Check your inbox or spam folder for the 6-digit code sent to{" "}
              <span className="font-bold text-on-surface">{email.trim()}</span>.
            </p>
            <div className="neo-inset rounded-2xl p-3.5 bg-surface flex flex-col gap-1">
              <label className="text-[11px] font-bold uppercase tracking-widest text-tertiary flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5" /> 6-Digit Reset Code
              </label>
              <input
                type="text"
                maxLength={6}
                value={otp}
                onChange={(e) => {
                  setOtp(e.target.value.replace(/\D/g, "").slice(0, 6));
                  if (error) setError("");
                }}
                placeholder="123456"
                className="bg-transparent border-none focus:ring-0 text-center tracking-widest font-mono text-lg font-bold text-on-surface w-full p-1 outline-none"
                required
              />
            </div>

            <div className="flex items-center justify-between text-xs">
              <button
                type="button"
                onClick={() => {
                  setStep(1);
                  setError("");
                }}
                className="text-on-surface-variant hover:text-primary font-semibold cursor-pointer"
              >
                Change email
              </button>
              <button
                type="button"
                onClick={() => void handleSendCode()}
                disabled={loading || resendCooldown > 0}
                className="text-primary font-bold hover:underline disabled:opacity-50 cursor-pointer"
              >
                {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : "Resend code"}
              </button>
            </div>

            {error && (
              <p className="text-xs font-bold text-red-500 text-center bg-red-500/10 py-2.5 px-3 rounded-xl border border-red-500/20">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={loading || otp.length !== 6}
              className="neo-button w-full bg-primary text-on-primary rounded-full py-3.5 text-sm font-bold cursor-pointer disabled:opacity-50"
            >
              {loading ? "Verifying..." : "Verify Code"}
            </button>
          </form>
        )}

        {step === 3 && (
          <form onSubmit={handleResetPassword} className="space-y-4">
            <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-600 bg-emerald-500/10 py-2 px-3 rounded-xl border border-emerald-500/30">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>Code verified. Choose a new password (min 8 characters).</span>
            </div>

            <div className="neo-inset rounded-2xl p-3.5 bg-surface flex flex-col gap-1">
              <label className="text-[11px] font-bold uppercase tracking-widest text-tertiary flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5" /> New Password
              </label>
              <div className="flex items-center">
                <input
                  type={showNewPassword ? "text" : "password"}
                  value={newPassword}
                  onChange={(e) => {
                    setNewPassword(e.target.value);
                    if (error) setError("");
                  }}
                  placeholder="Minimum 8 characters"
                  className="bg-transparent border-none focus:ring-0 text-sm text-on-surface w-full p-1 outline-none"
                  autoComplete="new-password"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowNewPassword((v) => !v)}
                  className="p-1.5 text-on-surface-variant hover:text-primary cursor-pointer"
                  aria-label={showNewPassword ? "Hide password" : "Show password"}
                >
                  {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="neo-inset rounded-2xl p-3.5 bg-surface flex flex-col gap-1">
              <label className="text-[11px] font-bold uppercase tracking-widest text-tertiary flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5" /> Confirm New Password
              </label>
              <input
                type={showNewPassword ? "text" : "password"}
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value);
                  if (error) setError("");
                }}
                placeholder="Re-enter new password"
                className="bg-transparent border-none focus:ring-0 text-sm text-on-surface w-full p-1 outline-none"
                autoComplete="new-password"
                required
              />
            </div>

            {error && (
              <p className="text-xs font-bold text-red-500 text-center bg-red-500/10 py-2.5 px-3 rounded-xl border border-red-500/20">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={loading}
              className="neo-button w-full bg-primary text-on-primary rounded-full py-3.5 text-sm font-bold cursor-pointer disabled:opacity-50"
            >
              {loading ? "Updating Password..." : "Update Password"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
