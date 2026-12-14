import { createHmac, randomUUID } from "node:crypto";
import { lstat, open, realpath, rename, unlink } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join } from "node:path";

export interface StudioDeviceSelection {
  path: string;
  size: number;
  mtimeMs: number;
  expires: number;
  signature: string;
}

export type StudioOfficeInput = {
  id: string;
  revision: number;
  language: "zh-CN" | "en";
} & (
  | { format: "docx"; includeSources: boolean }
  | { format: "xlsx"; batch: true; includeInputs: boolean }
  | { format: "xlsx"; batch?: false; snapshot: number; count: number; params: string }
);
export type StudioSave = { name: string; text: string } | { name: string; office: StudioOfficeInput };
export type StudioSaved = boolean | { error: string };
export function exportRequest(raw: unknown): StudioSave & {extension:string} {
  if (!raw || typeof raw !== "object") throw new Error("Invalid Studio export");
  const { name, text, office } = raw as { name?: unknown; text?: unknown; office?: StudioOfficeInput };
  if (typeof name !== "string" || name.length > 240) throw new Error("Invalid Studio export name");
  const extension = extname(name).slice(1).toLowerCase();
  const stem = name.slice(0,-extension.length-1).replace(/[<>:"/\\|?*\p{Cc}\p{Bidi_Control}\u2028\u2029\u200b\ufeff]/gu,"_").replace(/^[. ]+|[. ]+$/g,"");
  const prefix = !stem || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(stem) ? "Piora-" : "";
  const filename = prefix + stem + "." + extension;
  if (office) {
    if (text !== undefined || office.format !== extension || !["docx","xlsx"].includes(extension) ||
      typeof office.id !== "string" || !/^[a-zA-Z0-9-]{1,128}$/.test(office.id) ||
      !Number.isSafeInteger(office.revision) || !["zh-CN","en"].includes(office.language) ||
      (office.format === "xlsx" && (office.batch === true ? typeof office.includeInputs !== "boolean" :
        typeof office.params !== "string" || office.params.length>16384 ||
        !Number.isSafeInteger(office.snapshot) || !Number.isSafeInteger(office.count)))) throw new Error("Invalid Office export request");
    const source = { id:office.id,revision:office.revision,language:office.language };
    return { name:filename,extension,office:office.format === "docx"
      ? {...source,format:"docx",includeSources:office.includeSources === true}
      : office.batch === true ? {...source,format:"xlsx",batch:true,includeInputs:office.includeInputs}
      : {...source,format:"xlsx",snapshot:office.snapshot,count:office.count,params:office.params} };
  }
  if (typeof text !== "string" || Buffer.byteLength(text) > 128 * 1024 * 1024) throw new Error("Invalid or oversized Studio export");
  if (extension === "pioradata") {
    // Keep the desktop target independent of the renderer. Same v1 envelope
    // bounds as lib/studio/transfer/envelope.ts. A save never receives a key.
    const marker = "PIORA-STUDIO-1.";
    const payload = text.slice(marker.length);
    if (!text.startsWith(marker) || payload.length < 60 ||
        payload.length > 4 * Math.ceil((24 * 1024 * 1024 + 44) / 3) ||
        payload.length % 4 || /[^A-Za-z0-9+/=]/.test(payload) || payload.slice(0, -2).includes("=") ||
        Buffer.from(payload.slice(-4), "base64").toString("base64") !== payload.slice(-4)) {
      throw new Error("Invalid encrypted Studio file");
    }
  } else if (!["csv","json","md"].includes(extension)) throw new Error("Unsupported Studio export type");
  return { name:filename,extension,text };
}

/** Only the local server builds Office data. A renderer may select a receipt or
 * filtered table, never a URL, destination path, ZIP, macro or raw XML. */
export async function loadOfficeFile(base:URL, header:string, token:string, input:StudioOfficeInput) {
  const response = await fetch(new URL("/api/studio",base),{
    method:"POST",headers:{[header]:token,"Content-Type":"application/json"},
    body:JSON.stringify({...input,action:"office.export"}),redirect:"error",signal:AbortSignal.timeout(90_000),
  });
  if (!response.ok) {
    const problem = await response.json().catch(()=>({})) as {error?:unknown};
    throw new Error(typeof problem.error==="string" ? problem.error.slice(0,500) : "Office export failed");
  }
  const type = "application/vnd.openxmlformats-officedocument."+(input.format==="docx" ? "wordprocessingml.document" : "spreadsheetml.sheet");
  if (response.headers.get("content-type")?.split(";")[0] !== type ||
      Number(response.headers.get("content-length")) > 32*1024*1024) throw new Error("Invalid Office file");
  const data = Buffer.from(await response.arrayBuffer());
  if (data.length>32*1024*1024 || data.length<32 || data.readUInt32LE(0)!==0x04034b50) throw new Error("Invalid Office file");
  return data;
}

/** The destination comes only from the OS save dialog. Write first, replace only after flush. */
export async function saveStudioExport(target: string, request: {extension:string;text:string | Buffer}) {
  if (!isAbsolute(target) || extname(target).toLowerCase() !== "." + request.extension) throw new Error("Keep the selected file extension");
  const temp = join(dirname(target),".piora-" + randomUUID() + ".tmp");
  const handle = await open(temp,"wx",0o600);
  try {
    try {
      await handle.writeFile(request.text);
      await handle.sync();
    } finally { await handle.close(); }
    await rename(temp,target);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

/** A short-lived, destination-specific receipt. A renderer cannot substitute a path for the user's native selection. */
export async function selectedDeviceBridge(file: string, applicationToken: string): Promise<StudioDeviceSelection> {
  const path = await realpath(file);
  const expected = process.platform === "win32" ? "adb.exe" : "adb";
  if (!isAbsolute(path) || /^(?:\\\\|\/\/)/u.test(path) || basename(path).toLowerCase() !== expected ||
      basename(dirname(path)).toLowerCase() !== "platform-tools") throw new Error("Select Android SDK platform-tools/" + expected);
  const stat = await lstat(path);
  if (!stat.isFile()) throw new Error("Invalid Android SDK executable");
  const expires = Date.now() + 60_000;
  const payload = JSON.stringify(["studio.usb",path,expires,stat.size,stat.mtimeMs]);
  const signature = createHmac("sha256",applicationToken).update(payload).digest("hex");
  return { path,expires,signature,size:stat.size,mtimeMs:stat.mtimeMs };
}
