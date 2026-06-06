"use client";

import { motion } from "framer-motion";

export const EMOJIS = ["😂", "❤️", "🔥", "😮", "😢", "👏", "🍿", "🎉"];

export interface Float {
  id: string;
  emoji: string;
  left: number; // 0..100 (%)
}

/** Floating emoji layer — render INSIDE the (relative) video container. */
export function FloatingReactions({ floats }: { floats: Float[] }) {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      {floats.map((f) => (
        <span
          key={f.id}
          className="absolute bottom-16 animate-floatUp select-none text-4xl drop-shadow-lg"
          style={{ left: `${f.left}%` }}
        >
          {f.emoji}
        </span>
      ))}
    </div>
  );
}

/** The emoji picker bar. */
export function ReactionBar({ onReact }: { onReact: (emoji: string) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {EMOJIS.map((e) => (
        <motion.button
          key={e}
          onClick={() => onReact(e)}
          whileHover={{ scale: 1.18, y: -2 }}
          whileTap={{ scale: 0.85 }}
          transition={{ type: "spring", stiffness: 500, damping: 20 }}
          className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/[0.05] text-lg ring-1 ring-white/10 hover:bg-white/10 sm:h-10 sm:w-10 sm:text-xl"
        >
          {e}
        </motion.button>
      ))}
    </div>
  );
}
