// Run one copy locally, outside Piora. Only the fixed refresh operation is supported.
import { randomUUID } from "node:crypto";
import { lstat, open, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";

const inbox = join(import.meta.dirname, "inbox.json");

async function consume() {
  const info = await lstat(inbox).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!info || info.nlink !== 1) return;
  if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) throw new Error("Invalid inbox");
  const file = await open(inbox, "r");
  let message;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || info.dev !== stat.dev || info.ino !== stat.ino || stat.size > 4096) throw new Error("Invalid file");
    const data = Buffer.alloc(4097);
    const { bytesRead } = await file.read(data);
    if (bytesRead !== stat.size) throw new Error("Incomplete inbox");
    message = JSON.parse(data.toString("utf8", 0, bytesRead));
  } finally {
    await file.close();
  }
  if (message.action !== "refresh" || message.payload !== null || !Number.isSafeInteger(message.issuedAt)
    || typeof message.nonce !== "string" || !/^[a-f0-9-]{36}$/.test(message.nonce)) throw new Error("Invalid refresh action");

  const temp = join(import.meta.dirname, `.state-${randomUUID()}.tmp`);
  await writeFile(temp, JSON.stringify({ refreshedAt: new Date().toISOString() }), { flag: "wx", mode: 0o600 });
  await rename(temp, join(import.meta.dirname, "state.json"));
  await unlink(inbox);
}

do {
  await consume();
  if (process.argv.includes("--once")) break;
  await setTimeout(500);
} while (true);
