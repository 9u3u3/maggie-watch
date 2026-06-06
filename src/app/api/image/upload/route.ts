import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { UPLOADS_DIR, MAX_IMAGE_BYTES } from "@/lib/storage";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/image/upload
// Body: raw AES-GCM ciphertext bytes (the browser already encrypted the image).
// The server stores ONLY ciphertext and never sees the plaintext or the key.
export async function POST(req: NextRequest) {
  try {
    const buf = Buffer.from(await req.arrayBuffer());
    if (buf.length === 0) {
      return NextResponse.json({ error: "Empty body" }, { status: 400 });
    }
    if (buf.length > MAX_IMAGE_BYTES) {
      return NextResponse.json({ error: "Image too large (max 15MB)" }, { status: 413 });
    }

    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    const id = crypto.randomUUID();
    fs.writeFileSync(path.join(UPLOADS_DIR, `${id}.enc`), buf);

    return NextResponse.json({ id });
  } catch (err: any) {
    console.error("[api/image/upload] error:", err?.message || err);
    return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
  }
}
