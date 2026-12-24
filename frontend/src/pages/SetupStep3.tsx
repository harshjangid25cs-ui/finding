import { useState, useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, ArrowRight, Camera, Shield, CheckCircle2, RefreshCw } from "lucide-react";
import { useAppStore } from "../store/AppContext";
import { apiFetch } from "../services/apiClient";
import { getRandomMemeCat } from "../utils/memeCats";

const CAMERA_REQUIRED_MESSAGE =
  "Camera access is required to scan your live Student ID. Please allow camera permission in your browser settings or open Finding on your phone.";

export function SetupStep3() {
  const navigate = useNavigate();
  const { state, dispatch } = useAppStore();
  const [isScanning, setIsScanning] = useState(true);
  const [captured, setCaptured] = useState(false);
  const [capturedImage, setCapturedImage] = useState<string | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState("");

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const stopStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  };

  // Strictly live camera capture only (no gallery file picker fallback)
  const startCamera = async () => {
    setCameraError(null);
    setErrorMessage("");
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError(CAMERA_REQUIRED_MESSAGE);
      setIsScanning(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraActive(true);
      setIsScanning(true);
    } catch {
      setCameraActive(false);
      setIsScanning(false);
      setCameraError(CAMERA_REQUIRED_MESSAGE);
    }
  };

  useEffect(() => {
    return () => {
      stopStream();
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let animationFrameId: number;
    let yPos = 0;
    let direction = 1;

    const render = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      if (isScanning && !captured) {
        const gradient = ctx.createLinearGradient(0, yPos - 15, 0, yPos + 15);
        gradient.addColorStop(0, "rgba(99, 87, 68, 0)");
        gradient.addColorStop(0.5, "rgba(124, 111, 91, 0.8)");
        gradient.addColorStop(1, "rgba(99, 87, 68, 0)");

        ctx.fillStyle = gradient;
        ctx.fillRect(0, yPos - 15, canvas.width, 30);

        ctx.fillStyle = "#7c6f5b";
        ctx.fillRect(0, yPos, canvas.width, 2);

        yPos += 2.5 * direction;
        if (yPos >= canvas.height || yPos <= 0) {
          direction *= -1;
        }
      }

      animationFrameId = requestAnimationFrame(render);
    };

    render();

    return () => {
      cancelAnimationFrame(animationFrameId);
    };
  }, [isScanning, captured]);

  const MAX_DECODED_BYTES = 3.5 * 1024 * 1024;
  const TARGET_COMPRESSED_BYTES = 300 * 1024;
  const MAX_DIMENSION_PX = 1600;

  const estimateDataUrlBytes = (dataUrl: string): number => {
    const commaIdx = dataUrl.indexOf(",");
    if (commaIdx === -1) return 0;
    const b64 = dataUrl.slice(commaIdx + 1).replace(/\s+/g, "");
    const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
    return Math.floor((b64.length * 3) / 4) - pad;
  };

  const compressImageDataUrl = (sourceDataUrl: string): Promise<string> =>
    new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, MAX_DIMENSION_PX / Math.max(img.width, img.height));
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) return reject(new Error("Unable to process image."));
        ctx.drawImage(img, 0, 0, width, height);

        let quality = 0.8;
        let out = canvas.toDataURL("image/jpeg", quality);
        while (estimateDataUrlBytes(out) > TARGET_COMPRESSED_BYTES && quality > 0.45) {
          quality = Math.round((quality - 0.1) * 10) / 10;
          out = canvas.toDataURL("image/jpeg", quality);
        }
        resolve(out);
      };
      img.onerror = () => reject(new Error("Captured image could not be processed."));
      img.src = sourceDataUrl;
    });

  const handleShutterClick = async () => {
    if (captured) {
      setCaptured(false);
      setCapturedImage(null);
      await startCamera();
      return;
    }

    if (cameraActive && videoRef.current) {
      const video = videoRef.current;
      const captureCanvas = document.createElement("canvas");
      const rawW = video.videoWidth || 640;
      const rawH = video.videoHeight || 480;
      const scale = Math.min(1, MAX_DIMENSION_PX / Math.max(rawW, rawH));
      captureCanvas.width = Math.max(1, Math.round(rawW * scale));
      captureCanvas.height = Math.max(1, Math.round(rawH * scale));
      const ctx = captureCanvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(video, 0, 0, captureCanvas.width, captureCanvas.height);
        const compressed = await compressImageDataUrl(captureCanvas.toDataURL("image/jpeg", 0.8));
        if (estimateDataUrlBytes(compressed) > MAX_DECODED_BYTES) {
          setErrorMessage("Captured image is too large (max 3.5 MB). Please try again.");
          return;
        }
        setCapturedImage(compressed);
        setCaptured(true);
        setIsScanning(false);
        setErrorMessage("");
        stopStream();
      }
    } else {
      await startCamera();
    }
  };

  const handleContinue = async () => {
    if (!captured || !capturedImage) {
      setErrorMessage("Please capture your live Student ID photo to complete setup.");
      return;
    }
    setErrorMessage("");
    stopStream();
    if (!state.user?.avatarMemeGif) {
      dispatch({ type: "SET_USER_FIELD", field: "avatarMemeGif", value: getRandomMemeCat() });
    }

    try {
      await apiFetch("/auth/upload-id", {
        method: "POST",
        body: JSON.stringify({
          capturedIdImage: capturedImage,
          studentIdPhotoUrl: capturedImage,
        }),
      });
      dispatch({ type: "SET_USER_FIELD", field: "hasIdPhoto", value: true });
      dispatch({ type: "SET_USER_FIELD", field: "verificationStatus", value: "Pending" });
      dispatch({ type: "SET_USER_FIELD", field: "isVerifiedBadge", value: false });
      dispatch({ type: "SET_USER_FIELD", field: "capturedIdImage", value: null });
    } catch (err: any) {
      const msg = String(err?.message || "");
      if (msg.includes("401") || /unauthorized/i.test(msg)) {
        setErrorMessage("Please sign in before uploading your student ID photo.");
        return;
      }
      if (msg.includes("413") || /too large|exceeds/i.test(msg)) {
        setErrorMessage("Image is too large (max 3.5 MB). Please try again.");
        return;
      }
      if (msg.includes("415") || /jpeg|png|webp/i.test(msg)) {
        setErrorMessage("Only JPEG, PNG, or WebP image files are allowed.");
        return;
      }
      setErrorMessage(msg || "Failed to upload ID photo. Please try again.");
      return;
    }

    dispatch({ type: "COMPLETE_SETUP" });
    navigate("/feed");
  };

  return (
    <div className="w-full max-w-md mx-auto pt-6 px-4 pb-24 min-h-screen flex flex-col justify-between relative">
      {/* Header */}
      <div>
        <header className="flex items-center justify-between py-2 mb-4 sticky top-0 z-50 bg-surface/80 backdrop-blur-xl">
          <button
            onClick={() => {
              stopStream();
              navigate(-1);
            }}
            className="w-10 h-10 rounded-full flex items-center justify-center neo-outset text-primary bg-surface active:scale-95 transition-all cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="glass-blob px-4 py-1.5 rounded-full inline-flex items-center gap-1.5 border border-outline-variant/30">
            <span className="w-2 h-2 rounded-full bg-primary animate-pulse"></span>
            <span className="text-[11px] font-bold text-primary tracking-widest uppercase">
              Step 3 of 3
            </span>
          </div>
          <div className="w-10"></div>
        </header>

        {/* Title */}
        <div className="text-center mb-6 px-2">
          <h1 className="text-2xl font-bold text-on-surface mb-2">Live ID Scan</h1>
          <p className="text-sm text-on-surface-variant flex items-center justify-center gap-1.5">
            <Shield className="w-4 h-4 text-primary" />
            Align your ID card inside the frame to verify
          </p>
        </div>

        {/* Camera Viewfinder Area */}
        <div className="relative w-full aspect-[4/3] max-w-[340px] mx-auto bg-surface-container-low rounded-3xl p-3 flex flex-col items-center justify-center neo-inset overflow-hidden">
          <div className="relative w-full h-full rounded-2xl overflow-hidden flex items-center justify-center bg-surface-container">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className={`w-full h-full object-cover rounded-xl ${
                cameraActive && !captured ? "block" : "hidden"
              }`}
            />

            {!cameraActive || captured ? (
              capturedImage ? (
                <img
                  src={capturedImage}
                  alt="Captured ID"
                  className="w-full h-full object-cover rounded-xl"
                />
              ) : (
                <div className="flex flex-col items-center justify-center text-on-surface-variant p-4 text-center">
                  <Camera className="w-10 h-10 mb-2 opacity-60 text-primary" />
                  <span className="text-xs font-semibold">
                    Tap the shutter button below to open your camera and scan your ID
                  </span>
                </div>
              )
            ) : null}

            <canvas
              ref={canvasRef}
              width={320}
              height={220}
              className="absolute inset-0 w-full h-full pointer-events-none rounded-xl"
            />

            <div className="absolute top-2 left-2 w-8 h-8 border-t-4 border-l-4 border-primary rounded-tl-xl z-20"></div>
            <div className="absolute top-2 right-2 w-8 h-8 border-t-4 border-r-4 border-primary rounded-tr-xl z-20"></div>
            <div className="absolute bottom-2 left-2 w-8 h-8 border-b-4 border-l-4 border-primary rounded-bl-xl z-20"></div>
            <div className="absolute bottom-2 right-2 w-8 h-8 border-b-4 border-r-4 border-primary rounded-br-xl z-20"></div>

            {captured && (
              <div className="absolute inset-0 bg-primary/20 backdrop-blur-xs flex flex-col items-center justify-center gap-2 z-30">
                <CheckCircle2 className="w-12 h-12 text-on-primary bg-primary rounded-full p-1 shadow-lg" />
                <span className="text-xs font-bold text-on-primary uppercase tracking-widest bg-primary/80 px-3 py-1 rounded-full">
                  Photo Captured
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Camera Permission / Unavailable Error Card */}
        {cameraError && (
          <div className="mt-4 p-4 rounded-2xl bg-red-500/10 border border-red-500/30 text-center space-y-3">
            <p className="text-xs font-bold text-red-600 leading-relaxed">{cameraError}</p>
            <button
              type="button"
              onClick={() => void startCamera()}
              className="px-4 py-2 rounded-xl bg-primary text-on-primary text-xs font-bold inline-flex items-center gap-1.5 neo-outset active:scale-95 transition-transform cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry Camera
            </button>
          </div>
        )}

        {/* Live Camera Shutter Control Only */}
        <div className="flex flex-col items-center justify-center mt-5 gap-3">
          <button
            type="button"
            onClick={() => void handleShutterClick()}
            className={`w-16 h-16 rounded-full flex items-center justify-center neo-outset active:scale-95 transition-all cursor-pointer ${
              captured
                ? "bg-surface-container text-primary hover:bg-surface-container-high"
                : "bg-primary text-on-primary shadow-lg"
            }`}
            title={captured ? "Retake photo" : cameraActive ? "Snap photo" : "Open camera"}
          >
            {captured ? <RefreshCw className="w-7 h-7" /> : <Camera className="w-7 h-7" />}
          </button>

          <span className="text-xs font-semibold text-on-surface-variant text-center">
            {captured
              ? "Photo ready! Click Submit ID & Finish Setup"
              : cameraActive
              ? "Tap the shutter button to capture your ID"
              : "Tap the camera button to start live ID scan"}
          </span>
        </div>
      </div>

      {/* Footer Action */}
      <div className="mt-6 w-full flex flex-col gap-3">
        <p className="text-[11px] font-medium text-on-surface-variant text-center bg-surface-container-low border border-outline-variant/50 rounded-xl px-3 py-2">
          Your student ID photo is used only to verify your enrollment and is permanently deleted within 7 days after review.
        </p>
        {errorMessage && (
          <p className="text-xs font-bold text-red-500 text-center animate-fade-in bg-red-500/10 py-2.5 px-4 rounded-xl border border-red-500/20">
            {errorMessage}
          </p>
        )}
        <button
          type="button"
          onClick={handleContinue}
          className="w-full py-4 bg-primary text-on-primary font-bold text-base rounded-2xl flex items-center justify-center gap-2 neo-outset active:scale-95 transition-transform shadow-lg cursor-pointer"
        >
          <span>{captured ? "Submit ID & Finish Setup" : "Continue"}</span>
          <ArrowRight className="w-5 h-5" />
        </button>
      </div>
    </div>
  );
}
