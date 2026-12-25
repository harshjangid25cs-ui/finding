import { useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ArrowLeft, ArrowRight, Sparkles } from "lucide-react";
import { useAppStore, useUser } from "../store/AppContext";

export function SetupStep1() {
  const navigate = useNavigate();
  const location = useLocation();
  const { dispatch } = useAppStore();
  const user = useUser();
  const [secretName, setSecretName] = useState(user?.secretName || "");
  const [gender, setGender] = useState<"male" | "female" | "">(user?.gender || "male");
  const [errorMessage, setErrorMessage] = useState("");

  const handleContinue = () => {
    if (!secretName.trim()) {
      setErrorMessage("Please enter an anonymous secret name.");
      return;
    }
    if (!gender) {
      setErrorMessage("Please select your gender to continue.");
      return;
    }
    setErrorMessage("");
    dispatch({ type: "SET_USER_FIELD", field: "secretName", value: secretName.trim() });
    dispatch({ type: "SET_USER_FIELD", field: "gender", value: gender });
    // Preserve any incoming route state (e.g., Google Sign-In pre-verified email & token)
    navigate("/setup/2", { state: location.state });
  };

  return (
    <div
      className="w-full min-h-screen flex flex-col items-center relative overflow-x-hidden"
      style={{
        background: "linear-gradient(180deg, #FCF7F4 0%, #F7EDE7 100%)",
      }}
    >
      <div className="w-full max-w-md mx-auto pt-8 px-6 pb-28 min-h-screen flex flex-col">
        <header className="flex justify-between items-center w-full z-50 py-2 mb-8">
          <button
            type="button"
            onClick={() => navigate(-1)}
            aria-label="Go back"
            className="w-10 h-10 rounded-full bg-white text-[#593122] border border-[#EFE2DB] shadow-[0_6px_16px_-6px_rgba(89,49,34,0.18)] flex items-center justify-center transition-all duration-200 active:scale-95 cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <h1 className="text-xl font-semibold text-[#4A291D] tracking-tight">Smart ID Setup</h1>
          <div className="w-10"></div>
        </header>

        <div className="mb-9">
          <div className="flex justify-between text-xs font-bold uppercase tracking-widest text-[#8A6D61] mb-2">
            <span>Step 1 of 3</span>
            <span className="text-[#633524]">33%</span>
          </div>
          <div className="h-2 w-full rounded-full bg-[#EDE0D8] overflow-hidden">
            <div
              className="h-full bg-[#6B3B2A] rounded-full transition-all duration-500 ease-out"
              style={{ width: "33.33%" }}
            ></div>
          </div>
        </div>

        <section className="flex flex-col gap-6 animate-fade-in">
          <div className="text-center mb-1">
            <h2 className="text-4xl font-bold text-[#4A291D] mb-2 tracking-tight">Who are you?</h2>
            <p className="text-base text-[#785E53]">Create your anonymous id.</p>
          </div>

          <div className="rounded-3xl p-5 bg-white border border-[#EFE2DB] shadow-[0_12px_28px_-16px_rgba(89,49,34,0.14)] flex flex-col gap-2.5">
            <div className="flex items-center justify-between px-1">
              <label className="text-[11px] font-bold uppercase tracking-widest text-[#6E5247]">
                Anonymous Secret Name <span className="text-red-500">*</span>
              </label>
              <span className="text-[10px] text-[#633524] font-semibold bg-[#F3E5DE] border border-[#E6D0C5] px-2.5 py-0.5 rounded-full flex items-center gap-1">
                <Sparkles className="w-2.5 h-2.5" /> Public Name
              </span>
            </div>
            <input
              type="text"
              value={secretName}
              onChange={(e) => {
                setSecretName(e.target.value);
                if (errorMessage) setErrorMessage("");
              }}
              className="bg-[#FCF7F4] border border-[#E4D3CB] rounded-2xl focus:ring-2 focus:ring-[#6B3B2A]/15 focus:border-[#B68D7C] text-base font-semibold text-[#3F2A22] w-full px-4 py-3.5 placeholder:text-[#A99287] outline-none transition-all"
              placeholder="e.g. MidnightCoffee, CampusOwl"
              required
            />
          </div>

          <div className="flex flex-col gap-3">
            <label className="text-[11px] font-bold uppercase tracking-widest text-[#6E5247] ml-2">
              Select Gender <span className="text-red-500">*</span>
            </label>
            <div className="grid grid-cols-2 gap-4">
              <button
                type="button"
                onClick={() => {
                  setGender("male");
                  if (errorMessage) setErrorMessage("");
                }}
                className={`rounded-3xl p-5 flex flex-col items-center justify-center gap-3 transition-all duration-200 cursor-pointer ${
                  gender === "male"
                    ? "bg-[#F3E4DC] border-2 border-[#9B634E] text-[#4A291D] shadow-[0_8px_20px_-12px_rgba(99,53,36,0.22)]"
                    : "bg-white border border-[#EDE0D9] text-[#785E53] hover:border-[#D9C2B7] shadow-[0_8px_20px_-14px_rgba(89,49,34,0.12)]"
                }`}
              >
                <div
                  className={`w-16 h-16 rounded-full flex items-center justify-center transition-transform duration-200 ${
                    gender === "male"
                      ? "bg-[#E8D2C6] text-[#593122] scale-105"
                      : "bg-[#FAF3EF] text-[#8D6F63]"
                  }`}
                >
                  <svg
                    className="w-10 h-10"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z" />
                    <path d="M6 21v-1a6 6 0 0 1 12 0v1" />
                  </svg>
                </div>
                <div className="text-center">
                  <span className="block text-base font-bold">Male</span>
                  <span className="text-xs opacity-75">Boy / Man</span>
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setGender("female");
                  if (errorMessage) setErrorMessage("");
                }}
                className={`rounded-3xl p-5 flex flex-col items-center justify-center gap-3 transition-all duration-200 cursor-pointer ${
                  gender === "female"
                    ? "bg-[#F3E4DC] border-2 border-[#9B634E] text-[#4A291D] shadow-[0_8px_20px_-12px_rgba(99,53,36,0.22)]"
                    : "bg-white border border-[#EDE0D9] text-[#785E53] hover:border-[#D9C2B7] shadow-[0_8px_20px_-14px_rgba(89,49,34,0.12)]"
                }`}
              >
                <div
                  className={`w-16 h-16 rounded-full flex items-center justify-center transition-transform duration-200 ${
                    gender === "female"
                      ? "bg-[#E8D2C6] text-[#593122] scale-105"
                      : "bg-[#FAF3EF] text-[#8D6F63]"
                  }`}
                >
                  <svg
                    className="w-10 h-10"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z" />
                    <path d="M5 21v-1a7 7 0 0 1 14 0v1" />
                    <path d="M12 15a2 2 0 0 0 2-2" strokeDasharray="1 1" />
                  </svg>
                </div>
                <div className="text-center">
                  <span className="block text-base font-bold">Female</span>
                  <span className="text-xs opacity-75">Girl / Woman</span>
                </div>
              </button>
            </div>
          </div>

          {errorMessage && (
            <p className="text-xs font-bold text-red-600 text-center animate-fade-in bg-red-500/10 py-2.5 px-4 rounded-2xl border border-red-500/20">
              {errorMessage}
            </p>
          )}
        </section>

        <div className="fixed bottom-0 left-0 w-full p-6 flex justify-center z-50 bg-gradient-to-t from-[#F7EDE7] via-[#F7EDE7]/95 to-transparent pb-8">
          <button
            type="button"
            onClick={handleContinue}
            className="w-full max-w-md bg-[#633524] hover:bg-[#532B1D] text-white rounded-full py-4 text-lg font-semibold flex items-center justify-center gap-2 shadow-[0_10px_24px_-10px_rgba(99,53,36,0.45)] active:scale-[0.98] transition-all cursor-pointer"
          >
            Continue
            <ArrowRight className="w-5 h-5" />
          </button>
        </div>
      </div>
    </div>
  );
}
