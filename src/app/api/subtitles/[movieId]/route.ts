import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { SUBTITLE_DIR, srtToVtt, type SubtitleTrack } from "@/lib/ffmpeg";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const runtime = "nodejs";

const MAX_SUB_BYTES = 5 * 1024 * 1024; // 5 MB — subtitle files are tiny

function readTracks(v: unknown): SubtitleTrack[] {
  return Array.isArray(v) ? (v as SubtitleTrack[]) : [];
}

// GET /api/subtitles/<movieId>?s=<i> — serve one subtitle track as WebVTT.
export async function GET(
  req: NextRequest,
  { params }: { params: { movieId: string } }
) {
  const s = parseInt(req.nextUrl.searchParams.get("s") || "", 10);
  if (Number.isNaN(s)) {
    return new Response("Missing ?s=<index>", { status: 400 });
  }

  const admin = getSupabaseAdmin();
  const { data: movie } = await admin
    .from("movies")
    .select("subtitle_tracks")
    .eq("id", params.movieId)
    .maybeSingle();

  const track = readTracks(movie?.subtitle_tracks).find((t) => t.i === s);
  if (!track) {
    return new Response("Subtitle not found", { status: 404 });
  }

  // Files are always "<id>.s<i>.vtt" produced by us; basename guards traversal.
  const filePath = path.join(SUBTITLE_DIR, path.basename(track.file));
  if (!fs.existsSync(filePath)) {
    return new Response("Subtitle file missing on disk", { status: 404 });
  }

  const body = fs.readFileSync(filePath);
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/vtt; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

// POST /api/subtitles/<movieId> — upload an .srt or .vtt file (multipart form,
// field "file"; optional "label"). Converts SRT→VTT, stores it, and appends a
// new track to the movie. Returns the updated subtitle_tracks list.
export async function POST(
  req: NextRequest,
  { params }: { params: { movieId: string } }
) {
  try {
    const admin = getSupabaseAdmin();
    const { data: movie, error: mErr } = await admin
      .from("movies")
      .select("id, subtitle_tracks")
      .eq("id", params.movieId)
      .maybeSingle();
    if (mErr) throw mErr;
    if (!movie) return NextResponse.json({ error: "Movie not found" }, { status: 404 });

    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "No file uploaded" }, { status: 400 });
    }
    if (file.size > MAX_SUB_BYTES) {
      return NextResponse.json({ error: "Subtitle too large (max 5MB)" }, { status: 413 });
    }

    const ext = path.extname(file.name).toLowerCase();
    if (ext !== ".srt" && ext !== ".vtt") {
      return NextResponse.json({ error: "Only .srt or .vtt files are supported" }, { status: 400 });
    }

    const raw = Buffer.from(await file.arrayBuffer()).toString("utf8");
    const vtt = srtToVtt(raw); // no-op-ish for .vtt, real conversion for .srt

    const existing = readTracks(movie.subtitle_tracks);
    const nextI = existing.reduce((m, t) => Math.max(m, t.i), -1) + 1;

    const rawLabel = (form.get("label") as string | null)?.trim();
    const label = rawLabel || path.basename(file.name, ext) || `Subtitle ${nextI + 1}`;

    fs.mkdirSync(SUBTITLE_DIR, { recursive: true });
    const name = `${params.movieId}.s${nextI}.vtt`;
    fs.writeFileSync(path.join(SUBTITLE_DIR, name), vtt, "utf8");

    const track: SubtitleTrack = { i: nextI, label, lang: null, file: name, source: "upload" };
    const updated = [...existing, track];

    const { error: uErr } = await admin
      .from("movies")
      .update({ subtitle_tracks: updated })
      .eq("id", params.movieId);
    if (uErr) throw uErr;

    return NextResponse.json({ tracks: updated });
  } catch (err: any) {
    console.error("[api/subtitles POST] error:", err?.message || err);
    return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
  }
}

// DELETE /api/subtitles/<movieId>?s=<i> — remove one subtitle track.
export async function DELETE(
  req: NextRequest,
  { params }: { params: { movieId: string } }
) {
  try {
    const s = parseInt(req.nextUrl.searchParams.get("s") || "", 10);
    if (Number.isNaN(s)) {
      return NextResponse.json({ error: "Missing ?s=<index>" }, { status: 400 });
    }

    const admin = getSupabaseAdmin();
    const { data: movie, error: mErr } = await admin
      .from("movies")
      .select("subtitle_tracks")
      .eq("id", params.movieId)
      .maybeSingle();
    if (mErr) throw mErr;
    if (!movie) return NextResponse.json({ error: "Movie not found" }, { status: 404 });

    const existing = readTracks(movie.subtitle_tracks);
    const target = existing.find((t) => t.i === s);
    if (target) {
      try { fs.unlinkSync(path.join(SUBTITLE_DIR, path.basename(target.file))); } catch {}
    }
    const updated = existing.filter((t) => t.i !== s);

    const { error: uErr } = await admin
      .from("movies")
      .update({ subtitle_tracks: updated })
      .eq("id", params.movieId);
    if (uErr) throw uErr;

    return NextResponse.json({ tracks: updated });
  } catch (err: any) {
    console.error("[api/subtitles DELETE] error:", err?.message || err);
    return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
  }
}
