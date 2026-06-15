"use client";

import { Crown, Eye, EyeOff } from "lucide-react";
import { colorFor } from "@/lib/identity";

export interface Member {
  id: string;
  name: string;
  isHost: boolean;
  watching?: boolean; // false → tab backgrounded / not actively watching
}

export default function PresenceList({ members }: { members: Member[] }) {
  if (members.length === 0) {
    return <span className="text-xs text-zinc-500">No one here yet…</span>;
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {members.map((m) => {
        const watching = m.watching !== false; // default to watching when unknown
        return (
          <div
            key={m.id}
            className="flex items-center gap-1.5 rounded-full bg-white/[0.05] py-1 pl-1 pr-2.5 ring-1 ring-white/10"
            title={`${m.name}${m.isHost ? " (host)" : ""} — ${watching ? "watching" : "away (tab in background)"}`}
          >
            <span
              className="relative flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold text-black"
              style={{ background: colorFor(m.id) }}
            >
              {m.name.charAt(0).toUpperCase()}
              <span
                className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[#07070b] transition-colors ${
                  watching ? "bg-green-400" : "bg-amber-400"
                }`}
              />
            </span>
            <span className="text-xs text-zinc-200">{m.name}</span>
            {m.isHost ? (
              <Crown className="h-3.5 w-3.5 text-amber-400" />
            ) : watching ? (
              <Eye className="h-3 w-3 text-green-400/70" />
            ) : (
              <EyeOff className="h-3 w-3 text-amber-400/80" />
            )}
          </div>
        );
      })}
    </div>
  );
}
