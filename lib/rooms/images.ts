import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { validateAgentImages } from "../image-attachments";
import type { RoomMessageImage } from "../room-types";
import type { SessionMessageImage } from "../session-message-types";
import { TeamError } from "../team-errors";
import { roomPaths } from "./storage";

const MIME_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/bmp": "bmp",
  "image/avif": "avif",
};

const SAFE_STORED_NAME = /^[0-9a-f]{64}\.[a-z0-9]{2,8}$/i;
const MAX_ROOM_IMAGE_BYTES = 1024 * 1024 * 1024;

export function imageMimeExtension(mimeType: string): string {
  const normalized = mimeType.toLowerCase().split(";")[0]!.trim();
  return MIME_EXTENSIONS[normalized] ?? "bin";
}

/**
 * Validate and persist base64 images as content-addressed files under
 * `<room>/shared/message-images/`, returning compact metadata for `messages.jsonl`.
 */
interface PreparedRoomImage {
  image: RoomMessageImage;
  bytes: Buffer;
}

export function prepareRoomImages(images: SessionMessageImage[] | undefined): PreparedRoomImage[] {
  if (!images?.length) return [];
  const validationError = validateAgentImages(images);
  if (validationError) throw new TeamError("TEAM_INVALID_INPUT", validationError);
  return images.map((image) => {
    const buffer = Buffer.from(image.data, "base64");
    const sha256 = createHash("sha256").update(buffer).digest("hex");
    const ext = imageMimeExtension(image.mimeType);
    const storedName = `${sha256}.${ext}`;
    return {
      bytes: buffer,
      image: {
        id: randomUUID(),
        mimeType: image.mimeType.toLowerCase().split(";")[0]!.trim(),
        byteLength: buffer.byteLength,
        sha256,
        storedName,
      },
    };
  });
}

export function storePreparedRoomImages(roomId: string, prepared: readonly PreparedRoomImage[]): RoomMessageImage[] {
  if (!prepared.length) return [];
  const directory = roomPaths(roomId).messageImages;
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const missing = new Map(prepared
    .filter(({ image }) => !existsSync(join(directory, image.storedName)))
    .map(({ image, bytes }) => [image.storedName, bytes]));
  if (missing.size) {
    const storedBytes = readdirSync(directory, { withFileTypes: true })
      .filter(entry => entry.isFile() && SAFE_STORED_NAME.test(entry.name))
      .reduce((total, entry) => total + statSync(join(directory, entry.name)).size, 0);
    const addedBytes = [...missing.values()].reduce((total, bytes) => total + bytes.length, 0);
    if (storedBytes + addedBytes > MAX_ROOM_IMAGE_BYTES) throw new TeamError("TEAM_INPUT_TOO_LARGE", "该群已达图片附件存储上限。");
    for (const [name, bytes] of missing) {
      try {
        writeFileSync(join(directory, name), bytes, { flag: "wx", mode: 0o600, flush: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
  }
  return prepared.map(({ image }) => image);
}

export function persistRoomImages(roomId: string, images: SessionMessageImage[] | undefined): RoomMessageImage[] {
  return storePreparedRoomImages(roomId, prepareRoomImages(images));
}

function resolveStoredImagePath(roomId: string, image: RoomMessageImage): string {
  if (!SAFE_STORED_NAME.test(image.storedName)) {
    throw new TeamError("TEAM_INVALID_INPUT", "图片存储名称无效。");
  }
  const root = roomPaths(roomId).messageImages;
  const fullPath = join(root, image.storedName);
  if (!existsSync(fullPath)) throw new TeamError("TEAM_INVALID_INPUT", "群聊图片已缺失。");
  const actual = realpathSync(fullPath);
  const inside = relative(realpathSync(root), actual);
  if (!inside || inside.startsWith("..") || isAbsolute(inside)) {
    throw new TeamError("TEAM_INVALID_CONTEXT", "图片路径超出群聊目录。");
  }
  return actual;
}

/** Load persisted room images back into SessionMessageImage blocks for vision models. */
export function loadRoomImagesForDispatch(
  roomId: string,
  images: readonly RoomMessageImage[] | undefined,
): SessionMessageImage[] | undefined {
  if (!images?.length) return undefined;
  const loaded: SessionMessageImage[] = [];
  for (const meta of images) {
    try {
      const path = resolveStoredImagePath(roomId, meta);
      const bytes = readFileSync(path);
      loaded.push({ type: "image", data: bytes.toString("base64"), mimeType: meta.mimeType });
    } catch {
      // Skip a missing image blob instead of crashing the whole message dispatch.
    }
  }
  return loaded.length ? loaded : undefined;
}

/** Serve an inline image attachment securely for authorized room members. */
export function serveStoredRoomImage(roomId: string, image: RoomMessageImage): Response {
  const path = resolveStoredImagePath(roomId, image);
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > 100 * 1024 * 1024) {
    throw new TeamError("TEAM_INVALID_INPUT", "图片文件不可读取。");
  }
  const contentType = image.mimeType.startsWith("image/") && image.mimeType !== "image/svg+xml"
    ? image.mimeType
    : "application/octet-stream";
  return new Response(new Uint8Array(readFileSync(path)), {
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(stat.size),
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
