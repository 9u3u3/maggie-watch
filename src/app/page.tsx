"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Popcorn, Crown, LogIn, Library, Info, Loader2, Flag } from "lucide-react";
import { getSupabase } from "@/lib/supabaseClient";
import { getNickname, setNickname, getUserId } from "@/lib/identity";

interface Movie {
  id: string;
  title: string;
  duration: number | null;
}

function genCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  for (let i = 0; i < 6; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

export default function Home() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [movies, setMovies] = useState<Movie[]>([]);
  const [movieId, setMovieId] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ended, setEnded] = useState(false);

  useEffect(() => {
    setName(getNickname());
    const params = new URLSearchParams(window.location.search);
    if (params.get("join")) setJoinCode((params.get("join") || "").toUpperCase());
    if (params.get("ended")) setEnded(true);
    fetch("/api/movies")
      .then((r) => r.json())
      .then((d) => {
        setMovies(d.movies ?? []);
        if (d.movies?.[0]) setMovieId(d.movies[0].id);
      })
      .catch(() => {});
  }, []);

  function persistName(): boolean {
    if (!name.trim()) {
      setError("Pick a nickname first.");
      return false;
    }
    setNickname(name);
    setError("");
    return true;
  }

  async function createRoom() {
    if (!persistName()) return;
    if (!movieId) {
      setError("Convert and pick a movie first (see Library).");
      return;
    }
    setBusy(true);
    try {
      const supabase = getSupabase();
      const codeVal = genCode();
      const { error } = await supabase.from("rooms").insert({
        code: codeVal,
        host_id: getUserId(),
        host_name: name.trim(),
        movie_id: movieId,
        position: 0,
        is_playing: false,
      });
      if (error) throw error;
      router.push(`/room/${codeVal}`);
    } catch (e: any) {
      setError(e?.message || "Could not create room");
      setBusy(false);
    }
  }

  async function createF1Room() {
    if (!persistName()) return;
    setBusy(true);
    try {
      const supabase = getSupabase();
      const codeVal = genCode();
      const { error } = await supabase.from("rooms").insert({
        code: codeVal,
        host_id: getUserId(),
        host_name: name.trim(),
        kind: "f1",
        movie_id: null,
        position: 0,
        is_playing: false,
      });
      if (error) throw error;
      router.push(`/room/${codeVal}`);
    } catch (e: any) {
      setError(e?.message || "Could not start F1 room");
      setBusy(false);
    }
  }

  function joinRoom() {
    if (!persistName()) return;
    const codeVal = joinCode.trim().toUpperCase();
    if (codeVal.length < 4) {
      setError("Enter the room code your friend shared.");
      return;
    }
    router.push(`/room/${codeVal}`);
  }

  return (
    <main className="bg-ambient flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-3xl">
        <header className="mb-8 text-center">
          <div className="mb-3 inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-accent/15 text-accent ring-1 ring-accent/30">
            <Popcorn className="h-7 w-7" />
          </div>
          <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">MaggieWatch</h1>
          <p className="mt-2 text-zinc-400">Stream a local movie and watch it in perfect sync with friends.</p>
        </header>

        {ended && (
          <div className="mb-6 flex items-center gap-2 rounded-xl bg-amber-400/10 px-4 py-3 text-sm text-amber-200 ring-1 ring-amber-400/20">
            <Info className="h-4 w-4 shrink-0" /> The host ended the watch party.
          </div>
        )}

        <div className="glass mb-6 rounded-2xl p-5">
          <label className="block text-xs font-medium uppercase tracking-wider text-zinc-400">Your nickname</label>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Maggie"
            maxLength={32}
            className="mt-2 w-full rounded-xl bg-black/30 px-4 py-3 outline-none ring-1 ring-white/10 transition focus:ring-accent/60"
          />
        </div>

        <div className="grid gap-5 md:grid-cols-2">
          {/* Host */}
          <section className="glass flex flex-col rounded-2xl p-5">
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              <Crown className="h-5 w-5 text-amber-400" /> Host a room
            </h2>
            <p className="mt-1 text-sm text-zinc-400">Pick a converted movie and get a code to share.</p>

            {movies.length === 0 ? (
              <p className="mt-4 rounded-xl bg-black/30 p-3 text-sm text-zinc-400 ring-1 ring-white/10">
                No movies ready yet.{" "}
                <Link href="/library" className="text-accent underline">Go to Library</Link> to add one.
              </p>
            ) : (
              <select
                value={movieId}
                onChange={(e) => setMovieId(e.target.value)}
                className="mt-4 w-full rounded-xl bg-black/30 px-4 py-3 outline-none ring-1 ring-white/10 transition focus:ring-accent/60"
              >
                {movies.map((m) => (
                  <option key={m.id} value={m.id} className="bg-panel">{m.title}</option>
                ))}
              </select>
            )}

            <button
              onClick={createRoom}
              disabled={busy || movies.length === 0}
              className="mt-4 flex items-center justify-center gap-2 rounded-xl bg-accent px-4 py-3 font-semibold text-black transition hover:opacity-90 disabled:opacity-40"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Crown className="h-4 w-4" />}
              {busy ? "Creating…" : "Create room"}
            </button>
          </section>

          {/* Join */}
          <section className="glass flex flex-col rounded-2xl p-5">
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              <LogIn className="h-5 w-5 text-accent" /> Join a room
            </h2>
            <p className="mt-1 text-sm text-zinc-400">Enter the 6-character code from your friend.</p>
            <input
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
              onKeyDown={(e) => e.key === "Enter" && joinRoom()}
              placeholder="ABC123"
              maxLength={8}
              className="mt-4 w-full rounded-xl bg-black/30 px-4 py-3 text-center text-lg font-mono tracking-[0.4em] outline-none ring-1 ring-white/10 transition focus:ring-accent/60"
            />
            <button
              onClick={joinRoom}
              className="mt-4 flex items-center justify-center gap-2 rounded-xl bg-white/[0.06] px-4 py-3 font-semibold text-white ring-1 ring-white/10 transition hover:bg-white/10"
            >
              <LogIn className="h-4 w-4" /> Join
            </button>
          </section>
        </div>

        {/* Watch Formula 1 live — spins up a room with the F1 feed instead of a movie */}
        <section className="glass mt-5 flex flex-col items-center gap-3 rounded-2xl p-5 text-center sm:flex-row sm:text-left">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-red-500/15 text-red-400 ring-1 ring-red-500/30">
            <Flag className="h-6 w-6" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-semibold">Watch Formula 1 live</h2>
            <p className="mt-0.5 text-sm text-zinc-400">Start a room with the live F1 stream and watch the race in sync with friends.</p>
          </div>
          <button
            onClick={createF1Room}
            disabled={busy}
            className="flex w-full shrink-0 items-center justify-center gap-2 rounded-xl bg-red-500 px-5 py-3 font-semibold text-white transition hover:bg-red-600 disabled:opacity-40 sm:w-auto"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Flag className="h-4 w-4" />}
            {busy ? "Starting…" : "Watch F1"}
          </button>
        </section>

        {error && (
          <p className="mt-6 rounded-xl bg-red-500/10 p-3 text-center text-sm text-red-300 ring-1 ring-red-500/20">{error}</p>
        )}

        <footer className="mt-8 text-center">
          <Link href="/library" className="inline-flex items-center gap-2 text-sm text-zinc-400 transition hover:text-accent">
            <Library className="h-4 w-4" /> Manage movie library
          </Link>
        </footer>
      </div>
    </main>
  );
}
