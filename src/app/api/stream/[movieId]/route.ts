import { NextRequest } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { CONVERTED_DIR } from "@/lib/ffmpeg";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

// GET /api/stream/<movieId>
// Streams the converted .mp4 from disk, honoring the Range header so the
// browser can seek and buffer (HTTP 206 Partial Content).
export async function GET(
  req: NextRequest,
  { params }: { params: { movieId: string } }
) {
  const admin = getSupabaseAdmin();
  const { data: movie } = await admin
    .from("movies")
    .select("converted_filename, status")
    .eq("id", params.movieId)
    .maybeSingle();

  if (!movie || movie.status !== "ready" || !movie.converted_filename) {
    return new Response("Movie not ready", { status: 404 });
  }

  // converted_filename is "<id>.mp4" produced by us; basename guards traversal.
  const filePath = path.join(CONVERTED_DIR, path.basename(movie.converted_filename));
  if (!fs.existsSync(filePath)) {
    return new Response("File missing on disk", { status: 404 });
  }

  const stat = fs.statSync(filePath);
  const fileSize = stat.size;
  const range = req.headers.get("range");

  const baseHeaders: Record<string, string> = {
    "Content-Type": "video/mp4",
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
  };

  // No Range header → return the whole file.
  if (!range) {
    const nodeStream = fs.createReadStream(filePath);
    return new Response(Readable.toWeb(nodeStream) as ReadableStream, {
      status: 200,
      headers: { ...baseHeaders, "Content-Length": String(fileSize) },
    });
  }

  // Parse "bytes=start-end". Handles three forms:
  //   bytes=START-END  → explicit window
  //   bytes=START-     → from START to EOF
  //   bytes=-N         → the LAST N bytes (suffix)
  const match = /bytes=(\d*)-(\d*)/.exec(range);
  let start: number;
  let end: number;

  if (match && match[1] === "" && match[2] !== "") {
    // Suffix range: last N bytes.
    const n = parseInt(match[2], 10);
    start = Math.max(0, fileSize - n);
    end = fileSize - 1;
  } else {
    start = match && match[1] ? parseInt(match[1], 10) : 0;
    end = match && match[2] ? parseInt(match[2], 10) : fileSize - 1;
  }

  if (Number.isNaN(start) || start < 0) start = 0;
  if (Number.isNaN(end) || end >= fileSize) end = fileSize - 1;

  if (start > end || start >= fileSize) {
    return new Response("Requested range not satisfiable", {
      status: 416,
      headers: { "Content-Range": `bytes */${fileSize}` },
    });
  }

  const chunkSize = end - start + 1;
  const nodeStream = fs.createReadStream(filePath, { start, end });
  // Client aborts (seeking/closing) destroy the stream — swallow the resulting
  // error so it doesn't surface as an unhandled exception.
  nodeStream.on("error", () => {});

  return new Response(Readable.toWeb(nodeStream) as ReadableStream, {
    status: 206,
    headers: {
      ...baseHeaders,
      "Content-Range": `bytes ${start}-${end}/${fileSize}`,
      "Content-Length": String(chunkSize),
    },
  });
}
