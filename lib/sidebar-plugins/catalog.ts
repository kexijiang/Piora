import { lstat, open, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";

// Only read opt-in clients in the user's agent directory. No project discovery,
// package entry points, paths from the request or server-side evaluation.
async function localText(path: string, limit: number) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size > limit) return;
  const file = await open(path, "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.ino !== info.ino || stat.dev !== info.dev || stat.size > limit) return;
    const data = Buffer.alloc(limit + 1);
    const { bytesRead } = await file.read(data);
    if (bytesRead <= limit) return data.toString("utf8", 0, bytesRead);
  } finally {
    await file.close();
  }
}

export async function readSidebarClients(agentDir: string) {
  const clients: { id: string; source: string }[] = [];
  const directory = await realpath(agentDir).catch(() => null);
  if (!directory) return clients;
  const root = join(directory, "piora", "sidebar-plugins");
  if (await realpath(root).catch(() => null) !== root) return clients;
  const json = await localText(join(root, "enabled.json"), 4096).catch(() => null);
  if (!json) return clients;
  const ids: unknown = JSON.parse(json);
  if (!Array.isArray(ids)) return clients;
  for (const id of new Set(ids)) {
    if (clients.length >= 8) break;
    if (typeof id !== "string" || !/^[a-z][a-z0-9-]{0,47}$/.test(id)) continue;
    const path = join(root, id, "client.js");
    if (await realpath(path).catch(() => null) !== path) continue;
    const source = await localText(path, 128 * 1024).catch(() => null);
    if (source?.trim()) clients.push({ id, source });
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
