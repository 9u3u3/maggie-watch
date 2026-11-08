import { NextRequest } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { CONVERTED_DIR, SOURCE_DIR, mimeForExt } from "@/lib/ffmpeg";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

// Bridge a Node file stream into a Web ReadableStream that is SAFE to abort.
//
// Video playback aborts range requests constantly (seek / re-buffer / close).
// Node's built-in Readable.toWeb() doesn't stop reading the file when the
// consumer cancels, so it keeps calling controller.enqueue() on a closed
// controller → "ERR_INVALID_STATE: Controller is already closed", which
// escapes as an *uncaught exception* and can crash the dev server.
//
// This version owns the wiring: on cancel() it destroys the file stream, and
// every enqueue/close/error is guarded + flag-gated so nothing touches the
// controller after it's done. Backpressure is handled with pause()/pull().
function fileToWebStream(
  filePath: string,
  opts?: { start: number; end: number }
): ReadableStream<Uint8Array> {
  const nodeStream = fs.createReadStream(filePath, opts);
  let done = false;

  return new ReadableStream<Uint8Array>({
    start(controller) {
      nodeStream.on("data", (chunk: string | Buffer) => {
        if (done) return;
        try {
          controller.enqueue(
            new Uint8Array(typeof chunk === "string" ? Buffer.from(chunk) : chunk)
          );
        } catch {
          // Controller already closed — the client went away. Stop reading.
          done = true;
          nodeStream.destroy();
          return;
        }
        // Respect backpressure: pause until the consumer asks for more (pull).
        if (controller.desiredSize !== null && controller.desiredSize <= 0) {
          nodeStream.pause();
        }
      });
      nodeStream.on("end", () => {
        if (done) return;
        done = true;
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      });
      nodeStream.on("error", (err) => {
        if (done) return;
        done = true;
        try {
          controller.error(err);
        } catch {
          /* already closed */
        }
      });
    },
    pull() {
      nodeStream.resume();
    },
    cancel() {
      done = true;
      nodeStream.destroy();
    },
  });
}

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
    .select("converted_filename, status, audio_tracks, source_filename")
    .eq("id", params.movieId)
    .maybeSingle();

  if (!movie || movie.status !== "ready") {
    return new Response("Movie not ready", { status: 404 });
  }

  // Direct-play movies are "ready" with no converted file — stream the RAW
  // source straight from media/source with a container-appropriate MIME type.
  // Converted movies stream the .mp4 (and can switch audio renditions).
  const direct = !movie.converted_filename;

  let baseDir: string;
  let fileName: string;
  let contentType: string;

  if (direct) {
    if (!movie.source_filename) {
      return new Response("Movie not ready", { status: 404 });
    }
    baseDir = SOURCE_DIR;
    fileName = movie.source_filename;
    contentType = mimeForExt(path.extname(fileName));
  } else {
    // Pick the audio rendition for ?a=<index>. a=0 (or absent / unknown) → the
    // main converted file. Other indices come from the stored audio_tracks map.
    const a = parseInt(req.nextUrl.searchParams.get("a") || "0", 10);
    baseDir = CONVERTED_DIR;
    fileName = movie.converted_filename;
    contentType = "video/mp4";
    if (a > 0 && Array.isArray(movie.audio_tracks)) {
      const track = (movie.audio_tracks as { i: number; file: string }[]).find((t) => t.i === a);
      if (track?.file) fileName = track.file;
    }
  }

  // basename guards path traversal on the DB-supplied filename.
  const filePath = path.join(baseDir, path.basename(fileName));
  if (!fs.existsSync(filePath)) {
    return new Response("File missing on disk", { status: 404 });
  }

  const stat = fs.statSync(filePath);
  const fileSize = stat.size;
  const range = req.headers.get("range");

  const baseHeaders: Record<string, string> = {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
  };

  // No Range header → return the whole file.
  if (!range) {
    return new Response(fileToWebStream(filePath), {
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
  return new Response(fileToWebStream(filePath, { start, end }), {
    status: 206,
    headers: {
      ...baseHeaders,
      "Content-Range": `bytes ${start}-${end}/${fileSize}`,
      "Content-Length": String(chunkSize),
    },
  });
}
