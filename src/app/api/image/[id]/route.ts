import { NextRequest } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { UPLOADS_DIR } from "@/lib/storage";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const runtime = "nodejs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// GET /api/image/<id>?uid=<userId>
// View-once: serves the encrypted blob AT MOST ONCE per user. The first call
// records the view and returns the ciphertext; any later call returns 410 Gone.
export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const id = params.id;
  const uid = req.nextUrl.searchParams.get("uid") || "";

  if (!UUID.test(id) || !uid) {
    return new Response("Bad request", { status: 400 });
  }

  const admin = getSupabaseAdmin();

  // Atomically claim this user's single view. A duplicate-key error means the
  // user has already opened it → blocked.
  const { error } = await admin
    .from("image_views")
    .insert({ image_id: id, user_id: uid });

  if (error) {
    if (error.code === "23505") {
      return new Response("This photo has already been opened.", { status: 410 });
    }
    return new Response("Server error", { status: 500 });
  }

  const filePath = path.join(UPLOADS_DIR, `${id}.enc`);
  if (!fs.existsSync(filePath)) {
    return new Response("Image not found", { status: 404 });
  }

  const data = fs.readFileSync(filePath);
  return new Response(new Uint8Array(data), {
    status: 200,
    headers: {
      "Content-Type": "application/octet-stream",
      "Cache-Control": "no-store",
    },
  });
}
