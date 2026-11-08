-- ════════════════════════════════════════════════════════════════════════
-- Migration 003 — multi-audio (dual-language) support
-- Adds a column to store the per-language audio renditions a movie has.
-- Run this in the Supabase SQL Editor on an existing install. (Fresh installs
-- already get it from schema.sql.)
-- ════════════════════════════════════════════════════════════════════════

-- Each entry: { "i": <index>, "label": "Hindi", "file": "<id>.a1.mp4" }.
-- i = 0 is the main converted_filename (default audio). Null/empty = single
-- audio track (nothing to switch).
alter table public.movies
  add column if not exists audio_tracks jsonb;
