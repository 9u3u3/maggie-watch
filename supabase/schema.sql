-- ════════════════════════════════════════════════════════════════════════
-- MaggieWatch v2 — database schema
-- Run this whole file in the Supabase SQL Editor (one shot).
-- It is idempotent-ish: safe to re-run (drops policies before recreating).
-- ════════════════════════════════════════════════════════════════════════

-- Needed for gen_random_uuid()
create extension if not exists "pgcrypto";

-- ─────────────────────────── movies ───────────────────────────
-- Registry of converted movies. The actual .mp4 lives on the host's disk
-- in media/converted/<converted_filename>; only metadata lives here.
create table if not exists public.movies (
  id                 uuid primary key default gen_random_uuid(),
  title              text not null,
  source_filename    text not null,            -- original file in media/source
  converted_filename text,                      -- e.g. "<id>.mp4" in media/converted
  status             text not null default 'pending'
                       check (status in ('pending','converting','ready','error')),
  progress           int  not null default 0,   -- 0..100
  mode               text,                       -- 'remux' | 'transcode'
  duration           double precision,           -- seconds
  size_bytes         bigint,
  audio_tracks       jsonb,                       -- [{i,label,file}] per-language renditions (see migrations/003)
  subtitle_tracks    jsonb,                       -- [{i,label,lang,file,source}] WebVTT tracks (see migrations/005)
  error              text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

-- ─────────────────────────── rooms ────────────────────────────
create table if not exists public.rooms (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique,              -- 6-char join code
  host_id     text not null,                     -- per-browser uuid of the host
  host_name   text,
  kind        text not null default 'movie'      -- 'movie' watch party | 'f1' live stream
                check (kind in ('movie', 'f1')),
  movie_id    uuid references public.movies(id) on delete set null,
  position    double precision not null default 0,  -- last known playhead (seconds)
  is_playing  boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists rooms_code_idx on public.rooms (code);

-- ─────────────────────────── messages ─────────────────────────
create table if not exists public.messages (
  id          uuid primary key default gen_random_uuid(),
  room_id     uuid not null references public.rooms(id) on delete cascade,
  sender_id   text not null,
  sender_name text not null,
  body        text not null,
  -- view-once encrypted image support (see migrations/002_view_once_images.sql)
  kind        text not null default 'text',  -- 'text' | 'image'
  image_id    text,                           -- ciphertext blob id on disk
  image_key   text,                           -- base64 AES-256 key
  image_iv    text,                           -- base64 GCM IV
  image_mime  text,                           -- original mime type
  created_at  timestamptz not null default now()
);

create index if not exists messages_room_idx on public.messages (room_id, created_at);

-- Tracks who has opened a given view-once image (one view per user).
create table if not exists public.image_views (
  image_id  text not null,
  user_id   text not null,
  viewed_at timestamptz not null default now(),
  primary key (image_id, user_id)
);

-- ════════════════════════════════════════════════════════════════════════
-- Row Level Security
-- This is a hobby / friends-only app accessed with the anon key, so the
-- policies below are permissive (anyone with the anon key can read/write).
-- Tighten these later if you add real auth.
-- ════════════════════════════════════════════════════════════════════════
alter table public.movies      enable row level security;
alter table public.rooms       enable row level security;
alter table public.messages    enable row level security;
alter table public.image_views enable row level security;

-- movies
drop policy if exists "movies_all" on public.movies;
create policy "movies_all" on public.movies
  for all using (true) with check (true);

-- rooms
drop policy if exists "rooms_all" on public.rooms;
create policy "rooms_all" on public.rooms
  for all using (true) with check (true);

-- messages
drop policy if exists "messages_all" on public.messages;
create policy "messages_all" on public.messages
  for all using (true) with check (true);

-- image_views
drop policy if exists "image_views_all" on public.image_views;
create policy "image_views_all" on public.image_views
  for all using (true) with check (true);

-- ════════════════════════════════════════════════════════════════════════
-- Realtime — broadcast playback sync & reactions over channels (no table
-- needed), but we DO want Postgres Changes for chat + room state so that
-- late joiners / reloads get history. Add these tables to the publication.
-- ════════════════════════════════════════════════════════════════════════
do $$
begin
  -- messages
  begin
    alter publication supabase_realtime add table public.messages;
  exception when duplicate_object then null;
  end;
  -- rooms
  begin
    alter publication supabase_realtime add table public.rooms;
  exception when duplicate_object then null;
  end;
  -- movies (so the library page can live-update conversion status)
  begin
    alter publication supabase_realtime add table public.movies;
  exception when duplicate_object then null;
  end;
end $$;

-- Make sure updated_at bumps on row updates
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

drop trigger if exists rooms_touch on public.rooms;
create trigger rooms_touch before update on public.rooms
  for each row execute function public.touch_updated_at();

drop trigger if exists movies_touch on public.movies;
create trigger movies_touch before update on public.movies
  for each row execute function public.touch_updated_at();
