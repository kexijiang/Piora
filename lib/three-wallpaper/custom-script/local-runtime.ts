import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { packThreeRuntimeBuffers } from "./runtime-pack.ts";

let cachedPackPromise: Promise<Uint8Array> | null = null;

export async function loadLocalThreeRuntimePack(): Promise<Uint8Array> {
  if (!cachedPackPromise) {
    cachedPackPromise = (async () => {
      // Three exports its entry point, but not its individual build files.
      // Packaged Electron keeps the standalone dependencies inside runtime.asar.
      const runtimeRoot = process.env.PIORA_WEB_RUNTIME_ROOT?.trim() || process.cwd();
      const build = join(runtimeRoot, "node_modules", "three", "build");
      const [coreBytes, moduleBytes] = await Promise.all([
        readFile(join(build, "three.core.js")),
        readFile(join(build, "three.module.js")),
      ]);
      return packThreeRuntimeBuffers(coreBytes, moduleBytes);
    })().catch((error) => {
      cachedPackPromise = null;
      throw error;
    });
  }
  return cachedPackPromise;
}
