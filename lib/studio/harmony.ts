import type { ScenarioExecution } from "../harmony/scenario/execution-store.ts";
import { harmonyWorkbenchEnabled } from "../harmony/mirror-mode.ts";
import { isDesktopTokenEnabled } from "../web-auth.ts";
import type { StepResult } from "./runs.ts";
import { requireThat } from "./validation.ts";
import { shareImport } from "./share-import.ts";

const loadManager = shareImport(() => import("../harmony"));

export function describeExecution(record: ScenarioExecution) {
  return {
    id: record.id,
    device: record.device?.model ?? record.device?.product ?? record.serial.slice(-6),
    status: record.status,
    steps: record.steps.length,
    passed: record.steps.filter(step => step.status === "passed").length,
    time: record.completedAt ?? record.startedAt,
    screenshot: !!record.finalScreenshot,
  };
}
export function checkExecution(record: ScenarioExecution): StepResult {
  const info = describeExecution(record);
  const at = Date.parse(info.time);
  const ok = record.completedAt && Number.isFinite(at) && info.status === "passed" && info.steps > 0 && info.passed === info.steps;
  const lines = [info.device + " · " + info.time + " · " + info.passed + "/" + info.steps,
    ...record.steps.map(s => (s.index + 1) + ". " + s.action + " · " + s.status + " · " + s.durationMs + " ms")];
  if (record.finalScreenshot) lines.push(record.finalScreenshot.filename);
  return {
    output: lines.join("\n").slice(0, 24000),
    proofs: [{ kind: "device", label: ok ? "scenarioPassed" : "scenarioIncomplete", detail: record.id, digest: record.flowHash, at }],
    ...(!ok ? { error: "scenarioIncomplete" } : {}),
  };
}
async function executions() {
  requireThat(isDesktopTokenEnabled() && harmonyWorkbenchEnabled(), "Open the desktop Harmony workbench to use this action", 403);
  const { getHarmonyDeviceManager } = await loadManager();
  return getHarmonyDeviceManager().listExecutions();
}
export async function recentScenarios() {
  return (await executions()).slice(0, 60).map(describeExecution);
}
/** Require an explicit journal id. Never let an old "last successful" event certify today's deployment. */
export async function verifyHarmony(input: string): Promise<StepResult> {
  const records = await executions();
  const record = records.find(r => r.id === input.trim());
  requireThat(record, "Select an existing Harmony scenario record", 404);
  return checkExecution(record);
}
