"use client";

import { Crown } from "lucide-react";
import { colorFor } from "@/lib/identity";

export interface Member {
  id: string;
  name: string;
  isHost: boolean;
}

export default function PresenceList({ members }: { members: Member[] }) {
  if (members.length === 0) {
    return <span className="text-xs text-zinc-500">No one here yet…</span>;
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {members.map((m) => (
        <div
          key={m.id}
          className="flex items-center gap-1.5 rounded-full bg-white/[0.05] py-1 pl-1 pr-2.5 ring-1 ring-white/10"
          title={`${m.name}${m.isHost ? " (host)" : ""}`}
        >
          <span
            className="relative flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold text-black"
            style={{ background: colorFor(m.id) }}
          >
            {m.name.charAt(0).toUpperCase()}
            <span className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full bg-green-400 ring-2 ring-[#07070b]" />
          </span>
          <span className="text-xs text-zinc-200">{m.name}</span>
          {m.isHost && <Crown className="h-3.5 w-3.5 text-amber-400" />}
        </div>
      ))}
    </div>
  );
}
