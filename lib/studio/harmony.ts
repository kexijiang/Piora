import type { ScenarioExecution } from "../harmony/scenario/execution-store.ts";
import { harmonyWorkbenchEnabled } from "../harmony/mirror-mode.ts";
import { isDesktopTokenEnabled } from "../web-auth.ts";
import type { StepResult } from "./runs.ts";
import { requireThat } from "./validation.ts";
import { shareImport } from "./share-import.ts";

const loadManager = shareImport(() => import("../harmony"));

export function describeExecution(record: ScenarioExecution) {
  const steps = record.steps.length;
  const passed = record.steps.filter(step => step.status === "passed").length;
  const start = Date.parse(record.startedAt);
  const end = Date.parse(record.completedAt ?? "");
  const complete = steps > 0 && passed === steps && Number.isFinite(start) && end >= start;
  return {
    id: record.id,
    device: record.device?.model ?? record.device?.product ?? record.serial.slice(-6),
    status: record.status === "passed" && !complete ? "incomplete" as const : record.status,
    steps, passed,
    time: Number.isFinite(end) ? record.completedAt! : record.startedAt,
    screenshot: !!record.finalScreenshot,
  };
}
export function checkExecution(record: ScenarioExecution): StepResult {
  const info = describeExecution(record);
  const at = Date.parse(record.completedAt ?? "");
  const ok = info.status === "passed";
  const lines = [info.device + " · " + info.time + " · " + info.passed + "/" + info.steps,
    ...record.steps.map(s => (s.index + 1) + ". " + s.action + " · " + s.status + " · " + s.durationMs + " ms")];
  if (record.finalScreenshot) lines.push(record.finalScreenshot.filename);
  return {
    output: lines.join("\n").slice(0, 24000),
    proofs: [{ kind: "device", label: ok ? "scenarioPassed" : "scenarioIncomplete", detail: record.id, digest: record.flowHash, at: Number.isFinite(at) ? at : undefined }],
    ...(!ok ? { error: "scenarioIncomplete" } : {}),
  };
}
async function executions() {
  requireThat(isDesktopTokenEnabled() && harmonyWorkbenchEnabled(), "Open the desktop Harmony workbench to use this action", 403);
  const { getHarmonyDeviceManager } = await loadManager();
  return getHarmonyDeviceManager().listExecutions();
}
function timeOf(record: ScenarioExecution) {
  return Date.parse(record.completedAt ?? "") || Date.parse(record.updatedAt) || Date.parse(record.startedAt) || 0;
}

// The journal is sorted by start. A long scenario can finish after a newer
// one and can have fallen out of the 60-row picker. Check all local records.
export function newestFinished(records: ScenarioExecution[]) {
  let at = 0, event = "";
  for (const record of records) {
    if (record.status === "running") continue;
    const time = timeOf(record);
    if (time > at || (time > 0 && time === at && record.id > event)) {
      at = time;
      event = record.id;
    }
  }
  return { stamp: event || "-", event, at };
}
export async function observeScenario() {
  return newestFinished(await executions());
}
export async function recentScenarios() {
  return (await executions()).slice().sort((a,b) => timeOf(b) - timeOf(a)).slice(0, 60).map(describeExecution);
}
/** Require an explicit journal id. Never let an old "last successful" event certify today's deployment. */
export async function verifyHarmony(input: string): Promise<StepResult> {
  const records = await executions();
  const record = records.find(r => r.id === input.trim());
  requireThat(record, "Select an existing Harmony scenario record", 404);
  return checkExecution(record);
}
