"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft, Clapperboard, CheckCircle2, RefreshCw, AlertTriangle,
  Wand2, Loader2, FileVideo,
} from "lucide-react";
import { motion } from "framer-motion";

interface SourceFile {
  name: string;
  size: number;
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
}

function fmtSize(bytes: number): string {
  const gb = bytes / 1e9;
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  return `${(bytes / 1e6).toFixed(0)} MB`;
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
          <code className="text-zinc-200">.mp4</code>…) into <code className="text-zinc-200">media/source/</code>, then click{" "}
          <b className="text-zinc-200">Convert</b>. Ready files can be hosted in a room.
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
                        <button
                          onClick={() => convert(f.name)}
                          className="flex items-center gap-2 rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-white transition hover:opacity-90"
                        >
                          <Wand2 className="h-4 w-4" /> Convert
                        </button>
                      )}
                      {m?.status === "ready" && (
                        <div className="flex items-center gap-2">
                          <span className="flex items-center gap-1.5 rounded-xl bg-green-500/15 px-3 py-2 text-sm text-green-300 ring-1 ring-green-500/20">
                            <CheckCircle2 className="h-4 w-4" /> Ready
                          </span>
                          <button
                            onClick={() => convert(f.name, true)}
                            className="flex h-9 w-9 items-center justify-center rounded-xl text-zinc-400 ring-1 ring-white/10 transition hover:bg-white/10 hover:text-white"
                            title="Re-convert (forces a full transcode)"
                          >
                            <RefreshCw className="h-4 w-4" />
                          </button>
                        </div>
                      )}
                      {busy && (
                        <span className="flex items-center gap-2 rounded-xl bg-amber-400/10 px-3 py-2 text-sm text-amber-300 ring-1 ring-amber-400/20">
                          <Loader2 className="h-4 w-4 animate-spin" />
                          {m!.mode === "validating"
                            ? "Validating…"
                            : `${m!.mode === "transcode" ? "Transcoding" : "Remuxing"} ${m!.progress}%`}
                        </span>
                      )}
                      {m?.status === "error" && (
                        <button
                          onClick={() => convert(f.name, true)}
                          className="flex items-center gap-2 rounded-xl bg-red-500/15 px-3 py-2 text-sm text-red-300 ring-1 ring-red-500/20"
                          title={m.error || "Error"}
                        >
                          <AlertTriangle className="h-4 w-4" /> Retry
                        </button>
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
