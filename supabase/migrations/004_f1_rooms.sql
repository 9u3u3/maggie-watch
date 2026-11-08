-- ════════════════════════════════════════════════════════════════════════
-- Migration 004 — Formula 1 live rooms
-- Adds a `kind` discriminator to rooms so a room can be a normal movie watch
-- party ('movie', the default) or a live F1 stream ('f1'). F1 rooms carry no
-- movie_id and don't use playhead sync — they embed a live third-party feed.
-- Run this in the Supabase SQL Editor on an existing install. (Fresh installs
-- already get it from schema.sql.)
-- ════════════════════════════════════════════════════════════════════════

alter table public.rooms
  add column if not exists kind text not null default 'movie';

alter table public.rooms
  drop constraint if exists rooms_kind_check;
alter table public.rooms
  add constraint rooms_kind_check check (kind in ('movie', 'f1'));
