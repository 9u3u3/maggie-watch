-- ════════════════════════════════════════════════════════════════════════
-- MaggieWatch — view-once encrypted images in chat
-- Run this in the Supabase SQL Editor (after the base schema.sql).
-- Idempotent: safe to re-run.
-- ════════════════════════════════════════════════════════════════════════

-- Extend chat messages to optionally carry an encrypted, view-once image.
-- The image bytes live as ciphertext on the host's disk (media/uploads);
-- only the AES-GCM key + IV are stored here.
alter table public.messages
  add column if not exists kind       text not null default 'text',  -- 'text' | 'image'
  add column if not exists image_id   text,                           -- ciphertext blob id on disk
  add column if not exists image_key  text,                           -- base64 AES-256 key
  add column if not exists image_iv   text,                           -- base64 GCM IV
  add column if not exists image_mime text;                           -- original mime type

-- Tracks who has already opened a given view-once image. The presence of a
-- row means that user has used up their single view.
create table if not exists public.image_views (
  image_id  text not null,
  user_id   text not null,
  viewed_at timestamptz not null default now(),
  primary key (image_id, user_id)
);

alter table public.image_views enable row level security;

-- Writes happen only via the server (service-role) view endpoint, but keep a
-- permissive policy consistent with the rest of this hobby app.
drop policy if exists "image_views_all" on public.image_views;
create policy "image_views_all" on public.image_views
  for all using (true) with check (true);
