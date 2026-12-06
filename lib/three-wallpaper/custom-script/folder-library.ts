import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, resolve, sep } from "node:path";
import { getRuntimeHomeDirectory } from "@/lib/runtime-home";
import {
  CUSTOM_THREE_SCRIPT_MAX_BYTES,
  CustomThreeScriptError,
  validateCustomThreeScriptSource,
} from "./runtime-pack";

const VALID_SCRIPT_FILENAME = /\.(?:m?js)$/i;
const MAX_FOLDER_SCAN_ENTRIES = 120;

export interface CustomThreeFolderEntry {
  readonly fileName: string;
  readonly title: string;
  readonly description: string;
  readonly bytes: number;
  readonly updatedAt: number;
}

export interface CustomThreeFolderScanResult {
  readonly directory: string;
  readonly entries: readonly CustomThreeFolderEntry[];
  readonly skippedCount: number;
}

export interface CustomThreeFolderScriptPayload extends CustomThreeFolderEntry {
  readonly directory: string;
  readonly source: string;
}

export class CustomThreeFolderError extends Error {
  readonly code: "invalid-directory" | "not-found" | "invalid-file" | "file-too-large" | "invalid-source";
  readonly status: number;

  constructor(
    code: CustomThreeFolderError["code"],
    status: number,
    message: string,
  ) {
    super(message);
    this.name = "CustomThreeFolderError";
    this.code = code;
    this.status = status;
  }
}

function normalizeDirectoryInput(rawDirectory: string): string {
  const trimmed = rawDirectory.trim();
  if (!trimmed || trimmed.includes("\u0000")) {
    throw new CustomThreeFolderError("invalid-directory", 400, "Directory path is required");
  }
  if (trimmed === "~") return getRuntimeHomeDirectory();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return resolve(getRuntimeHomeDirectory(), trimmed.slice(2));
  }
  return isAbsolute(trimmed) ? resolve(trimmed) : resolve(trimmed);
}

function isContainedPath(rootRealPath: string, candidateRealPath: string): boolean {
  const normalize = (value: string) =>
    process.platform === "win32" ? value.toLowerCase() : value;
  const root = normalize(rootRealPath.replace(/[\\/]+$/, ""));
  const candidate = normalize(candidateRealPath);
  return candidate.startsWith(root + sep);
}

function fallbackTitleFromFileName(fileName: string): string {
  return fileName.replace(VALID_SCRIPT_FILENAME, "").replace(/[-_]+/g, " ").trim() || fileName;
}

/**
 * Extracts a human-friendly title & description from leading single-line comments
 * (supporting optional `@title` / `@description` tags or the first 1–2 comment lines).
 */
export function parseCustomThreeScriptMetadata(
  fileName: string,
  source: string,
): { readonly title: string; readonly description: string } {
  const lines = source.split(/\r?\n/, 20);
  let explicitTitle = "";
  let explicitDesc = "";
  const plainComments: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("//")) {
      const content = line.slice(2).trim();
      if (!content) continue;
      const titleMatch = content.match(/^@title\s+(.+)$/i);
      if (titleMatch) {
        explicitTitle = titleMatch[1].trim();
        continue;
      }
      const descMatch = content.match(/^@description\s+(.+)$/i);
      if (descMatch) {
        explicitDesc = descMatch[1].trim();
        continue;
      }
      plainComments.push(content);
      continue;
    }
    break;
  }

  const rawTitle = explicitTitle || plainComments[0] || fallbackTitleFromFileName(fileName);
  const rawDesc = explicitDesc || (explicitTitle ? plainComments[0] : plainComments[1]) || "";
  return {
    title: rawTitle.slice(0, 80),
    description: rawDesc.slice(0, 140),
  };
}

async function resolveExistingDirectory(rawDirectory: string): Promise<string> {
  const candidate = normalizeDirectoryInput(rawDirectory);
  let info;
  try {
    info = await stat(candidate);
  } catch {
    throw new CustomThreeFolderError("not-found", 404, "Directory does not exist");
  }
  if (!info.isDirectory()) {
    throw new CustomThreeFolderError("invalid-directory", 400, "Path is not a directory");
  }
  try {
    return await realpath(candidate);
  } catch {
    return candidate;
  }
}

function assertSingleScriptFileName(fileName: string): string {
  const trimmed = fileName.trim();
  if (
    !trimmed ||
    trimmed.includes("\u0000") ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed === "." ||
    trimmed === ".." ||
    basename(trimmed) !== trimmed ||
    !VALID_SCRIPT_FILENAME.test(trimmed)
  ) {
    throw new CustomThreeFolderError("invalid-file", 400, "Invalid script filename");
  }
  return trimmed;
}

/**
 * Lists valid `.js` / `.mjs` Three.js theme scripts directly inside a user-chosen
 * local folder without executing any user code.
 */
export async function scanCustomThreeScriptDirectory(
  rawDirectory: string,
): Promise<CustomThreeFolderScanResult> {
  const directory = await resolveExistingDirectory(rawDirectory);
  const dirEntries = await readdir(directory, { withFileTypes: true });

  const entries: CustomThreeFolderEntry[] = [];
  let skippedCount = 0;

  for (const dirent of dirEntries) {
    if (entries.length >= MAX_FOLDER_SCAN_ENTRIES) break;
    if (!VALID_SCRIPT_FILENAME.test(dirent.name)) continue;
    if (!dirent.isFile() && !dirent.isSymbolicLink()) continue;

    const fullPath = join(directory, dirent.name);
    try {
      const realFile = await realpath(fullPath);
      if (!isContainedPath(directory, realFile)) {
        skippedCount += 1;
        continue;
      }
      const fileStat = await stat(realFile);
      if (!fileStat.isFile()) continue;
      if (fileStat.size === 0 || fileStat.size > CUSTOM_THREE_SCRIPT_MAX_BYTES) {
        skippedCount += 1;
        continue;
      }
      const source = await readFile(realFile, "utf8");
      const validated = validateCustomThreeScriptSource(dirent.name, source);
      const { title, description } = parseCustomThreeScriptMetadata(validated.name, validated.source);
      entries.push({
        fileName: validated.name,
        title,
        description,
        bytes: validated.bytes,
        updatedAt: Math.round(fileStat.mtimeMs),
      });
    } catch {
      skippedCount += 1;
    }
  }

  entries.sort((a, b) => a.fileName.localeCompare(b.fileName, undefined, { sensitivity: "base" }));
  return { directory, entries, skippedCount };
}

/**
 * Reads a single validated `.js` / `.mjs` script from a user-chosen folder as UTF-8
 * text so it can be executed strictly inside Piora's opaque-origin Worker sandbox.
 */
export async function readCustomThreeScriptFromDirectory(
  rawDirectory: string,
  rawFileName: string,
): Promise<CustomThreeFolderScriptPayload> {
  const directory = await resolveExistingDirectory(rawDirectory);
  const fileName = assertSingleScriptFileName(rawFileName);
  const fullPath = join(directory, fileName);

  let realFile: string;
  let fileStat;
  try {
    realFile = await realpath(fullPath);
    if (!isContainedPath(directory, realFile)) {
      throw new CustomThreeFolderError("invalid-file", 400, "Script path escapes selected directory");
    }
    fileStat = await stat(realFile);
  } catch (error) {
    if (error instanceof CustomThreeFolderError) throw error;
    throw new CustomThreeFolderError("not-found", 404, "Script file was not found in directory");
  }

  if (!fileStat.isFile()) {
    throw new CustomThreeFolderError("invalid-file", 400, "Target path is not a regular file");
  }
  if (fileStat.size > CUSTOM_THREE_SCRIPT_MAX_BYTES) {
    throw new CustomThreeFolderError("file-too-large", 413, "Script exceeds maximum size of 512 KB");
  }

  const source = await readFile(realFile, "utf8");
  try {
    const validated = validateCustomThreeScriptSource(fileName, source);
    const { title, description } = parseCustomThreeScriptMetadata(validated.name, validated.source);
    return {
      directory,
      fileName: validated.name,
      title,
      description,
      source: validated.source,
      bytes: validated.bytes,
      updatedAt: Math.round(fileStat.mtimeMs),
    };
  } catch (error) {
    if (error instanceof CustomThreeScriptError) {
      const status = error.code === "file-too-large" ? 413 : 400;
      const code = error.code === "file-too-large" ? "file-too-large" : "invalid-source";
      throw new CustomThreeFolderError(code, status, error.message);
    }
    throw error;
  }
}
