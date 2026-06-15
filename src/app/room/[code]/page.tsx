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

  // Chat panel: hidden until opened; unread badge + popup notifications when closed.
  const [chatOpen, setChatOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [notes, setNotes] = useState<{ id: string; name: string; text: string }[]>([]);

  // Whether *I* am actively watching (tab focused) — shared via presence.
  const [watching, setWatching] = useState(true);

  const channelRef = useRef<RealtimeChannel | null>(null);
  const hostStateRef = useRef<{ position: number; isPlaying: boolean }>({ position: 0, isPlaying: false });
  const lastPersistRef = useRef(0);
  const watchingRef = useRef(true);
  const chatOpenRef = useRef(false);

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

  useEffect(() => { chatOpenRef.current = chatOpen; }, [chatOpen]);

  // ── "Actually watching?" — track tab focus/visibility, share via presence ─
  useEffect(() => {
    const compute = () =>
      typeof document !== "undefined" &&
      document.visibilityState === "visible" &&
      document.hasFocus();

    const update = () => {
      const w = compute();
      watchingRef.current = w;
      setWatching(w);
      // Re-broadcast our presence metadata so the host sees the dot change.
      channelRef.current?.track({
        id: me?.id,
        name: me?.name,
        isHost: !!(me && room && me.id === room.host_id),
        watching: w,
      });
    };

    update();
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    return () => {
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
    };
  }, [me, room]);

  // ── Incoming chat message while the panel is closed → popup + unread ──────
  const onChatIncoming = useCallback((info: { name: string; text: string }) => {
    if (chatOpenRef.current) return;
    setUnread((u) => u + 1);
    const id = (typeof crypto !== "undefined" && crypto.randomUUID?.()) || `${Date.now()}-${Math.random()}`;
    setNotes((prev) => [...prev.slice(-2), { id, ...info }]);
    setTimeout(() => setNotes((prev) => prev.filter((n) => n.id !== id)), 4500);
  }, []);

  function openChat() {
    setChatOpen(true);
    setUnread(0);
    setNotes([]);
  }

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
            list.push({
              id: meta.id,
              name: meta.name,
              isHost: !!meta.isHost,
              watching: meta.watching !== false,
            });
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
      if (s === "SUBSCRIBED")
        channel.track({ id: me.id, name: me.name, isHost: meIsHost, watching: watchingRef.current });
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

          <button
            onClick={() => (chatOpen ? setChatOpen(false) : openChat())}
            className={`relative flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-sm ring-1 transition ${
              chatOpen
                ? "bg-accent/15 text-accent ring-accent/30"
                : "bg-white/[0.05] text-zinc-300 ring-white/10 hover:bg-white/10"
            }`}
            title="Toggle chat"
            aria-label="Toggle chat"
          >
            <MessagesSquare className="h-4 w-4" />
            <span className="hidden sm:inline">Chat</span>
            {unread > 0 && !chatOpen && (
              <span className="absolute -right-1 -top-1 flex h-5 min-w-[1.25rem] items-center justify-center rounded-full bg-accent px-1 text-[11px] font-bold text-white">
                {unread > 9 ? "9+" : unread}
              </span>
            )}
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
      <div className="relative flex min-h-0 flex-1 flex-col gap-3 p-3 lg:flex-row">
        {/* Video column */}
        <section className="flex min-h-0 flex-1 flex-col gap-3">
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

        {/* Backdrop (mobile) when chat is open */}
        <AnimatePresence>
          {chatOpen && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setChatOpen(false)}
              className="fixed inset-0 z-30 bg-black/50 backdrop-blur-sm lg:hidden"
            />
          )}
        </AnimatePresence>

        {/* Chat panel — always mounted (keeps its realtime subscription so we can
            surface notifications while closed); slides in/out on toggle. */}
        <aside
          className={`glass fixed inset-y-0 right-0 z-40 flex w-full max-w-sm flex-col overflow-hidden shadow-2xl transition-transform duration-300 ease-out lg:relative lg:inset-auto lg:z-auto lg:max-w-none lg:rounded-2xl lg:shadow-none lg:transition-[width,opacity] ${
            chatOpen
              ? "translate-x-0 lg:w-[360px] lg:shrink-0 lg:opacity-100"
              : "translate-x-full lg:w-0 lg:translate-x-0 lg:border-0 lg:opacity-0"
          }`}
          aria-hidden={!chatOpen}
        >
          <div className="flex shrink-0 items-center justify-between border-b border-white/10 px-4 py-3 text-sm font-semibold">
            <span className="flex items-center gap-2">
              <MessagesSquare className="h-4 w-4 text-accent" /> Chat
              <span className="rounded-full bg-white/10 px-1.5 text-xs text-zinc-400">{members.length}</span>
            </span>
            <button
              onClick={() => setChatOpen(false)}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 ring-1 ring-white/10 transition hover:bg-white/10 hover:text-white"
              aria-label="Close chat"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="flex min-h-0 flex-1">
            {room && me && (
              <div className="flex min-h-0 w-full flex-col">
                <Chat
                  roomId={room.id}
                  roomCode={code}
                  userId={me.id}
                  userName={me.name}
                  open={chatOpen}
                  onIncoming={onChatIncoming}
                />
              </div>
            )}
          </div>
        </aside>

        {/* Message popups when the chat is closed */}
        <div className="pointer-events-none fixed right-3 top-16 z-30 flex w-[min(20rem,80vw)] flex-col gap-2">
          <AnimatePresence initial={false}>
            {!chatOpen &&
              notes.map((n) => (
                <motion.button
                  key={n.id}
                  layout
                  initial={{ opacity: 0, x: 40 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 40 }}
                  onClick={openChat}
                  className="pointer-events-auto flex items-start gap-2 rounded-xl bg-panel/95 p-3 text-left shadow-xl ring-1 ring-white/10 backdrop-blur transition hover:ring-accent/40"
                >
                  <MessagesSquare className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
                  <span className="min-w-0">
                    <span className="block text-xs font-semibold text-zinc-200">{n.name}</span>
                    <span className="block truncate text-xs text-zinc-400">{n.text}</span>
                  </span>
                </motion.button>
              ))}
          </AnimatePresence>
        </div>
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
