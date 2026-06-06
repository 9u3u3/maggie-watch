"use client";

import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { X, SwitchCamera, Circle, Loader2, CameraOff } from "lucide-react";

interface Props {
  onCapture: (file: File) => void;
  onClose: () => void;
  busy?: boolean;
}

// Live camera capture using getUserMedia — works on desktop webcams and mobile
// (front/back). Requires a secure context (https tunnel or localhost).
export default function CameraCapture({ onCapture, onClose, busy }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [facing, setFacing] = useState<"user" | "environment">("user");
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;

    function stop() {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }

    async function start() {
      stop();
      setReady(false);
      setError("");
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: facing },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setReady(true);
      } catch {
        setError("Couldn't access the camera. Check browser permissions (and that you're on https or localhost).");
      }
    }

    start();
    return () => {
      cancelled = true;
      stop();
    };
  }, [facing]);

  function capture() {
    const v = videoRef.current;
    if (!v || !v.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        onCapture(new File([blob], `photo-${Date.now()}.jpg`, { type: "image/jpeg" }));
      },
      "image/jpeg",
      0.9
    );
  }

  const mirror = facing === "user";

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-[70] flex flex-col bg-black"
    >
      <div className="flex shrink-0 items-center justify-between px-4 py-3 text-sm text-zinc-200">
        <span>Take a photo</span>
        <button
          onClick={onClose}
          className="flex h-9 w-9 items-center justify-center rounded-lg ring-1 ring-white/15 transition hover:bg-white/10"
          aria-label="Close camera"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="relative flex min-h-0 flex-1 items-center justify-center">
        {error ? (
          <div className="flex flex-col items-center gap-3 px-6 text-center text-zinc-400">
            <CameraOff className="h-10 w-10 opacity-50" />
            <p className="max-w-xs text-sm">{error}</p>
          </div>
        ) : (
          <>
            <video
              ref={videoRef}
              playsInline
              muted
              className={`max-h-full max-w-full object-contain ${mirror ? "-scale-x-100" : ""}`}
            />
            {!ready && (
              <div className="absolute inset-0 flex items-center justify-center text-zinc-400">
                <Loader2 className="h-7 w-7 animate-spin" />
              </div>
            )}
          </>
        )}
      </div>

      {/* Controls */}
      <div className="flex shrink-0 items-center justify-center gap-8 py-6">
        <button
          onClick={() => setFacing((f) => (f === "user" ? "environment" : "user"))}
          className="flex h-11 w-11 items-center justify-center rounded-full text-zinc-300 ring-1 ring-white/15 transition hover:bg-white/10"
          aria-label="Switch camera"
        >
          <SwitchCamera className="h-5 w-5" />
        </button>

        <button
          onClick={capture}
          disabled={!ready || busy || !!error}
          className="flex h-18 w-18 items-center justify-center rounded-full bg-white/10 ring-4 ring-white/80 transition hover:bg-white/20 disabled:opacity-40"
          style={{ height: 72, width: 72 }}
          aria-label="Capture photo"
        >
          {busy ? <Loader2 className="h-7 w-7 animate-spin text-white" /> : <Circle className="h-10 w-10 fill-white text-white" />}
        </button>

        {/* spacer to balance the flip button */}
        <span className="h-11 w-11" />
      </div>
    </motion.div>
  );
}
