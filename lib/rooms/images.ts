import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { prepareImage, resolveStoredImage, SAFE_STORED_NAME, storePreparedImages } from "../attachments/image-store";
import { validateAgentImages } from "../image-attachments";
import type { RoomMessageImage } from "../room-types";
import type { SessionMessageImage } from "../session-message-types";
import { TeamError } from "../team-errors";
import { roomPaths } from "./storage";

export { imageMimeExtension } from "../attachments/image-store";

const MAX_ROOM_IMAGE_BYTES = 1024 * 1024 * 1024;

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
  return images.map((attachment) => {
    const { image, bytes } = prepareImage(attachment);
    return { image: { id: randomUUID(), ...image }, bytes };
  });
}

export function storePreparedRoomImages(roomId: string, prepared: readonly PreparedRoomImage[]): RoomMessageImage[] {
  if (!prepared.length) return [];
  storePreparedImages(roomPaths(roomId).messageImages, prepared, (totalBytes) => {
    if (totalBytes > MAX_ROOM_IMAGE_BYTES) throw new TeamError("TEAM_INPUT_TOO_LARGE", "该群已达图片附件存储上限。");
  });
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
  const path = resolveStoredImage(root, image.storedName);
  if (path) return path;
  if (!existsSync(join(root, image.storedName))) throw new TeamError("TEAM_INVALID_INPUT", "群聊图片已缺失。");
  throw new TeamError("TEAM_INVALID_CONTEXT", "图片路径超出群聊目录或文件不可读取。");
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
