import { randomUUID } from "node:crypto";
import { link, open, realpath, unlink } from "node:fs/promises";
import { join } from "node:path";
import { enabledSidebarClients, readSidebarJson, SIDEBAR_JSON_LIMIT } from "./catalog";

// Publish a complete, single-slot inbox without replacing an unread action
// or following an existing link. Concurrent senders cannot both claim it.
async function publish(directory: string, nonce: string, contents: string) {
  const temp = join(directory, `.inbox-${nonce}.tmp`);
  if (await realpath(directory) !== directory) return 403;
  const file = await open(temp, "wx", 0o600);
  try {
    try {
      await file.writeFile(contents);
    } finally {
      await file.close();
    }
    if (await realpath(directory) !== directory) return 403;
    await link(temp, join(directory, "inbox.json"));
    return 202;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return 409;
    throw error;
  } finally {
    await unlink(temp);
  }
}

export async function enqueueSidebarAction(agentDir: string, body: unknown) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return 400;
  const { plugin, action, payload = null } = body as Record<string, unknown>;
  if (typeof plugin !== "string" || typeof action !== "string" || !/^[a-z][a-z0-9_-]{0,47}$/.test(action)) return 400;
  for await (const { id, directory } of enabledSidebarClients(agentDir)) {
    if (plugin !== id) continue;
    const allowed = await readSidebarJson(directory, "actions.json");
    if (!Array.isArray(allowed) || !allowed.includes(action)) return 403;
    const nonce = randomUUID();
    const contents = JSON.stringify({ nonce, issuedAt: Date.now(), action, payload });
    if (Buffer.byteLength(contents) > SIDEBAR_JSON_LIMIT) return 413;
    return publish(directory, nonce, contents);
  }
  return 403;
}
