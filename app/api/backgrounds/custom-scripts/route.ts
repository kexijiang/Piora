import { NextRequest, NextResponse } from "next/server";
import {
  CustomThreeFolderError,
  readCustomThreeScriptFromDirectory,
  scanCustomThreeScriptDirectory,
} from "@/lib/three-wallpaper/custom-script/folder-library";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function handleFolderError(error: unknown) {
  if (error instanceof CustomThreeFolderError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.status },
    );
  }
  return NextResponse.json(
    { error: "Unable to read custom Three.js script directory", code: "invalid-directory" },
    { status: 500 },
  );
}

/**
 * GET /api/backgrounds/custom-scripts?directory=<path>
 * Lists valid `.js` / `.mjs` Three.js wallpaper scripts in the chosen local folder.
 */
export async function GET(request: NextRequest) {
  try {
    const directory = request.nextUrl.searchParams.get("directory") ?? "";
    const result = await scanCustomThreeScriptDirectory(directory);
    return NextResponse.json(result, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return handleFolderError(error);
  }
}

/**
 * POST /api/backgrounds/custom-scripts
 * Body: { directory: string, fileName: string }
 * Reads a single script as UTF-8 text for execution exclusively inside the sandbox Worker.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json() as { directory?: unknown; fileName?: unknown };
    const directory = typeof body.directory === "string" ? body.directory : "";
    const fileName = typeof body.fileName === "string" ? body.fileName : "";
    const payload = await readCustomThreeScriptFromDirectory(directory, fileName);
    return NextResponse.json(payload, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return handleFolderError(error);
  }
}
