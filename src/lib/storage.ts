import path from "node:path";

// Where encrypted view-once image blobs are stored on the host's disk.
// These files are ciphertext only — useless without the per-image key.
export const UPLOADS_DIR = path.resolve(
  process.env.MEDIA_UPLOADS_DIR || "./media/uploads"
);

export const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB ceiling
