import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { writePrivateFileAtomicSync } from "./atomic-file.ts";

export interface LaboratorySettings {
  planGoalEnabled: boolean;
  intelligentUiEnabled: boolean;
  turnFlowEnabled: boolean;
  browserPreviewEnabled: boolean;
  sshWorkbenchEnabled: boolean;
  designToHarmonyEnabled: boolean;
}
const defaults: LaboratorySettings = {
  planGoalEnabled: true, intelligentUiEnabled: false, turnFlowEnabled: true,
  browserPreviewEnabled: false, sshWorkbenchEnabled: false, designToHarmonyEnabled: false,
};
export function getLaboratorySettingsPath(): string { return join(getAgentDir(), "piora", "laboratory.json"); }

export function parseLaboratorySettings(value: unknown, previous = defaults): LaboratorySettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("Expected Laboratory settings.");
  const keys = Object.keys(value);
  if (!keys.length || keys.some(key => !Object.hasOwn(defaults, key) || typeof (value as Record<string, unknown>)[key] !== "boolean")) {
    throw new TypeError("Laboratory settings must contain supported boolean preferences.");
  }
  const settings = value as Partial<LaboratorySettings>;
  return {
    planGoalEnabled: settings.planGoalEnabled ?? previous.planGoalEnabled,
    intelligentUiEnabled: settings.intelligentUiEnabled ?? previous.intelligentUiEnabled,
    turnFlowEnabled: settings.turnFlowEnabled ?? previous.turnFlowEnabled,
    browserPreviewEnabled: settings.browserPreviewEnabled ?? previous.browserPreviewEnabled,
    sshWorkbenchEnabled: settings.sshWorkbenchEnabled ?? previous.sshWorkbenchEnabled,
    designToHarmonyEnabled: settings.designToHarmonyEnabled ?? previous.designToHarmonyEnabled,
  };
}

/** Read on each admission/continuation so an existing session sees a saved toggle. */
export function readLaboratorySettings(): LaboratorySettings {
  let raw: string;
  try { raw = readFileSync(getLaboratorySettingsPath(), "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ...defaults };
    throw error;
  }
  try { return parseLaboratorySettings(JSON.parse(raw)); }
  catch { throw new Error("Laboratory settings are invalid; restore them before continuing."); }
}

export function writeLaboratorySettings(value: unknown): LaboratorySettings {
  let previous = defaults;
  try { previous = readLaboratorySettings(); } catch { /* A valid explicit setting can repair a corrupt file. */ }
  const settings = parseLaboratorySettings(value, previous);
  const path = getLaboratorySettingsPath();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writePrivateFileAtomicSync(path, JSON.stringify(settings));
  return settings;
}
