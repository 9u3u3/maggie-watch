"use client";

import { createClient, SupabaseClient } from "@supabase/supabase-js";

let _client: SupabaseClient | null = null;

/**
 * Browser Supabase client (anon key). Singleton so we don't open multiple
 * realtime websockets per tab.
 */
export function getSupabase(): SupabaseClient {
  if (_client) return _client;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !anon) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY. " +
        "Copy .env.example to .env and fill in your Supabase keys."
    );
  }

  _client = createClient(url, anon, {
    realtime: { params: { eventsPerSecond: 20 } },
    global: {
      fetch: (input: any, init?: any) =>
        fetch(input, { ...init, cache: "no-store" }),
    },
  });
  return _client;
}
