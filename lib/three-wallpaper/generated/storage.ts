import { transactThreeScripts } from "../custom-script/storage";
import { isGeneratedTheme, isGeneratedThemeId, type GeneratedTheme } from "./contract";

export interface InstalledTheme extends GeneratedTheme {
  readonly id: string;
  readonly poster: Blob;
  readonly installedAt: number;
}

function valid(value: unknown): value is InstalledTheme {
  if (!isGeneratedTheme(value)) return false;
  const data = value as Partial<InstalledTheme>;
  return isGeneratedThemeId(data.id) && typeof data.installedAt === "number" &&
    data.poster instanceof Blob && ["image/webp", "image/png"].includes(data.poster.type) &&
    data.poster.size > 0 && data.poster.size <= 6 * 1024 * 1024;
}

// The database also contains the manually imported "active" overlay and its
// folder. Separate, content-addressed keys keep both untouched across installs.
export async function generatedThemeId(theme: GeneratedTheme): Promise<string> {
  const bytes = new TextEncoder().encode(theme.source);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return "theme-" + Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function installGeneratedTheme(theme: GeneratedTheme, poster: Blob): Promise<InstalledTheme> {
  const record = { ...theme, id: await generatedThemeId(theme), installedAt: Date.now(), poster };
  if (!valid(record)) throw new Error("Invalid generated wallpaper");
  await transactThreeScripts<void>("readwrite", store => { store.put(record); });
  return record;
}

export function readGeneratedTheme(id: string): Promise<InstalledTheme | null> {
  if (!isGeneratedThemeId(id)) return Promise.resolve(null);
  return transactThreeScripts("readonly", (store, finish) => {
    const request = store.get(id);
    request.onsuccess = () => finish(valid(request.result) ? request.result : null);
  });
}

export function listGeneratedThemes(): Promise<InstalledTheme[]> {
  return transactThreeScripts("readonly", (store, finish) => {
    const request = store.getAll(IDBKeyRange.bound("theme-", "theme-\uffff"));
    request.onsuccess = () => finish(request.result.filter(valid).sort((a, b) => b.installedAt - a.installedAt));
  });
}

export function removeGeneratedTheme(id: string): Promise<void> {
  if (!isGeneratedThemeId(id)) throw new Error("Invalid generated wallpaper ID");
  return transactThreeScripts("readwrite", store => { store.delete(id); });
}
