import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

// GET /api/convert/status            → all movies
// GET /api/convert/status?id=<uuid>  → one movie
export async function GET(req: NextRequest) {
  try {
    const admin = getSupabaseAdmin();
    const id = req.nextUrl.searchParams.get("id");

    if (id) {
      const { data, error } = await admin
        .from("movies")
        .select("*")
        .eq("id", id)
        .maybeSingle();
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ movie: data });
    }

    const { data, error } = await admin
      .from("movies")
      .select("*")
      .order("created_at", { ascending: false });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ movies: data ?? [] });
  } catch (err: any) {
    return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
  }
}
