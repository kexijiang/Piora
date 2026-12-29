import { lstat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { getAllowedFileRoots, isExistingFilePathAllowed, isFilePathAllowed } from "../file-access";
import { AttachmentLimitError } from "../file-attachments";
import { getPromptFilesRoot } from "../prompt-files";
import { attachmentsFit, MAX_PROMPT_MATERIAL_COUNT, type AttachmentSize } from "../prompt-input-policy";
import { promptMaterialsRoot, resolvePromptMaterialReferences } from "../prompt-materials";

export class InvalidAttachmentError extends Error {
  constructor() { super("The attachment is missing or outside the allowed folders."); }
}

/** Check file references again at admission. An upload only knows its own
 * batch, and a local file can change between selection and submission. */
export async function checkPromptAttachments(files: unknown = [], materials: unknown = []) {
  if (!Array.isArray(files) || !Array.isArray(materials)) throw new InvalidAttachmentError();
  if (files.length + materials.length > MAX_PROMPT_MATERIAL_COUNT) throw new AttachmentLimitError();
  const checked: Array<{ name: string; size: number; path: string }> = [];
  const sizes: AttachmentSize[] = [];
  if (files.length) {
    const storedRoots = new Set([getPromptFilesRoot(), promptMaterialsRoot()]);
    const roots = new Set(await getAllowedFileRoots());
    roots.add(getPromptFilesRoot());
    for (const file of files) {
      if (!file || typeof file.name !== "string" || typeof file.path !== "string" || !isAbsolute(file.path)
        || file.path.length > 32768 || !isFilePathAllowed(file.path, roots) || !isExistingFilePathAllowed(file.path, roots)) {
        throw new InvalidAttachmentError();
      }
      const info = await lstat(file.path).catch(() => null);
      if (!info?.isFile()) throw new InvalidAttachmentError();
      checked.push({ name: file.name, path: file.path, size: info.size });
      // A copied file also has a path. Derive its cost from on-disk location,
      // including directory aliases, never a client-supplied flag or size.
      const stored = isFilePathAllowed(file.path, storedRoots) || isExistingFilePathAllowed(file.path, storedRoots);
      sizes.push({ size: info.size, pathReference: !stored });
    }
  }
  if (materials.length) {
    try {
      const resolved = resolvePromptMaterialReferences(materials);
      for (const material of resolved) {
        const info = await lstat(material.path);
        if (!info.isFile()) throw new InvalidAttachmentError();
        sizes.push(info);
      }
    } catch {
      throw new InvalidAttachmentError();
    }
  }
  if (!attachmentsFit(sizes)) throw new AttachmentLimitError();
  return checked;
}
