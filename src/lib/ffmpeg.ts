import { spawn } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import { getSupabaseAdmin } from "./supabaseAdmin";

const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";

export const SOURCE_DIR = path.resolve(
  process.env.MEDIA_SOURCE_DIR || "./media/source"
);
export const CONVERTED_DIR = path.resolve(
  process.env.MEDIA_CONVERTED_DIR || "./media/converted"
);

export const VIDEO_EXTS = [
  ".mkv", ".avi", ".mp4", ".mov", ".m4v", ".webm",
  ".flv", ".wmv", ".ts", ".mpg", ".mpeg", ".3gp", ".ogv",
];

export interface ProbeResult {
  videoCodec: string | null;
  videoProfile: string | null;
  pixFmt: string | null;
  audioCodec: string | null;
  audioProfile: string | null;
  duration: number | null; // seconds
}

function run(cmd: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args);
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d.toString()));
    p.stderr.on("data", (d) => (stderr += d.toString()));
    p.on("error", reject);
    p.on("close", (code) => resolve({ code: code ?? 0, stdout, stderr }));
  });
}

/** Inspect a source file with ffprobe. */
export async function probe(file: string): Promise<ProbeResult> {
  const { stdout } = await run(FFPROBE, [
    "-v", "error",
    "-print_format", "json",
    "-show_streams",
    "-show_format",
    file,
  ]);
  let json: any = {};
  try {
    json = JSON.parse(stdout);
  } catch {
    return {
      videoCodec: null, videoProfile: null, pixFmt: null,
      audioCodec: null, audioProfile: null, duration: null,
    };
  }
  const streams: any[] = json.streams || [];
  const v = streams.find((s) => s.codec_type === "video");
  const a = streams.find((s) => s.codec_type === "audio");
  const duration =
    parseFloat(json.format?.duration) ||
    parseFloat(v?.duration) ||
    null;
  return {
    videoCodec: v?.codec_name ?? null,
    videoProfile: v?.profile ?? null,
    pixFmt: v?.pix_fmt ?? null,
    audioCodec: a?.codec_name ?? null,
    audioProfile: a?.profile ?? null,
    duration: Number.isFinite(duration) ? duration : null,
  };
}

/**
 * Can we COPY the video stream as-is? Only when it's 8-bit H.264 in a
 * browser-safe profile. Note: a clean-looking probe does NOT guarantee a
 * playable bitstream — files from download sites often have broken NAL
 * framing that only a decode pass reveals (see validateVideo).
 */
export function videoCanCopy(p: ProbeResult): boolean {
  const v = (p.videoCodec || "").toLowerCase();
  if (v !== "h264" && v !== "avc1") return false;
  // Browsers reliably decode only 8-bit 4:2:0.
  if ((p.pixFmt || "").toLowerCase() !== "yuv420p") return false;
  const prof = (p.videoProfile || "").toLowerCase();
  return ["constrained baseline", "baseline", "main", "high"].includes(prof);
}

/**
 * Can we COPY the audio stream as-is? Only true AAC-LC. HE-AAC / HE-AACv2 /
 * other profiles play in VLC but are unreliable in browsers (often silent).
 */
export function audioCanCopy(p: ProbeResult): boolean {
  const a = (p.audioCodec || "").toLowerCase();
  if (a !== "aac") return false;
  const prof = (p.audioProfile || "").toLowerCase();
  return prof === "lc"; // exactly AAC-LC, not HE-AAC
}

function buildArgs(
  input: string,
  output: string,
  vCopy: boolean,
  aCopy: boolean
): string[] {
  const args = [
    "-y",
    "-fflags", "+genpts",
    "-i", input,
    // first video + first audio only (skip subtitle/data tracks that break mp4)
    "-map", "0:v:0?",
    "-map", "0:a:0?",
  ];

  if (vCopy) {
    args.push("-c:v", "copy");
  } else {
    args.push(
      "-c:v", "libx264",
      "-preset", "veryfast",
      "-crf", "23",
      "-pix_fmt", "yuv420p"
    );
  }

  if (aCopy) {
    args.push("-c:a", "copy");
  } else {
    // Standard AAC-LC stereo — the universally browser-playable choice.
    args.push("-c:a", "aac", "-b:a", "192k", "-ac", "2");
  }

  args.push("-movflags", "+faststart", "-progress", "pipe:2", output);
  return args;
}

/**
 * Decode the output video stream and count hard errors. Broken NAL framing
 * (common in downloaded files) shows up here as "Invalid NAL unit size" /
 * "missing picture" lines. Returns true if the stream is too broken to ship.
 */
async function validateVideo(file: string): Promise<boolean> {
  const { stderr } = await run(FFMPEG, [
    "-v", "error",
    "-i", file,
    "-map", "0:v:0",
    "-f", "null",
    "-",
  ]);
  const errors = stderr.split("\n").filter((l) => l.trim().length > 0);
  // A handful of benign warnings can appear; real corruption produces many.
  return errors.length > 5;
}

function ffmpegWithProgress(
  args: string[],
  totalDuration: number,
  onProgress: (pct: number) => void
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const proc = spawn(FFMPEG, args);
    let lastWrite = 0;
    proc.stderr.on("data", (chunk: Buffer) => {
      const m = [...chunk.toString().matchAll(/out_time_ms=(\d+)/g)].pop();
      if (m && totalDuration > 0) {
        const seconds = parseInt(m[1], 10) / 1_000_000;
        const pct = Math.max(0, Math.min(99, Math.round((seconds / totalDuration) * 100)));
        const now = Date.now();
        if (now - lastWrite > 1000) {
          lastWrite = now;
          onProgress(pct);
        }
      }
    });
    proc.on("error", reject);
    proc.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`ffmpeg exited with code ${code}`))
    );
  });
}

// Track running jobs in-process so we don't launch two ffmpegs for one movie.
const running = new Set<string>();
export function isRunning(movieId: string): boolean {
  return running.has(movieId);
}

/**
 * Convert a movie. Updates the `movies` row (status/progress/mode/error)
 * in Supabase as it goes. Resolves when ffmpeg exits.
 */
export async function convertMovie(opts: {
  movieId: string;
  sourceFilename: string;
  durationHint?: number | null;
}): Promise<void> {
  const { movieId, sourceFilename } = opts;
  if (running.has(movieId)) return;
  running.add(movieId);

  const admin = getSupabaseAdmin();
  const input = path.join(SOURCE_DIR, sourceFilename);
  const outName = `${movieId}.mp4`;
  const output = path.join(CONVERTED_DIR, outName);

  fs.mkdirSync(CONVERTED_DIR, { recursive: true });

  const setMode = (mode: string, progress?: number) =>
    admin
      .from("movies")
      .update(progress === undefined ? { mode } : { mode, progress })
      .eq("id", movieId)
      .then(() => {});

  let lastLogged = -1;
  const onProgress = (pct: number) => {
    if (pct !== lastLogged && pct % 5 === 0) {
      lastLogged = pct;
      console.log(`[convert ${sourceFilename}] ${pct}%`);
    }
    admin.from("movies").update({ progress: pct }).eq("id", movieId).then(() => {});
  };

  try {
    console.log(`[convert] ▶ starting "${sourceFilename}" (id=${movieId})`);
    if (!fs.existsSync(input)) {
      throw new Error(`Source file not found: ${sourceFilename}`);
    }

    const info = await probe(input);
    const totalDuration = info.duration || opts.durationHint || 0;

    let vCopy = videoCanCopy(info);
    const aCopy = audioCanCopy(info);
    const initialMode = vCopy && aCopy ? "remux" : "transcode";
    console.log(
      `[convert] ${sourceFilename}: video=${info.videoCodec}/${info.videoProfile}/${info.pixFmt} ` +
      `→ ${vCopy ? "copy" : "transcode"}; audio=${info.audioCodec}/${info.audioProfile} ` +
      `→ ${aCopy ? "copy" : "transcode"}; duration=${Math.round(totalDuration)}s`
    );

    await admin
      .from("movies")
      .update({
        status: "converting",
        progress: 0,
        mode: initialMode,
        duration: info.duration,
      })
      .eq("id", movieId);

    // Pass 1: per-stream copy/encode based on probe.
    await ffmpegWithProgress(
      buildArgs(input, output, vCopy, aCopy),
      totalDuration,
      onProgress
    );

    // If we copied the video, the probe can't tell us whether the bitstream
    // is actually playable. Decode-validate; if it's broken, transcode.
    if (vCopy) {
      console.log(`[convert] ${sourceFilename}: validating copied video bitstream…`);
      await setMode("validating");
      const broken = await validateVideo(output);
      if (broken) {
        console.log(`[convert] ${sourceFilename}: ⚠ broken frames — re-encoding video.`);
        vCopy = false;
        await setMode("transcode", 0);
        await ffmpegWithProgress(
          buildArgs(input, output, false, aCopy),
          totalDuration,
          onProgress
        );
      }
    }

    const size = fs.existsSync(output) ? fs.statSync(output).size : null;

    await admin
      .from("movies")
      .update({
        status: "ready",
        progress: 100,
        mode: vCopy ? "remux" : "transcode",
        converted_filename: outName,
        size_bytes: size,
      })
      .eq("id", movieId);
    console.log(`[convert] ✓ done "${sourceFilename}" (${vCopy ? "remux" : "transcode"})`);
  } catch (err: any) {
    console.error(`[convert] ✗ failed "${sourceFilename}":`, err?.message || err);
    await admin
      .from("movies")
      .update({ status: "error", error: String(err?.message || err) })
      .eq("id", movieId);
    // best-effort cleanup of partial output
    try {
      if (fs.existsSync(output)) fs.unlinkSync(output);
    } catch {}
  } finally {
    running.delete(movieId);
  }
}
