#!/usr/bin/env node
// CLI fallback for converting a movie without the web UI.
//
//   node scripts/convert.mjs "My Movie.mkv"
//
// Reads from MEDIA_SOURCE_DIR, writes an MP4 to MEDIA_CONVERTED_DIR, and
// updates the Supabase `movies` table so the file shows up in the app.
//
// Requires .env with Supabase keys (loaded manually below — no extra deps).

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

// ── tiny .env loader (no dotenv dependency) ──────────────────────────────
function loadEnv() {
  const p = path.resolve(".env");
  if (!fs.existsSync(p)) return;
  for (const line of fs.readFileSync(p, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !process.env[m[1]]) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
}
loadEnv();

const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";
const SOURCE_DIR = path.resolve(process.env.MEDIA_SOURCE_DIR || "./media/source");
const CONVERTED_DIR = path.resolve(
  process.env.MEDIA_CONVERTED_DIR || "./media/converted"
);

const SUPA_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPA_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args);
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.on("error", reject);
    p.on("close", (code) => resolve({ code, out }));
  });
}

async function probe(file) {
  const { out } = await run(FFPROBE, [
    "-v", "error", "-print_format", "json",
    "-show_streams", "-show_format", file,
  ]);
  const json = JSON.parse(out || "{}");
  const v = (json.streams || []).find((s) => s.codec_type === "video");
  const a = (json.streams || []).find((s) => s.codec_type === "audio");
  return {
    videoCodec: v?.codec_name ?? null,
    videoProfile: v?.profile ?? null,
    pixFmt: v?.pix_fmt ?? null,
    audioCodec: a?.codec_name ?? null,
    audioProfile: a?.profile ?? null,
    duration: parseFloat(json.format?.duration) || null,
  };
}

function videoCanCopy(p) {
  const v = (p.videoCodec || "").toLowerCase();
  if (v !== "h264" && v !== "avc1") return false;
  if ((p.pixFmt || "").toLowerCase() !== "yuv420p") return false;
  const prof = (p.videoProfile || "").toLowerCase();
  return ["constrained baseline", "baseline", "main", "high"].includes(prof);
}
function audioCanCopy(p) {
  return (p.audioCodec || "").toLowerCase() === "aac" &&
         (p.audioProfile || "").toLowerCase() === "lc";
}
function args(input, output, vCopy, aCopy) {
  const a = ["-y", "-fflags", "+genpts", "-i", input, "-map", "0:v:0?", "-map", "0:a:0?"];
  if (vCopy) a.push("-c:v", "copy");
  else a.push("-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p");
  if (aCopy) a.push("-c:a", "copy");
  else a.push("-c:a", "aac", "-b:a", "192k", "-ac", "2");
  a.push("-movflags", "+faststart", output);
  return a;
}
async function validateVideo(file) {
  const { code } = await new Promise((resolve) => {
    const p = spawn(FFMPEG, ["-v", "error", "-i", file, "-map", "0:v:0", "-f", "null", "-"]);
    let errLines = 0;
    p.stderr.on("data", (d) => (errLines += (d.toString().match(/\n/g) || []).length));
    p.on("close", (c) => resolve({ code: c, errLines }));
  }).then((r) => ({ code: r.errLines }));
  return code > 5;
}
function spawnInherit(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(FFMPEG, args, { stdio: "inherit" });
    proc.on("error", reject);
    proc.on("close", (c) => (c === 0 ? resolve() : reject(new Error(`ffmpeg exit ${c}`))));
  });
}

// Optional Supabase write via REST (PostgREST). Skipped if keys missing.
async function upsertMovie(row, match) {
  if (!SUPA_URL || !SUPA_KEY) return null;
  const headers = {
    apikey: SUPA_KEY,
    Authorization: `Bearer ${SUPA_KEY}`,
    "Content-Type": "application/json",
    Prefer: "return=representation,resolution=merge-duplicates",
  };
  if (match) {
    // update by source_filename
    const url = `${SUPA_URL}/rest/v1/movies?source_filename=eq.${encodeURIComponent(match)}`;
    const r = await fetch(url, { method: "PATCH", headers, body: JSON.stringify(row) });
    const data = await r.json();
    return Array.isArray(data) ? data[0] : data;
  }
  const r = await fetch(`${SUPA_URL}/rest/v1/movies`, {
    method: "POST",
    headers,
    body: JSON.stringify(row),
  });
  const data = await r.json();
  return Array.isArray(data) ? data[0] : data;
}

async function main() {
  const arg = process.argv[2];
  if (!arg) {
    console.error('Usage: node scripts/convert.mjs "filename.mkv"');
    process.exit(1);
  }
  const base = path.basename(arg);
  const input = path.join(SOURCE_DIR, base);
  if (!fs.existsSync(input)) {
    console.error(`Not found: ${input}`);
    process.exit(1);
  }
  fs.mkdirSync(CONVERTED_DIR, { recursive: true });

  const info = await probe(input);
  let vCopy = videoCanCopy(info);
  const aCopy = audioCanCopy(info);
  const mode = vCopy && aCopy ? "remux" : "transcode";

  const id = crypto.randomUUID();
  const outName = `${id}.mp4`;
  const output = path.join(CONVERTED_DIR, outName);

  console.log(
    `Source: video=${info.videoCodec}/${info.videoProfile}/${info.pixFmt} ` +
    `audio=${info.audioCodec}/${info.audioProfile}`
  );
  console.log(`Video: ${vCopy ? "copy" : "transcode"}  Audio: ${aCopy ? "copy" : "transcode (AAC-LC)"}  →  ${outName}`);

  // create/refresh DB row as 'converting'
  const existing = await upsertMovie(
    {
      title: base.replace(/\.[^.]+$/, ""),
      source_filename: base,
      status: "converting",
      progress: 0,
      mode,
      duration: info.duration,
    },
    base
  ).catch(() => null);

  // if no existing row was matched, insert one
  let movieId = existing?.id || null;
  if (!movieId) {
    const created = await upsertMovie({
      id,
      title: base.replace(/\.[^.]+$/, ""),
      source_filename: base,
      status: "converting",
      progress: 0,
      mode,
      duration: info.duration,
    }).catch(() => null);
    movieId = created?.id || id;
  }

  await spawnInherit(args(input, output, vCopy, aCopy));

  // If we copied the video, decode-validate it; transcode on broken bitstream.
  if (vCopy) {
    console.log("Validating video bitstream…");
    if (await validateVideo(output)) {
      console.log("⚠ Broken frames detected — re-encoding video for browser playback.");
      vCopy = false;
      await spawnInherit(args(input, output, false, aCopy));
    }
  }

  const size = fs.existsSync(output) ? fs.statSync(output).size : null;
  await upsertMovie(
    {
      status: "ready",
      progress: 100,
      converted_filename: outName,
      size_bytes: size,
    },
    base
  ).catch(() => null);

  console.log(`\n✓ Done: ${output}`);
  if (!SUPA_URL || !SUPA_KEY) {
    console.log("(Supabase keys not set — DB was not updated; use the web UI instead.)");
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
