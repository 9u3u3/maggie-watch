"use client";

// Room-scoped encryption for chat messages so the database only ever stores
// ciphertext in `messages.body`.
//
// Threat model (be honest): the shared secret is the **room code**, which is
// exactly what you hand to the friends you want in the room. Anyone with the
// code can derive the key and read the chat — which is the whole point. What
// this buys you is that the `body` column is not human-readable plaintext:
// casual DB inspection, backups, or an accidental table leak don't expose what
// people said. The key is derived via PBKDF2 and never stored anywhere.
//
// IMPORTANT — secure context: the Web Crypto API (`crypto.subtle`) is only
// available over HTTPS or on localhost. If the app is opened over a plain
// http:// LAN address there is no `subtle`, so we cannot encrypt. Rather than
// crash, we fall back to storing the message readable (prefixed `pt1:`) so
// chat keeps working; open the HTTPS tunnel URL to get real encryption.

const enc = new TextEncoder();
const dec = new TextDecoder();

/** The Web Crypto SubtleCrypto, or null when not in a secure context. */
function getSubtle(): SubtleCrypto | null {
  const c = typeof globalThis !== "undefined" ? (globalThis.crypto as Crypto | undefined) : undefined;
  return c && c.subtle ? c.subtle : null;
}

/** True when message encryption is actually available in this context. */
export function chatEncryptionAvailable(): boolean {
  return getSubtle() !== null;
}

function b64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}

function unb64(s: string): ArrayBuffer {
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

// Reply context carried (encrypted) alongside the message text.
export interface ReplyRef {
  id: string;
  name: string;
  text: string; // short snippet of the quoted message
}

export interface ChatPayload {
  t: string; // message text
  r?: ReplyRef; // optional reply-to
}

const keyCache = new Map<string, Promise<CryptoKey>>();

function deriveKey(subtle: SubtleCrypto, code: string): Promise<CryptoKey> {
  return subtle
    .importKey("raw", enc.encode(code), "PBKDF2", false, ["deriveKey"])
    .then((base) =>
      subtle.deriveKey(
        {
          name: "PBKDF2",
          salt: enc.encode("maggiewatch:chat:" + code),
          iterations: 100_000,
          hash: "SHA-256",
        },
        base,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"]
      )
    );
}

function roomKey(subtle: SubtleCrypto, code: string): Promise<CryptoKey> {
  const norm = code.toUpperCase();
  let k = keyCache.get(norm);
  if (!k) {
    k = deriveKey(subtle, norm);
    keyCache.set(norm, k);
  }
  return k;
}

function encodePlain(payload: ChatPayload): string {
  return "pt1:" + b64(enc.encode(JSON.stringify(payload)));
}

/** Encrypt a chat payload → an opaque `v1:<iv>:<ciphertext>` string for the DB. */
export async function encryptPayload(code: string, payload: ChatPayload): Promise<string> {
  const subtle = getSubtle();
  if (!subtle) return encodePlain(payload); // insecure context: keep chat working
  const key = await roomKey(subtle, code);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    enc.encode(JSON.stringify(payload))
  );
  return `v1:${b64(iv)}:${b64(ct)}`;
}

/** Decrypt a stored `body`. Falls back to treating it as legacy plaintext. */
export async function decryptPayload(code: string, stored: string | null): Promise<ChatPayload> {
  if (!stored) return { t: "" };

  // Unencrypted fallback written on an insecure context.
  if (stored.startsWith("pt1:")) {
    try {
      const obj = JSON.parse(dec.decode(unb64(stored.slice(4))));
      return { t: typeof obj.t === "string" ? obj.t : "", r: obj.r };
    } catch {
      return { t: "" };
    }
  }

  // Pre-encryption (legacy) plaintext messages.
  if (!stored.startsWith("v1:")) return { t: stored };

  const subtle = getSubtle();
  if (!subtle) {
    return { t: "[encrypted — open the secure HTTPS link to read this message]" };
  }
  const parts = stored.split(":");
  if (parts.length !== 3) return { t: "" };
  try {
    const key = await roomKey(subtle, code);
    const pt = await subtle.decrypt(
      { name: "AES-GCM", iv: unb64(parts[1]) },
      key,
      unb64(parts[2])
    );
    const obj = JSON.parse(dec.decode(pt));
    return { t: typeof obj.t === "string" ? obj.t : "", r: obj.r };
  } catch {
    return { t: "[couldn't decrypt this message]" };
  }
}
