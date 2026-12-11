import { after, NextResponse } from "next/server";
import {
  getManualSpeechPackState,
  startManualSpeechPackInstall,
  storeManualSpeechPackSource,
  waitForSpeechPackInstall,
} from "@/lib/speech-pack-manager";
import { guardAppRequest } from "@/lib/http/guard-app-request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });
}
export async function GET(request: Request) {
  const rejection = guardAppRequest(request);
  if (rejection) return rejection;
  return json(await getManualSpeechPackState());
}

export async function PUT(request: Request) {
  const rejection = guardAppRequest(request);
  if (rejection) return rejection;
  const name = new URL(request.url).searchParams.get("name") ?? "";
  const contentLength = request.headers.get("content-length");
  try {
    console.info("[speech/manual] import started", { name, contentLength });
    const manual = await storeManualSpeechPackSource(
      name,
      request.body,
      contentLength ? Number(contentLength) : undefined,
    );
    if (!manual.complete) {
      console.info("[speech/manual] import verified", { name, complete: false });
      return json({ manual, install: null }, 202);
    }
    const install = startManualSpeechPackInstall();
    after(() => waitForSpeechPackInstall());
    console.info("[speech/manual] import verified", { name, complete: true });
    return json({ manual, install }, 202);
  } catch (error) {
    console.error("[speech/manual] import failed", {
      name,
      contentLength,
      error: error instanceof Error ? error.message : String(error),
    });
    return json({ error: error instanceof Error ? error.message : "Unable to import speech-pack file" }, 400);
  }
}
