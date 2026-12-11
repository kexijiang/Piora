import { NextResponse, type NextRequest } from "next/server";
import { guardAppRequest } from "@/lib/http/guard-app-request";

export function proxy(request: NextRequest) {
  return guardAppRequest(request, request.nextUrl.pathname) ?? NextResponse.next();
}

// Manual speech imports use the same guard in the route and consume the upload
// stream directly. Proxy would clone the body and truncate large models.
export const config = { matcher: ["/", "/api", "/api/((?!speech/manual$).*)"] };
