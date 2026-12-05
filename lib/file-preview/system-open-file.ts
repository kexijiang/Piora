import { closeSync, openSync, readSync } from "node:fs";
import { canOpenWithSystemDefaultApp } from "../file-types";

const EXECUTABLE_SIGNATURES = [
  "4d5a", "7f454c46", "2321", // PE, ELF, shebang
  "feedface", "cefaedfe", "feedfacf", "cffaedfe", "cafebabe", "bebafeca", "cafebabf", "bfbafeca", // Mach-O, Java
  "4c0000000114020000000000c000000000000046", // Windows shell link
];

export function canOpenResolvedFileWithSystemApp(filePath: string, realPath: string): boolean {
  if (!canOpenWithSystemDefaultApp(filePath) || !canOpenWithSystemDefaultApp(realPath)) return false;
  const file = openSync(realPath, "r");
  try {
    const header = Buffer.alloc(20);
    const bytes = readSync(file, header, 0, header.length, 0);
    const signature = header.toString("hex", 0, bytes);
    return !EXECUTABLE_SIGNATURES.some(prefix => signature.startsWith(prefix));
  } finally {
    closeSync(file);
  }
}
