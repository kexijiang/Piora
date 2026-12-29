import { ATTACHMENT_LIMIT_MESSAGE, attachmentsFit, type AttachmentSize } from "./prompt-input-policy";

/** Serializable file references shared by the composer, drafts and send recovery. */
export interface AttachedFile extends AttachmentSize {
  name: string;
  text: string | null;
  kind?: "file" | "paste";
  /** Absolute path on the machine running the agent. No file bytes enter the prompt. */
  path?: string;
}

export function buildLocalFilePrompt(message: string, files: AttachedFile[]): string {
  const localFiles = files.filter((file) => file.path);
  if (!localFiles.length) return message;
  const inventory = localFiles.map(({ name, size, path }) => JSON.stringify({ name, path, bytes: size })).join("\n");
  const attachmentPrompt = `The user attached these local files:\n${inventory}\nUse the available file tools to inspect their contents as needed, choosing a reader appropriate to each file format.`;
  return message ? `${message}\n\n${attachmentPrompt}` : attachmentPrompt;
}

export class AttachmentLimitError extends Error {
  constructor() { super(ATTACHMENT_LIMIT_MESSAGE); }
}

export async function storeBrowserFiles(files: File[], names: string[]): Promise<AttachedFile[]> {
  if (!attachmentsFit(files)) throw new AttachmentLimitError();
  const form = new FormData();
  files.forEach((file) => form.append("files", file));
  const response = await fetch("/api/prompt-files", { method: "POST", body: form });
  if (response.status === 413) throw new AttachmentLimitError();
  const body = await response.json().catch(() => ({})) as { files?: Array<{ path?: unknown }>; error?: string };
  if (!response.ok || !Array.isArray(body.files) || body.files.length !== files.length
    || body.files.some((file) => typeof file?.path !== "string" || !file.path)) {
    throw new Error(body.error || `Could not save attachments (HTTP ${response.status}).`);
  }
  return files.map((file, index) => ({ name: names[index], size: file.size, text: null, path: body.files![index].path as string }));
}

/** Resolve native paths once, before reserving bytes for concurrent selections.
 * Browser files and files outside this workspace must be uploaded. */
export function planSelectedFiles(files: File[], fileName: (file: File) => string, cwd?: string | null) {
  const windows = cwd && /^(?:[a-z]:|[\\/]{2})/i.test(cwd);
  const normalize = (path: string) => windows ? path.replaceAll("\\", "/").toLowerCase() : path;
  const base = cwd && normalize(cwd).replace(/\/+$/, "") + "/";
  return files.map(file => {
    let path = "";
    try { path = window.piDesktop?.files?.getPathForFile(file) ?? ""; } catch { /* Browser fallback. */ }
    const normalized = normalize(path);
    const local = base && normalized.startsWith(base) && !normalized.split("/").includes("..");
    return { file, name: fileName(file), size: file.size, path: local ? path : undefined, pathReference: Boolean(local) };
  });
}

export async function prepareSelectedFiles(selection: ReturnType<typeof planSelectedFiles>): Promise<AttachedFile[]> {
  if (!attachmentsFit(selection)) throw new AttachmentLimitError();
  const uploads = selection.filter(item => !item.pathReference);
  const stored = uploads.length ? await storeBrowserFiles(uploads.map(item => item.file), uploads.map(item => item.name)) : [];
  let index = 0;
  return selection.map(({ name, size, path }) => path
    ? { name, size, path, text: null, pathReference: true }
    : stored[index++]!);
}
