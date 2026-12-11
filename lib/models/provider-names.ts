import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { lockSync } from "proper-lockfile";
import { writePrivateFileAtomicSync } from "../atomic-file";

const pathFor = (root: string) => join(root, "piora", "provider-names.json");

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
