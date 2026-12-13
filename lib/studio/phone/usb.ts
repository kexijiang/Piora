import { execFile } from "node:child_process";
import { createHmac, timingSafeEqual } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, delimiter, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { object, requireThat } from "../validation.ts";

export function androidBridge() {
  const executable = process.platform === "win32" ? "adb.exe" : "adb";
  const candidates = [process.env.PIORA_STUDIO_ADB,
    ...[process.env.ANDROID_SDK_ROOT, process.env.ANDROID_HOME,
      process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Android", "Sdk")]
      .filter(Boolean).map(dir => join(dir!, "platform-tools", executable)),
      ...(process.env.PATH ?? "").split(delimiter).filter(part => basename(part).toLowerCase() === "platform-tools").map(dir => join(dir,executable))];
  return candidates.find((file): file is string => !!file && isAbsolute(file) && !/^(?:\\\\|\/\/)/u.test(file) && existsSync(file));
}

export async function verifyBridgeSelection(raw: unknown, secret = process.env.PI_DESKTOP_TOKEN) {
  const { path,expires,signature,size,mtimeMs } = object(raw);
  requireThat(secret && typeof path === "string" && typeof expires === "number" && expires > Date.now() &&
    typeof signature === "string" && /^[0-9a-f]{64}$/.test(signature), "Choose the Android SDK again", 403);
  const payload = JSON.stringify(["studio.usb",path,expires,size,mtimeMs]);
  const expected = createHmac("sha256",secret).update(payload).digest();
  requireThat(timingSafeEqual(Buffer.from(signature,"hex"),expected), "Choose the Android SDK again", 403);
  const stat = await lstat(path);
  requireThat(stat.isFile() && stat.size === size && stat.mtimeMs === mtimeMs && await realpath(path) === path, "Android SDK changed", 409);
  return path;
}
/** ADB is only invoked on a local desktop action. No package installs or device input. */
export async function openAndroid(port: number, selection?: unknown) {
  const path = selection ? await verifyBridgeSelection(selection) : androidBridge();
  requireThat(path, "Set ANDROID_HOME or PIORA_STUDIO_ADB to use USB with Android", 409);
  const command = async (args: string[]) => (await promisify(execFile)(path, args, {
    timeout: 12_000, maxBuffer: 64_000, windowsHide: true, encoding: "utf8",
  })).stdout;
  const devices = (await command(["devices"])).split(/\r?\n/).map(line => /^([A-Za-z0-9._-]+)\s+device\s*$/.exec(line)?.[1]).filter(Boolean);
  requireThat(devices.length === 1, "Connect exactly one authorized Android device by USB", 409);
  const target = ["-s", devices[0]!];
  const address = "tcp:" + port;
  const remove = async () => {
    const list = await command([...target, "reverse", "--list"]);
    if (list.split("\n").some(line => line.trim().endsWith(address + " " + address))) {
      await command([...target, "reverse", "--remove", address]);
    }
  };
  await command([...target, "reverse", "--no-rebind", address, address]);
  try {
    const output = await command([...target, "shell", "am", "start", "-a", "android.intent.action.VIEW", "--ez", "create_new_tab", "true", "-d", "http://127.0.0.1:" + port + "/"]);
    requireThat(!/error|exception|unable to resolve/i.test(output), "Could not open Android browser");
    return remove;
  } catch (error) {
    await remove().catch(() => {});
    throw error;
  }
}
