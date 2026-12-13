import type { Draft } from "./state";
import { parseBinding } from "@/lib/studio/validation";

const storageKey = "piora-studio-editor-v1-";
export function rememberDraft(draft: Draft, prompt: string) {
  try {
    sessionStorage.setItem(storageKey + draft.draftKey, JSON.stringify({ draft, prompt }));
    return true;
  } catch { return false; }
}
export function recalledDraft(key: string): { draft: Draft; prompt: string } | undefined {
  try {
    const item = JSON.parse(sessionStorage.getItem(storageKey + key) ?? "null");
    if (!item || typeof item.prompt !== "string") return;
    const { spec, binding } = item.draft;
    // A work in progress may have blank names or incomplete templates.
    if (!Array.isArray(spec.fields) || !Array.isArray(spec.steps) ||
        spec.fields.length > 24 || spec.steps.length > 24 || typeof spec.title !== "string") return;
    return { draft: { ...item.draft, binding: parseBinding(binding) }, prompt: item.prompt };
  } catch { return; }
}
export function drafts() {
  try {
    return Object.keys(sessionStorage).filter(name => name.startsWith(storageKey)).reverse()
      .flatMap(name => recalledDraft(name.slice(storageKey.length)) ?? []);
  } catch { return []; }
}
export function forgetDraft(key: string) {
  try { sessionStorage.removeItem(storageKey + key); } catch {}
}
export function forgetAppDrafts(appId: string) {
  for (const { draft } of drafts()) {
    if (draft.id === appId && draft.draftKey) forgetDraft(draft.draftKey);
  }
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith("piora-studio-inputs:" + appId + ":")) sessionStorage.removeItem(key);
    }
  } catch {}
}
