import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { writePrivateFileAtomicSync } from "../atomic-file.ts";
import { parseHiddenPanelTools, type RightPanelToolTab } from "./panel-tools.ts";

function settingsPath() {
  return join(getAgentDir(), "piora", "right-panel-tools.json");
}

export function readHiddenPanelTools(): RightPanelToolTab[] {
  try {
    return parseHiddenPanelTools(JSON.parse(readFileSync(settingsPath(), "utf8")).hidden);
  } catch {
    return [];
  }
}

export function writeHiddenPanelTools(value: unknown) {
  const hidden = parseHiddenPanelTools(value);
  const path = settingsPath();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writePrivateFileAtomicSync(path, JSON.stringify({ hidden }));
  return hidden;
}
