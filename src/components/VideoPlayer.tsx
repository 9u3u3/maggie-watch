"use client";

import { useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Play, Lock, Loader2, Languages, Check, Captions } from "lucide-react";
import { DRIFT_THRESHOLD, HEARTBEAT_MS, expectedPosition } from "@/lib/sync";

export interface RemoteState {
  position: number;
  isPlaying: boolean;
  receivedAt: number; // performance.now() when this state landed locally
}

export interface AudioOption {
  i: number;
  label: string;
}

export interface SubtitleOption {
  i: number;
  label: string;
  lang?: string | null;
  src: string; // WebVTT URL, e.g. /api/subtitles/<movieId>?s=<i>
}

interface Props {
  streamUrl: string;
  isHost: boolean;
  initialPosition?: number;
  /** Host only: called whenever local playback state changes / heartbeats. */
  onState?: (position: number, isPlaying: boolean) => void;
  /** Guest only: latest authoritative state from the host. */
  remoteState?: RemoteState | null;
  /** Dual-audio: available tracks + the room's current selection. */
  audioTracks?: AudioOption[];
  audioTrack?: number;
  /** Switch the shared audio track for the whole room. */
  onAudioChange?: (track: number) => void;
  /** Subtitles: available WebVTT tracks (each viewer picks their own). */
  subtitles?: SubtitleOption[];
}

function buildSrc(streamUrl: string, track: number): string {
  return track > 0 ? `${streamUrl}?a=${track}` : streamUrl;
}

export default function VideoPlayer({
  streamUrl,
  isHost,
  initialPosition = 0,
  onState,
  remoteState,
  audioTracks,
  audioTrack = 0,
  onAudioChange,
  subtitles,
}: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const remoteRef = useRef<RemoteState | null>(null);
  const swappingRef = useRef(false); // true while an audio-track src swap is in flight
  const loadedOnceRef = useRef(false);
  const [joined, setJoined] = useState(isHost); // guests must click to start
  const [waiting, setWaiting] = useState(!isHost);
  const [menuOpen, setMenuOpen] = useState(false);
  const [subMenuOpen, setSubMenuOpen] = useState(false);
  // Which subtitle track this viewer has on — a personal, local choice
  // (null = off). Unlike audio, subtitles are NOT synced across the room.
  const [activeSub, setActiveSub] = useState<number | null>(null);

  const hasMultiAudio = !!audioTracks && audioTracks.length > 1;
  const hasSubs = !!subtitles && subtitles.length > 0;

  // ── Load the right source + swap it when the audio track changes ─────────
  // Browsers reset the element on a src change, so we save the playhead + play
  // state and restore them once the new rendition's metadata is ready. We mark
  // `swappingRef` so neither the host broadcast nor the guest drift-corrector
  // act on the transient currentTime=0 mid-swap.
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;

    const firstLoad = !loadedOnceRef.current;
    const resumeAt = firstLoad ? (isHost ? initialPosition : 0) : v.currentTime;
    const wasPlaying = firstLoad ? false : !v.paused;

    swappingRef.current = true;
    v.src = buildSrc(streamUrl, audioTrack);
    v.load();

    const onMeta = () => {
      if (resumeAt > 0 && Number.isFinite(resumeAt)) {
        try { v.currentTime = resumeAt; } catch {}
      }
      if (wasPlaying) v.play().catch(() => {});
      swappingRef.current = false;
      loadedOnceRef.current = true;
    };
    v.addEventListener("loadedmetadata", onMeta, { once: true });
    return () => v.removeEventListener("loadedmetadata", onMeta);
  }, [streamUrl, audioTrack, isHost, initialPosition]);

  // ── Subtitles: show the chosen track, hide the rest ──────────────────────
  // The <track> elements below become entries in video.textTracks in document
  // order (same order as `subtitles`). We drive them imperatively because the
  // browser owns rendering — React only declares the tracks. We re-apply on
  // loadedmetadata so a language/audio src-swap doesn't wipe the caption.
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;

    const apply = () => {
      const tt = v.textTracks;
      for (let idx = 0; idx < tt.length; idx++) {
        const opt = subtitles?.[idx];
        tt[idx].mode = opt && opt.i === activeSub ? "showing" : "disabled";
      }
    };

    apply();
    v.addEventListener("loadedmetadata", apply);
    return () => v.removeEventListener("loadedmetadata", apply);
  }, [subtitles, activeSub]);

  // ── HOST: broadcast state on events + heartbeat ──────────────────────────
  useEffect(() => {
    if (!isHost) return;
    const v = videoRef.current;
    if (!v || !onState) return;

    const emit = () => {
      if (swappingRef.current) return; // ignore the transient 0 during a swap
      onState(v.currentTime, !v.paused);
    };

    v.addEventListener("play", emit);
    v.addEventListener("pause", emit);
    v.addEventListener("seeked", emit);
    v.addEventListener("loadedmetadata", emit);

    const hb = setInterval(emit, HEARTBEAT_MS);

    return () => {
      v.removeEventListener("play", emit);
      v.removeEventListener("pause", emit);
      v.removeEventListener("seeked", emit);
      v.removeEventListener("loadedmetadata", emit);
      clearInterval(hb);
    };
  }, [isHost, onState]);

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
      if (swappingRef.current) return; // don't fight an in-flight audio swap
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
    if (swappingRef.current) return;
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

  const currentLabel =
    audioTracks?.find((t) => t.i === audioTrack)?.label ?? "Audio";
  const currentSubLabel =
    activeSub === null
      ? "Subtitles"
      : subtitles?.find((s) => s.i === activeSub)?.label ?? "Subtitles";

  return (
    <div className="relative h-full w-full overflow-hidden rounded-2xl bg-black ring-1 ring-white/10">
      <video
        ref={videoRef}
        controls={isHost}
        playsInline
        onSeeked={isHost ? undefined : guardGuestSeek}
        className="absolute inset-0 h-full w-full object-contain"
      >
        {subtitles?.map((s) => (
          <track
            key={s.i}
            kind="subtitles"
            src={s.src}
            label={s.label}
            srcLang={s.lang || undefined}
          />
        ))}
      </video>

      {/* Top-right controls: subtitles (personal) + audio language (synced) */}
      {(hasSubs || hasMultiAudio) && (
        <div className="absolute right-3 top-3 z-10 flex items-center gap-2">
          {/* Subtitles / captions switcher — each viewer picks their own */}
          {hasSubs && (
            <div className="relative">
              <button
                onClick={() => { setSubMenuOpen((o) => !o); setMenuOpen(false); }}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ring-1 backdrop-blur transition ${
                  activeSub !== null
                    ? "bg-accent/80 text-black ring-white/20 hover:bg-accent"
                    : "bg-black/60 text-white ring-white/15 hover:bg-black/80"
                }`}
                title="Subtitles"
              >
                <Captions className="h-4 w-4" />
                <span className="hidden sm:inline">{currentSubLabel}</span>
              </button>

              <AnimatePresence>
                {subMenuOpen && (
                  <>
                    <div className="fixed inset-0 z-10" onClick={() => setSubMenuOpen(false)} />
                    <motion.div
                      initial={{ opacity: 0, y: -6, scale: 0.97 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: -6, scale: 0.97 }}
                      transition={{ duration: 0.14 }}
                      className="absolute right-0 z-20 mt-1.5 w-48 overflow-hidden rounded-xl bg-panel/95 p-1 shadow-xl ring-1 ring-white/10 backdrop-blur"
                    >
                      <div className="px-3 pb-1 pt-1.5 text-[10px] uppercase tracking-wider text-zinc-500">
                        Subtitles · just for you
                      </div>
                      <button
                        onClick={() => { setSubMenuOpen(false); setActiveSub(null); }}
                        className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm text-zinc-200 transition hover:bg-white/10"
                      >
                        <span className="truncate">Off</span>
                        {activeSub === null && <Check className="h-4 w-4 shrink-0 text-accent" />}
                      </button>
                      {subtitles!.map((s) => (
                        <button
                          key={s.i}
                          onClick={() => { setSubMenuOpen(false); setActiveSub(s.i); }}
                          className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm text-zinc-200 transition hover:bg-white/10"
                        >
                          <span className="truncate">{s.label}</span>
                          {activeSub === s.i && <Check className="h-4 w-4 shrink-0 text-accent" />}
                        </button>
                      ))}
                    </motion.div>
                  </>
                )}
              </AnimatePresence>
            </div>
          )}

          {/* Audio / language switcher (dual-audio movies only) */}
          {hasMultiAudio && (
            <div className="relative">
              <button
                onClick={() => { setMenuOpen((o) => !o); setSubMenuOpen(false); }}
                className="flex items-center gap-1.5 rounded-lg bg-black/60 px-3 py-1.5 text-xs font-medium text-white ring-1 ring-white/15 backdrop-blur transition hover:bg-black/80"
                title="Audio language"
              >
                <Languages className="h-4 w-4" />
                <span className="max-w-[8rem] truncate">{currentLabel}</span>
              </button>

              <AnimatePresence>
                {menuOpen && (
                  <>
                    <div className="fixed inset-0 z-10" onClick={() => setMenuOpen(false)} />
                    <motion.div
                      initial={{ opacity: 0, y: -6, scale: 0.97 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: -6, scale: 0.97 }}
                      transition={{ duration: 0.14 }}
                      className="absolute right-0 z-20 mt-1.5 w-48 overflow-hidden rounded-xl bg-panel/95 p-1 shadow-xl ring-1 ring-white/10 backdrop-blur"
                    >
                      <div className="px-3 pb-1 pt-1.5 text-[10px] uppercase tracking-wider text-zinc-500">
                        Audio · synced for everyone
                      </div>
                      {audioTracks!.map((t) => (
                        <button
                          key={t.i}
                          onClick={() => {
                            setMenuOpen(false);
                            if (t.i !== audioTrack) onAudioChange?.(t.i);
                          }}
                          className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm text-zinc-200 transition hover:bg-white/10"
                        >
                          <span className="truncate">{t.label}</span>
                          {t.i === audioTrack && <Check className="h-4 w-4 shrink-0 text-accent" />}
                        </button>
                      ))}
                    </motion.div>
                  </>
                )}
              </AnimatePresence>
            </div>
          )}
        </div>
      )}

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
