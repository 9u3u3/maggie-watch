"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import {
  ArrowLeft, Crown, Eye, Copy, Check, MessagesSquare,
  PowerOff, Loader2, Film, X, Flag, WifiOff, Lightbulb, LightbulbOff,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { getSupabase } from "@/lib/supabaseClient";
import { getNickname, getUserId } from "@/lib/identity";
import VideoPlayer, { RemoteState, AudioOption, SubtitleOption } from "@/components/VideoPlayer";
import F1Player from "@/components/F1Player";
import Chat from "@/components/Chat";
import PresenceList, { Member } from "@/components/PresenceList";
import { FloatingReactions, ReactionBar, Float } from "@/components/Reactions";

interface Room {
  id: string;
  code: string;
  host_id: string;
  kind: "movie" | "f1";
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
  const [audioTracks, setAudioTracks] = useState<AudioOption[]>([]);
  const [audioTrack, setAudioTrack] = useState(0);
  const [subtitles, setSubtitles] = useState<SubtitleOption[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "notfound" | "error">("loading");
  const [errMsg, setErrMsg] = useState("");

  const [members, setMembers] = useState<Member[]>([]);
  const [remoteState, setRemoteState] = useState<RemoteState | null>(null);
  const [floats, setFloats] = useState<Float[]>([]);
  const [copied, setCopied] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  // Theater / ambient dim: recedes the chrome so only the movie stays lit.
  const [theater, setTheater] = useState(false);

  // Realtime channel health. When the socket drops (laptop sleeps, phone
  // backgrounds the tab, flaky Wi-Fi) we go "reconnecting" and re-assert
  // presence on recovery — otherwise a live room silently looks empty.
  const [conn, setConn] = useState<"connecting" | "live" | "reconnecting">("connecting");

  // Chat panel: hidden until opened; unread badge + popup notifications when closed.
  const [chatOpen, setChatOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [notes, setNotes] = useState<{ id: string; name: string; text: string }[]>([]);

  // Whether *I* am actively watching (tab focused) — shared via presence.
  const [watching, setWatching] = useState(true);

  const hostStateRef = useRef<{ position: number; isPlaying: boolean }>({ position: 0, isPlaying: false });
  const lastPersistRef = useRef(0);
  const lastPlayingRef = useRef(false);
  const lastPosRef = useRef(0);
  const watchingRef = useRef(true);
  const chatOpenRef = useRef(false);
  const audioTrackRef = useRef(0);

  const isHost = !!(me && room && me.id === room.host_id);
  const isF1 = room?.kind === "f1";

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
        lastPlayingRef.current = data.is_playing;
        lastPosRef.current = data.position;
        // Seed a guest with the room's current playback state so they're synced
        // before the first live update arrives.
        if (me.id !== data.host_id) {
          setRemoteState({ position: data.position, isPlaying: data.is_playing, receivedAt: performance.now() });
        }
        if (data.kind === "f1") {
          setMovieTitle("Formula 1 · Live");
        } else if (data.movie_id) {
          const { data: mv } = await supabase
            .from("movies")
            .select("title, audio_tracks, subtitle_tracks")
            .eq("id", data.movie_id)
            .maybeSingle();
          if (active && mv) {
            setMovieTitle(mv.title);
            const tracks = Array.isArray(mv.audio_tracks)
              ? (mv.audio_tracks as { i: number; label: string }[]).map((t) => ({ i: t.i, label: t.label }))
              : [];
            setAudioTracks(tracks);
            const subs = Array.isArray(mv.subtitle_tracks)
              ? (mv.subtitle_tracks as { i: number; label: string; lang: string | null }[]).map((s) => ({
                  i: s.i,
                  label: s.label,
                  lang: s.lang,
                  src: `/api/subtitles/${data.movie_id}?s=${s.i}`,
                }))
              : [];
            setSubtitles(subs);
          }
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

  // Esc leaves theater mode.
  useEffect(() => {
    if (!theater) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setTheater(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [theater]);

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
      // The room_members heartbeat effect will publish the new `watching` value
      // on its next tick (or immediately, since it also re-runs on `watching`).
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

  // ── Presence via room_members (Postgres Changes, not realtime presence) ───
  // Supabase "presence"/"broadcast" pushes proved unreliable on some networks
  // (they silently never arrive even though the socket is up and chat works).
  // So we track membership in a table and fan it out over Postgres Changes —
  // the same transport chat uses. Each client heartbeats its own row; everyone
  // rebuilds the member list from rows whose last_seen is still fresh.
  useEffect(() => {
    if (!me || !room) return;
    const supabase = getSupabase();
    const meIsHost = me.id === room.host_id;
    let active = true;

    const refresh = async () => {
      const { data, error } = await supabase
        .from("room_members")
        .select("user_id, name, is_host, watching, last_seen")
        .eq("room_code", code);
      if (!active || error || !data) return;
      const cutoff = Date.now() - 15000;
      const list: Member[] = data
        .filter((r: any) => new Date(r.last_seen).getTime() > cutoff)
        .map((r: any) => ({ id: r.user_id, name: r.name, isHost: !!r.is_host, watching: r.watching !== false }))
        .sort((a, b) => Number(b.isHost) - Number(a.isHost));
      setMembers(list);
    };

    const heartbeat = async () => {
      const { error } = await supabase.from("room_members").upsert(
        {
          room_code: code,
          user_id: me.id,
          name: me.name,
          is_host: meIsHost,
          watching: watchingRef.current,
          last_seen: new Date().toISOString(),
        },
        { onConflict: "room_code,user_id" }
      );
      setConn(error ? "reconnecting" : "live");
    };

    heartbeat().then(refresh);
    const hb = setInterval(() => { heartbeat().then(refresh); }, 5000);

    const ch = supabase
      .channel(`members:${code}:${me.id}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "room_members", filter: `room_code=eq.${code}` },
        () => { refresh(); }
      )
      .subscribe();

    return () => {
      active = false;
      clearInterval(hb);
      supabase.removeChannel(ch);
      supabase.from("room_members").delete().eq("room_code", code).eq("user_id", me.id).then(() => {});
    };
  }, [me, room, code]);

  // Push the "watching" (tab-focused) flag promptly when it flips, so the dot
  // updates without waiting for the next 5s heartbeat.
  useEffect(() => {
    if (!me || !room) return;
    getSupabase()
      .from("room_members")
      .update({ watching, last_seen: new Date().toISOString() })
      .eq("room_code", code)
      .eq("user_id", me.id)
      .then(() => {});
  }, [watching, me, room, code]);

  // ── Playback sync: guests follow the room row over Postgres Changes ───────
  // The host writes position/is_playing to `rooms` (below); guests apply every
  // update. Reliable because it rides on the same transport as chat.
  useEffect(() => {
    if (!me || !room || isHost) return;
    const supabase = getSupabase();
    const ch = supabase
      .channel(`roomsync:${room.id}:${me.id}`)
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "rooms", filter: `id=eq.${room.id}` },
        ({ new: r }: any) => {
          setRemoteState({ position: r.position, isPlaying: r.is_playing, receivedAt: performance.now() });
        }
      )
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [me, room, isHost]);

  // ── Ephemeral fan-out (reactions / audio switch / end) over room_events ───
  // Postgres Changes only delivers INSERTs that happen after we subscribe, so
  // there's no history to replay and no timestamp filtering needed.
  useEffect(() => {
    if (!me || !room) return;
    const supabase = getSupabase();
    const ch = supabase
      .channel(`events:${code}:${me.id}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "room_events", filter: `room_code=eq.${code}` },
        ({ new: e }: any) => {
          if (e.kind === "reaction") addFloat(e.payload?.emoji);
          else if (e.kind === "audio") {
            const t = Number(e.payload?.track) || 0;
            audioTrackRef.current = t;
            setAudioTrack(t);
          } else if (e.kind === "end") {
            router.replace("/?ended=1");
          }
        }
      )
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [me, room, code, addFloat, router]);

  // ── Debug overlay (add ?debug=1 to the room URL) ──────────────────────────
  const [dbg, setDbg] = useState<Record<string, unknown> | null>(null);
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!new URLSearchParams(window.location.search).has("debug")) return;
    const id = setInterval(() => {
      const rt = getSupabase().realtime;
      setDbg({
        transport: "postgres_changes (db-backed)",
        socket: (rt as any)?.isConnected?.() ? "connected" : "disconnected",
        conn,
        me: `${me?.name} (${me?.id?.slice(0, 8)})`,
        peersSeen: members.map((m) => m.name),
      });
    }, 1000);
    return () => clearInterval(id);
  }, [me, members, conn]);

  // ── Host: persist playback state to the room row ─────────────────────────
  // Guests follow via Postgres Changes. Write immediately on a play/pause flip
  // or a seek (a big position jump); otherwise heartbeat the playhead ~every 2s.
  const onHostState = useCallback(
    (position: number, isPlaying: boolean) => {
      hostStateRef.current = { position, isPlaying };
      if (!room) return;
      const now = Date.now();
      const toggled = isPlaying !== lastPlayingRef.current;
      const seeked = Math.abs(position - lastPosRef.current) > 1.0;
      lastPlayingRef.current = isPlaying;
      lastPosRef.current = position;
      if (toggled || seeked || now - lastPersistRef.current > 2000) {
        lastPersistRef.current = now;
        getSupabase().from("rooms").update({ position, is_playing: isPlaying }).eq("id", room.id).then(() => {});
      }
    },
    [room]
  );

  function sendReaction(emoji: string) {
    if (!me) return;
    getSupabase().from("room_events").insert({ room_code: code, kind: "reaction", payload: { emoji } }).then(() => {});
  }

  // Switch the audio language for the whole room (anyone can change it).
  function changeAudio(track: number) {
    audioTrackRef.current = track;
    setAudioTrack(track);
    getSupabase().from("room_events").insert({ room_code: code, kind: "audio", payload: { track } }).then(() => {});
  }

  function copyCode() {
    navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  }

  async function endParty() {
    // Tell everyone (room_events → everyone home), then delete the room + members.
    try { await getSupabase().from("room_events").insert({ room_code: code, kind: "end", payload: {} }); } catch {}
    if (room) {
      try {
        await getSupabase().from("room_members").delete().eq("room_code", code);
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
    <main className={`bg-ambient flex h-dvh flex-col overflow-hidden ${theater ? "theater" : ""}`}>
      {/* ── Presence debug overlay (?debug=1) ── */}
      {dbg && (
        <div className="fixed bottom-2 left-2 z-[70] max-w-[92vw] rounded-lg bg-black/85 p-2.5 font-mono text-[11px] leading-relaxed text-green-300 ring-1 ring-green-500/30">
          <div className="mb-1 font-bold text-green-400">sync debug</div>
          <div>transport: {String(dbg.transport)}</div>
          <div>socket: {String(dbg.socket)}</div>
          <div>conn: {String(dbg.conn)}</div>
          <div>me: {String(dbg.me)}</div>
          <div>peers seen: {JSON.stringify(dbg.peersSeen)}</div>
        </div>
      )}

      {/* ── Header ── */}
      <header className="theater-dim z-10 flex shrink-0 items-center justify-between gap-3 border-b border-white/10 px-3 py-2.5 sm:px-4">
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
              {isF1 ? <Flag className="h-3 w-3 text-red-400" /> : <Film className="h-3 w-3" />}
              {isF1 ? "Live now" : "Now watching"}
            </div>
            <h1 className="truncate text-sm font-semibold sm:text-base">{movieTitle || "Watch party"}</h1>
          </div>

          {conn !== "live" && (
            <span
              className="flex shrink-0 items-center gap-1.5 rounded-lg bg-amber-400/10 px-2.5 py-1 text-xs font-medium text-amber-300 ring-1 ring-amber-400/20"
              title="Reconnecting to the room — hang tight."
            >
              {conn === "connecting" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <WifiOff className="h-3.5 w-3.5" />
              )}
              <span className="hidden sm:inline">{conn === "connecting" ? "Connecting…" : "Reconnecting…"}</span>
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            onClick={() => setTheater((t) => !t)}
            className={`flex h-9 w-9 items-center justify-center rounded-xl ring-1 transition ${
              theater
                ? "bg-white/10 text-white ring-white/20"
                : "bg-white/[0.05] text-zinc-400 ring-white/10 hover:bg-white/10 hover:text-white"
            }`}
            title={theater ? "Lights on (Esc)" : "Theater mode — dim everything but the movie"}
            aria-label="Toggle theater mode"
          >
            {theater ? <LightbulbOff className="h-4 w-4" /> : <Lightbulb className="h-4 w-4" />}
          </button>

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
              <span className="absolute -right-1 -top-1 flex h-5 min-w-[1.25rem] items-center justify-center rounded-full bg-accent px-1 text-[11px] font-bold text-black">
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
            {isF1 ? (
              <F1Player />
            ) : streamUrl ? (
              <VideoPlayer
                streamUrl={streamUrl}
                isHost={isHost}
                initialPosition={room?.position ?? 0}
                onState={isHost ? onHostState : undefined}
                remoteState={isHost ? null : remoteState}
                audioTracks={audioTracks}
                audioTrack={audioTrack}
                onAudioChange={changeAudio}
                subtitles={subtitles}
              />
            ) : (
              <div className="glass flex h-full w-full items-center justify-center rounded-2xl text-zinc-400">
                No movie selected for this room.
              </div>
            )}
            <FloatingReactions floats={floats} />
          </div>

          {/* Controls row: reactions + presence */}
          <div className="theater-dim flex shrink-0 flex-wrap items-center justify-between gap-3">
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
      className="inline-flex items-center gap-2 rounded-xl bg-accent px-5 py-2.5 text-sm font-semibold text-black transition hover:opacity-90"
    >
      <ArrowLeft className="h-4 w-4" /> Back home
    </Link>
  );
}
