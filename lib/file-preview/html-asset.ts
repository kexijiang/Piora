import fs from "node:fs";
import path from "node:path";
import { getImageMime, IMAGE_PREVIEW_MAX_BYTES, isHtmlPath, TEXT_PREVIEW_MAX_BYTES } from "../file-types";
import { isPathWithinRoots } from "../path-security";

/** An authorized HTML file may refer only to image or CSS descendants of its own directory. */
export function readHtmlAsset(documentPath: string, relative: string): Response {
  const denied = () => new Response(null, { status: 403 });
  if (!isHtmlPath(documentPath) || relative.length > 4096 || relative.includes("\0") || /[:\\]/.test(relative)
    || relative.split("/").some(part => !part || part === "." || part === "..")) return denied();
  const css = /\.css$/i.test(relative);
  const mime = css ? "text/css" : getImageMime(relative);
  if (!mime) return denied();
  try {
    const base = fs.realpathSync(path.dirname(documentPath));
    const target = fs.realpathSync(path.join(base, relative));
    if (!isPathWithinRoots(target, new Set([base])) ||
      (css ? !/\.css$/i.test(target) : getImageMime(target) !== mime)) return denied();
    const stat = fs.statSync(target);
    if (!stat.isFile()) return denied();
    if (stat.size > (css ? TEXT_PREVIEW_MAX_BYTES : IMAGE_PREVIEW_MAX_BYTES)) {
      return new Response(null, { status: 413 });
    }
    // The parent renderer handles the bytes. Never serve active content (e.g.
    // SVG) as a same-origin document, even on direct navigation to the URL.
    return new Response(new Uint8Array(fs.readFileSync(target)), {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": "attachment",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return new Response(null, { status: 404 });
  }
}
