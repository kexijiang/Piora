import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { writePrivateFileAtomicSync } from "../atomic-file";
import { MAX_ATTACHED_IMAGE_BYTES, type Base64ImageAttachment } from "../image-attachments";

const MIME_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/bmp": "bmp",
  "image/avif": "avif",
};

export const SAFE_STORED_NAME = /^[0-9a-f]{64}\.(?:png|jpg|webp|gif|bmp|avif|bin)$/i;

export function imageMimeExtension(mimeType: string): string {
  const normalized = mimeType.toLowerCase().split(";")[0]!.trim();
  return MIME_EXTENSIONS[normalized] ?? "bin";
}

export interface StoredImage {
  mimeType: string;
  byteLength: number;
  sha256: string;
  storedName: string;
}

interface PreparedImage {
  image: StoredImage;
  bytes: Buffer;
}

/** Call only after validating the full batch against the attachment limits. */
export function prepareImage(attachment: Base64ImageAttachment): PreparedImage {
  const bytes = Buffer.from(attachment.data, "base64");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const mimeType = attachment.mimeType.toLowerCase().split(";")[0]!.trim();
  return {
    bytes,
    image: {
      mimeType,
      byteLength: bytes.byteLength,
      sha256,
      storedName: `${sha256}.${imageMimeExtension(mimeType)}`,
    },
  };
}

/** The caller owns the parent directory. Neither the store nor its children may be links. */
export function resolveStoredImage(directory: string, storedName: string): string | undefined {
  if (typeof storedName !== "string" || !SAFE_STORED_NAME.test(storedName)) return;
  try {
    if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) return;
    const path = join(directory, storedName);
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (file?.isFile() && file.size > 0 && file.size <= MAX_ATTACHED_IMAGE_BYTES) return path;
  } catch {
    // An unreadable sidecar must not prevent opening the session's original history.
    return;
  }
}

function alreadyStored(path: string, bytes: Buffer): boolean {
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (!existing) return false;
  if (!existing.isFile() || existing.size !== bytes.length || !readFileSync(path).equals(bytes)) {
    throw new Error("图片文件已损坏或路径无效。");
  }
  return true;
}

export function storePreparedImages(
  directory: string,
  prepared: readonly PreparedImage[],
  checkCapacity?: (totalBytes: number) => void,
): void {
  if (!prepared.length) return;
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!lstatSync(directory).isDirectory()) throw new Error("图片存储目录无效。");
  const missing = new Map<string, Buffer>();
  for (const { image: { storedName }, bytes } of prepared) {
    if (!SAFE_STORED_NAME.test(storedName)) throw new Error("图片存储名称无效。");
    const path = join(directory, storedName);
    if (!missing.has(path) && !alreadyStored(path, bytes)) missing.set(path, bytes);
  }
  if (!missing.size) return;
  if (checkCapacity) {
    const storedBytes = readdirSync(directory, { withFileTypes: true })
      .filter(entry => entry.isFile() && SAFE_STORED_NAME.test(entry.name))
      .reduce((total, entry) => total + lstatSync(join(directory, entry.name)).size, 0);
    const addedBytes = [...missing.values()].reduce((total, bytes) => total + bytes.length, 0);
    checkCapacity(storedBytes + addedBytes);
  }
  for (const [path, bytes] of missing) {
    try {
      // Publish only complete files. Two concurrent writers have the same content hash.
      writePrivateFileAtomicSync(path, bytes);
    } catch (error) {
      // Windows can deny a rename while the winning writer still holds its file.
      if (!alreadyStored(path, bytes)) throw error;
    }
  }
}
