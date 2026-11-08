-- ════════════════════════════════════════════════════════════════════════
-- 006 — DB-backed realtime (presence + reactions/events)
--
-- Supabase Realtime "broadcast" and "presence" are delivered over an ephemeral
-- channel that, on some networks/proxies, silently fails to receive server
-- pushes even though the socket is up and Postgres Changes still flow. Chat
-- works (it rides on Postgres Changes) but presence, reactions and playback
-- sync (which rode on broadcast/presence) did not. So we move all of that onto
-- Postgres Changes, the transport that is reliable here.
--
--   • playback sync  → already uses the existing `rooms` row (no new table)
--   • presence       → `room_members` (heartbeat rows, pruned by last_seen)
--   • reactions/etc  → `room_events` (append-only fan-out feed)
--
-- Run this whole file once in the Supabase SQL Editor.
-- ════════════════════════════════════════════════════════════════════════

-- ─────────────────────────── room_members ─────────────────────────
-- One row per person currently in a room. Clients upsert a heartbeat every few
-- seconds and delete their row on leave; everyone else prunes rows whose
-- last_seen is stale. Keyed by room CODE (not id) to match the client.
create table if not exists public.room_members (
  room_code text not null,
  user_id   text not null,
  name      text,
  is_host   boolean not null default false,
  watching  boolean not null default true,
  last_seen timestamptz not null default now(),
  primary key (room_code, user_id)
);
create index if not exists room_members_code_idx on public.room_members (room_code);

-- ─────────────────────────── room_events ──────────────────────────
-- Append-only fan-out feed for ephemeral, everyone-sees-it events:
--   kind='reaction' payload={emoji}
--   kind='audio'    payload={track}
--   kind='end'      payload={}
-- Clients ignore events created before they joined (created_at filter).
create table if not exists public.room_events (
  id         uuid primary key default gen_random_uuid(),
  room_code  text not null,
  kind       text not null,
  payload    jsonb,
  created_at timestamptz not null default now()
);
create index if not exists room_events_code_idx on public.room_events (room_code, created_at);

-- ─────────────────────────── RLS (permissive, hobby app) ──────────
alter table public.room_members enable row level security;
alter table public.room_events  enable row level security;

drop policy if exists "room_members_all" on public.room_members;
create policy "room_members_all" on public.room_members
  for all using (true) with check (true);

drop policy if exists "room_events_all" on public.room_events;
create policy "room_events_all" on public.room_events
  for all using (true) with check (true);

-- ─────────────────────────── Realtime publication ─────────────────
do $$
begin
  begin
    alter publication supabase_realtime add table public.room_members;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.room_events;
  exception when duplicate_object then null;
  end;
end $$;
