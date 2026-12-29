import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getRuntimeAgentDataDirectory } from "../runtime-home";
import { writePrivateFileAtomicSync } from "../atomic-file";
import type { RequestConsent } from "./contracts";
import { NativeDesktopBackend } from "./native";
import { DshDesktopBackend } from "./dsh";
import { WindowSession, type BackendName } from "./session";

export type ComputerBackend = BackendName | "legacy";

export function isComputerBackend(value: unknown): value is ComputerBackend {
  return value === "native" || value === "dsh" || value === "legacy";
}

export function readBackend(): ComputerBackend {
  try {
    const { backend } = JSON.parse(readFileSync(join(getRuntimeAgentDataDirectory(), "piora", "computer.json"), "utf8"));
    if (isComputerBackend(backend)) return backend;
  } catch { /* Default also applies to pre-upgrade installs. */ }
  return "native";
}

export function saveBackend(backend: ComputerBackend) {
  const dir = join(getRuntimeAgentDataDirectory(), "piora");
  mkdirSync(dir, { recursive: true });
  writePrivateFileAtomicSync(join(dir, "computer.json"), JSON.stringify({ backend }, null, 2) + "\n");
}

export function openWindowSession(backend: BackendName, consent: RequestConsent) {
  return new WindowSession(backend, backend === "dsh" ? new DshDesktopBackend(consent) : new NativeDesktopBackend(), consent);
}
