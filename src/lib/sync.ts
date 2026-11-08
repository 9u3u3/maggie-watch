// Shared types + helpers for the realtime watch-party sync protocol.
// Transport is Supabase Realtime "broadcast" on a per-room channel.

export const DRIFT_THRESHOLD = 0.75; // seconds — beyond this, a guest hard-seeks
export const HEARTBEAT_MS = 2000; // host re-broadcasts state this often

export function channelName(code: string): string {
  return `room:${code.toUpperCase()}`;
}

// ── Broadcast event payloads ───────────────────────────────────────────────

/** Host → guests: authoritative playback state. */
export interface StateMsg {
  position: number; // playhead in seconds at the moment this was sent
  isPlaying: boolean;
  movieId: string | null;
}

/** Guest → host: "I just joined, please tell me the current state." */
export interface RequestSyncMsg {
  from: string;
}

/** Anyone → everyone: a floating emoji reaction. */
export interface ReactionMsg {
  emoji: string;
  from: string;
  name: string;
}

/** Anyone → everyone: switch the shared audio track (dual-audio movies). */
export interface AudioMsg {
  track: number; // audio rendition index (0 = default)
}

export const EVT = {
  state: "state",
  requestSync: "request-sync",
  reaction: "reaction",
  audio: "audio", // shared audio-track selection
  end: "end", // host ended the party → everyone returns home
} as const;

/**
 * Given the host's reported playhead `position` (captured locally at
 * `receivedAt`, a performance.now() timestamp) and whether it's playing,
 * compute where the playhead *should* be right now. Uses the guest's own
 * monotonic clock for elapsed time, so cross-machine wall-clock skew is
 * irrelevant — only network latency contributes error.
 */
export function expectedPosition(
  state: { position: number; isPlaying: boolean },
  receivedAt: number,
  now: number
): number {
  if (!state.isPlaying) return state.position;
  return state.position + (now - receivedAt) / 1000;
}
