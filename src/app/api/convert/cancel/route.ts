import { NextRequest, NextResponse } from "next/server";
import { cancelConvert } from "@/lib/ffmpeg";

export const dynamic = "force-dynamic";

// POST /api/convert/cancel  { id }
// Kills the ffmpeg process for a running conversion. convertMovie's own
// error path then writes the "Cancelled" state + cleans up the partial file.
export async function POST(req: NextRequest) {
  try {
    const { id } = await req.json();
    if (!id || typeof id !== "string") {
      return NextResponse.json({ error: "id required" }, { status: 400 });
    }
    const ok = cancelConvert(id);
    if (!ok) {
      // Nothing running (already finished, or a different server process owns
      // it). Report it so the UI can just refresh rather than show an error.
      return NextResponse.json({ ok: false, error: "Not currently converting" }, { status: 409 });
    }
    return NextResponse.json({ ok: true });
  } catch (err: any) {
    return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
  }
}
