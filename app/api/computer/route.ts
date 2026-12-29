import { NextResponse } from "next/server";
import { getComputerControl } from "@/lib/computer-control";
import { isComputerBackend } from "@/lib/computer/backends";
import { hasJsonContentType } from "@/lib/request-security";
import { requireHarmonyDesktopAccess } from "../harmony/_shared";
import { setExtensionEnabled } from "@/lib/extension-config";
import { invalidateServicesCache } from "@/lib/rpc-manager";

export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const denied = requireHarmonyDesktopAccess(request);
  if (denied) return denied;
  return NextResponse.json(getComputerControl().state(), { headers: { "Cache-Control": "no-store" } });
}
export async function POST(request: Request) {
  const denied = requireHarmonyDesktopAccess(request);
  if (denied) return denied;
  if (!hasJsonContentType(request)) return NextResponse.json({ error: "JSON required" }, { status: 415 });
  try {
    const input = await request.json() as { action?: unknown; backend?: unknown; controlId?: unknown };
    const runtime = getComputerControl();
    if (input.action === "connect") {
      const backend = input.backend ?? runtime.state().selected;
      if (!isComputerBackend(backend)) return NextResponse.json({ error: "Unknown backend" }, { status: 400 });
      await runtime.select(backend, request.signal);
      setExtensionEnabled("piora:computer", true);
      invalidateServicesCache();
    }
    else if (input.action === "pause" || input.action === "continue") {
      if (typeof input.controlId !== "string") return NextResponse.json({ error: "Missing control id" }, { status: 400 });
      await runtime.setPaused(input.controlId, input.action === "pause");
    }
    else if (input.action === "stop") await runtime.stop();
    else return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    return NextResponse.json(runtime.state(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    // The extension and Next route can load distinct copies of the module.
    if (error instanceof Error && "code" in error && error.code === "COMPUTER_ACTIVITY_CONFLICT") {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    return NextResponse.json({ ...getComputerControl().state(), error: error instanceof Error ? error.message : String(error) }, { status: 503 });
  }
}
