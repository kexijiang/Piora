import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getRuntimeAgentDataDirectory } from "../runtime-home";
import { writePrivateFileAtomicSync } from "../atomic-file";
import { readLaboratorySettings } from "../laboratory-settings";

export function sshV2Enabled(): boolean {
  try { return readLaboratorySettings().sshWorkbenchEnabled; }
  catch { return false; }
}

export function assertSSHV2(): void {
  if (!sshV2Enabled()) throw Response.json({ error: "SSH Workbench V2 is disabled" }, { status: 403 });
}

export interface SSHSettings {
  timeoutSeconds: number;
  backgroundSeconds: number;
  keepaliveSeconds: number;
}
const defaults: SSHSettings = { timeoutSeconds: 120, backgroundSeconds: 3600, keepaliveSeconds: 15 };
const settingsPath = () => join(getRuntimeAgentDataDirectory(), "piora", "ssh", "settings.json");

export function seconds(value: unknown, max: number, min = 1): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new TypeError(`Expected an integer between ${min} and ${max} seconds`);
  }
  return value;
}

function parse(value: unknown): SSHSettings {
  if (!value || typeof value !== "object") throw new TypeError("SSH settings required");
  const input = value as Record<string, unknown>;
  return {
    timeoutSeconds: seconds(input.timeoutSeconds, 3600),
    backgroundSeconds: seconds(input.backgroundSeconds, 86400),
    keepaliveSeconds: seconds(input.keepaliveSeconds, 300, 0),
  };
}

export function readSSHSettings(): SSHSettings {
  try { return parse(JSON.parse(readFileSync(settingsPath(), "utf8"))); }
  catch { return { ...defaults }; }
}

export function writeSSHSettings(value: unknown): SSHSettings {
  const settings = parse(value);
  const path = settingsPath();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writePrivateFileAtomicSync(path, JSON.stringify(settings));
  return settings;
}
