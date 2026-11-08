"use client";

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
        <button
          key={e}
          onClick={() => onReact(e)}
          className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/[0.04] text-lg ring-1 ring-white/10 transition-colors hover:bg-white/10 sm:h-10 sm:w-10 sm:text-xl"
        >
          {e}
        </button>
      ))}
    </div>
  );
}
