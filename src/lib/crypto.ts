"use client";

// Client-side AES-256-GCM encryption for view-once images.
// The plaintext image never leaves the browser unencrypted — we upload only
// ciphertext, and the random key + IV travel separately (stored in the chat
// message row). Decryption happens only in a viewer's browser.

function bufToB64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}

function b64ToBuf(b64: string): ArrayBuffer {
  const s = atob(b64);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes.buffer;
}

export interface EncryptedImage {
  ciphertext: ArrayBuffer;
  keyB64: string;
  ivB64: string;
  mime: string;
}

export async function encryptImage(file: File): Promise<EncryptedImage> {
  const data = await file.arrayBuffer();
  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"]
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, data);
  const rawKey = await crypto.subtle.exportKey("raw", key);
  return {
    ciphertext,
    keyB64: bufToB64(rawKey),
    ivB64: bufToB64(iv.buffer),
    mime: file.type || "image/jpeg",
  };
}

export async function decryptImage(
  ciphertext: ArrayBuffer,
  keyB64: string,
  ivB64: string
): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey(
    "raw",
    b64ToBuf(keyB64),
    { name: "AES-GCM" },
    false,
    ["decrypt"]
  );
  return crypto.subtle.decrypt(
    { name: "AES-GCM", iv: new Uint8Array(b64ToBuf(ivB64)) },
    key,
    ciphertext
  );
}
