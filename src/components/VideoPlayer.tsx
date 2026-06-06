"use client";

import { useEffect, useRef, useState } from "react";
import { Play, Lock, Loader2 } from "lucide-react";
import { DRIFT_THRESHOLD, HEARTBEAT_MS, expectedPosition } from "@/lib/sync";

export interface RemoteState {
  position: number;
  isPlaying: boolean;
  receivedAt: number; // performance.now() when this state landed locally
}

interface Props {
  streamUrl: string;
  isHost: boolean;
  initialPosition?: number;
  /** Host only: called whenever local playback state changes / heartbeats. */
  onState?: (position: number, isPlaying: boolean) => void;
  /** Guest only: latest authoritative state from the host. */
  remoteState?: RemoteState | null;
}

export default function VideoPlayer({
  streamUrl,
  isHost,
  initialPosition = 0,
  onState,
  remoteState,
}: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const remoteRef = useRef<RemoteState | null>(null);
  const [joined, setJoined] = useState(isHost); // guests must click to start
  const [waiting, setWaiting] = useState(!isHost);

  // ── HOST: broadcast state on events + heartbeat ──────────────────────────
  useEffect(() => {
    if (!isHost) return;
    const v = videoRef.current;
    if (!v || !onState) return;

    const emit = () => onState(v.currentTime, !v.paused);

    v.addEventListener("play", emit);
    v.addEventListener("pause", emit);
    v.addEventListener("seeked", emit);
    v.addEventListener("loadedmetadata", emit);

    const hb = setInterval(emit, HEARTBEAT_MS);

    const onLoaded = () => {
      if (initialPosition > 0) v.currentTime = initialPosition;
    };
    v.addEventListener("loadedmetadata", onLoaded);

    return () => {
      v.removeEventListener("play", emit);
      v.removeEventListener("pause", emit);
      v.removeEventListener("seeked", emit);
      v.removeEventListener("loadedmetadata", emit);
      v.removeEventListener("loadedmetadata", onLoaded);
      clearInterval(hb);
    };
  }, [isHost, onState, initialPosition]);

  // ── GUEST: keep latest remote state in a ref ─────────────────────────────
  useEffect(() => {
    if (isHost) return;
    if (remoteState) {
      remoteRef.current = remoteState;
      setWaiting(false);
    }
  }, [remoteState, isHost]);

  // ── GUEST: apply remote state + correct drift on an interval ─────────────
  useEffect(() => {
    if (isHost) return;
    const v = videoRef.current;
    if (!v) return;

    const apply = () => {
      const st = remoteRef.current;
      if (!st) return;
      const target = expectedPosition(st, st.receivedAt, performance.now());
      if (Number.isFinite(target) && Math.abs(v.currentTime - target) > DRIFT_THRESHOLD) {
        try {
          v.currentTime = target;
        } catch {}
      }
      if (joined) {
        if (st.isPlaying && v.paused) v.play().catch(() => {});
        else if (!st.isPlaying && !v.paused) v.pause();
      }
    };

    const t = setInterval(apply, 1000);
    apply();
    return () => clearInterval(t);
  }, [isHost, joined]);

  function guardGuestSeek() {
    const v = videoRef.current;
    const st = remoteRef.current;
    if (!v || !st) return;
    const target = expectedPosition(st, st.receivedAt, performance.now());
    if (Number.isFinite(target) && Math.abs(v.currentTime - target) > DRIFT_THRESHOLD) {
      v.currentTime = target;
    }
  }

  function guestStart() {
    const v = videoRef.current;
    if (!v) return;
    setJoined(true);
    const st = remoteRef.current;
    if (st) {
      const target = expectedPosition(st, st.receivedAt, performance.now());
      if (Number.isFinite(target)) v.currentTime = target;
      if (st.isPlaying) v.play().catch(() => {});
    } else {
      v.play().catch(() => {});
    }
  }

  return (
    <div className="relative h-full w-full overflow-hidden rounded-2xl bg-black ring-1 ring-white/10">
      <video
        ref={videoRef}
        src={streamUrl}
        controls={isHost}
        playsInline
        onSeeked={isHost ? undefined : guardGuestSeek}
        className="absolute inset-0 h-full w-full object-contain"
      />

      {/* Guest opt-in overlay (needed for browser autoplay policies) */}
      {!isHost && !joined && (
        <button
          onClick={guestStart}
          className="group absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black/70 text-white backdrop-blur-sm transition"
        >
          <span className="flex h-20 w-20 items-center justify-center rounded-full bg-accent/90 shadow-lg shadow-accent/30 transition group-hover:scale-105">
            <Play className="h-9 w-9 translate-x-0.5 fill-white" />
          </span>
          <span className="text-lg font-semibold">Tap to join the watch party</span>
          <span className="text-sm text-zinc-300">
            You&apos;ll sync to the host automatically
          </span>
        </button>
      )}

      {/* Guest waiting-for-host */}
      {!isHost && joined && waiting && (
        <div className="absolute left-1/2 top-4 flex -translate-x-1/2 items-center gap-2 rounded-full bg-black/70 px-4 py-1.5 text-sm text-zinc-200 backdrop-blur">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Waiting for the host to start…
        </div>
      )}

      {/* Guest synced badge */}
      {!isHost && joined && !waiting && (
        <div className="pointer-events-none absolute bottom-3 left-3 flex items-center gap-1.5 rounded-full bg-black/60 px-3 py-1 text-xs text-zinc-200 backdrop-blur">
          <Lock className="h-3 w-3" />
          Synced to host
        </div>
      )}
    </div>
  );
}
