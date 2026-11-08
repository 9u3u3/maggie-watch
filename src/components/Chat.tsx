"use client";

import { useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import type { RealtimeChannel } from "@supabase/supabase-js";
import {
  Send, MessagesSquare, ImagePlus, Lock, Eye, EyeOff, Loader2, X, Camera,
  Image as ImageIcon, Reply, CornerDownRight, Smile,
} from "lucide-react";
import EmojiPicker from "@/components/EmojiPicker";
import { getSupabase } from "@/lib/supabaseClient";
import { colorFor } from "@/lib/identity";
import { encryptImage, decryptImage } from "@/lib/crypto";
import { encryptPayload, decryptPayload, chatEncryptionAvailable, ReplyRef } from "@/lib/chatCrypto";
import CameraCapture from "@/components/CameraCapture";

interface Row {
  id: string;
  sender_id: string;
  sender_name: string;
  body: string;
  kind: "text" | "image";
  image_id: string | null;
  image_key: string | null;
  image_iv: string | null;
  image_mime: string | null;
  created_at: string;
}

// A decoded, render-ready message (body decrypted into text + reply).
interface Message extends Row {
  text: string;
  reply: ReplyRef | null;
}

interface Props {
  roomId: string;
  roomCode: string;
  userId: string;
  userName: string;
  open: boolean;
  onIncoming?: (info: { name: string; text: string }) => void;
}

const VIEWED_KEY = "mw_viewed_images";
const PHOTO_LABEL = "Photo";

function loadViewed(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(VIEWED_KEY) || "[]"));
  } catch {
    return new Set();
  }
}
function saveViewed(set: Set<string>) {
  localStorage.setItem(VIEWED_KEY, JSON.stringify([...set]));
}

function snippet(s: string, n = 80): string {
  const t = s.trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

export default function Chat({ roomId, roomCode, userId, userName, open, onIncoming }: Props) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [text, setText] = useState("");
  const [uploading, setUploading] = useState(false);
  const [viewed, setViewed] = useState<Set<string>>(new Set());
  const [opening, setOpening] = useState<string | null>(null);
  const [viewer, setViewer] = useState<{ url: string } | null>(null);
  const [toast, setToast] = useState("");
  const [attachMenu, setAttachMenu] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [replyTo, setReplyTo] = useState<ReplyRef | null>(null);
  const [typers, setTypers] = useState<Record<string, string>>({});
  const [secure, setSecure] = useState(true);

  useEffect(() => setSecure(chatEncryptionAvailable()), []);

  const scrollRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const chatChannelRef = useRef<RealtimeChannel | null>(null);

  // Refs for closures inside the realtime subscription / typing throttle.
  const openRef = useRef(open);
  const onIncomingRef = useRef(onIncoming);
  const typingSentRef = useRef(0);
  const typingStopRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typerTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  useEffect(() => { openRef.current = open; }, [open]);
  useEffect(() => { onIncomingRef.current = onIncoming; }, [onIncoming]);

  useEffect(() => {
    setViewed(loadViewed());
  }, []);

  // ── Load history + subscribe to inserts + typing ──────────────────────────
  useEffect(() => {
    const supabase = getSupabase();
    let active = true;

    async function decode(r: Row): Promise<Message> {
      if (r.kind === "image") return { ...r, text: "", reply: null };
      const p = await decryptPayload(roomCode, r.body);
      return { ...r, text: p.t, reply: p.r ?? null };
    }

    supabase
      .from("messages")
      .select("*")
      .eq("room_id", roomId)
      .order("created_at", { ascending: true })
      .limit(200)
      .then(async ({ data }) => {
        if (!active || !data) return;
        const decoded = await Promise.all((data as Row[]).map(decode));
        if (active) setMessages(decoded);
      });

    const channel = supabase
      .channel(`chat:${roomId}`, { config: { broadcast: { self: false } } })
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "messages", filter: `room_id=eq.${roomId}` },
        async (payload) => {
          const m = await decode(payload.new as Row);
          if (!active) return;
          setMessages((prev) => (prev.some((p) => p.id === m.id) ? prev : [...prev, m]));
          // Notify the parent of messages from other people (for popups/unread).
          if (m.sender_id !== userId) {
            clearTyper(m.sender_id);
            onIncomingRef.current?.({
              name: m.sender_name,
              text: m.kind === "image" ? "Sent a photo" : snippet(m.text, 60),
            });
          }
        }
      )
      .on("broadcast", { event: "typing" }, ({ payload }) => {
        if (!payload || payload.id === userId) return;
        if (payload.on) {
          setTypers((prev) => ({ ...prev, [payload.id]: payload.name }));
          // Safety expiry in case the "off" event is missed.
          clearTimeout(typerTimersRef.current[payload.id]);
          typerTimersRef.current[payload.id] = setTimeout(() => clearTyper(payload.id), 4500);
        } else {
          clearTyper(payload.id);
        }
      })
      .subscribe();

    chatChannelRef.current = channel;
    return () => {
      active = false;
      Object.values(typerTimersRef.current).forEach(clearTimeout);
      typerTimersRef.current = {};
      supabase.removeChannel(channel);
      chatChannelRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, roomCode, userId]);

  function clearTyper(id: string) {
    clearTimeout(typerTimersRef.current[id]);
    delete typerTimersRef.current[id];
    setTypers((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }

  // Keep pinned to the newest message (and when the panel opens / someone types).
  useEffect(() => {
    if (!open) return;
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, typers, open]);

  // ── Typing broadcast (throttled) ─────────────────────────────────────────
  function sendTyping(on: boolean) {
    chatChannelRef.current?.send({
      type: "broadcast",
      event: "typing",
      payload: { id: userId, name: userName, on },
    });
  }

  function onType(v: string) {
    setText(v);
    const now = Date.now();
    if (v && now - typingSentRef.current > 1500) {
      typingSentRef.current = now;
      sendTyping(true);
    }
    if (typingStopRef.current) clearTimeout(typingStopRef.current);
    typingStopRef.current = setTimeout(() => {
      typingSentRef.current = 0;
      sendTyping(false);
    }, 2500);
  }

  function stopTyping() {
    if (typingStopRef.current) clearTimeout(typingStopRef.current);
    typingSentRef.current = 0;
    sendTyping(false);
  }

  async function send() {
    const body = text.trim();
    if (!body) return;
    setText("");
    const reply = replyTo;
    setReplyTo(null);
    stopTyping();
    const stored = await encryptPayload(roomCode, { t: body, ...(reply ? { r: reply } : {}) });
    await getSupabase().from("messages").insert({
      room_id: roomId, sender_id: userId, sender_name: userName, body: stored, kind: "text",
    });
  }

  // Insert an emoji at the caret (or append) and keep the input focused.
  function insertEmoji(emoji: string) {
    const el = inputRef.current;
    if (!el) {
      setText((t) => t + emoji);
      return;
    }
    const start = el.selectionStart ?? text.length;
    const end = el.selectionEnd ?? text.length;
    const next = text.slice(0, start) + emoji + text.slice(end);
    setText(next);
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + emoji.length;
      try { el.setSelectionRange(pos, pos); } catch {}
    });
  }

  function startReply(m: Message) {
    setReplyTo({
      id: m.id,
      name: m.sender_name,
      text: m.kind === "image" ? PHOTO_LABEL : snippet(m.text, 80),
    });
    inputRef.current?.focus();
  }

  function onGalleryPick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-picking same file
    if (file) handleFile(file);
  }

  async function handleFile(file: File) {
    if (!file.type.startsWith("image/")) {
      setToast("Please pick an image.");
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setToast("Image too large (max 15MB).");
      return;
    }
    setUploading(true);
    try {
      // 1) encrypt in-browser  2) upload ciphertext  3) post message with key
      const enc = await encryptImage(file);
      const res = await fetch("/api/image/upload", {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: enc.ciphertext,
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || "Upload failed");
      await getSupabase().from("messages").insert({
        room_id: roomId, sender_id: userId, sender_name: userName, body: "",
        kind: "image", image_id: d.id, image_key: enc.keyB64, image_iv: enc.ivB64, image_mime: enc.mime,
      });
    } catch (err: any) {
      setToast(err?.message || "Could not send image");
    } finally {
      setUploading(false);
    }
  }

  async function openImage(m: Message) {
    if (!m.image_id || viewed.has(m.image_id) || opening) return;
    setOpening(m.image_id);
    try {
      const res = await fetch(`/api/image/${m.image_id}?uid=${encodeURIComponent(userId)}`);
      // Mark viewed regardless of outcome — the single view is now spent.
      const next = new Set(viewed);
      next.add(m.image_id);
      setViewed(next);
      saveViewed(next);

      if (res.status === 410) {
        setToast("This photo has already been opened.");
        return;
      }
      if (!res.ok) throw new Error("Could not open photo");

      const ct = await res.arrayBuffer();
      const pt = await decryptImage(ct, m.image_key!, m.image_iv!);
      const url = URL.createObjectURL(new Blob([pt], { type: m.image_mime || "image/jpeg" }));
      setViewer({ url });
    } catch (err: any) {
      setToast(err?.message || "Could not open photo");
    } finally {
      setOpening(null);
    }
  }

  function closeViewer() {
    if (viewer) URL.revokeObjectURL(viewer.url);
    setViewer(null);
  }

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 2500);
    return () => clearTimeout(t);
  }, [toast]);

  const typerNames = Object.values(typers);

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Scrollable message list */}
      <div ref={scrollRef} className="scroll-thin flex-1 space-y-1 overflow-y-auto px-3 py-3">
        {messages.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-zinc-500">
            <MessagesSquare className="h-8 w-8 opacity-40" />
            <p className="text-sm">No messages yet — say hi</p>
          </div>
        )}
        <AnimatePresence initial={false}>
          {messages.map((m) => (
            <motion.div
              key={m.id}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.18, ease: "easeOut" }}
              className="group/msg relative rounded-lg px-2 py-1 text-sm leading-snug transition-colors hover:bg-white/[0.04]"
            >
              {/* Reply hover action */}
              <button
                onClick={() => startReply(m)}
                className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-md bg-panel/90 text-zinc-400 opacity-0 ring-1 ring-white/10 transition hover:text-white group-hover/msg:opacity-100"
                title="Reply"
                aria-label="Reply to this message"
              >
                <Reply className="h-3.5 w-3.5" />
              </button>

              {/* Quoted message */}
              {m.reply && (
                <div className="mb-1 flex items-start gap-1.5 rounded-md border-l-2 border-accent/60 bg-white/[0.04] px-2 py-1 text-xs text-zinc-400">
                  <CornerDownRight className="mt-0.5 h-3 w-3 shrink-0 text-accent/70" />
                  <span className="min-w-0">
                    <span className="font-medium text-zinc-300">{m.reply.name}</span>
                    <span className="ml-1.5 break-words">{m.reply.text}</span>
                  </span>
                </div>
              )}

              <span className="font-semibold" style={{ color: colorFor(m.sender_id) }}>
                {m.sender_name}
              </span>
              {m.kind === "image" ? (
                <ImageCard
                  isViewed={!!m.image_id && viewed.has(m.image_id)}
                  isOpening={opening === m.image_id}
                  onOpen={() => openImage(m)}
                />
              ) : (
                <span className="ml-2 break-words text-zinc-200">{m.text}</span>
              )}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>

      {/* Typing indicator */}
      <AnimatePresence>
        {typerNames.length > 0 && (
          <motion.div
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            className="flex items-center gap-2 px-4 pb-1 text-xs text-zinc-400"
          >
            <TypingDots />
            <span className="truncate">
              {typerNames.length === 1
                ? `${typerNames[0]} is typing…`
                : typerNames.length === 2
                ? `${typerNames[0]} and ${typerNames[1]} are typing…`
                : "Several people are typing…"}
            </span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Toast */}
      <AnimatePresence>
        {toast && (
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            className="mx-3 mb-1 rounded-lg bg-black/60 px-3 py-2 text-xs text-zinc-200 ring-1 ring-white/10"
          >
            {toast}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Reply preview bar */}
      <AnimatePresence>
        {replyTo && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            className="mx-2.5 overflow-hidden"
          >
            <div className="mb-1.5 flex items-start gap-2 rounded-lg border-l-2 border-accent bg-white/[0.05] px-2.5 py-1.5">
              <CornerDownRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
              <div className="min-w-0 flex-1 text-xs">
                <div className="font-medium text-accent">Replying to {replyTo.name}</div>
                <div className="truncate text-zinc-400">{replyTo.text}</div>
              </div>
              <button
                onClick={() => setReplyTo(null)}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zinc-400 transition hover:bg-white/10 hover:text-white"
                aria-label="Cancel reply"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Insecure-context notice — Web Crypto needs HTTPS/localhost */}
      {!secure && (
        <div className="mx-2.5 mb-1 flex items-start gap-2 rounded-lg bg-amber-400/10 px-2.5 py-1.5 text-[11px] text-amber-200 ring-1 ring-amber-400/20">
          <Lock className="mt-0.5 h-3 w-3 shrink-0" />
          <span>Messages aren&apos;t encrypted here — open the <b>https://</b> tunnel link (not the LAN IP) for private chat.</span>
        </div>
      )}

      {/* Composer */}
      <div className="shrink-0 border-t border-white/10 p-2.5">
        <div className="relative flex items-center gap-2 rounded-xl bg-black/30 p-1 pl-1.5 ring-1 ring-white/10 focus-within:ring-accent/60">
          <input ref={fileRef} type="file" accept="image/*" hidden onChange={onGalleryPick} />

          {/* Attach menu */}
          <AnimatePresence>
            {attachMenu && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setAttachMenu(false)} />
                <motion.div
                  initial={{ opacity: 0, y: 6, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 6, scale: 0.96 }}
                  transition={{ duration: 0.14 }}
                  className="absolute bottom-12 left-0 z-20 w-44 overflow-hidden rounded-xl bg-panel p-1 shadow-xl ring-1 ring-white/10"
                >
                  <button
                    onClick={() => { setAttachMenu(false); setCameraOpen(true); }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-zinc-200 transition hover:bg-white/10"
                  >
                    <Camera className="h-4 w-4 text-accent" /> Take photo
                  </button>
                  <button
                    onClick={() => { setAttachMenu(false); fileRef.current?.click(); }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-zinc-200 transition hover:bg-white/10"
                  >
                    <ImageIcon className="h-4 w-4 text-accent" /> Choose from gallery
                  </button>
                  <div className="flex items-center gap-1.5 px-3 pb-1 pt-1.5 text-[10px] text-zinc-500">
                    <Lock className="h-3 w-3 text-green-400" /> Encrypted · view once
                  </div>
                </motion.div>
              </>
            )}
          </AnimatePresence>

          <button
            onClick={() => setAttachMenu((o) => !o)}
            disabled={uploading}
            aria-label="Attach a view-once photo"
            title="Send a view-once photo (encrypted)"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-white/10 hover:text-white disabled:opacity-40"
          >
            {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImagePlus className="h-4 w-4" />}
          </button>
          <input
            ref={inputRef}
            value={text}
            onChange={(e) => onType(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && send()}
            onBlur={stopTyping}
            placeholder="Message…"
            className="flex-1 bg-transparent py-2 text-sm outline-none placeholder:text-zinc-500"
          />

          {/* Emoji keyboard */}
          <div className="relative">
            {emojiOpen && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setEmojiOpen(false)} />
                <div className="absolute bottom-11 right-0 z-20">
                  <EmojiPicker onPick={insertEmoji} />
                </div>
              </>
            )}
            <button
              onClick={() => { setEmojiOpen((o) => !o); setAttachMenu(false); }}
              aria-label="Emoji keyboard"
              title="Emoji"
              className={`flex h-8 w-8 items-center justify-center rounded-lg transition ${
                emojiOpen ? "bg-white/10 text-white" : "text-zinc-400 hover:bg-white/10 hover:text-white"
              }`}
            >
              <Smile className="h-4 w-4" />
            </button>
          </div>

          <button
            onClick={send}
            disabled={!text.trim()}
            aria-label="Send message"
            className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-black transition hover:opacity-90 disabled:opacity-30"
          >
            <Send className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Camera capture */}
      <AnimatePresence>
        {cameraOpen && (
          <CameraCapture
            busy={uploading}
            onClose={() => setCameraOpen(false)}
            onCapture={(file) => {
              setCameraOpen(false);
              handleFile(file);
            }}
          />
        )}
      </AnimatePresence>

      {/* Fullscreen view-once viewer */}
      <AnimatePresence>
        {viewer && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[60] flex flex-col bg-black/95 p-4"
          >
            <div className="flex shrink-0 items-center justify-between text-sm text-zinc-300">
              <span className="flex items-center gap-2">
                <Eye className="h-4 w-4 text-accent" /> View once
                <Lock className="h-3.5 w-3.5 text-green-400" />
              </span>
              <button
                onClick={closeViewer}
                className="flex h-9 w-9 items-center justify-center rounded-lg ring-1 ring-white/15 transition hover:bg-white/10"
                aria-label="Close"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="flex min-h-0 flex-1 items-center justify-center" onClick={closeViewer}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={viewer.url} alt="view once" className="max-h-full max-w-full rounded-lg object-contain" />
            </div>
            <p className="shrink-0 pt-2 text-center text-xs text-zinc-500">
              This photo can&apos;t be opened again. Tap anywhere to close.
            </p>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function TypingDots() {
  return (
    <span className="flex items-center gap-0.5">
      {[0, 1, 2].map((i) => (
        <motion.span
          key={i}
          className="h-1.5 w-1.5 rounded-full bg-accent"
          animate={{ opacity: [0.3, 1, 0.3], y: [0, -2, 0] }}
          transition={{ duration: 1, repeat: Infinity, delay: i * 0.18 }}
        />
      ))}
    </span>
  );
}

function ImageCard({
  isViewed, isOpening, onOpen,
}: { isViewed: boolean; isOpening: boolean; onOpen: () => void }) {
  if (isViewed) {
    return (
      <div className="ml-2 mt-1 inline-flex items-center gap-2 rounded-xl bg-white/[0.03] px-3 py-2 text-xs text-zinc-500 ring-1 ring-white/10">
        <EyeOff className="h-4 w-4" /> Photo · opened
      </div>
    );
  }
  return (
    <button
      onClick={onOpen}
      disabled={isOpening}
      className="ml-2 mt-1 inline-flex items-center gap-2 rounded-xl bg-accent/15 px-3 py-2 text-xs font-medium text-accent ring-1 ring-accent/30 transition hover:bg-accent/25 disabled:opacity-60"
    >
      {isOpening ? <Loader2 className="h-4 w-4 animate-spin" /> : <Camera className="h-4 w-4" />}
      View once
      <Lock className="h-3 w-3 text-green-400" />
    </button>
  );
}
