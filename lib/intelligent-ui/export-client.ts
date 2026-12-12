import { storagePrefix } from "./snapshot";

// No local storage keys from another chat or branch belong in an export.
export function snapshotExportRequest(sessionId: string, branch: string, leaf: string | null, chinese: boolean): RequestInit {
  const edits: Record<string, unknown> = {};
  const suffix = branch ? "@" + encodeURIComponent(branch) : "";
  const prefix = storagePrefix + sessionId + ":";
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const tail = key.slice(prefix.length);
      const coordinates = tail.match(/^\d+:\d+:\d+/)?.[0];
      if (!coordinates || tail !== coordinates + suffix) continue;
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      try {
        const { source, values } = JSON.parse(raw);
        if (typeof source === "string" && values) edits[sessionId + ":" + coordinates] = { source, values };
      } catch { /* Damaged edits never block the rest of the export. */ }
    }
  } catch { /* Use the original response values if storage is unavailable. */ }
  const body = JSON.stringify({ edits, leaf: leaf ?? undefined, branch, chinese });
  return { method: "POST", headers: { "Content-Type": "application/json" }, body };
}
