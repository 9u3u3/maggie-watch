import { NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { SOURCE_DIR, VIDEO_EXTS } from "@/lib/ffmpeg";

export const dynamic = "force-dynamic";

// List raw video files sitting in media/source so the Library page can offer
// them up for conversion.
export async function GET() {
  try {
    if (!fs.existsSync(SOURCE_DIR)) {
      fs.mkdirSync(SOURCE_DIR, { recursive: true });
    }
    const entries = fs.readdirSync(SOURCE_DIR, { withFileTypes: true });
    const files = entries
      .filter((e) => e.isFile())
      .filter((e) => VIDEO_EXTS.includes(path.extname(e.name).toLowerCase()))
      .map((e) => {
        const full = path.join(SOURCE_DIR, e.name);
        const stat = fs.statSync(full);
        return { name: e.name, size: stat.size };
      })
      .sort((a, b) => a.name.localeCompare(b.name));

    return NextResponse.json({ files });
  } catch (err: any) {
    return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
  }
}
