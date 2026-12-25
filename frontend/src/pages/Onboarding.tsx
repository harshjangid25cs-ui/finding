import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Heart, MessageCircle, Sparkles, Coffee } from "lucide-react";

const SLIDES = [
  {
    title: "Your True Identity",
    body: "Enter a space where anonymity breeds authenticity. Your stories are safe in the shadows.",
  },
  {
    title: "Unfiltered Thoughts",
    body: "Share your deepest thoughts without the fear of judgment. The canvas is yours.",
  },
  {
    title: "Deep Connections",
    body: "Every story deserves to be heard. Everyone deserves a chance.",
  },
];

function FourPointSparkle({
  size = 16,
  color = "#CEB5AA",
  className = "",
}: {
  size?: number;
  color?: string;
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={color}
      className={`pointer-events-none select-none ${className}`}
    >
      <path d="M12 1.5C12.9 7.8 16.2 11.1 22.5 12C16.2 12.9 12.9 16.2 12 22.5C11.1 16.2 7.8 12.9 1.5 12C7.8 11.1 11.1 7.8 12 1.5Z" />
    </svg>
  );
}

function FindingHeroMark() {
  return (
    <div className="relative inline-flex items-center justify-center select-none pr-9 pt-2">
      <h1
        className="font-logo text-[48px] sm:text-[50px] leading-none tracking-[0.01em] text-[#593122]"
        style={{ WebkitTextStroke: "0.4px #593122" }}
      >
        Finding
      </h1>
      {/* Soft outline speech bubble with sparkle matching the reference mark */}
      <svg
        aria-hidden="true"
        width="38"
        height="34"
        viewBox="0 0 38 34"
        fill="none"
        className="absolute right-0 -top-0.5 pointer-events-none"
      >
        <path
          d="M5 16.5C5 10.7 10.6 6 17.5 6C24.4 6 30 10.7 30 16.5C30 22.3 24.4 27 17.5 27C15 27 12.7 26.4 10.8 25.3L5.6 28L7.2 22.6C5.8 20.9 5 18.8 5 16.5Z"
          stroke="#CDB6AC"
          strokeWidth="1.9"
          strokeLinejoin="round"
        />
        <path
          d="M27.8 2.5C28.4 6.2 30.3 8.1 34 8.7C30.3 9.3 28.4 11.2 27.8 14.9C27.2 11.2 25.3 9.3 21.6 8.7C25.3 8.1 27.2 6.2 27.8 2.5Z"
          fill="#CDB6AC"
        />
      </svg>
    </div>
  );
}

export function Onboarding() {
  const [currentSlide, setCurrentSlide] = useState(0);
  const navigate = useNavigate();
  const activeSlide = SLIDES[currentSlide];
  const isLastSlide = currentSlide === SLIDES.length - 1;

  const handleNext = () => {
    if (!isLastSlide) {
      setCurrentSlide((prev) => prev + 1);
    } else {
      navigate("/setup/1");
    }
  };

  return (
    <div
      className="w-full min-h-screen flex flex-col items-center justify-end relative overflow-x-hidden"
      style={{
        background:
          "linear-gradient(180deg, #F8EFEA 0%, #F5E9E3 55%, #F2E4DD 100%)",
      }}
    >
      {/* Centered mobile-proportioned composition (seamless on desktop & exact on phone) */}
      <div className="w-full max-w-[404px] min-h-screen flex flex-col justify-between relative">
        {/* Top Canvas: Wordmark + Staggered Floating Confession Cards */}
        <div className="relative flex-1 flex flex-col justify-start pt-[68px] sm:pt-[76px] pb-0 px-5 overflow-hidden">
          {/* Centered Brand Wordmark */}
          <header className="flex justify-center mb-10 relative z-20">
            <FindingHeroMark />
          </header>

          {/* Staggered Story Card Stack */}
          <div className="relative w-full h-[276px] sm:h-[288px] mx-auto">
            {/* Sparkle cluster upper-right */}
            <FourPointSparkle
              size={22}
              color="#D4BEB3"
              className="absolute right-[10px] top-[58px] z-10"
            />
            <FourPointSparkle
              size={11}
              color="#DBC7BE"
              className="absolute right-[32px] top-[46px] z-10"
            />

            {/* Card 1: Top-left white tilted confession card */}
            <div
              className="absolute left-[2px] top-[6px] w-[76%] rounded-[18px] bg-[#FCF8F5] border border-[#E5D6CE] px-4 py-3.5 z-10"
              style={{
                transform: "rotate(-3.2deg)",
                boxShadow:
                  "0 12px 26px -14px rgba(89,49,34,0.18), 0 3px 8px -2px rgba(89,49,34,0.06)",
              }}
            >
              <p className="text-[13px] leading-[1.38] text-[#3F2A22] font-medium">
                Spotted: Library 3rd floor, wearing the blue hoodie... are you here
                tomorrow?{" "}
                <Sparkles
                  className="inline-block w-[12px] h-[12px] text-[#6B4A3C] -mt-0.5"
                  strokeWidth={2}
                />
              </p>
              <div className="mt-2.5 flex items-center gap-2 text-[11px] text-[#9E8579]">
                <span>2m ago</span>
                <Heart className="w-[12px] h-[12px] text-[#B59B8E]" strokeWidth={1.8} />
              </div>
            </div>

            {/* Small left sparkle between Card 1 and Card 3 */}
            <FourPointSparkle
              size={12}
              color="#D5BFB5"
              className="absolute left-[54px] top-[156px] z-10"
            />

            {/* Card 2: Middle-right dusty rose tilted confession card */}
            <div
              className="absolute right-[-2px] top-[98px] w-[73%] rounded-[18px] bg-[#EDDCD4] border border-[#DFC7BC] px-4 py-3.5 z-20"
              style={{
                transform: "rotate(2.8deg)",
                boxShadow:
                  "0 14px 28px -14px rgba(89,49,34,0.22), 0 3px 8px -2px rgba(89,49,34,0.07)",
              }}
            >
              <p className="text-[13px] leading-[1.38] text-[#3F2A22] font-medium">
                Anyone else completely unprepared for the 8:30 AM economics midterm?{" "}
                <Coffee
                  className="inline-block w-[13px] h-[13px] text-[#6A4A3B] -mt-0.5"
                  strokeWidth={2}
                />
              </p>
              <div className="mt-2.5 inline-flex items-center gap-1.5 rounded-full bg-[#E3CBC0] border border-[#D4B8AC] px-2.5 py-1 text-[10.5px] font-medium text-[#5A3B2E]">
                <MessageCircle className="w-[11px] h-[11px]" strokeWidth={1.9} />
                <span>Campus Chat</span>
              </div>
            </div>

            {/* Card 3: Bottom-left white tilted card tucked behind white bottom sheet */}
            <div
              className="absolute left-[22px] top-[202px] w-[76%] rounded-[18px] bg-[#FCF8F5] border border-[#E5D6CE] px-4 py-3.5 z-10"
              style={{
                transform: "rotate(-1.8deg)",
                boxShadow:
                  "0 10px 22px -12px rgba(89,49,34,0.16), 0 2px 6px rgba(89,49,34,0.05)",
              }}
            >
              <p className="text-[13px] leading-[1.38] text-[#3F2A22] font-medium">
                To whoever returned my lost AirPods at the campus cafe—thank you!{" "}
                <span role="img" aria-label="thank you">
                  🙌
                </span>
              </p>
            </div>
          </div>
        </div>

        {/* Crisp White Bottom Sheet Card */}
        <section
          className="relative z-30 w-full bg-white rounded-t-[32px] px-6 pt-8 pb-8 flex flex-col items-center text-center"
          style={{
            boxShadow:
              "0 -10px 32px -16px rgba(89,49,34,0.12), 0 -1px 0 rgba(229,214,206,0.45)",
          }}
        >
          {/* Slide Copy */}
          <div className="min-h-[104px] flex flex-col items-center justify-start">
            <h2 className="text-[26px] sm:text-[28px] leading-[1.18] font-bold tracking-[-0.02em] text-[#4A291D]">
              {activeSlide.title}
            </h2>
            <p className="mt-2.5 text-[13.5px] leading-[1.48] text-[#6E564C] max-w-[292px]">
              {activeSlide.body}
            </p>
          </div>

          {/* Slide Dots */}
          <div className="flex items-center justify-center gap-2.5 mt-5 mb-6" role="tablist" aria-label="Onboarding slides">
            {SLIDES.map((slide, index) => (
              <button
                key={slide.title}
                type="button"
                role="tab"
                aria-selected={currentSlide === index}
                aria-label={`Slide ${index + 1}: ${slide.title}`}
                onClick={() => setCurrentSlide(index)}
                className={`h-[8px] rounded-full transition-all duration-300 cursor-pointer ${
                  currentSlide === index
                    ? "w-[8px] bg-[#633524]"
                    : "w-[8px] bg-[#E8DAD3] hover:bg-[#D8C4BA]"
                }`}
              />
            ))}
          </div>

          {/* Primary Terracotta Pill Button */}
          <button
            type="button"
            onClick={handleNext}
            className="w-full h-[50px] rounded-full bg-[#633524] hover:bg-[#532B1D] text-white text-[15.5px] font-semibold tracking-[0.005em] active:scale-[0.985] transition-all cursor-pointer shadow-[0_6px_16px_-8px_rgba(99,53,36,0.45)]"
          >
            {isLastSlide ? "Get Started" : "Continue"}
          </button>

          {/* Secondary Dusty Blush Pill Button */}
          <button
            type="button"
            onClick={() => navigate("/login")}
            className="w-full h-[50px] mt-3 rounded-full bg-[#EEDCD4] hover:bg-[#E6CFC5] text-[#5B3020] text-[14.5px] font-semibold active:scale-[0.985] transition-all cursor-pointer"
          >
            Sign In to Existing Account
          </button>
        </section>
      </div>
    </div>
  );
}
