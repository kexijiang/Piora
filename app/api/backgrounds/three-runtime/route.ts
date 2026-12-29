import { NextResponse } from "next/server";
import { loadLocalThreeRuntimePack } from "@/lib/three-wallpaper/custom-script/local-runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Serves Piora's pinned local `three` ESM build as a single binary pack for the
 * opaque-origin custom wallpaper sandbox Worker. Never fetches from any CDN.
 */
export async function GET() {
  try {
    const payload = await loadLocalThreeRuntimePack();
    const copy = new Uint8Array(payload.byteLength);
    copy.set(payload);
    return new NextResponse(copy.buffer, {
      status: 200,
      headers: {
        "Content-Type": "application/octet-stream",
        "Cache-Control": "public, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return NextResponse.json(
      { error: "Local Three.js runtime unavailable" },
      { status: 500 },
    );
  }
}
