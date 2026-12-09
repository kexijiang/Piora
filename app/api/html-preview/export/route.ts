import { NextRequest, NextResponse } from "next/server";
import {
  InvalidJsonBodyError,
  JsonBodyTooLargeError,
  parseJsonWithinLimit,
} from "@/lib/bounded-json";
import { exportHtmlPreview, HtmlExportBusyError, HtmlExportTimeoutError } from "@/lib/file-preview/html-export-server";
import {
  HTML_EXPORT_MAX_BYTES,
  HTML_EXPORT_MAX_REQUEST_BYTES,
  type HtmlExportFormat,
} from "@/lib/file-preview/html-svg-export";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";

export const runtime = "nodejs";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseFormat(value: unknown): HtmlExportFormat | null {
  return value === "png" || value === "svg" ? value : null;
}

export async function POST(request: NextRequest) {
  if (!isApiRequestAllowed(request)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }
  if (!hasJsonContentType(request)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }

  let body: unknown;
  try {
    body = await parseJsonWithinLimit(request, HTML_EXPORT_MAX_REQUEST_BYTES);
  } catch (error) {
    if (error instanceof JsonBodyTooLargeError) {
      return NextResponse.json({ error: "HTML content exceeds the 1MB export limit" }, { status: 413 });
    }
    if (error instanceof InvalidJsonBodyError) {
      return NextResponse.json({ error: "Invalid JSON request body" }, { status: 400 });
    }
    throw error;
  }

  if (!isRecord(body)) {
    return NextResponse.json({ error: "Invalid export request" }, { status: 400 });
  }
  const format = parseFormat(body.format);
  if (!format) {
    return NextResponse.json({ error: "format must be 'png' or 'svg'" }, { status: 400 });
  }
  if (typeof body.html !== "string" || !body.html.trim()) {
    return NextResponse.json({ error: "html must be a non-empty string" }, { status: 400 });
  }
  if (Buffer.byteLength(body.html, "utf8") > HTML_EXPORT_MAX_BYTES) {
    return NextResponse.json({ error: "HTML content exceeds the 1MB export limit" }, { status: 413 });
  }

  try {
    const result = await exportHtmlPreview({
      html: body.html,
      format,
      width: typeof body.width === "number" ? body.width : undefined,
      scale: typeof body.scale === "number" ? body.scale : undefined,
      signal: request.signal,
    });

    if (result.format === "png") {
      return new Response(new Uint8Array(result.buffer), {
        status: 200,
        headers: {
          "Content-Type": result.contentType,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "X-Piora-Export-Width": String(result.width),
          "X-Piora-Export-Height": String(result.height),
        },
      });
    }

    return new Response(result.svg, {
      status: 200,
      headers: {
        "Content-Type": result.contentType,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": 'attachment; filename="preview.svg"',
        "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:",
        "X-Piora-Svg-Kind": result.kind,
        "X-Piora-Svg-Warnings": result.warnings.join(","),
        "X-Piora-Export-Width": String(result.width),
        "X-Piora-Export-Height": String(result.height),
      },
    });
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    if (error instanceof HtmlExportBusyError) {
      return NextResponse.json({ error: "HTML export is busy" }, { status: 429, headers: { "Retry-After": "2" } });
    }
    if (error instanceof HtmlExportTimeoutError) {
      return NextResponse.json({ error: "HTML export timed out" }, { status: 504 });
    }
    return NextResponse.json({ error: "Unable to render HTML export" }, { status: 500 });
  }
}
