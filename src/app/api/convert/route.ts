import { NextRequest, NextResponse } from "next/server";
import path from "node:path";
import fs from "node:fs";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { SOURCE_DIR, CONVERTED_DIR, VIDEO_EXTS, convertMovie, isRunning } from "@/lib/ffmpeg";

export const dynamic = "force-dynamic";

// POST /api/convert  { sourceFilename }
// Creates (or reuses) a movies row and kicks off ffmpeg in the background.
// Returns immediately with the movie id; the client polls /api/convert/status.
export async function POST(req: NextRequest) {
  try {
    const { sourceFilename, force } = await req.json();
    if (!sourceFilename || typeof sourceFilename !== "string") {
      return NextResponse.json({ error: "sourceFilename required" }, { status: 400 });
    }

    // Guard against path traversal — only allow a bare filename in SOURCE_DIR.
    const base = path.basename(sourceFilename);
    const ext = path.extname(base).toLowerCase();
    if (!VIDEO_EXTS.includes(ext)) {
      return NextResponse.json({ error: "Unsupported file type" }, { status: 400 });
    }
    const full = path.join(SOURCE_DIR, base);
    if (!fs.existsSync(full)) {
      return NextResponse.json({ error: "File not found in source dir" }, { status: 404 });
    }

    const admin = getSupabaseAdmin();
    const stat = fs.statSync(full);
    const title = base.replace(/\.[^.]+$/, "");

    // Reuse an existing row for this source file if present, unless it's
    // already ready (then just return it).
    const { data: existing } = await admin
      .from("movies")
      .select("*")
      .eq("source_filename", base)
      .maybeSingle();

    let movieId: string;

    if (existing) {
      movieId = existing.id;
      if (isRunning(movieId)) {
        return NextResponse.json({ id: movieId, status: "converting" });
      }
      if (existing.status === "ready" && !force) {
        return NextResponse.json({ id: movieId, status: "ready", reused: true });
      }
      // Re-convert (force, or retry an errored/incomplete one): drop the old
      // output file and reset the row.
      if (existing.converted_filename) {
        const old = path.join(CONVERTED_DIR, path.basename(existing.converted_filename));
        try {
          if (fs.existsSync(old)) fs.unlinkSync(old);
        } catch {}
      }
      await admin
        .from("movies")
        .update({
          status: "pending",
          progress: 0,
          error: null,
          converted_filename: null,
        })
        .eq("id", movieId);
    } else {
      const { data, error } = await admin
        .from("movies")
        .insert({
          title,
          source_filename: base,
          status: "pending",
          size_bytes: stat.size,
        })
        .select("id")
        .single();
      if (error || !data) {
        return NextResponse.json(
          { error: error?.message || "insert failed" },
          { status: 500 }
        );
      }
      movieId = data.id;
    }

    // Fire and forget — do not await the conversion.
    console.log(`[api/convert] queued "${base}" → id=${movieId}`);
    void convertMovie({ movieId, sourceFilename: base });

    return NextResponse.json({ id: movieId, status: "converting" });
  } catch (err: any) {
    console.error("[api/convert] error:", err?.message || err);
    return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
  }
}
