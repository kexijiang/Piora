import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { NextResponse } from "next/server";
import { packThreeRuntimeBuffers } from "@/lib/three-wallpaper/custom-script/runtime-pack";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

let cachedPackPromise: Promise<Uint8Array> | null = null;

async function loadLocalThreeRuntimePack(): Promise<Uint8Array> {
  if (!cachedPackPromise) {
    cachedPackPromise = (async () => {
      // Three exports its entry point, but not its individual build files.
      // Packaged Electron keeps the standalone dependencies inside runtime.asar.
      const runtimeRoot = process.env.PIORA_WEB_RUNTIME_ROOT?.trim() || process.cwd();
      const build = join(runtimeRoot, "node_modules", "three", "build");
      const [coreBytes, moduleBytes] = await Promise.all([
        readFile(join(build, "three.core.js")),
        readFile(join(build, "three.module.js")),
      ]);
      return packThreeRuntimeBuffers(coreBytes, moduleBytes);
    })().catch((error) => {
      cachedPackPromise = null;
      throw error;
    });
  }
  return cachedPackPromise;
}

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
