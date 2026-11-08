import { NextRequest } from "next/server";

// ════════════════════════════════════════════════════════════════════════
// F1 live-stream proxy
// ------------------------------------------------------------------------
// The public embed page (westreamf1.com/westreamf1.php) obfuscates the HLS
// URL and, on each request, RANDOMLY returns one of several values: an ad
// decoy, or one of a few DigitalOcean-Spaces stream hosts (some live, some
// dead). It also only cooperates when the request's `Referer` is its own
// domain. A browser can neither forge a cross-origin Referer nor retry past
// the decoys cleanly, so we resolve + proxy the stream server-side.
//
//   GET /api/f1            → serves the live .m3u8 with every segment URL
//                            rewritten back through this route.
//   GET /api/f1?u=<url>    → proxies one resource (child playlist or segment).
//
// Continuity matters for a live HLS sliding window, so once we resolve a
// host whose segments actually load, we KEEP fetching that same manifest URL
// (re-resolving only if it dies) instead of re-rolling the random PHP each
// refresh — which would flip hosts / land on a decoy mid-playback.
// ════════════════════════════════════════════════════════════════════════

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const EMBED_URL = "https://westreamf1.com/westreamf1.php";
const REFERER = "https://westreamf1.com/";
const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

const upstreamHeaders = { "User-Agent": UA, Referer: REFERER, Origin: REFERER };

// The verified-live manifest URL, kept until it stops working.
let liveUrl: string | null = null;
// De-dupe concurrent resolves so N viewers don't all hammer the PHP at once.
let resolving: Promise<string> | null = null;
// After a failed resolve, short-circuit further requests for a bit instead of
// re-running the (slow) 8-attempt probe on every manifest reload while offline.
let offlineUntil = 0;
const OFFLINE_TTL_MS = 5000;

/** fetch() with a hard timeout so a hung upstream can't stall the request. */
function fetchT(url: string, init: RequestInit = {}, ms = 6000): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(ms) });
}

/** Pull the obfuscated candidate URL out of one embed-page response. */
async function fetchCandidate(): Promise<string | null> {
  const res = await fetchT(EMBED_URL, { headers: upstreamHeaders, cache: "no-store" });
  if (!res.ok) return null;
  const html = await res.text();
  const m = html.match(/fromCharCode\(([0-9,\s]+)\)/);
  if (!m) return null;
  return m[1]
    .split(",")
    .map((n) => String.fromCharCode(parseInt(n.trim(), 10)))
    .join("");
}

/** Is this manifest live AND are its segments actually fetchable? */
async function manifestIsLive(url: string): Promise<boolean> {
  const res = await fetchT(url, { headers: upstreamHeaders, cache: "no-store" });
  if (!res.ok) return false;
  const body = await res.text();
  if (!body.includes("#EXTINF")) return false;

  // Probe the most-recent segment (2 bytes via Range) — a dead/expired host
  // returns 403/404 here even though its manifest looks fine.
  const segs = body.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  const last = segs[segs.length - 1];
  if (!last) return false;
  const segUrl = new URL(last, url).toString();
  const probe = await fetchT(segUrl, {
    headers: { ...upstreamHeaders, Range: "bytes=0-1" },
    cache: "no-store",
  });
  return probe.ok; // 200 or 206
}

/** Roll the random PHP until we land on a host that's genuinely serving. */
async function resolveLiveUrl(): Promise<string> {
  for (let i = 0; i < 8; i++) {
    const cand = await fetchCandidate();
    if (!cand || !/\.m3u8(\?|$)/i.test(cand)) continue; // skip ad decoys
    if (await manifestIsLive(cand)) return cand;
  }
  throw new Error("no live stream found (offline?)");
}

function getLiveUrl(): Promise<string> {
  if (liveUrl) return Promise.resolve(liveUrl);
  if (!resolving) {
    resolving = resolveLiveUrl()
      .then((u) => {
        liveUrl = u;
        return u;
      })
      .finally(() => {
        resolving = null;
      });
  }
  return resolving;
}

/** Rewrite every URI in an HLS playlist to route back through this proxy. */
function rewriteManifest(body: string, baseUrl: string): string {
  const abs = (ref: string) => new URL(ref, baseUrl).toString();
  const proxy = (ref: string) => `/api/f1?u=${encodeURIComponent(abs(ref))}`;
  return body
    .split("\n")
    .map((line) => {
      const t = line.trim();
      if (!t) return line;
      if (t.startsWith("#")) {
        // Rewrite URI="..." inside tags like EXT-X-KEY / EXT-X-MAP (if present).
        return line.replace(/URI="([^"]+)"/g, (_all, u) => `URI="${proxy(u)}"`);
      }
      return proxy(t); // a segment or child-playlist line
    })
    .join("\n");
}

const noStore = { "Cache-Control": "no-store, no-cache, must-revalidate" };
const m3u8Headers = { "Content-Type": "application/vnd.apple.mpegurl", ...noStore };

export async function GET(req: NextRequest) {
  const u = req.nextUrl.searchParams.get("u");

  try {
    // ── Segment / child-resource proxy ──────────────────────────────────
    if (u) {
      const range = req.headers.get("range");
      const upstream = await fetchT(u, {
        headers: { ...upstreamHeaders, ...(range ? { Range: range } : {}) },
        cache: "no-store",
      }, 15000);
      if (!upstream.ok || !upstream.body) return new Response("upstream error", { status: 502 });

      // A nested playlist? Rewrite it too. Otherwise stream the bytes through.
      const ct = upstream.headers.get("content-type") || "";
      if (u.includes(".m3u8") || ct.includes("mpegurl")) {
        return new Response(rewriteManifest(await upstream.text(), u), { headers: m3u8Headers });
      }
      return new Response(upstream.body, {
        status: upstream.status,
        headers: {
          "Content-Type": "video/mp2t",
          "Cache-Control": "public, max-age=30",
          ...(upstream.headers.get("content-range")
            ? { "Content-Range": upstream.headers.get("content-range")! }
            : {}),
        },
      });
    }

    // ── Top-level: serve the live manifest (re-resolving if the host died) ─
    // While we've recently confirmed nothing is live, fail fast — don't re-run
    // the slow probe on every hls.js manifest reload.
    if (!liveUrl && Date.now() < offlineUntil) {
      return new Response("stream offline", { status: 502, headers: noStore });
    }

    let url = await getLiveUrl();
    let res = await fetchT(url, { headers: upstreamHeaders, cache: "no-store" });
    if (!res.ok) {
      liveUrl = null; // host went away — force a fresh resolve once
      url = await getLiveUrl();
      res = await fetchT(url, { headers: upstreamHeaders, cache: "no-store" });
    }
    if (!res.ok) {
      liveUrl = null;
      offlineUntil = Date.now() + OFFLINE_TTL_MS;
      return new Response("stream offline", { status: 502, headers: noStore });
    }

    const manifest = await res.text();
    if (!manifest.includes("#EXTINF")) {
      liveUrl = null;
      offlineUntil = Date.now() + OFFLINE_TTL_MS;
      return new Response("stream offline", { status: 502, headers: noStore });
    }
    offlineUntil = 0; // we're live again
    return new Response(rewriteManifest(manifest, url), { headers: m3u8Headers });
  } catch (e: any) {
    liveUrl = null;
    offlineUntil = Date.now() + OFFLINE_TTL_MS;
    return new Response(`stream unavailable: ${e?.message || "error"}`, {
      status: 502,
      headers: noStore,
    });
  }
}
