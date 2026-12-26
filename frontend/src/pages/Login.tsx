import React, { useState, useCallback, useEffect, useRef } from "react";
import { useNavigate, Link, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  ArrowRight,
  Mail,
  Lock,
  Eye,
  EyeOff,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useAppStore } from "../store/AppContext";
import { authService } from "../services/apiClient";
import { TurnstileWidget } from "../components/TurnstileWidget";
import { GoogleSignInButton } from "../components/GoogleSignInButton";
import { ForgotPasswordModal } from "../components/ForgotPasswordModal";
import { PaperCurlOverlay } from "../components/PaperCurlOverlay";

function getOrCreateAudioContext(
  ref: React.MutableRefObject<AudioContext | null>
): AudioContext | null {
  if (typeof window === "undefined") return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!ref.current) {
    ref.current = new AudioCtx();
  }
  if (ref.current.state === "suspended") {
    void ref.current.resume().catch(() => {});
  }
  return ref.current;
}

function playTypewriterKeystroke(ref: React.MutableRefObject<AudioContext | null>) {
  const ctx = getOrCreateAudioContext(ref);
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const bufferSize = Math.floor(ctx.sampleRate * 0.028);
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufferSize * 0.22));
    }

    const noise = ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(1900 + Math.random() * 500, now);
    filter.Q.setValueAtTime(1.8, now);

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.08, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.028);

    noise.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(ctx.destination);
    noise.start(now);
    noise.stop(now + 0.03);

    const osc = ctx.createOscillator();
    const oscGain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(220 + Math.random() * 50, now);
    osc.frequency.exponentialRampToValueAtTime(95, now + 0.022);
    oscGain.gain.setValueAtTime(0.035, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.025);

    osc.connect(oscGain);
    oscGain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.026);
  } catch {
    // Audio failure must never block typing
  }
}

function playCarriageThunk(ref: React.MutableRefObject<AudioContext | null>) {
  const ctx = getOrCreateAudioContext(ref);
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const oscGain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(165, now);
    osc.frequency.exponentialRampToValueAtTime(58, now + 0.09);
    oscGain.gain.setValueAtTime(0.11, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
    osc.connect(oscGain);
    oscGain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.1);

    const bufferSize = Math.floor(ctx.sampleRate * 0.055);
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufferSize * 0.3));
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(980, now);
    filter.Q.setValueAtTime(1.4, now);

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.075, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);

    noise.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(ctx.destination);
    noise.start(now);
    noise.stop(now + 0.06);
  } catch {
    // Audio failure must never block sign-in
  }
}

const IGNORED_SOUND_KEYS = new Set([
  "Shift",
  "Control",
  "Alt",
  "Meta",
  "CapsLock",
  "Tab",
  "Escape",
]);

function FindingBrandMark() {
  return (
    <div className="relative inline-flex items-center select-none pr-7 pt-1">
      <span
        className="font-logo text-[33px] leading-none tracking-[0.01em] text-[#4C4030]"
        style={{ WebkitTextStroke: "0.4px #4C4030" }}
      >
        Finding
      </span>
      <svg
        aria-hidden="true"
        width="34"
        height="26"
        viewBox="0 0 34 26"
        fill="none"
        className="absolute -right-0.5 -top-1 pointer-events-none"
      >
        <path
          d="M3 13C3 7.8 8.2 3.8 14.8 3.8C21.4 3.8 26.6 7.8 26.6 13C26.6 18.2 21.4 22.2 14.8 22.2C12.7 22.2 10.6 21.7 8.9 20.9L3.6 23.2L5.1 18.3C3.8 16.8 3 15 3 13Z"
          fill="#E4DBCD"
        />
        <circle cx="10.2" cy="13" r="1.45" fill="#FCF9F2" />
        <circle cx="14.8" cy="13" r="1.45" fill="#FCF9F2" />
        <circle cx="19.4" cy="13" r="1.45" fill="#FCF9F2" />
        <path d="M28.5 1.5L29.3 3.7L31.5 4.5L29.3 5.3L28.5 7.5L27.7 5.3L25.5 4.5L27.7 3.7L28.5 1.5Z" fill="#DDD2C0" />
        <path d="M29.8 11.2L30.3 12.6L31.7 13.1L30.3 13.6L29.8 15L29.3 13.6L27.9 13.1L29.3 12.6L29.8 11.2Z" fill="#E3D9C8" />
      </svg>
    </div>
  );
}

function CornerBrassPin() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute top-[11px] left-[11px] z-30"
    >
      <svg width="16" height="18" viewBox="0 0 16 18" fill="none" className="overflow-visible">
        <defs>
          <radialGradient id="cornerPinGrad" cx="34%" cy="28%" r="72%">
            <stop offset="0%" stopColor="#948356" />
            <stop offset="58%" stopColor="#75663E" />
            <stop offset="100%" stopColor="#524628" />
          </radialGradient>
        </defs>
        {/* Soft contact shadow directly beneath the flat matte brass tack */}
        <ellipse cx="7.4" cy="9.2" rx="5.5" ry="5.1" fill="#2E2516" opacity="0.28" />
        {/* Minimal matte-brass / dark-olive round thumbtack */}
        <circle cx="6.5" cy="6.5" r="5.5" fill="url(#cornerPinGrad)" />
        {/* Subtle matte glint */}
        <ellipse cx="4.8" cy="4.8" rx="1.6" ry="1.0" transform="rotate(-28 4.8 4.8)" fill="#E9DAB4" opacity="0.28" />
      </svg>
    </div>
  );
}

export function Login() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { dispatch } = useAppStore();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileReset, setTurnstileReset] = useState(0);
  const [contactPref, setContactPref] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [showForgotModal, setShowForgotModal] = useState(false);

  // Tactile pinned note & sound state
  const [isSoundEnabled, setIsSoundEnabled] = useState(false);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const frontCardRef = useRef<HTMLDivElement | null>(null);

  const handleTurnstileToken = useCallback((token: string) => setTurnstileToken(token), []);
  const hasGoogleClientId = Boolean((import.meta.env.VITE_GOOGLE_CLIENT_ID || "").trim());

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!isSoundEnabled || IGNORED_SOUND_KEYS.has(e.key)) return;
    if (e.key === "Enter") {
      playCarriageThunk(audioCtxRef);
    } else {
      playTypewriterKeystroke(audioCtxRef);
    }
  };

  const handleToggleSound = () => {
    setIsSoundEnabled((prev) => {
      const next = !prev;
      if (next) playTypewriterKeystroke(audioCtxRef);
      return next;
    });
  };

  useEffect(() => {
    return () => {
      if (audioCtxRef.current) {
        void audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, []);

  const finishLogin = (u: any, fallbackEmail: string) => {
    dispatch({
      type: "LOGIN_SUCCESS",
      user: {
        email: u.email || fallbackEmail,
        secretName: u.secretName || u.mysteryName || u.name || "Anonymous",
        gender: u.gender?.toLowerCase() === "female" ? "female" : "male",
        name: u.realName || u.name || "",
        college: u.college || "",
        semester: u.yearSemester || u.semester || "1",
        dob: u.dateOfBirth || u.dob || "",
        mobile: u.mobileNumber || u.mobile || "",
        avatarMemeGif: u.avatarMemeGif || u.avatarUrl,
        isSetupComplete: true,
      },
    });
    navigate("/feed", { replace: true });
  };

  const handleGoogleCredential = useCallback(
    async (idToken: string) => {
      setIsLoading(true);
      setErrorMessage("");
      setSuccessMessage("");
      try {
        const res = await authService.googleAuth(idToken);
        if (res?.mode === "login" && res.accessToken) {
          finishLogin(res.user || {}, "");
          return;
        }
        if (res?.mode === "register" && res.email && res.emailVerificationToken) {
          dispatch({ type: "SET_USER_FIELD", field: "email", value: res.email });
          navigate("/setup/1", {
            state: {
              googleEmail: res.email,
              googleVerificationToken: res.emailVerificationToken,
            },
          });
          return;
        }
        setErrorMessage("Unexpected response from Google Sign-In. Please try again.");
      } catch (err: any) {
        setErrorMessage(err?.message || "Google Sign-In failed. Please try again.");
      } finally {
        setIsLoading(false);
      }
    },
    [dispatch, navigate]
  );

  useEffect(() => {
    const reason = searchParams.get("reason");
    if (reason === "deactivated") {
      setErrorMessage("Your account has been deactivated. Please contact support.");
    } else if (reason === "expired") {
      setErrorMessage("Your session has ended. Please sign in again.");
    }
  }, [searchParams]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSoundEnabled) {
      playCarriageThunk(audioCtxRef);
    }
    if (!email.trim()) {
      setErrorMessage("Please enter your registered email.");
      return;
    }
    if (!password.trim()) {
      setErrorMessage("Please enter your password.");
      return;
    }

    setIsLoading(true);
    setErrorMessage("");
    setSuccessMessage("");

    try {
      const res = await authService.login(
        email.trim(),
        password.trim(),
        turnstileToken || undefined,
        { contact_pref_x1: contactPref }
      );
      if (res && res.accessToken) {
        finishLogin(res.user || {}, email.trim());
      } else {
        setErrorMessage(res?.error || "Invalid email or password.");
      }
    } catch (err: any) {
      setTurnstileReset((n) => n + 1);
      setErrorMessage(err?.message || "Invalid email or password. Please try again.");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div
      className="w-full min-h-screen flex flex-col justify-between bg-[#FAF7F1] relative overflow-x-hidden overflow-y-auto"
      style={{
        backgroundImage:
          "radial-gradient(circle at 16% 6%, rgba(255,255,255,0.65), transparent 44%), radial-gradient(circle at 88% 94%, rgba(235,227,213,0.34), transparent 50%)",
      }}
    >
      <div className="w-full max-w-[420px] mx-auto flex-1 flex flex-col justify-between px-6 pt-7 pb-[max(2rem,env(safe-area-inset-bottom))] relative z-10">
        <div>
          {/* Header Row: Soft white back button on left, Finding wordmark + speech bubble on right */}
          <header className="flex items-center justify-between mb-9 sm:mb-11">
            <button
              type="button"
              onClick={() => navigate("/")}
              aria-label="Back to welcome"
              className="w-[46px] h-[46px] rounded-full bg-white flex items-center justify-center text-[#3D3529] shadow-[0_6px_18px_-4px_rgba(74,62,48,0.18),0_2px_6px_rgba(74,62,48,0.06)] hover:scale-105 active:scale-95 transition-transform cursor-pointer"
            >
              <ArrowLeft className="w-[19px] h-[19px]" strokeWidth={2.1} />
            </button>
            <FindingBrandMark />
          </header>

          {/* Editorial Serif Headline — exact 2-line match */}
          <h1
            className="text-[40px] sm:text-[46px] leading-[1.08] tracking-[-0.02em] text-[#4E4335] mb-9 sm:mb-11 font-normal"
            style={{ fontFamily: "'Newsreader', Georgia, 'Times New Roman', serif" }}
          >
            Back to your
            <br />
            campus stories.
          </h1>

          {/* Stable Pinned Paper Note Stage (permanently locked at -4.2deg — real 3D WebGL cylinder curl on top) */}
          <div
            style={{
              transform: "rotate(-4.2deg)",
              transformOrigin: "17px 17px",
            }}
            className="relative w-full mb-10 sm:mb-12"
          >
            {/* Resting soft shadow pinned closely beneath the flat portion of the card */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 rounded-[22px] bg-[#3E3222]/15 blur-[16px] translate-x-[4px] translate-y-[10px]"
            />

            {/* Actual White Paper Note Card — untouched HTML inputs stay sharp & interactive */}
            <div
              ref={frontCardRef}
              className="relative z-10 w-full rounded-[22px] bg-white px-[22px] pt-[30px] pb-[32px] shadow-[0_14px_30px_-16px_rgba(62,50,34,0.14),0_3px_10px_-4px_rgba(62,50,34,0.06)] border border-[#F2ECE2]/80"
            >
              {/* Matte-brass / dark-olive pushpin in clean top-left corner margin */}
              <CornerBrassPin />

              {/* Login Form */}
              <form onSubmit={handleLogin} className="relative z-20 flex flex-col">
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

                {/* Campus Email Box */}
                <div className="relative rounded-[18px] bg-[#F4EFE7] border border-[#CEC3B5] px-[18px] py-[18px] min-h-[92px] flex flex-col justify-center gap-2 transition-all focus-within:ring-2 focus-within:ring-[#524634]/20 focus-within:border-[#9B8C78]">
                  <button
                    type="button"
                    onClick={handleToggleSound}
                    aria-pressed={isSoundEnabled}
                    aria-label={isSoundEnabled ? "Mute typewriter sound" : "Enable typewriter sound"}
                    title={isSoundEnabled ? "Typewriter sound ON" : "Typewriter sound OFF"}
                    className={`absolute top-[13px] right-[13px] w-[28px] h-[28px] rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                      isSoundEnabled
                        ? "bg-[#D8CCB9] text-[#352C21]"
                        : "bg-[#E7DFD3] text-[#4C4133] hover:text-[#352C21]"
                    }`}
                  >
                    {isSoundEnabled ? (
                      <Volume2 className="w-[14px] h-[14px]" strokeWidth={1.9} />
                    ) : (
                      <VolumeX className="w-[14px] h-[14px]" strokeWidth={1.9} />
                    )}
                  </button>
                  <label className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#383024] flex items-center gap-1.5 pr-9">
                    <Mail className="w-[14px] h-[14px] text-[#4E4335]" strokeWidth={1.7} />
                    <span>Campus Email Address</span>
                  </label>
                  <input
                    type="email"
                    value={email}
                    onKeyDown={handleInputKeyDown}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      if (errorMessage) setErrorMessage("");
                    }}
                    placeholder="e.g. yourname@college.edu"
                    className="bg-transparent border-none focus:ring-0 text-[16px] text-[#3A3227] placeholder:text-[#827564] w-full pr-8 py-0 outline-none font-normal leading-snug"
                    autoComplete="email"
                    required
                  />
                </div>

                {/* Password Box */}
                <div className="relative rounded-[18px] bg-[#F4EFE7] border border-[#CEC3B5] px-[18px] py-[18px] min-h-[92px] flex flex-col justify-center gap-2 mt-[14px] transition-all focus-within:ring-2 focus-within:ring-[#524634]/20 focus-within:border-[#9B8C78]">
                  <label className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#383024] flex items-center gap-1.5">
                    <Lock className="w-[14px] h-[14px] text-[#4E4335]" strokeWidth={1.7} />
                    <span>Password</span>
                  </label>
                  <input
                    type={showPassword ? "text" : "password"}
                    value={password}
                    onKeyDown={handleInputKeyDown}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (errorMessage) setErrorMessage("");
                    }}
                    placeholder="Enter your password"
                    className="bg-transparent border-none focus:ring-0 text-[16px] text-[#3A3227] placeholder:text-[#827564] w-full pr-9 py-0 outline-none font-normal leading-snug"
                    autoComplete="current-password"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-[14px] top-[58%] -translate-y-1/2 text-[#695D4D] hover:text-[#3A3227] p-1.5 cursor-pointer transition-colors"
                    aria-label={showPassword ? "Hide password" : "Show password"}
                  >
                    {showPassword ? (
                      <EyeOff className="w-[19px] h-[19px]" strokeWidth={1.7} />
                    ) : (
                      <Eye className="w-[19px] h-[19px]" strokeWidth={1.7} />
                    )}
                  </button>
                </div>

                {/* Forgot password link */}
                <div className="flex justify-end mt-[9px] pr-1">
                  <button
                    type="button"
                    onClick={() => {
                      setErrorMessage("");
                      setSuccessMessage("");
                      setShowForgotModal(true);
                    }}
                    className="text-[12.5px] font-medium text-[#645848] underline underline-offset-[3px] hover:text-[#3D3529] cursor-pointer"
                  >
                    Forgot password?
                  </button>
                </div>

                <TurnstileWidget onToken={handleTurnstileToken} resetSignal={turnstileReset} />

                {successMessage && (
                  <div className="mt-3 text-xs font-bold text-emerald-700 text-center bg-emerald-500/10 py-2.5 px-3 rounded-2xl border border-emerald-500/30">
                    {successMessage}
                  </div>
                )}

                {errorMessage && (
                  <div className="mt-3 text-xs font-bold text-red-600 text-center bg-red-500/10 py-2.5 px-3 rounded-2xl border border-red-500/20">
                    {errorMessage}
                  </div>
                )}

                {/* Solid Dark Espresso Sign In Pill Button (#524634) */}
                <button
                  type="submit"
                  disabled={isLoading}
                  className="w-full h-[58px] mt-[26px] rounded-full bg-[#524634] hover:bg-[#463C2D] text-white text-[17.5px] font-medium tracking-[0.01em] flex items-center justify-center gap-2.5 shadow-[0_12px_26px_-12px_rgba(61,53,41,0.48)] active:scale-[0.98] transition-all cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isLoading ? (
                    <div className="flex items-center gap-2">
                      <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      <span>Signing In...</span>
                    </div>
                  ) : (
                    <>
                      <span>Sign In</span>
                      <ArrowRight className="w-[18px] h-[18px]" strokeWidth={2.1} />
                    </>
                  )}
                </button>
              </form>
            </div>

            {/* Real-time WebGL 3D cylindrical page-curl overlay (pointer-events-none, live texture synced) */}
            <PaperCurlOverlay
              cardRef={frontCardRef}
              snapshot={{
                email,
                password,
                showPassword,
                isSoundEnabled,
                isLoading,
              }}
              compact={Boolean(errorMessage || successMessage)}
            />
          </div>
        </div>

        {/* Bottom Footer Row: always above the curl overlay & safe on 390px and smaller screens */}
        <footer className="relative z-40 pt-8 pb-4 sm:mx-0 flex items-center justify-between gap-x-2 gap-y-3 flex-wrap min-[380px]:flex-nowrap">
          <p className="text-[12px] sm:text-[12.5px] text-[#564B3C] shrink-0 whitespace-nowrap">
            New here?{" "}
            <Link
              to="/setup/1"
              className="font-semibold text-[#473D2E] hover:underline cursor-pointer"
            >
              Create account
            </Link>
          </p>
          {hasGoogleClientId && (
            <div className="shrink-0 flex justify-end">
              <GoogleSignInButton
                onCredential={handleGoogleCredential}
                onError={(msg) => setErrorMessage(msg)}
                disabled={isLoading}
                theme="filled_black"
                size="large"
                width={198}
              />
            </div>
          )}
        </footer>
      </div>

      <ForgotPasswordModal
        isOpen={showForgotModal}
        initialEmail={email}
        onClose={() => setShowForgotModal(false)}
        onResetSuccess={(resetEmail, message) => {
          setEmail(resetEmail);
          setPassword("");
          setShowForgotModal(false);
          setErrorMessage("");
          setSuccessMessage(message);
        }}
      />
    </div>
  );
}
