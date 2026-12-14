import type { StudioOfficeInput, StudioSave } from "@/desktop/src/studio-io";

export type Params = Record<string, string | number | undefined>;
export function localId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2,"0")).join("");
}
export function query(params: Params) {
  const args = new URLSearchParams();
  for (const [key,value] of Object.entries(params)) if (value !== undefined) args.set(key, String(value));
  return args.toString();
}
export async function fetchJson<T>(url: string, options?: RequestInit): Promise<T> {
  const result = await fetch(url, { cache: "no-store", ...options });
  const value = await result.json().catch(() => null);
  if (!result.ok || value === null) throw new Error(value?.error || result.statusText || ("HTTP " + result.status));
  return value as T;
}
export function readStudio<T>(url: string, signal?: AbortSignal): Promise<T> {
  const params = url.split("?")[1];
  // User-entered search terms and category names stay out of request URLs and dev logs.
  if (url.startsWith("/api/studio?") && params && (params.startsWith("view=insight&") ||
    /(?:^|&)(?:q|choice|group|dateField|windowAxis|windowBy|windowValue)=[^&]/.test(params))) {
    return post("view.filter",{params},signal);
  }
  return fetchJson(url,{signal});
}
export function getStudio<T>(view?: string, params: Params = {}, signal?: AbortSignal): Promise<T> {
  return readStudio("/api/studio?" + query({ view, ...params }), signal);
}
export function post<T>(action: string, params: object = {}, signal?: AbortSignal): Promise<T> {
  const suffix = action === "source.upload" || action === "table.sheet" ? "?upload=1" :
    action === "copy.preview" || action === "copy.restore" ? "?transfer=1" : "";
  return fetchJson("/api/studio" + suffix, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...params, action }), signal,
  });
}
async function nativeSave(input:StudioSave) {
  const result = await window.piDesktop!.studio!.save(input);
  if (typeof result !== "boolean") throw new Error(result.error);
  return result ? "saved" : "cancelled";
}
export async function downloadOffice(name:string, office:StudioOfficeInput, signal?:AbortSignal) {
  if (window.piDesktop?.studio) return nativeSave({name,office});
  const response = await fetch("/api/studio",{
    method:"POST",cache:"no-store",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({...office,action:"office.export"}),signal,
  });
  if (!response.ok) {
    const problem = await response.json().catch(()=>({}));
    throw new Error(problem?.error || "Office export failed");
  }
  const file = await response.blob();
  signal?.throwIfAborted();
  return saveBlob(name,file);
}
export async function download(name: string, content: string, mime = "text/plain") {
  if (window.piDesktop?.studio) return nativeSave({ name, text: content });
  return saveBlob(name,new Blob([content], { type: mime + ";charset=utf-8" }));
}
function saveBlob(name:string,file:Blob) {
  const link = document.createElement("a");
  link.download = name.replace(/[<>:"/\\|?*\p{Cc}\p{Bidi_Control}\u2028\u2029\u200b\ufeff]/gu, "_");
  link.href = URL.createObjectURL(file);
  const container = document.querySelector("dialog[data-studio][open]") ?? document.body;
  link.hidden = true;
  container.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  return "requested" as const;
}
export function readAsBase64(file: File) {
  return new Promise<string>((resolve,reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
