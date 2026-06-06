"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import type { RealtimeChannel } from "@supabase/supabase-js";
import {
  ArrowLeft, Crown, Eye, Copy, Check, MessagesSquare,
  PowerOff, Loader2, Film, X,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { getSupabase } from "@/lib/supabaseClient";
import { getNickname, getUserId } from "@/lib/identity";
import { channelName, EVT } from "@/lib/sync";
import VideoPlayer, { RemoteState } from "@/components/VideoPlayer";
import Chat from "@/components/Chat";
import PresenceList, { Member } from "@/components/PresenceList";
import { FloatingReactions, ReactionBar, Float } from "@/components/Reactions";

interface Room {
  id: string;
  code: string;
  host_id: string;
  movie_id: string | null;
  position: number;
  is_playing: boolean;
}

export default function RoomPage() {
  const router = useRouter();
  const params = useParams<{ code: string }>();
  const code = (params.code || "").toUpperCase();

  const [me, setMe] = useState<{ id: string; name: string } | null>(null);
  const [room, setRoom] = useState<Room | null>(null);
  const [movieTitle, setMovieTitle] = useState("");
  const [status, setStatus] = useState<"loading" | "ready" | "notfound" | "error">("loading");
  const [errMsg, setErrMsg] = useState("");

  const [members, setMembers] = useState<Member[]>([]);
  const [remoteState, setRemoteState] = useState<RemoteState | null>(null);
  const [floats, setFloats] = useState<Float[]>([]);
  const [copied, setCopied] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [chatOpenMobile, setChatOpenMobile] = useState(false);

  const channelRef = useRef<RealtimeChannel | null>(null);
  const hostStateRef = useRef<{ position: number; isPlaying: boolean }>({ position: 0, isPlaying: false });
  const lastPersistRef = useRef(0);

  const isHost = !!(me && room && me.id === room.host_id);

  // ── Identity gate ────────────────────────────────────────────────────────
  useEffect(() => {
    const name = getNickname();
    if (!name) {
      router.replace(`/?join=${code}`);
      return;
    }
    setMe({ id: getUserId(), name });
  }, [code, router]);

  // ── Load the room ────────────────────────────────────────────────────────
  useEffect(() => {
    if (!me) return;
    let active = true;
    (async () => {
      try {
        const supabase = getSupabase();
        const { data, error } = await supabase.from("rooms").select("*").eq("code", code).maybeSingle();
        if (error) throw error;
        if (!active) return;
        if (!data) {
          setStatus("notfound");
          return;
        }
        setRoom(data as Room);
        hostStateRef.current = { position: data.position, isPlaying: data.is_playing };
        if (data.movie_id) {
          const { data: mv } = await supabase.from("movies").select("title").eq("id", data.movie_id).maybeSingle();
          if (active && mv) setMovieTitle(mv.title);
        }
        setStatus("ready");
      } catch (e: any) {
        if (!active) return;
        setErrMsg(e?.message || "Failed to load room");
        setStatus("error");
      }
    })();
    return () => {
      active = false;
    };
  }, [me, code]);

  const addFloat = useCallback((emoji: string) => {
    const id = (typeof crypto !== "undefined" && crypto.randomUUID?.()) || `${Date.now()}-${Math.random()}`;
    const left = 8 + Math.random() * 84;
    setFloats((prev) => [...prev, { id, emoji, left }]);
    setTimeout(() => setFloats((prev) => prev.filter((f) => f.id !== id)), 2400);
  }, []);

  // ── Realtime channel: presence + sync + reactions + end ──────────────────
  useEffect(() => {
    if (!me || !room) return;
    const supabase = getSupabase();
    const meIsHost = me.id === room.host_id;

    const channel = supabase.channel(channelName(code), {
      config: { broadcast: { self: true }, presence: { key: me.id } },
    });

    channel.on("broadcast", { event: EVT.state }, ({ payload }) => {
      if (meIsHost) return;
      setRemoteState({ position: payload.position, isPlaying: payload.isPlaying, receivedAt: performance.now() });
    });

    channel.on("broadcast", { event: EVT.reaction }, ({ payload }) => addFloat(payload.emoji));

    channel.on("broadcast", { event: EVT.end }, () => {
      // Host ended the party → everyone home.
      router.replace("/?ended=1");
    });

    channel.on("presence", { event: "sync" }, () => {
      const stateObj = channel.presenceState() as Record<string, any[]>;
      const list: Member[] = [];
      const seen = new Set<string>();
      for (const key of Object.keys(stateObj)) {
        for (const meta of stateObj[key]) {
          if (meta?.id && !seen.has(meta.id)) {
            seen.add(meta.id);
            list.push({ id: meta.id, name: meta.name, isHost: !!meta.isHost });
          }
        }
      }
      list.sort((a, b) => Number(b.isHost) - Number(a.isHost));
      setMembers(list);
    });

    channel.on("presence", { event: "join" }, () => {
      if (!meIsHost) return;
      channel.send({
        type: "broadcast",
        event: EVT.state,
        payload: { ...hostStateRef.current, movieId: room.movie_id },
      });
    });

    channel.subscribe((s) => {
      if (s === "SUBSCRIBED") channel.track({ id: me.id, name: me.name, isHost: meIsHost });
    });

    channelRef.current = channel;
    return () => {
      supabase.removeChannel(channel);
      channelRef.current = null;
    };
  }, [me, room, code, addFloat, router]);

  // ── Host: broadcast + persist playback state ─────────────────────────────
  const onHostState = useCallback(
    (position: number, isPlaying: boolean) => {
      hostStateRef.current = { position, isPlaying };
      channelRef.current?.send({
        type: "broadcast",
        event: EVT.state,
        payload: { position, isPlaying, movieId: room?.movie_id ?? null },
      });
      const now = Date.now();
      if (now - lastPersistRef.current > 4000 && room) {
        lastPersistRef.current = now;
        getSupabase().from("rooms").update({ position, is_playing: isPlaying }).eq("id", room.id).then(() => {});
      }
    },
    [room]
  );

  function sendReaction(emoji: string) {
    if (!me) return;
    channelRef.current?.send({ type: "broadcast", event: EVT.reaction, payload: { emoji, from: me.id, name: me.name } });
  }

  function copyCode() {
    navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  }

  async function endParty() {
    // Tell everyone, delete the room, then go home.
    channelRef.current?.send({ type: "broadcast", event: EVT.end, payload: {} });
    if (room) {
      try {
        await getSupabase().from("rooms").delete().eq("id", room.id);
      } catch {}
    }
    router.replace("/");
  }

  // ── Non-ready states ─────────────────────────────────────────────────────
  if (status === "loading") {
    return (
      <Centered>
        <Loader2 className="mx-auto mb-3 h-7 w-7 animate-spin text-accent" />
        <p className="text-zinc-400">Joining room…</p>
      </Centered>
    );
  }
  if (status === "notfound") {
    return (
      <Centered>
        <p className="mb-3 text-lg">Room <b className="font-mono tracking-widest text-accent">{code}</b> doesn&apos;t exist.</p>
        <p className="mb-5 text-sm text-zinc-500">It may have ended, or the code is wrong.</p>
        <HomeButton />
      </Centered>
    );
  }
  if (status === "error") {
    return (
      <Centered>
        <p className="mb-4 text-red-300">{errMsg}</p>
        <HomeButton />
      </Centered>
    );
  }

  const streamUrl = room?.movie_id ? `/api/stream/${room.movie_id}` : "";

  return (
    <main className="bg-ambient flex h-dvh flex-col overflow-hidden">
      {/* ── Header ── */}
      <header className="z-10 flex shrink-0 items-center justify-between gap-3 border-b border-white/10 px-3 py-2.5 sm:px-4">
        <div className="flex min-w-0 items-center gap-3">
          <Link
            href="/"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-zinc-400 ring-1 ring-white/10 transition hover:bg-white/5 hover:text-white"
            aria-label="Leave"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-zinc-500">
              <Film className="h-3 w-3" /> Now watching
            </div>
            <h1 className="truncate text-sm font-semibold sm:text-base">{movieTitle || "Watch party"}</h1>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            onClick={copyCode}
            className="flex items-center gap-2 rounded-xl bg-white/[0.05] px-3 py-1.5 text-sm ring-1 ring-white/10 transition hover:bg-white/10"
            title="Copy room code"
          >
            <span className="hidden text-xs text-zinc-400 sm:inline">Code</span>
            <span className="font-mono text-base font-semibold tracking-[0.2em] text-accent">{code}</span>
            {copied ? <Check className="h-4 w-4 text-green-400" /> : <Copy className="h-4 w-4 text-zinc-400" />}
          </button>

          <span
            className={`hidden items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium ring-1 sm:flex ${
              isHost ? "bg-amber-400/10 text-amber-300 ring-amber-400/20" : "bg-white/[0.05] text-zinc-300 ring-white/10"
            }`}
          >
            {isHost ? <Crown className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            {isHost ? "Host" : "Guest"}
          </span>

          {isHost ? (
            <button
              onClick={() => setConfirmEnd(true)}
              className="flex items-center gap-1.5 rounded-xl bg-red-500/15 px-3 py-1.5 text-sm font-medium text-red-300 ring-1 ring-red-500/25 transition hover:bg-red-500/25"
            >
              <PowerOff className="h-4 w-4" />
              <span className="hidden sm:inline">End</span>
            </button>
          ) : (
            <Link
              href="/"
              className="flex items-center gap-1.5 rounded-xl bg-white/[0.05] px-3 py-1.5 text-sm text-zinc-300 ring-1 ring-white/10 transition hover:bg-white/10"
            >
              <X className="h-4 w-4" />
              <span className="hidden sm:inline">Leave</span>
            </Link>
          )}
        </div>
      </header>

      {/* ── Body ── */}
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-3 lg:flex-row">
        {/* Video column */}
        <section className="flex min-h-0 shrink-0 flex-col gap-3 lg:flex-1">
          <div className="relative aspect-video w-full lg:aspect-auto lg:min-h-0 lg:flex-1">
            {streamUrl ? (
              <VideoPlayer
                streamUrl={streamUrl}
                isHost={isHost}
                initialPosition={room?.position ?? 0}
                onState={isHost ? onHostState : undefined}
                remoteState={isHost ? null : remoteState}
              />
            ) : (
              <div className="glass flex h-full w-full items-center justify-center rounded-2xl text-zinc-400">
                No movie selected for this room.
              </div>
            )}
            <FloatingReactions floats={floats} />
          </div>

          {/* Controls row: reactions + presence */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
            <ReactionBar onReact={sendReaction} />
            <div className="hidden sm:block">
              <PresenceList members={members} />
            </div>
          </div>
        </section>

        {/* Chat — desktop sidebar; on mobile a collapsible panel that fills the rest */}
        <aside
          className={`glass flex min-h-0 flex-col overflow-hidden rounded-2xl lg:w-[340px] lg:shrink-0 ${
            chatOpenMobile ? "flex-1" : "h-12 shrink-0 lg:h-auto lg:flex-1"
          }`}
        >
          <button
            onClick={() => setChatOpenMobile((o) => !o)}
            className="flex shrink-0 items-center justify-between border-b border-white/10 px-4 py-3 text-sm font-semibold lg:pointer-events-none"
          >
            <span className="flex items-center gap-2">
              <MessagesSquare className="h-4 w-4 text-accent" /> Chat
              <span className="rounded-full bg-white/10 px-1.5 text-xs text-zinc-400">{members.length}</span>
            </span>
            <span className="text-xs text-zinc-500 lg:hidden">{chatOpenMobile ? "Hide" : "Show"}</span>
          </button>
          <div className={`min-h-0 flex-1 ${chatOpenMobile ? "flex" : "hidden lg:flex"}`}>
            {room && me && (
              <div className="flex min-h-0 w-full flex-col">
                <Chat roomId={room.id} userId={me.id} userName={me.name} />
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* ── End-party confirm modal ── */}
      <AnimatePresence>
        {confirmEnd && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
            onClick={() => setConfirmEnd(false)}
          >
            <motion.div
              initial={{ scale: 0.95, y: 10 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, opacity: 0 }}
              onClick={(e) => e.stopPropagation()}
              className="glass w-full max-w-sm rounded-2xl p-6 text-center"
            >
              <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-red-500/15 text-red-300">
                <PowerOff className="h-6 w-6" />
              </div>
              <h3 className="text-lg font-semibold">End the watch party?</h3>
              <p className="mt-1 text-sm text-zinc-400">Everyone will be returned to the home page and the room will close.</p>
              <div className="mt-5 flex gap-3">
                <button
                  onClick={() => setConfirmEnd(false)}
                  className="flex-1 rounded-xl bg-white/[0.05] py-2.5 text-sm font-medium ring-1 ring-white/10 transition hover:bg-white/10"
                >
                  Cancel
                </button>
                <button
                  onClick={endParty}
                  className="flex-1 rounded-xl bg-red-500 py-2.5 text-sm font-semibold text-white transition hover:bg-red-600"
                >
                  End party
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </main>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <main className="bg-ambient flex h-dvh items-center justify-center px-6 text-center">
      <div>{children}</div>
    </main>
  );
}

function HomeButton() {
  return (
    <Link
      href="/"
      className="inline-flex items-center gap-2 rounded-xl bg-accent px-5 py-2.5 text-sm font-semibold text-white transition hover:opacity-90"
    >
      <ArrowLeft className="h-4 w-4" /> Back home
    </Link>
  );
}
