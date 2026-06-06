import { createClient, SupabaseClient } from "@supabase/supabase-js";

let _admin: SupabaseClient | null = null;

/**
 * Server-only Supabase client using the service-role key. NEVER import this
 * from a "use client" module — it would leak the service key to the browser.
 */
export function getSupabaseAdmin(): SupabaseClient {
  if (_admin) return _admin;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceKey) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY in .env"
    );
  }

  _admin = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    // Next.js patches global fetch and caches it by default in the App Router,
    // which makes Supabase reads return STALE rows. Force no-store so every
    // query hits the database fresh.
    global: {
      fetch: (input: any, init?: any) =>
        fetch(input, { ...init, cache: "no-store" }),
    },
  });
  return _admin;
}
