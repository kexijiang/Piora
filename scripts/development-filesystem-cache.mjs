// On Windows the persistent cache can spend longer validating its snapshots
// on a slow filesystem than recompiling, also delaying CSS HMR. In-memory
// caching remains active. Other platforms keep Next's persistent-cache default.
export function developmentFilesystemCache(platform = process.platform, preference = process.env.PIORA_DEV_FILESYSTEM_CACHE) {
  if (preference === "1") return true;
  if (preference === "0") return false;
  return platform !== "win32";
}

// In the Windows desktop dev shell, compiling a client import for the first
// time can emit a Turbopack restart and reload the active window. Prepare
// those chunks at startup. Loading them in the renderer remains on demand.
export function lazyClientCompilation(platform = process.platform, env = process.env) {
  return !(env.NODE_ENV === "development" && platform === "win32" && env.PIORA_DESKTOP_NETWORK_IPC === "1");
}
