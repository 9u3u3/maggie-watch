import { NextRequest, NextResponse } from "next/server";
import path from "node:path";
import fs from "node:fs";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import {
  SOURCE_DIR, CONVERTED_DIR, VIDEO_EXTS, probe, assessDirectPlay, isRunning,
} from "@/lib/ffmpeg";

export const dynamic = "force-dynamic";

// POST /api/direct  { sourceFilename, force? }
// Registers a movie that streams its RAW source file with no ffmpeg pass.
// Cheap ffprobe gate: if the container can't play in a browser we refuse
// (unless force), telling the caller to Convert instead.
export async function POST(req: NextRequest) {
  try {
    const { sourceFilename, force } = await req.json();
    if (!sourceFilename || typeof sourceFilename !== "string") {
      return NextResponse.json({ error: "sourceFilename required" }, { status: 400 });
    }

    const base = path.basename(sourceFilename); // guard path traversal
    const ext = path.extname(base).toLowerCase();
    if (!VIDEO_EXTS.includes(ext)) {
      return NextResponse.json({ error: "Unsupported file type" }, { status: 400 });
    }
    const full = path.join(SOURCE_DIR, base);
    if (!fs.existsSync(full)) {
      return NextResponse.json({ error: "File not found in source dir" }, { status: 404 });
    }

    // One quick, non-decoding probe to classify playability (real container +
    // codecs + faststart), passing the path so faststart can be checked.
    const info = await probe(full);
    const assess = assessDirectPlay(info, ext, full);
    if (assess.level === "no" && !force) {
      return NextResponse.json(
        { error: assess.reason, level: assess.level },
        { status: 422 }
      );
    }

    const admin = getSupabaseAdmin();
    const stat = fs.statSync(full);
    const title = base.replace(/\.[^.]+$/, "");

    const { data: existing } = await admin
      .from("movies")
      .select("id, converted_filename")
      .eq("source_filename", base)
      .maybeSingle();

    // Don't clobber an in-flight conversion for this file.
    if (existing && isRunning(existing.id)) {
      return NextResponse.json({ error: "This file is currently converting." }, { status: 409 });
    }

    // A direct movie is marked by a NULL converted_filename + mode 'direct'.
    // (The stream route treats "ready with no converted file" as play-source.)
    const row = {
      title,
      source_filename: base,
      status: "ready" as const,
      progress: 100,
      mode: "direct",
      converted_filename: null,
      duration: info.duration,
      size_bytes: stat.size,
      error: null,
    };

    let movieId: string;
    if (existing) {
      movieId = existing.id;
      // If we're replacing a previously-converted entry, drop its stale .mp4.
      if (existing.converted_filename) {
        const old = path.join(CONVERTED_DIR, path.basename(existing.converted_filename));
        try { if (fs.existsSync(old)) fs.unlinkSync(old); } catch {}
      }
      await admin.from("movies").update(row).eq("id", movieId);
    } else {
      const { data, error } = await admin.from("movies").insert(row).select("id").single();
      if (error || !data) {
        return NextResponse.json({ error: error?.message || "insert failed" }, { status: 500 });
      }
      movieId = data.id;
    }

    console.log(`[api/direct] added "${base}" as direct-play (${assess.level}) → id=${movieId}`);
    return NextResponse.json({
      id: movieId,
      status: "ready",
      mode: "direct",
      level: assess.level,
      reason: assess.reason,
    });
  } catch (err: any) {
    console.error("[api/direct] error:", err?.message || err);
    return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
  }
}
