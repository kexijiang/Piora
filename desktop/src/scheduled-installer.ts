import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { copyFileSync, existsSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import { isAbsolute, join } from "node:path";

export interface ScheduledPackage {
  file: string;
  sha512: string;
  version: string;
}
interface Options {
  userData: string;
  executable: string;
  chinese: boolean;
  parentPid: number;
  helper: string;
}

const receiptName = "scheduled-install.json";
const logName = "scheduled-install.log";

// The verified package comes from electron-updater. The observer keeps it
// read-locked from the second SHA-512 check through NSIS launch.
export async function prepareScheduledInstaller(pkg: ScheduledPackage | undefined, options: Options) {
  if (!pkg || !isAbsolute(pkg.file) || !/\.exe$/i.test(pkg.file) || !/^[A-Za-z0-9+/]{86}==$/.test(pkg.sha512)) {
    throw new Error("No verified Windows installer is available");
  }
  const ready = join(options.userData, "installer-" + randomUUID() + ".ready");
  const helper = join(options.userData, "scheduled-installer.exe");
  // An earlier observer can report a verification error or acknowledge a
  // cancellation just before Windows releases the executable image.
  for (let attempt = 0; ; attempt++) {
    try {
      copyFileSync(options.helper, helper);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EBUSY" || attempt >= 30) throw error;
      await delay(100);
    }
  }
  const worker = spawn(helper, [
    pkg.file, pkg.sha512, options.executable, pkg.version, ready, String(options.parentPid), options.chinese ? "zh" : "en",
  ], { detached: true, windowsHide: true, cwd: options.userData, stdio: "ignore" });
  let failure: Error | undefined;
  worker.on("error", error => { failure = error; });
  worker.unref();
  const timeout = Date.now() + 30_000;
  while (!existsSync(ready)) {
    if (existsSync(ready + ".error")) {
      const reason = readFileSync(ready + ".error", "utf8");
      unlinkSync(ready + ".error");
      throw new Error(reason);
    }
    if (failure) throw failure;
    if (worker.exitCode != null) throw new Error("Installer observer exited: " + worker.exitCode);
    if (Date.now() >= timeout) throw new Error("Installer verification timed out");
    await delay(100);
  }
  return {
    cancel() { if (existsSync(ready)) unlinkSync(ready); },
    install() {
      if (failure || worker.exitCode != null) throw failure ?? new Error("Installer observer stopped");
      renameSync(ready, ready + ".install");
    },
  };
}

// Never execute paths or commands from disk. Receipts are diagnostic only.
export function readScheduledFailure(userData: string, version: string, chinese: boolean): string | undefined {
  const file = join(userData, receiptName);
  if (!existsSync(file)) return;
  let result: { stage?: string; target?: string; reason?: string; exitCode?: number };
  try { result = JSON.parse(readFileSync(file, "utf8")); }
  catch { result = {}; }
  renameSync(file, file + ".last");
  if (result?.stage === "finished" && result.target === version && result.exitCode === 0) return;
  const explanation = chinese ? "夜间更新未完成，已重新打开应用。可在设置中手动重试。" :
    "The scheduled update did not complete. The app has reopened. Retry manually in Settings.";
  return [explanation, version + " → " + (result?.target || "?"), result?.reason, join(userData, logName)].filter(Boolean).join("\n");
}
