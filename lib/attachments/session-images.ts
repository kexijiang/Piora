import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { writePrivateFileAtomicSync } from "../atomic-file";
import { MAX_ATTACHED_IMAGES, validateAgentImages, type Base64ImageAttachment } from "../image-attachments";
import { prepareImage, resolveStoredImage, storePreparedImages, type StoredImage } from "./image-store";

export interface StoredSessionImage extends StoredImage {
  path: string;
}

/** Use the SDK's absolute session file, never a path from the submitted message. */
export function sessionImageDirectory(sessionFile: string): string {
  if (!isAbsolute(sessionFile)) throw new Error("图片存储需要绝对会话路径。");
  return `${sessionFile}.images`;
}

export function resolveSessionImagePath(sessionFile: string, storedName: string): string | undefined {
  return resolveStoredImage(sessionImageDirectory(sessionFile), storedName);
}

export function persistSessionImages(
  sessionFile: string,
  images: readonly Base64ImageAttachment[] | undefined,
): StoredSessionImage[] {
  if (!images?.length) return [];
  const directory = sessionImageDirectory(sessionFile);
  const validationError = validateAgentImages(images.map(image => ({ type: "image", ...image })));
  if (validationError) throw new Error(validationError);
  const prepared = images.map(prepareImage);
  storePreparedImages(directory, prepared);
  return prepared.map(({ image }) => ({ ...image, path: join(directory, image.storedName) }));
}

/** The SDK has already trimmed the branch. Copy only originals that its user
 * messages actually reference, never tool output or files from other leaves. */
export function copyBranchedSessionImages(sourceFile: string, targetFile: string, entries: readonly SessionEntry[]): void {
  const copied = new Set<string>();
  for (const entry of entries) {
    if (entry.type !== "message" || entry.message.role !== "user") continue;
    const refs = (entry.message as { pioraImageFiles?: unknown }).pioraImageFiles;
    if (!Array.isArray(refs) || refs.length > MAX_ATTACHED_IMAGES) continue;
    for (const ref of refs) {
      const name = ref?.storedName;
      if (typeof name !== "string" || copied.has(name)) continue;
      const source = resolveSessionImagePath(sourceFile, name);
      if (!source) continue;
      const bytes = readFileSync(source);
      // Never propagate substituted content. Missing originals can still be
      // restored from the inline history by the normal image projection.
      if (createHash("sha256").update(bytes).digest("hex") !== name.slice(0, 64)) continue;
      const target = sessionImageDirectory(targetFile);
      if (!copied.size) mkdirSync(target, { mode: 0o700 });
      writePrivateFileAtomicSync(join(target, name), bytes);
      copied.add(name);
    }
  }
}
