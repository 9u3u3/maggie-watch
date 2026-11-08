"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Radio, Loader2, Volume2, VolumeX, RotateCw, WifiOff } from "lucide-react";

/**
 * F1 rooms don't stream a local file — they play a live HLS feed that we
 * resolve + proxy through our own server (see /api/f1). We can't embed the
 * source site's iframe directly because it serves a decoy "offline" stream to
 * any foreign embedder, so instead we drive a real <video> with hls.js.
 *
 * There's no host/guest playhead sync here: it's a live broadcast, so everyone
 * is already watching the same moment. We keep the surrounding watch-party UI
 * (chat, presence, reactions) intact.
 */
const SRC = "/api/f1";
const MAX_NET_RETRIES = 4;

export default function F1Player() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<any>(null);
  const retriesRef = useRef(0);
  const [status, setStatus] = useState<"loading" | "playing" | "offline">("loading");
  const [muted, setMuted] = useState(true);
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => {
    retriesRef.current = 0;
    setStatus("loading");
    setAttempt((a) => a + 1);
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let destroyed = false;
    setStatus("loading");
    retriesRef.current = 0;

    (async () => {
      // Safari / iOS play HLS natively — no hls.js needed.
      if (video.canPlayType("application/vnd.apple.mpegurl")) {
        video.src = SRC;
        video.play().catch(() => {});
        return;
      }

      const Hls = (await import("hls.js")).default;
      if (destroyed) return;
      if (!Hls.isSupported()) {
        setStatus("offline");
        return;
      }

      // NOT a low-latency (LL-HLS) stream — it uses normal ~6s segments. Leaving
      // lowLatencyMode on makes hls.js fire aggressive *blocking* playlist
      // reloads that get canceled/retried many times a second (the tunnel then
      // logs a flood of "context canceled"). Keep it off, and give the proxy
      // generous timeouts since it adds a hop.
      const hls = new Hls({
        lowLatencyMode: false,
        liveSyncDurationCount: 3,
        manifestLoadingTimeOut: 20000,
        manifestLoadingMaxRetry: 2,
        manifestLoadingRetryDelay: 1000,
        levelLoadingTimeOut: 20000,
        levelLoadingMaxRetry: 4,
        fragLoadingTimeOut: 30000,
      });
      hlsRef.current = hls;
      hls.loadSource(SRC);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => video.play().catch(() => {}));
      hls.on(Hls.Events.ERROR, (_evt: unknown, data: any) => {
        if (!data?.fatal) return;
        // Network/media blips on a live feed are common — recover a few times
        // before giving up and showing the offline card.
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && retriesRef.current < MAX_NET_RETRIES) {
          retriesRef.current += 1;
          setStatus("loading");
          hls.startLoad();
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
        } else {
          setStatus("offline");
          hls.destroy();
          hlsRef.current = null;
        }
      });
    })();

    return () => {
      destroyed = true;
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  }, [attempt]);

  function toggleMute() {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setMuted(video.muted);
    if (!video.muted) video.play().catch(() => {});
  }

  return (
    <div className="relative h-full w-full overflow-hidden rounded-2xl bg-black ring-1 ring-white/10">
      <video
        ref={videoRef}
        className="absolute inset-0 h-full w-full bg-black"
        playsInline
        autoPlay
        muted={muted}
        controls={status === "playing"}
        onPlaying={() => setStatus("playing")}
        onWaiting={() => setStatus((s) => (s === "offline" ? s : "loading"))}
        onClick={() => videoRef.current?.play().catch(() => {})}
      />

      {/* Live badge (only meaningful while actually playing) */}
      {status === "playing" && (
        <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-1.5 rounded-full bg-red-600/90 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-white shadow-lg">
          <Radio className="h-3 w-3 animate-pulse" /> Live
        </div>
      )}

      {/* Unmute nudge — browsers force muted autoplay, so offer a one-tap unmute */}
      {status === "playing" && muted && (
        <button
          onClick={toggleMute}
          className="absolute right-3 top-3 flex items-center gap-1.5 rounded-full bg-black/70 px-3 py-1.5 text-xs font-medium text-white ring-1 ring-white/20 backdrop-blur transition hover:bg-black/90"
        >
          <VolumeX className="h-4 w-4" /> Tap to unmute
        </button>
      )}
      {status === "playing" && !muted && (
        <button
          onClick={toggleMute}
          className="absolute right-3 top-3 flex h-9 w-9 items-center justify-center rounded-full bg-black/60 text-white ring-1 ring-white/20 backdrop-blur transition hover:bg-black/90"
          aria-label="Mute"
        >
          <Volume2 className="h-4 w-4" />
        </button>
      )}

      {/* Loading overlay */}
      {status === "loading" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-zinc-300">
          <Loader2 className="h-8 w-8 animate-spin text-red-400" />
          <p className="text-sm">Connecting to the live feed…</p>
        </div>
      )}

      {/* Offline overlay */}
      {status === "offline" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center text-zinc-300">
          <WifiOff className="h-8 w-8 text-zinc-500" />
          <p className="text-sm font-medium">Stream is offline right now.</p>
          <p className="max-w-xs text-xs text-zinc-500">
            The live feed usually appears ~15 minutes before a session starts.
          </p>
          <button
            onClick={retry}
            className="mt-1 flex items-center gap-2 rounded-xl bg-white/10 px-4 py-2 text-sm font-medium ring-1 ring-white/15 transition hover:bg-white/15"
          >
            <RotateCw className="h-4 w-4" /> Retry
          </button>
        </div>
      )}
    </div>
  );
}
