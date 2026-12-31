import { lstat, open, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";

// Only read opt-in clients in the user's agent directory. No project discovery,
// package entry points, paths from the request or server-side evaluation.
async function localText(path: string, limit: number) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > limit) return;
  const file = await open(path, "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.ino !== info.ino || stat.dev !== info.dev || stat.size > limit) return;
    const data = Buffer.alloc(limit + 1);
    const { bytesRead } = await file.read(data);
    if (bytesRead <= limit) return new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(0, bytesRead));
  } finally {
    await file.close();
  }
}

export const SIDEBAR_JSON_LIMIT = 4096;

export async function readSidebarJson(directory: string, name: "actions.json" | "state.json"): Promise<unknown> {
  try {
    const text = await localText(join(directory, name), SIDEBAR_JSON_LIMIT);
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

// The action endpoint must apply the same opt-in, path and eight-client
// limits as discovery. Never construct a filesystem path from a request ID.
export async function* enabledSidebarClients(agentDir: string) {
  const directory = await realpath(agentDir).catch(() => null);
  if (!directory) return;
  const root = join(directory, "piora", "sidebar-plugins");
  if (await realpath(root).catch(() => null) !== root) return;
  const json = await localText(join(root, "enabled.json"), SIDEBAR_JSON_LIMIT).catch(() => null);
  if (!json) return;
  const ids: unknown = JSON.parse(json);
  if (!Array.isArray(ids)) return;
  let count = 0;
  for (const id of new Set(ids)) {
    if (count >= 8) break;
    if (typeof id !== "string" || !/^[a-z][a-z0-9-]{0,47}$/.test(id)) continue;
    const path = join(root, id, "client.js");
    if (await realpath(path).catch(() => null) !== path) continue;
    const source = await localText(path, 128 * 1024).catch(() => null);
    if (!source?.trim()) continue;
    count++;
    yield { id, source, directory: join(root, id) };
  }
}

export async function readSidebarClients(agentDir: string) {
  const clients: { id: string; source: string; state?: unknown }[] = [];
  for await (const { id, source, directory } of enabledSidebarClients(agentDir)) {
    const state = await readSidebarJson(directory, "state.json");
    clients.push(state === null ? { id, source } : { id, source, state });
  }
  return clients;
}

export async function sidebarRuntime() {
  const root = process.env.PIORA_WEB_RUNTIME_ROOT?.trim() || process.cwd();
  const [react, worker] = await Promise.all([
    readFile(join(root, "node_modules/react/cjs/react.production.js"), "utf8"),
    readFile(join(root, "lib/sidebar-plugins/worker.mjs"), "utf8"),
  ]);
  // Only trusted runtime files become the Worker bootstrap. Plugin text is
  // imported as a separate ESM blob inside the opaque-origin Worker.
  return `const React = (() => { const exports = {};\n${react}\nreturn exports; })();\n${worker}`;
}
