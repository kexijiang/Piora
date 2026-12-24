import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { lockSync } from "proper-lockfile";
import { writePrivateFileAtomicSync } from "../atomic-file";

const pathFor = (root: string) => join(root, "piora", "provider-names.json");

const OAUTH_PROVIDER_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  "openai-codex": "ChatGPT Plus/Pro",
  "github-copilot": "GitHub Copilot",
};

export function resolveProviderDisplayName(
  provider: string,
  customNames: ReadonlyMap<string, string>,
  runtimeProviderName?: string,
): string | undefined {
  const custom = customNames.get(provider)?.trim();
  if (custom) return custom;
  const fallback = (OAUTH_PROVIDER_DISPLAY_NAMES[provider] ?? runtimeProviderName)?.trim();
  if (fallback && fallback !== provider) return fallback;
  return undefined;
}

export function readProviderNames(root = getAgentDir()): Map<string, string> {
  try {
    const names: unknown = JSON.parse(readFileSync(pathFor(root), "utf8"));
    if (!names || typeof names !== "object" || Array.isArray(names)) throw new Error("Invalid provider names");
    const entries = Object.entries(names);
    if (!entries.every((entry): entry is [string, string] => (
      Boolean(entry[0].trim()) && typeof entry[1] === "string" && Boolean(entry[1].trim())
    ))) throw new Error("Invalid provider name");
    return new Map(entries);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
    throw new Error("无法读取渠道名称，请检查 piora/provider-names.json。");
  }
}

export function readProviderNamesForDisplay(): Map<string, string> {
  try {
    return readProviderNames();
  } catch {
    return new Map();
  }
}

/** Display names belong to the provider ID used by the runtime and stored model references. */
export function saveProviderName(provider: string, name: string, root = getAgentDir()): void {
  const file = pathFor(root);
  mkdirSync(dirname(file), { recursive: true });
  const release = lockSync(file, { realpath: false });
  try {
    const names = readProviderNames(root);
    if (names.get(provider) === name) return;
    names.set(provider, name);
    writePrivateFileAtomicSync(file, `${JSON.stringify(Object.fromEntries(names), null, 2)}\n`);
  } finally {
    release();
  }
}

/** Removes any persisted display alias when a custom provider is deleted so recreating the same ID does not inherit a stale name. */
export function deleteProviderName(provider: string, root = getAgentDir()): void {
  const file = pathFor(root);
  try {
    mkdirSync(dirname(file), { recursive: true });
    const release = lockSync(file, { realpath: false });
    try {
      const names = readProviderNames(root);
      if (!names.delete(provider)) return;
      writePrivateFileAtomicSync(file, `${JSON.stringify(Object.fromEntries(names), null, 2)}\n`);
    } finally {
      release();
    }
  } catch {
    // Corrupted provider-names.json must not block deleting a provider from models.json.
  }
}
