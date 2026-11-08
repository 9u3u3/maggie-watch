import { spawn, ChildProcess } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import { getSupabaseAdmin } from "./supabaseAdmin";

const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";

// ── Hardware-accelerated encoding ────────────────────────────────────────────
// Transcoding video with the CPU (libx264) is slow — a 4K HEVC movie can take
// hours. If an NVIDIA GPU is present we use NVENC (GPU H.264 encoder) + CUDA
// decode, which is many times faster. Auto-on when /dev/nvidia0 exists; force
// with USE_NVENC=1, disable with USE_NVENC=0.
const USE_NVENC =
  process.env.USE_NVENC === "1" ||
  (process.env.USE_NVENC !== "0" && fs.existsSync("/dev/nvidia0"));
// Downscale anything taller than this before encoding — 1080p is plenty for a
// watch party and much faster/smaller than 4K. Set MAX_TRANSCODE_HEIGHT=0 to
// keep the source resolution.
const MAX_HEIGHT = parseInt(process.env.MAX_TRANSCODE_HEIGHT || "1080", 10);

export const SOURCE_DIR = path.resolve(
  process.env.MEDIA_SOURCE_DIR || "./media/source"
);
export const CONVERTED_DIR = path.resolve(
  process.env.MEDIA_CONVERTED_DIR || "./media/converted"
);
export const SUBTITLE_DIR = path.resolve(
  process.env.MEDIA_SUBTITLE_DIR || "./media/subtitles"
);

export const VIDEO_EXTS = [
  ".mkv", ".avi", ".mp4", ".mov", ".m4v", ".webm",
  ".flv", ".wmv", ".ts", ".mpg", ".mpeg", ".3gp", ".ogv",
];

// Containers a browser <video> element can demux natively. Everything else
// (.mkv/.avi/.ts/.flv/.wmv…) has no in-browser demuxer, so it can never
// "direct play" no matter how clean the codecs inside are — it must be remuxed.
export const DIRECT_CONTAINERS = [".mp4", ".m4v", ".mov", ".webm", ".ogv"];

const MIME_BY_EXT: Record<string, string> = {
  ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime",
  ".webm": "video/webm", ".ogv": "video/ogg",
  // Fallbacks — these won't actually play, but set a sane header anyway.
  ".mkv": "video/x-matroska", ".avi": "video/x-msvideo", ".ts": "video/mp2t",
};

/** Best-guess Content-Type for a raw source file we stream without converting. */
export function mimeForExt(ext: string): string {
  return MIME_BY_EXT[ext.toLowerCase()] || "video/mp4";
}

export type DirectLevel = "good" | "risky" | "no";

/**
 * Map ffprobe's format_name to a browser-native container, or null if browsers
 * can't demux it. CRITICAL: we use the REAL format here, not the file
 * extension — lots of downloads are actually MPEG-TS (or MKV) with a lying
 * ".mp4" name, and ffprobe sees through that. Only real MP4 and WebM play in
 * <video>; MPEG-TS / AVI / MKV / FLV do not.
 */
function browserContainer(formatName: string | null, ext: string): "mp4" | "webm" | null {
  const f = (formatName || "").toLowerCase();
  // The MP4 family is reported as "mov,mp4,m4a,3gp,3g2,mj2".
  if (f.includes("mp4") || f.includes("mov") || f.includes("m4a")) return "mp4";
  // ".webm" and ".mkv" BOTH report "matroska,webm" — only real .webm plays, so
  // require the extension to agree before we call it browser-native.
  if (f.includes("webm") && ext.toLowerCase() === ".webm") return "webm";
  return null;
}

/**
 * Is the MP4 "faststart"? True when the `moov` index box comes before `mdat`.
 * If moov is at the end (common in raw downloads), browsers may stall or take a
 * long time to start because they must fetch the tail first. We only read atom
 * HEADERS (a few seeks), so this is cheap even on multi-GB files.
 */
export function hasFaststart(file: string): boolean {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(16);
    let pos = 0;
    let steps = 0;
    while (pos < size && steps < 100) {
      steps++;
      const n = fs.readSync(fd, buf, 0, 16, pos);
      if (n < 8) break;
      let atomSize = buf.readUInt32BE(0);
      const type = buf.toString("latin1", 4, 8);
      if (atomSize === 1) atomSize = Number(buf.readBigUInt64BE(8)); // 64-bit size
      if (type === "moov") return true; // moov before any mdat → faststart
      if (type === "mdat") return false; // mdat first → not faststart
      if (atomSize <= 0) break;
      pos += atomSize;
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== null) try { fs.closeSync(fd); } catch {}
  }
}

/**
 * Decide whether a source file can be streamed to the browser AS-IS with no
 * ffmpeg pass.
 *   "good"  = real MP4/WebM container + H.264/AAC-LC + faststart → just plays.
 *   "risky" = browser-native container but codecs or faststart are iffy.
 *   "no"    = container browsers can't demux (MPEG-TS/MKV/AVI/…) — needs at
 *             least a remux. The reason distinguishes "quick remux (no
 *             re-encode)" from "needs transcoding" so the UI can be honest.
 */
export function assessDirectPlay(
  p: ProbeResult,
  ext: string,
  file?: string
): { level: DirectLevel; reason: string } {
  const container = browserContainer(p.formatName, ext);
  const v = videoCanCopy(p);
  const a = audioCanCopy(p);

  if (!container) {
    const real = (p.formatName || "").split(",")[0] || "this container";
    // If the codecs are already browser-safe, Convert will just REMUX (copy) —
    // fast, no quality loss. Otherwise it must transcode.
    const work = v && a ? "a quick remux — no re-encode" : "transcoding";
    return {
      level: "no",
      reason: `This file is ${real}, which browsers can't play directly. It needs ${work}: click Convert.`,
    };
  }

  if (!(v && a)) {
    const bits: string[] = [];
    if (!v) bits.push(`video is ${p.videoCodec || "?"}/${p.videoProfile || "?"}`);
    if (!a) bits.push(`audio is ${p.audioCodec || "?"}`);
    return {
      level: "risky",
      reason: `Container is browser-native but ${bits.join("; ")} — may not play. Convert if it doesn't.`,
    };
  }

  if (container === "mp4" && file && !hasFaststart(file)) {
    return {
      level: "risky",
      reason: "Codecs are browser-safe but the moov index is at the end, so playback may stall. A quick remux (Convert) fixes it.",
    };
  }

  return { level: "good", reason: "Browser-native container + H.264/AAC — plays directly." };
}

export interface AudioStreamInfo {
  index: number; // ordinal among audio streams (the `a:k` index)
  lang: string | null; // ISO code from tags.language, e.g. "eng", "hin"
  title: string | null; // tags.title, e.g. "Commentary"
  codec: string | null;
  profile: string | null;
}

export interface SubtitleStreamInfo {
  index: number; // ordinal among subtitle streams (the `s:k` index)
  lang: string | null; // ISO code from tags.language
  title: string | null; // tags.title, e.g. "SDH"
  codec: string | null; // subrip / ass / mov_text / hdmv_pgs_subtitle …
}

export interface ProbeResult {
  videoCodec: string | null;
  videoProfile: string | null;
  videoHeight: number | null;
  pixFmt: string | null;
  audioCodec: string | null;
  audioProfile: string | null;
  audioStreams: AudioStreamInfo[];
  subtitleStreams: SubtitleStreamInfo[];
  duration: number | null; // seconds
  formatName: string | null; // ffprobe container id, e.g. "mov,mp4,m4a,…" or "mpegts"
}

// One stored subtitle track: which .vtt file holds it + a human label.
export interface SubtitleTrack {
  i: number; // stable index within a movie (unique across embedded + uploaded)
  label: string; // e.g. "English", "Hindi (SDH)", or an uploaded filename
  lang: string | null; // ISO code when known (used for the <track srclang>)
  file: string; // basename in SUBTITLE_DIR, always "<id>.s<i>.vtt"
  source: "embedded" | "upload"; // where it came from (upload survives re-convert)
}

// Subtitle codecs that are *text* and can be turned into WebVTT. Bitmap subs
// (PGS/VobSub/DVB) are images — they'd need OCR, so we skip them.
export const SUB_TEXT_CODECS = [
  "subrip", "srt", "ass", "ssa", "mov_text", "webvtt", "text", "microdvd", "stl",
];

// One stored audio rendition: which file holds it + a human label.
export interface AudioTrack {
  i: number; // index (0 = the main converted file)
  label: string;
  file: string; // basename in CONVERTED_DIR
}

// Common ISO 639 language codes → friendly names (covers the usual dual-audio
// cases). Anything unknown falls back to the title tag or "Audio N".
const LANG_NAMES: Record<string, string> = {
  en: "English", eng: "English",
  hi: "Hindi", hin: "Hindi",
  ta: "Tamil", tam: "Tamil",
  te: "Telugu", tel: "Telugu",
  ml: "Malayalam", mal: "Malayalam",
  kn: "Kannada", kan: "Kannada",
  bn: "Bengali", ben: "Bengali",
  mr: "Marathi", mar: "Marathi",
  pa: "Punjabi", pan: "Punjabi",
  ur: "Urdu", urd: "Urdu",
  es: "Spanish", spa: "Spanish",
  fr: "French", fre: "French", fra: "French",
  de: "German", ger: "German", deu: "German",
  it: "Italian", ita: "Italian",
  pt: "Portuguese", por: "Portuguese",
  ru: "Russian", rus: "Russian",
  ja: "Japanese", jpn: "Japanese",
  ko: "Korean", kor: "Korean",
  zh: "Chinese", zho: "Chinese", chi: "Chinese",
  ar: "Arabic", ara: "Arabic",
};

/** Build a friendly label for an audio track (language → title → ordinal). */
export function labelForAudio(s: AudioStreamInfo, ordinal: number): string {
  const code = (s.lang || "").toLowerCase();
  const named = LANG_NAMES[code];
  if (named) return s.title ? `${named} (${s.title})` : named;
  if (s.title) return s.title;
  if (code && code !== "und") return code.toUpperCase();
  return `Audio ${ordinal + 1}`;
}

/** Build a friendly label for a subtitle track (language → title → ordinal). */
export function labelForSubtitle(s: SubtitleStreamInfo, ordinal: number): string {
  const code = (s.lang || "").toLowerCase();
  const named = LANG_NAMES[code];
  if (named) return s.title ? `${named} (${s.title})` : named;
  if (s.title) return s.title;
  if (code && code !== "und") return code.toUpperCase();
  return `Subtitle ${ordinal + 1}`;
}

/**
 * Convert SubRip (.srt) text into WebVTT — the only subtitle format browsers
 * render natively via <track>. The two formats are nearly identical; the only
 * required change is the timestamp separator (SRT uses a comma for the
 * milliseconds, VTT a dot) plus the mandatory "WEBVTT" header. If the input is
 * already VTT we just normalise newlines and pass it through.
 */
export function srtToVtt(input: string): string {
  const text = input.replace(/^﻿/, "").replace(/\r\n?/g, "\n"); // strip BOM, normalise EOLs
  if (/^\s*WEBVTT/.test(text)) return `${text.trim()}\n`;
  const body = text
    // 00:00:20,000 --> 00:00:24,400  →  00:00:20.000 --> 00:00:24.400
    .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2")
    .trim();
  return `WEBVTT\n\n${body}\n`;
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
      videoCodec: null, videoProfile: null, videoHeight: null, pixFmt: null,
      audioCodec: null, audioProfile: null, audioStreams: [],
      subtitleStreams: [], duration: null, formatName: null,
    };
  }
  const streams: any[] = json.streams || [];
  const v = streams.find((s) => s.codec_type === "video");
  const audioList = streams.filter((s) => s.codec_type === "audio");
  const a = audioList[0];
  const audioStreams: AudioStreamInfo[] = audioList.map((s, k) => ({
    index: k,
    lang: s.tags?.language ?? null,
    title: s.tags?.title ?? null,
    codec: s.codec_name ?? null,
    profile: s.profile ?? null,
  }));
  const subtitleStreams: SubtitleStreamInfo[] = streams
    .filter((s) => s.codec_type === "subtitle")
    .map((s, k) => ({
      index: k,
      lang: s.tags?.language ?? null,
      title: s.tags?.title ?? null,
      codec: s.codec_name ?? null,
    }));
  const duration =
    parseFloat(json.format?.duration) ||
    parseFloat(v?.duration) ||
    null;
  return {
    videoCodec: v?.codec_name ?? null,
    videoProfile: v?.profile ?? null,
    videoHeight: typeof v?.height === "number" ? v.height : null,
    pixFmt: v?.pix_fmt ?? null,
    audioCodec: a?.codec_name ?? null,
    audioProfile: a?.profile ?? null,
    audioStreams,
    subtitleStreams,
    duration: Number.isFinite(duration) ? duration : null,
    formatName: json.format?.format_name ?? null,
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
  aCopy: boolean,
  srcHeight?: number | null
): string[] {
  const encodeVideo = !vCopy;
  const scaleDown = MAX_HEIGHT > 0 && !!srcHeight && srcHeight > MAX_HEIGHT;

  const args = ["-y", "-fflags", "+genpts"];
  // GPU-decode the source (esp. HEVC) before the input when we're encoding on
  // the GPU. Frames land in system memory so the CPU scale filter can run, then
  // NVENC re-uploads them — still far faster than a full CPU decode+encode.
  if (encodeVideo && USE_NVENC) args.push("-hwaccel", "cuda");

  // first video + first audio only (skip subtitle/data tracks that break mp4)
  args.push("-i", input, "-map", "0:v:0?", "-map", "0:a:0?");

  if (vCopy) {
    args.push("-c:v", "copy");
  } else if (USE_NVENC) {
    // format=yuv420p guarantees 8-bit output (handles 10-bit HEVC sources).
    args.push("-vf", scaleDown ? `scale=-2:${MAX_HEIGHT},format=yuv420p` : "format=yuv420p");
    args.push("-c:v", "h264_nvenc", "-preset", "p5", "-cq", "23", "-profile:v", "high", "-pix_fmt", "yuv420p");
  } else {
    args.push("-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p");
    if (scaleDown) args.push("-vf", `scale=-2:${MAX_HEIGHT}`);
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
  movieId: string,
  args: string[],
  totalDuration: number,
  onProgress: (pct: number) => void
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const proc = spawn(FFMPEG, args);
    procs.set(movieId, proc); // expose the handle so cancelConvert() can kill it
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
    proc.on("error", (err) => {
      procs.delete(movieId);
      reject(err);
    });
    proc.on("close", (code) => {
      procs.delete(movieId);
      // A killed process exits with a null code (and a signal). Surface a
      // recognizable error so convertMovie can tell "cancelled" from "failed".
      if (code === 0) {
        resolve();
      } else if (code === 228) {
        // ffmpeg maps AVERROR(ENOSPC) (-28) to exit 228 (256 − 28): the disk
        // filled up mid-write. Say so plainly instead of a bare code.
        reject(new Error("Ran out of disk space while writing the video — free up space and retry."));
      } else {
        reject(new Error(`ffmpeg exited with code ${code}`));
      }
    });
  });
}

// Conversion registry. CRITICAL: this must be a single shared instance across
// ALL API route handlers. Next.js compiles each route into its own module
// graph, so a plain module-level `const` is NOT shared — /api/convert and
// /api/convert/cancel would each get their own empty copy, and cancel could
// never find the process to kill. Anchoring it on globalThis gives one registry
// for the whole server process (the same trick used for a singleton DB client).
//  - running:   movies with a conversion in flight (dedupes double-starts)
//  - procs:     the live ffmpeg child per movie, so cancel can kill it
//  - cancelled: movies asked to stop
const g = globalThis as unknown as {
  __mwConvertRegistry?: {
    running: Set<string>;
    procs: Map<string, ChildProcess>;
    cancelled: Set<string>;
  };
};
const registry = (g.__mwConvertRegistry ??= {
  running: new Set<string>(),
  procs: new Map<string, ChildProcess>(),
  cancelled: new Set<string>(),
});
const { running, procs, cancelled } = registry;

export function isRunning(movieId: string): boolean {
  return running.has(movieId);
}

/**
 * Ask a running conversion to stop: flag it cancelled and SIGKILL the current
 * ffmpeg child. The killed process makes ffmpegWithProgress reject, which lands
 * in convertMovie's catch; the `cancelled` flag there routes it to a clean
 * "Cancelled" state instead of a hard error. No-op if nothing is running.
 */
export function cancelConvert(movieId: string): boolean {
  if (!running.has(movieId)) return false;
  cancelled.add(movieId);
  const p = procs.get(movieId);
  if (p) {
    try { p.kill("SIGKILL"); } catch {}
  }
  return true;
}

// Throws if the movie was asked to cancel — called between conversion stages.
function throwIfCancelled(movieId: string) {
  if (cancelled.has(movieId)) throw new Error("__cancelled__");
}

/** Free bytes on the filesystem holding `dir`, or null if it can't be read. */
function freeBytes(dir: string): number | null {
  try {
    const s = fs.statfsSync(dir);
    return s.bavail * s.bsize;
  } catch {
    return null;
  }
}

function gib(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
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

  // Drop any stale per-language renditions from a previous conversion.
  try {
    for (const f of fs.readdirSync(CONVERTED_DIR)) {
      if (f.startsWith(`${movieId}.a`) && f.endsWith(".mp4")) {
        fs.unlinkSync(path.join(CONVERTED_DIR, f));
      }
    }
  } catch {}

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

    // Disk-space preflight. A remux copies the streams, so the output is ~the
    // source size; a transcode is smaller but still wants headroom. Fail early
    // with a clear message rather than dying mid-write with a cryptic ENOSPC.
    const srcSize = fs.statSync(input).size;
    const free = freeBytes(CONVERTED_DIR);
    const needed = initialMode === "remux" ? Math.ceil(srcSize * 1.02) : Math.max(2 * 1024 ** 3, Math.ceil(srcSize * 0.3));
    if (free !== null && free < needed) {
      throw new Error(
        `Not enough disk space: this ${initialMode} needs ~${gib(needed)} free but only ${gib(free)} is available. Free up space and retry.`
      );
    }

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
      movieId,
      buildArgs(input, output, vCopy, aCopy, info.videoHeight),
      totalDuration,
      onProgress
    );
    throwIfCancelled(movieId);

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
          movieId,
          buildArgs(input, output, false, aCopy, info.videoHeight),
          totalDuration,
          onProgress
        );
        throwIfCancelled(movieId);
      }
    }

    // ── Multi-audio: one fully-muxed rendition per language ────────────────
    // Browsers can't reliably switch between audio tracks inside a single MP4
    // (the audioTracks API is off by default in Chrome/Firefox). So we emit a
    // separate {id}.a{k}.mp4 for each extra track, copying the already-clean
    // video and transcoding just that track's audio to AAC. The player then
    // switches languages by swapping the <video> src — perfect lip sync, and
    // the choice is broadcast to the whole room.
    const streams = info.audioStreams.length
      ? info.audioStreams
      : [{ index: 0, lang: null, title: null, codec: info.audioCodec, profile: info.audioProfile }];
    const audioTracks: AudioTrack[] = [{ i: 0, label: labelForAudio(streams[0], 0), file: outName }];

    for (let k = 1; k < streams.length; k++) {
      throwIfCancelled(movieId);
      const rName = `${movieId}.a${k}.mp4`;
      const rOut = path.join(CONVERTED_DIR, rName);
      const label = labelForAudio(streams[k], k);
      console.log(`[convert] ${sourceFilename}: building audio rendition ${k} — ${label}`);
      await setMode(`audio ${k}/${streams.length - 1}`);
      const r = await run(FFMPEG, [
        "-y",
        "-i", output, // already-converted, browser-safe video
        "-i", input,  // original source, for its k-th audio stream
        "-map", "0:v:0",
        "-map", `1:a:${k}`,
        "-c:v", "copy",
        "-c:a", "aac", "-b:a", "192k", "-ac", "2",
        "-movflags", "+faststart",
        rOut,
      ]);
      if (r.code !== 0) {
        // Don't fail the whole movie over one extra track — just skip it.
        console.warn(`[convert] ${sourceFilename}: audio rendition ${k} failed, skipping: ${r.stderr.slice(-300)}`);
        try { if (fs.existsSync(rOut)) fs.unlinkSync(rOut); } catch {}
        continue;
      }
      audioTracks.push({ i: k, label, file: rName });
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

    // Best-effort: store the audio-track map. Needs the `audio_tracks` column
    // (migrations/003). If it's missing, the movie still plays single-audio.
    if (audioTracks.length > 1) {
      const { error: atErr } = await admin
        .from("movies")
        .update({ audio_tracks: audioTracks })
        .eq("id", movieId);
      if (atErr) {
        console.warn(`[convert] audio_tracks not saved — run migrations/003_audio_tracks.sql? (${atErr.message})`);
      } else {
        console.log(`[convert] ${sourceFilename}: ${audioTracks.length} audio tracks → ${audioTracks.map((t) => t.label).join(", ")}`);
      }
    }

    // ── Subtitles: extract embedded TEXT subtitle streams to WebVTT ─────────
    // Browsers only render WebVTT via <track>, and only text subs convert to
    // it (bitmap subs like PGS/VobSub would need OCR — skipped). We keep any
    // user-uploaded subtitles across a re-convert and only refresh the
    // embedded ones. Best-effort: needs the `subtitle_tracks` column (005).
    try {
      fs.mkdirSync(SUBTITLE_DIR, { recursive: true });
      const { data: prev, error: readErr } = await admin
        .from("movies")
        .select("subtitle_tracks")
        .eq("id", movieId)
        .maybeSingle();
      if (readErr) throw readErr;

      const existing: SubtitleTrack[] = Array.isArray(prev?.subtitle_tracks)
        ? (prev!.subtitle_tracks as SubtitleTrack[])
        : [];
      // Drop the stale embedded .vtt files; preserve uploaded ones.
      for (const s of existing) {
        if (s.source === "embedded") {
          try { fs.unlinkSync(path.join(SUBTITLE_DIR, path.basename(s.file))); } catch {}
        }
      }
      const kept = existing.filter((s) => s.source === "upload");
      let nextI = kept.reduce((m, s) => Math.max(m, s.i), -1) + 1;
      const subTracks: SubtitleTrack[] = [...kept];

      for (const s of info.subtitleStreams) {
        if (!SUB_TEXT_CODECS.includes((s.codec || "").toLowerCase())) {
          console.log(`[convert] ${sourceFilename}: skipping bitmap subtitle (${s.codec})`);
          continue;
        }
        const name = `${movieId}.s${nextI}.vtt`;
        const outPath = path.join(SUBTITLE_DIR, name);
        const label = labelForSubtitle(s, s.index);
        const r = await run(FFMPEG, ["-y", "-i", input, "-map", `0:s:${s.index}`, "-c:s", "webvtt", outPath]);
        if (r.code !== 0) {
          console.warn(`[convert] ${sourceFilename}: subtitle ${s.index} failed, skipping: ${r.stderr.slice(-200)}`);
          try { if (fs.existsSync(outPath)) fs.unlinkSync(outPath); } catch {}
          continue;
        }
        subTracks.push({ i: nextI, label, lang: s.lang, file: name, source: "embedded" });
        nextI++;
      }

      const { error: stErr } = await admin
        .from("movies")
        .update({ subtitle_tracks: subTracks })
        .eq("id", movieId);
      if (stErr) {
        console.warn(`[convert] subtitle_tracks not saved — run migrations/005_subtitle_tracks.sql? (${stErr.message})`);
      } else if (subTracks.length) {
        console.log(`[convert] ${sourceFilename}: ${subTracks.length} subtitle tracks → ${subTracks.map((t) => t.label).join(", ")}`);
      }
    } catch (subErr: any) {
      console.warn(`[convert] ${sourceFilename}: subtitle extraction skipped (${subErr?.message || subErr})`);
    }

    console.log(`[convert] ✓ done "${sourceFilename}" (${vCopy ? "remux" : "transcode"})`);
  } catch (err: any) {
    const wasCancelled = cancelled.has(movieId) || err?.message === "__cancelled__";
    if (wasCancelled) {
      console.log(`[convert] ⏹ cancelled "${sourceFilename}" (id=${movieId})`);
      // Drop the row entirely so the file reverts to a clean "un-added" state in
      // the library (Play directly / Convert again) — no "Cancelled / Retry"
      // clutter left behind.
      await admin.from("movies").delete().eq("id", movieId);
    } else {
      console.error(`[convert] ✗ failed "${sourceFilename}":`, err?.message || err);
      await admin
        .from("movies")
        .update({ status: "error", error: String(err?.message || err) })
        .eq("id", movieId);
    }
    // best-effort cleanup of partial output
    try {
      if (fs.existsSync(output)) fs.unlinkSync(output);
    } catch {}
  } finally {
    running.delete(movieId);
    procs.delete(movieId);
    cancelled.delete(movieId);
  }
}
