"use client";

import { useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Send, MessagesSquare, ImagePlus, Lock, Eye, EyeOff, Loader2, X, Camera,
  Image as ImageIcon,
} from "lucide-react";
import { getSupabase } from "@/lib/supabaseClient";
import { colorFor } from "@/lib/identity";
import { encryptImage, decryptImage } from "@/lib/crypto";
import CameraCapture from "@/components/CameraCapture";

interface Message {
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

interface Props {
  roomId: string;
  userId: string;
  userName: string;
}

const VIEWED_KEY = "mw_viewed_images";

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

export default function Chat({ roomId, userId, userName }: Props) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [text, setText] = useState("");
  const [uploading, setUploading] = useState(false);
  const [viewed, setViewed] = useState<Set<string>>(new Set());
  const [opening, setOpening] = useState<string | null>(null);
  const [viewer, setViewer] = useState<{ url: string } | null>(null);
  const [toast, setToast] = useState("");
  const [attachMenu, setAttachMenu] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setViewed(loadViewed());
  }, []);

  useEffect(() => {
    const supabase = getSupabase();
    let active = true;

    supabase
      .from("messages")
      .select("*")
      .eq("room_id", roomId)
      .order("created_at", { ascending: true })
      .limit(200)
      .then(({ data }) => {
        if (active && data) setMessages(data as Message[]);
      });

    const channel = supabase
      .channel(`chat:${roomId}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "messages", filter: `room_id=eq.${roomId}` },
        (payload) => {
          setMessages((prev) => {
            const m = payload.new as Message;
            if (prev.some((p) => p.id === m.id)) return prev;
            return [...prev, m];
          });
        }
      )
      .subscribe();

    return () => {
      active = false;
      supabase.removeChannel(channel);
    };
  }, [roomId]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages]);

  async function send() {
    const body = text.trim();
    if (!body) return;
    setText("");
    await getSupabase().from("messages").insert({
      room_id: roomId, sender_id: userId, sender_name: userName, body, kind: "text",
    });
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
              className="rounded-lg px-2 py-1 text-sm leading-snug transition-colors hover:bg-white/[0.04]"
            >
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
                <span className="ml-2 break-words text-zinc-200">{m.body}</span>
              )}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>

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
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && send()}
            placeholder="Message…"
            className="flex-1 bg-transparent py-2 text-sm outline-none placeholder:text-zinc-500"
          />
          <button
            onClick={send}
            disabled={!text.trim()}
            aria-label="Send message"
            className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-white transition hover:opacity-90 disabled:opacity-30"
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
