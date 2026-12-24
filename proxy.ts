import { NextResponse, type NextRequest } from "next/server";
import { guardAppRequest } from "@/lib/http/guard-app-request";

export function proxy(request: NextRequest) {
  return guardAppRequest(request, request.nextUrl.pathname) ?? NextResponse.next();
}

// These upload handlers run guardAppRequest themselves before reading a
// bounded stream. Proxy would clone and truncate it before multipart parsing.
export const config = { matcher: ["/", "/api", "/api/((?!speech/manual$|prompt-files$).*)"] };
