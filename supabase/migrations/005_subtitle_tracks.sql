-- ════════════════════════════════════════════════════════════════════════
-- Migration 005 — subtitle support
-- Adds a column to store the subtitle (WebVTT) tracks a movie has, whether
-- auto-extracted from the source during conversion or uploaded by hand.
-- Run this in the Supabase SQL Editor on an existing install. (Fresh installs
-- already get it from schema.sql.)
-- ════════════════════════════════════════════════════════════════════════

-- Each entry: { "i": 0, "label": "English", "lang": "eng",
--               "file": "<id>.s0.vtt", "source": "embedded" | "upload" }.
-- i is unique within a movie. Null/empty = no subtitles.
alter table public.movies
  add column if not exists subtitle_tracks jsonb;
