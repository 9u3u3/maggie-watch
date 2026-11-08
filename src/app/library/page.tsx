"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft, Clapperboard, CheckCircle2, RefreshCw, AlertTriangle,
  Wand2, Loader2, FileVideo, Captions, Upload, Trash2, Zap, X,
} from "lucide-react";
import { motion } from "framer-motion";

interface SourceFile {
  name: string;
  size: number;
}
interface SubtitleTrack {
  i: number;
  label: string;
  source: "embedded" | "upload";
}
interface Movie {
  id: string;
  title: string;
  source_filename: string;
  status: "pending" | "converting" | "ready" | "error";
  progress: number;
  mode: string | null;
  duration: number | null;
  error: string | null;
  subtitle_tracks: SubtitleTrack[] | null;
}

function fmtSize(bytes: number): string {
  const gb = bytes / 1e9;
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  return `${(bytes / 1e6).toFixed(0)} MB`;
}

// Human-friendly "time remaining" string, e.g. "45s", "12m 30s", "1h 5m".
function formatEta(secs: number): string {
  if (!isFinite(secs) || secs <= 0) return "";
  const s = Math.round(secs);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export default function Library() {
  const [files, setFiles] = useState<SourceFile[]>([]);
  const [movies, setMovies] = useState<Movie[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [starting, setStarting] = useState<Record<string, boolean>>({});

  const refresh = useCallback(async () => {
    try {
      const [sf, st] = await Promise.all([
        fetch("/api/source-files").then((r) => r.json()),
        fetch("/api/convert/status").then((r) => r.json()),
      ]);
      setFiles(sf.files ?? []);
      setMovies(st.movies ?? []);
      setError(sf.error || st.error || "");
    } catch (e: any) {
      setError(e?.message || "Failed to load");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    const anyBusy = movies.some((m) => m.status === "converting" || m.status === "pending");
    if (!anyBusy && Object.keys(starting).length === 0) return;
    const t = setInterval(refresh, 1500);
    return () => clearInterval(t);
  }, [movies, starting, refresh]);

  // ── Estimated time remaining for in-progress conversions ─────────────────
  // We can't get an ETA from ffmpeg directly, so we derive it: remember the
  // progress% + timestamp when a job first appeared (the "baseline"), then
  // extrapolate the average rate to 100%. The baseline resets if progress jumps
  // backwards (e.g. a second encode pass restarts at 0%).
  const [etas, setEtas] = useState<Record<string, string>>({});
  const etaBaseRef = useRef<Record<string, { t0: number; p0: number }>>({});
  useEffect(() => {
    const now = Date.now();
    const next: Record<string, string> = {};
    for (const m of movies) {
      const busy = m.status === "converting" || m.status === "pending";
      if (!busy) { delete etaBaseRef.current[m.id]; continue; }
      const p = m.progress ?? 0;
      const base = etaBaseRef.current[m.id];
      if (!base || p < base.p0 - 1) { etaBaseRef.current[m.id] = { t0: now, p0: p }; continue; }
      const dp = p - base.p0;
      const dt = (now - base.t0) / 1000;
      if (dp > 0 && dt > 2 && p < 100) {
        next[m.id] = formatEta(((100 - p) * dt) / dp);
      }
    }
    setEtas(next);
  }, [movies]);

  async function convert(name: string, force = false) {
    setError("");
    setNotice("");
    setStarting((s) => ({ ...s, [name]: true }));
    try {
      const r = await fetch("/api/convert", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceFilename: name, force }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || `Convert failed (HTTP ${r.status})`);
      setNotice(
        d.status === "ready"
          ? `"${name}" is already converted and ready.`
          : `Conversion started for "${name}". Watch the progress below.`
      );
      await refresh();
    } catch (e: any) {
      setError(`${e?.message || "Convert failed"} — check your .env and that the Supabase schema is applied.`);
    } finally {
      setTimeout(
        () => setStarting((s) => { const n = { ...s }; delete n[name]; return n; }),
        4000
      );
    }
  }

  // Add a file as "direct play" — no ffmpeg, stream the raw source. The API
  // ffprobe-gates it: containers browsers can't demux (mkv/avi…) are refused
  // with a message nudging you to Convert instead.
  async function direct(name: string, force = false) {
    setError("");
    setNotice("");
    setStarting((s) => ({ ...s, [name]: true }));
    try {
      const r = await fetch("/api/direct", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceFilename: name, force }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || `Add failed (HTTP ${r.status})`);
      setNotice(
        d.level === "good"
          ? `"${name}" added for direct play — host it in a room. If it doesn't play, hit Transcode.`
          : `"${name}" added, but ${d.reason || "it may not play cleanly"} If it fails, hit Transcode.`
      );
      await refresh();
    } catch (e: any) {
      setError(e?.message || "Failed to add for direct play");
    } finally {
      setTimeout(
        () => setStarting((s) => { const n = { ...s }; delete n[name]; return n; }),
        4000
      );
    }
  }

  // Stop an in-flight conversion (kills ffmpeg on the server).
  const [cancelling, setCancelling] = useState<Record<string, boolean>>({});
  async function cancelConvert(movieId: string) {
    setError("");
    setNotice("");
    setCancelling((s) => ({ ...s, [movieId]: true }));
    try {
      const r = await fetch("/api/convert/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: movieId }),
      });
      const d = await r.json();
      if (!r.ok && r.status !== 409) throw new Error(d.error || "Cancel failed");
      // 409 / ok:false means the server had nothing running to kill — don't
      // claim we cancelled something we didn't.
      setNotice(d.ok ? "Conversion cancelled." : "That conversion had already stopped.");
      await refresh();
    } catch (e: any) {
      setError(e?.message || "Cancel failed");
    } finally {
      setCancelling((s) => { const n = { ...s }; delete n[movieId]; return n; });
    }
  }

  // Track which movie is mid-upload so we can show a spinner + disable input.
  const [subBusy, setSubBusy] = useState<Record<string, boolean>>({});

  async function uploadSub(movieId: string, file: File) {
    setError("");
    setNotice("");
    setSubBusy((s) => ({ ...s, [movieId]: true }));
    try {
      const fd = new FormData();
      fd.append("file", file);
      const r = await fetch(`/api/subtitles/${movieId}`, { method: "POST", body: fd });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || `Upload failed (HTTP ${r.status})`);
      setNotice(`Added subtitles to "${file.name}".`);
      await refresh();
    } catch (e: any) {
      setError(e?.message || "Subtitle upload failed");
    } finally {
      setSubBusy((s) => { const n = { ...s }; delete n[movieId]; return n; });
    }
  }

  async function deleteSub(movieId: string, i: number) {
    setError("");
    try {
      const r = await fetch(`/api/subtitles/${movieId}?s=${i}`, { method: "DELETE" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || `Delete failed (HTTP ${r.status})`);
      await refresh();
    } catch (e: any) {
      setError(e?.message || "Failed to remove subtitle");
    }
  }

  const movieByName = new Map(movies.map((m) => [m.source_filename, m]));

  return (
    <main className="bg-ambient min-h-dvh px-4 py-10">
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35 }}
        className="mx-auto max-w-3xl"
      >
        <div className="mb-6 flex items-center justify-between">
          <h1 className="flex items-center gap-2 text-2xl font-bold">
            <Clapperboard className="h-6 w-6 text-accent" /> Movie Library
          </h1>
          <Link href="/" className="flex items-center gap-1.5 text-sm text-zinc-400 transition hover:text-accent">
            <ArrowLeft className="h-4 w-4" /> Home
          </Link>
        </div>

        <p className="glass mb-6 rounded-2xl p-4 text-sm text-zinc-400">
          Drop downloaded movies (<code className="text-zinc-200">.mkv</code>, <code className="text-zinc-200">.avi</code>,{" "}
          <code className="text-zinc-200">.mp4</code>…) into <code className="text-zinc-200">media/source/</code>.{" "}
          <b className="text-zinc-200">Play directly</b> streams the raw file with no processing (great for{" "}
          <code className="text-zinc-200">.mp4</code>/<code className="text-zinc-200">.webm</code>); <b className="text-zinc-200">Convert</b>{" "}
          transcodes it to a browser-safe MP4 (needed for <code className="text-zinc-200">.mkv</code>/<code className="text-zinc-200">.avi</code>).
          Ready files can be hosted in a room.
        </p>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-zinc-500">
            <Loader2 className="h-5 w-5 animate-spin" /> Loading…
          </div>
        ) : files.length === 0 ? (
          <div className="glass flex flex-col items-center gap-3 rounded-2xl py-12 text-center text-zinc-400">
            <FileVideo className="h-10 w-10 opacity-40" />
            <p>No video files found in <code>media/source/</code>.<br />Add one and refresh.</p>
          </div>
        ) : (
          <ul className="space-y-3">
            {files.map((f) => {
              const m = movieByName.get(f.name);
              const busy = m?.status === "converting" || m?.status === "pending";
              return (
                <li key={f.name} className="glass rounded-2xl p-4">
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/[0.05] ring-1 ring-white/10">
                        <FileVideo className="h-5 w-5 text-zinc-400" />
                      </span>
                      <div className="min-w-0">
                        <p className="truncate font-medium">{f.name}</p>
                        <p className="text-xs text-zinc-500">{fmtSize(f.size)}</p>
                      </div>
                    </div>

                    <div className="shrink-0">
                      {!m && starting[f.name] && (
                        <span className="flex items-center gap-2 rounded-xl bg-amber-400/10 px-3 py-2 text-sm text-amber-300 ring-1 ring-amber-400/20">
                          <Loader2 className="h-4 w-4 animate-spin" /> Starting…
                        </span>
                      )}
                      {!m && !starting[f.name] && (
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => direct(f.name)}
                            className="flex items-center gap-2 rounded-xl bg-white/[0.06] px-4 py-2 text-sm font-semibold text-zinc-200 ring-1 ring-white/10 transition hover:bg-white/10"
                            title="Add without converting — streams the raw file. Best for .mp4/.webm."
                          >
                            <Zap className="h-4 w-4 text-accent" /> Play directly
                          </button>
                          <button
                            onClick={() => convert(f.name)}
                            className="flex items-center gap-2 rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-black transition hover:opacity-90"
                          >
                            <Wand2 className="h-4 w-4" /> Convert
                          </button>
                        </div>
                      )}
                      {m?.status === "ready" && (
                        <div className="flex items-center gap-2">
                          <span className="flex items-center gap-1.5 rounded-xl bg-green-500/15 px-3 py-2 text-sm text-green-300 ring-1 ring-green-500/20">
                            {m.mode === "direct" ? (
                              <><Zap className="h-4 w-4" /> Direct</>
                            ) : (
                              <><CheckCircle2 className="h-4 w-4" /> Ready</>
                            )}
                          </span>
                          {m.mode === "direct" ? (
                            <button
                              onClick={() => convert(f.name, true)}
                              className="flex items-center gap-1.5 rounded-xl px-3 py-2 text-sm text-zinc-300 ring-1 ring-white/10 transition hover:bg-white/10 hover:text-white"
                              title="Doesn't play right? Transcode it to a browser-safe MP4."
                            >
                              <Wand2 className="h-4 w-4" /> Transcode
                            </button>
                          ) : (
                            <button
                              onClick={() => convert(f.name, true)}
                              className="flex h-9 w-9 items-center justify-center rounded-xl text-zinc-400 ring-1 ring-white/10 transition hover:bg-white/10 hover:text-white"
                              title="Re-convert (forces a full transcode)"
                            >
                              <RefreshCw className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      )}
                      {busy && (
                        <div className="flex items-center gap-2">
                          <span className="flex items-center gap-2 rounded-xl bg-amber-400/10 px-3 py-2 text-sm text-amber-300 ring-1 ring-amber-400/20">
                            <Loader2 className="h-4 w-4 animate-spin" />
                            {m!.mode === "validating"
                              ? "Validating…"
                              : `${m!.mode === "transcode" ? "Transcoding" : "Remuxing"} ${m!.progress}%${
                                  etas[m!.id] ? ` · ~${etas[m!.id]} left` : ""
                                }`}
                          </span>
                          <button
                            onClick={() => cancelConvert(m!.id)}
                            disabled={!!cancelling[m!.id]}
                            className="flex h-9 w-9 items-center justify-center rounded-xl text-zinc-400 ring-1 ring-white/10 transition hover:bg-red-500/15 hover:text-red-300 disabled:opacity-50"
                            title="Cancel conversion"
                          >
                            {cancelling[m!.id] ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <X className="h-4 w-4" />
                            )}
                          </button>
                        </div>
                      )}
                      {m?.status === "error" && (
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => direct(f.name)}
                            className="flex items-center gap-2 rounded-xl bg-white/[0.06] px-4 py-2 text-sm font-semibold text-zinc-200 ring-1 ring-white/10 transition hover:bg-white/10"
                            title="Add without converting — streams the raw file. Best for .mp4/.webm."
                          >
                            <Zap className="h-4 w-4 text-accent" /> Play directly
                          </button>
                          <button
                            onClick={() => convert(f.name, true)}
                            className="flex items-center gap-2 rounded-xl bg-red-500/15 px-3 py-2 text-sm text-red-300 ring-1 ring-red-500/20"
                            title={m.error || "Error"}
                          >
                            <AlertTriangle className="h-4 w-4" /> Retry
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {busy && (
                    <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-black/40">
                      <motion.div
                        className="h-full rounded-full bg-accent"
                        animate={{ width: `${m!.progress}%` }}
                        transition={{ ease: "linear" }}
                      />
                    </div>
                  )}
                  {m?.status === "error" && m.error && (
                    <p className="mt-2 text-xs text-red-400">{m.error}</p>
                  )}

                  {/* ── Subtitles (ready movies only) ── */}
                  {m?.status === "ready" && (
                    <div className="mt-3 border-t border-white/10 pt-3">
                      <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-zinc-400">
                        <Captions className="h-3.5 w-3.5 text-accent" /> Subtitles
                      </div>

                      {m.subtitle_tracks && m.subtitle_tracks.length > 0 ? (
                        <ul className="mb-2 flex flex-wrap gap-2">
                          {m.subtitle_tracks.map((s) => (
                            <li
                              key={s.i}
                              className="flex items-center gap-1.5 rounded-lg bg-white/[0.05] py-1 pl-2.5 pr-1 text-xs text-zinc-300 ring-1 ring-white/10"
                            >
                              <span>{s.label}</span>
                              <span className="text-[10px] uppercase tracking-wide text-zinc-500">
                                {s.source === "upload" ? "uploaded" : "embedded"}
                              </span>
                              <button
                                onClick={() => deleteSub(m.id, s.i)}
                                className="flex h-5 w-5 items-center justify-center rounded text-zinc-500 transition hover:bg-red-500/20 hover:text-red-300"
                                title="Remove subtitle"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mb-2 text-xs text-zinc-500">No subtitles yet.</p>
                      )}

                      <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-white/[0.05] px-3 py-1.5 text-xs font-medium text-zinc-200 ring-1 ring-white/10 transition hover:bg-white/10">
                        {subBusy[m.id] ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Upload className="h-3.5 w-3.5" />
                        )}
                        {subBusy[m.id] ? "Uploading…" : "Add .srt / .vtt"}
                        <input
                          type="file"
                          accept=".srt,.vtt,text/vtt"
                          className="hidden"
                          disabled={!!subBusy[m.id]}
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) uploadSub(m.id, file);
                            e.target.value = ""; // allow re-selecting the same file
                          }}
                        />
                      </label>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {notice && (
          <p className="mt-6 rounded-xl bg-green-500/10 p-3 text-sm text-green-300 ring-1 ring-green-500/20">{notice}</p>
        )}
        {error && (
          <p className="mt-6 rounded-xl bg-red-500/10 p-3 text-sm text-red-300 ring-1 ring-red-500/20">{error}</p>
        )}
      </motion.div>
    </main>
  );
}
