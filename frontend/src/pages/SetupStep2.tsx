import { useState, useEffect, useCallback, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  Mail,
  Eye,
  EyeOff,
  Send,
  ShieldCheck,
  KeyRound,
} from "lucide-react";
import { useAppStore, useUser } from "../store/AppContext";
import { authService, apiFetch } from "../services/apiClient";
import { getRandomMemeCat } from "../utils/memeCats";
import { TurnstileWidget } from "../components/TurnstileWidget";

interface SetupStep2RouteState {
  googleEmail?: string;
  googleVerificationToken?: string;
}

export function SetupStep2() {
  const navigate = useNavigate();
  const location = useLocation();
  const routeState = (location.state as SetupStep2RouteState | null) || null;
  const hasGooglePrefill = Boolean(
    routeState?.googleEmail && routeState?.googleVerificationToken
  );

  const { dispatch } = useAppStore();
  const user = useUser();

  const [name, setName] = useState(user?.name || "");
  const [college, setCollege] = useState(user?.college || "");
  const [branch, setBranch] = useState(user?.branch || "");
  const [semester, setSemester] = useState(user?.semester || "");
  const [email, setEmail] = useState(
    hasGooglePrefill ? String(routeState!.googleEmail) : user?.email || ""
  );
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");

  // Email OTP verification is always enforced server-side (unless pre-verified via Google Sign-In).
  const isOtpRequired = true;

  // Email Verification OTP State
  const [emailOtp, setEmailOtp] = useState("");
  const [emailVerificationToken, setEmailVerificationToken] = useState<string>(
    hasGooglePrefill ? String(routeState!.googleVerificationToken) : ""
  );
  const [otpSent, setOtpSent] = useState(false);
  const [isEmailVerified, setIsEmailVerified] = useState<boolean>(hasGooglePrefill);
  const [otpLoading, setOtpLoading] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [otpNotice, setOtpNotice] = useState<string>("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileReset, setTurnstileReset] = useState(0);
  const [contactPref, setContactPref] = useState("");
  const formMountedPerfRef = useRef<number>(
    typeof performance !== "undefined" ? performance.now() : 0
  );
  const handleTurnstileToken = useCallback((token: string) => setTurnstileToken(token), []);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setInterval(() => {
      setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

  const handleSendOtp = async () => {
    if (!email.trim() || !email.includes("@")) {
      setErrorMessage("Please enter a valid email address first.");
      return;
    }
    setOtpLoading(true);
    setErrorMessage("");
    setOtpNotice("");
    try {
      const res = await apiFetch("/auth/send-email-verification", {
        method: "POST",
        body: JSON.stringify({
          email: email.trim(),
          ...(turnstileToken ? { turnstileToken } : {}),
          ...(contactPref ? { contact_pref_x1: contactPref } : {}),
          formElapsedMs: Math.round(
            (typeof performance !== "undefined" ? performance.now() : 0) -
              formMountedPerfRef.current
          ),
        }),
      });
      setTurnstileReset((n) => n + 1);
      setOtpSent(true);
      setResendCooldown(60);
      setEmailOtp("");
      setOtpNotice(
        res.message ||
          "Verification code sent to your email. Please check your inbox / spam folder."
      );
    } catch (err: any) {
      setTurnstileReset((n) => n + 1);
      setErrorMessage(err.message || "Failed to send verification code.");
    } finally {
      setOtpLoading(false);
    }
  };

  const handleVerifyOtp = async () => {
    if (!emailOtp.trim() || emailOtp.trim().length !== 6) {
      setErrorMessage("Please enter the 6-digit OTP code received on your email.");
      return;
    }
    setOtpLoading(true);
    setErrorMessage("");
    try {
      const res = await apiFetch("/auth/verify-email-otp", {
        method: "POST",
        body: JSON.stringify({ email: email.trim(), otp: emailOtp.trim() }),
      });
      if (!res?.emailVerificationToken) {
        throw new Error("Verification proof missing. Please request a new code.");
      }
      setEmailVerificationToken(res.emailVerificationToken);
      setIsEmailVerified(true);
      setOtpNotice("");
    } catch (err: any) {
      setErrorMessage(err.message || "Invalid or expired OTP code.");
    } finally {
      setOtpLoading(false);
    }
  };

  const handleContinue = async () => {
    if (!name.trim()) {
      setErrorMessage("Please enter your name.");
      return;
    }
    if (!college) {
      setErrorMessage("Please select your college.");
      return;
    }
    if (!branch) {
      setErrorMessage("Please select your branch.");
      return;
    }
    if (!semester) {
      setErrorMessage("Please select your semester.");
      return;
    }
    if (!email.trim()) {
      setErrorMessage("Please enter your email ID.");
      return;
    }
    if (isOtpRequired && (!isEmailVerified || !emailVerificationToken)) {
      setErrorMessage(
        "Please click 'Send OTP' and verify your email with the 6-digit code before continuing."
      );
      return;
    }
    if (password.length < 8) {
      setErrorMessage("Password must be at least 8 characters long.");
      return;
    }

    const finalSecretName = user?.secretName?.trim() || `Anon_${Date.now().toString(36)}`;
    dispatch({ type: "SET_USER_FIELD", field: "secretName", value: finalSecretName });
    dispatch({ type: "SET_USER_FIELD", field: "name", value: name.trim() });
    dispatch({ type: "SET_USER_FIELD", field: "college", value: college });
    dispatch({ type: "SET_USER_FIELD", field: "branch", value: branch });
    dispatch({ type: "SET_USER_FIELD", field: "semester", value: semester });
    dispatch({ type: "SET_USER_FIELD", field: "email", value: email.trim() });
    if (!user?.avatarMemeGif) {
      dispatch({ type: "SET_USER_FIELD", field: "avatarMemeGif", value: getRandomMemeCat() });
    }

    try {
      const payload = {
        mysteryName: finalSecretName,
        email: email.trim(),
        password: password,
        gender: user?.gender
          ? user.gender.charAt(0).toUpperCase() + user.gender.slice(1)
          : "Male",
        dateOfBirth: user?.dob || "2002-01-15",
        realName: name.trim(),
        college: college,
        yearSemester: semester,
        branch: branch,
        mobileNumber: "",
        capturedIdImage: null,
        emailVerificationToken,
        ...(turnstileToken ? { turnstileToken } : {}),
        ...(contactPref ? { contact_pref_x1: contactPref } : {}),
        formElapsedMs: Math.round(
          (typeof performance !== "undefined" ? performance.now() : 0) -
            formMountedPerfRef.current
        ),
      };
      await authService.register(payload);
      // Clear password from component memory immediately after successful registration
      setPassword("");
    } catch (err: any) {
      setTurnstileReset((n) => n + 1);
      setErrorMessage(
        err.message ||
          "An account with this email already exists. Please sign in instead."
      );
      return;
    }

    navigate("/setup/3");
  };

  return (
    <div
      className="w-full min-h-screen flex flex-col items-center relative overflow-x-hidden"
      style={{
        background: "linear-gradient(180deg, #FDFBF7 0%, #F6F1E9 100%)",
      }}
    >
      <div className="w-full max-w-md mx-auto pt-8 px-6 pb-28 min-h-screen flex flex-col">
        <header className="flex items-center justify-between py-2 mb-4 sticky top-0 z-50 bg-[#FCF9F4]/85 backdrop-blur-md rounded-full">
          <button
            type="button"
            onClick={() => navigate(-1)}
            aria-label="Go back"
            className="w-10 h-10 rounded-full flex items-center justify-center bg-white border border-[#EDE6DB] shadow-[0_6px_16px_-6px_rgba(82,70,52,0.16)] text-[#4E4335] active:scale-95 transition-transform cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <h1 className="text-xl font-semibold text-[#4E4335] tracking-tight">Smart ID Setup</h1>
          <div className="w-10"></div>
        </header>

        <div className="w-full mb-6">
          {/* Honeypot field: hidden from real users; bots that fill it are rejected server-side */}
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
          <div className="flex justify-between items-center mb-2">
            <span className="text-xs font-bold uppercase tracking-widest text-[#7E705E]">
              Step 2 of 3
            </span>
            <span className="text-xs font-bold uppercase tracking-widest text-[#524634]">66%</span>
          </div>
          <div className="w-full h-2 bg-[#E9E2D7] rounded-full overflow-hidden relative">
            <div className="h-full bg-[#5C4E3A] rounded-full absolute left-0 top-0 transition-all duration-500 w-[66%]"></div>
          </div>
        </div>

        <main className="flex-1 flex flex-col gap-6 overflow-y-auto">
          <div className="bg-white border border-[#EDE6DB] shadow-[0_14px_32px_-18px_rgba(74,62,48,0.14)] rounded-3xl p-6 flex flex-col gap-5 relative overflow-hidden">
            {/* 1. Real Name */}
            <div className="flex flex-col gap-2 relative z-10">
              <div className="flex flex-wrap justify-between items-center gap-1 pl-1">
                <label className="text-sm text-[#5E5243] font-semibold">
                  Real Name <span className="text-red-500">*</span>
                </label>
                <span className="text-[10px] text-[#5C4E3A] font-bold bg-[#F2ECE2] px-2.5 py-0.5 rounded-full border border-[#E2D8C8] flex items-center gap-1">
                  🔒 Private (Used for Tag Person &amp; ID verification)
                </span>
              </div>
              <input
                type="text"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (errorMessage) setErrorMessage("");
                }}
                className="w-full h-14 px-4 rounded-2xl border border-[#DDD3C5] bg-[#F8F4ED] text-base text-[#3A3227] placeholder:text-[#968978] focus:outline-none focus:ring-2 focus:ring-[#524634]/15 focus:border-[#9E8F7A] transition-all"
                placeholder="e.g. Himanshu Sharma"
                required
              />
            </div>

            {/* 2. College */}
            <div className="flex flex-col gap-2 relative z-10">
              <label className="text-sm text-[#5E5243] font-semibold pl-1">
                College <span className="text-red-500">*</span>
              </label>
              <div className="relative w-full h-14">
                <select
                  value={college}
                  onChange={(e) => {
                    setCollege(e.target.value);
                    if (errorMessage) setErrorMessage("");
                  }}
                  className="w-full h-full px-4 appearance-none rounded-2xl border border-[#DDD3C5] bg-[#F8F4ED] text-base text-[#3A3227] focus:outline-none focus:ring-2 focus:ring-[#524634]/15 focus:border-[#9E8F7A] transition-all pr-12 cursor-pointer"
                  required
                >
                  <option value="" disabled className="text-[#968978]">
                    Select your college
                  </option>
                  <option value="Arya (OLD), kukas">Arya (OLD), kukas</option>
                  <option value="Arya (MAIN), kukas">Arya (MAIN), kukas</option>
                  <option value="JEC, kukas">JEC, kukas</option>
                  <option value="Shankara, kukas">Shankara, kukas</option>
                </select>
                <div className="absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none text-[#706455] flex items-center justify-center w-8 h-8 rounded-full bg-[#EFE9DF]">
                  <ChevronDown className="w-4 h-4" />
                </div>
              </div>
            </div>

            {/* 3. Branch + Semester side-by-side */}
            <div className="grid grid-cols-2 gap-3 relative z-10">
              <div className="flex flex-col gap-2">
                <label className="text-sm text-[#5E5243] font-semibold pl-1">
                  Branch <span className="text-red-500">*</span>
                </label>
                <div className="relative w-full h-14">
                  <select
                    value={branch}
                    onChange={(e) => {
                      setBranch(e.target.value);
                      if (errorMessage) setErrorMessage("");
                    }}
                    className="w-full h-full px-3 appearance-none rounded-2xl border border-[#DDD3C5] bg-[#F8F4ED] text-sm text-[#3A3227] focus:outline-none focus:ring-2 focus:ring-[#524634]/15 focus:border-[#9E8F7A] transition-all pr-10 cursor-pointer"
                    required
                  >
                    <option value="" disabled className="text-[#968978]">
                      Branch
                    </option>
                    <option value="CS">CS</option>
                    <option value="IT">IT</option>
                    <option value="AI & DS">AI &amp; DS</option>
                    <option value="Elec & Co. E">Elec &amp; Co. E</option>
                    <option value="E.E">E.E</option>
                    <option value="M.E">M.E</option>
                  </select>
                  <div className="absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-[#706455] flex items-center justify-center w-7 h-7 rounded-full bg-[#EFE9DF]">
                    <ChevronDown className="w-4 h-4" />
                  </div>
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <label className="text-sm text-[#5E5243] font-semibold pl-1">
                  Semester <span className="text-red-500">*</span>
                </label>
                <div className="relative w-full h-14">
                  <select
                    value={semester}
                    onChange={(e) => {
                      setSemester(e.target.value);
                      if (errorMessage) setErrorMessage("");
                    }}
                    className="w-full h-full px-3 appearance-none rounded-2xl border border-[#DDD3C5] bg-[#F8F4ED] text-sm text-[#3A3227] focus:outline-none focus:ring-2 focus:ring-[#524634]/15 focus:border-[#9E8F7A] transition-all pr-10 cursor-pointer"
                    required
                  >
                    <option value="" disabled className="text-[#968978]">
                      Semester
                    </option>
                    <option value="1">Semester 1</option>
                    <option value="2">Semester 2</option>
                    <option value="3">Semester 3</option>
                    <option value="4">Semester 4</option>
                    <option value="5">Semester 5</option>
                    <option value="6">Semester 6</option>
                    <option value="7">Semester 7</option>
                    <option value="8">Semester 8</option>
                  </select>
                  <div className="absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-[#706455] flex items-center justify-center w-7 h-7 rounded-full bg-[#EFE9DF]">
                    <ChevronDown className="w-4 h-4" />
                  </div>
                </div>
              </div>
            </div>

            {/* 4. Email ID with Live OTP Verification */}
            <div className="flex flex-col gap-2 relative z-10">
              <div className="flex justify-between items-center pl-1">
                <label className="text-sm text-[#5E5243] font-semibold">
                  Email ID <span className="text-red-500">*</span>
                </label>
                {isOtpRequired &&
                  (isEmailVerified ? (
                    <span className="text-[11px] font-bold text-emerald-700 bg-emerald-500/10 px-2.5 py-0.5 rounded-full border border-emerald-500/25 flex items-center gap-1">
                      <ShieldCheck className="w-3.5 h-3.5" /> Email Verified
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={handleSendOtp}
                      disabled={otpLoading || resendCooldown > 0}
                      className="text-xs font-bold text-[#524634] hover:underline flex items-center gap-1 disabled:opacity-60 cursor-pointer"
                    >
                      <Send className="w-3 h-3" />
                      {resendCooldown > 0
                        ? `Resend in ${resendCooldown}s`
                        : otpSent
                        ? "Resend OTP"
                        : "Send OTP"}
                    </button>
                  ))}
              </div>
              <div className="relative w-full h-14">
                <div className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#6B5F4F] flex items-center justify-center w-8 h-8 rounded-full bg-[#EFE9DF]">
                  <Mail className="w-4 h-4" />
                </div>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setIsEmailVerified(false);
                    setEmailVerificationToken("");
                    setOtpSent(false);
                    setEmailOtp("");
                    if (errorMessage) setErrorMessage("");
                  }}
                  className="w-full h-full pl-14 pr-4 rounded-2xl border border-[#DDD3C5] bg-[#F8F4ED] text-base text-[#3A3227] placeholder:text-[#968978] focus:outline-none focus:ring-2 focus:ring-[#524634]/15 focus:border-[#9E8F7A] transition-all"
                  placeholder="e.g. name@example.com"
                  required
                />
              </div>

              {errorMessage && errorMessage.includes("already exists") && (
                <div className="p-3 bg-red-500/10 border border-red-500/25 rounded-2xl flex items-center justify-between text-xs text-red-600 font-semibold animate-fade-in mt-1">
                  <span>{errorMessage}</span>
                  <button
                    type="button"
                    onClick={() => navigate("/login")}
                    className="px-3 py-1 bg-[#524634] text-white rounded-xl font-bold text-xs shrink-0 cursor-pointer"
                  >
                    Sign In
                  </button>
                </div>
              )}

              {isOtpRequired && otpSent && !isEmailVerified && (
                <div className="p-3.5 bg-[#F8F4ED] rounded-2xl border border-[#DDD3C5] space-y-2 animate-fade-in mt-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[#4E4335] flex items-center gap-1">
                      <KeyRound className="w-3.5 h-3.5 text-[#524634]" /> Enter 6-digit OTP from your email
                    </span>
                  </div>
                  {otpNotice && (
                    <p className="text-[11px] text-[#5C4E3A] font-medium">{otpNotice}</p>
                  )}
                  <p className="text-[11px] text-[#786A59]">
                    Check your spam or junk folder if you do not see the email within a minute.
                  </p>
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={handleSendOtp}
                      disabled={otpLoading || resendCooldown > 0}
                      className="text-[11px] font-semibold text-[#524634] disabled:opacity-50 cursor-pointer"
                    >
                      {resendCooldown > 0 ? `Resend code in ${resendCooldown}s` : "Resend code"}
                    </button>
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      maxLength={6}
                      value={emailOtp}
                      onChange={(e) => setEmailOtp(e.target.value.replace(/\D/g, "").slice(0, 6))}
                      placeholder="Enter 6-digit code"
                      className="flex-1 h-11 px-3 rounded-xl border border-[#DDD3C5] bg-white text-center tracking-widest font-mono text-base font-bold text-[#3A3227] focus:outline-none focus:ring-2 focus:ring-[#524634]/20"
                    />
                    <button
                      type="button"
                      onClick={handleVerifyOtp}
                      disabled={otpLoading || emailOtp.length !== 6}
                      className="px-4 h-11 bg-[#524634] hover:bg-[#463C2D] text-white font-bold text-xs rounded-xl flex items-center gap-1.5 active:scale-95 disabled:opacity-50 cursor-pointer"
                    >
                      {otpLoading ? "Verifying..." : "Verify OTP"}
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* 5. Password */}
            <div className="flex flex-col gap-2 relative z-10">
              <label className="text-sm text-[#5E5243] font-semibold pl-1">
                Password <span className="text-red-500">*</span>
              </label>
              <div className="relative w-full h-14">
                <input
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (errorMessage) setErrorMessage("");
                  }}
                  className="w-full h-full px-4 rounded-2xl border border-[#DDD3C5] bg-[#F8F4ED] text-base text-[#3A3227] placeholder:text-[#968978] focus:outline-none focus:ring-2 focus:ring-[#524634]/15 focus:border-[#9E8F7A] transition-all pr-12"
                  placeholder="Create a secure password (min 8 chars)"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-4 top-1/2 -translate-y-1/2 text-[#6B5F4F] hover:text-[#3A3227] transition-colors flex items-center justify-center w-8 h-8 cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                </button>
              </div>
            </div>

            <TurnstileWidget onToken={handleTurnstileToken} resetSignal={turnstileReset} />

            {errorMessage && (
              <p className="text-xs font-bold text-red-600 text-center animate-fade-in bg-red-500/10 py-2.5 px-4 rounded-2xl border border-red-500/20">
                {errorMessage}
              </p>
            )}
          </div>
        </main>

        <div className="fixed bottom-0 left-0 w-full p-6 flex justify-center z-50 bg-gradient-to-t from-[#F6F1E9] via-[#F6F1E9]/95 to-transparent pb-8">
          <button
            type="button"
            onClick={handleContinue}
            className="w-full max-w-md bg-[#524634] hover:bg-[#463C2D] text-white rounded-full py-4 text-lg font-semibold flex items-center justify-center gap-2 shadow-[0_10px_24px_-10px_rgba(82,70,52,0.42)] active:scale-[0.98] transition-all cursor-pointer"
          >
            Continue
            <ArrowRight className="w-5 h-5" />
          </button>
        </div>
      </div>
    </div>
  );
}
