import type { WorkflowSnapshot, WorkflowTodoStep } from "../workflow-types";

const DISMISSED_STEPS_STORAGE_KEY = "piora:dismissed-step-progress:v1";
const MAX_DISMISSED_SESSIONS = 200;

const dismissedStepsMemory = new Map<string, string>();
let lastSyncedStorageRaw: string | null | undefined;

function readStorageRaw(): { available: boolean; raw: string | null } {
  if (typeof window === "undefined") return { available: false, raw: null };
  try {
    return { available: true, raw: window.localStorage.getItem(DISMISSED_STEPS_STORAGE_KEY) };
  } catch {
    return { available: false, raw: null };
  }
}

function syncFromStorage(): void {
  const { available, raw } = readStorageRaw();
  if (!available || raw === lastSyncedStorageRaw) return;
  lastSyncedStorageRaw = raw;
  dismissedStepsMemory.clear();
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return;
    for (const entry of parsed) {
      if (
        Array.isArray(entry)
        && entry.length === 2
        && typeof entry[0] === "string"
        && entry[0].length > 0
        && typeof entry[1] === "string"
        && entry[1].length > 0
      ) {
        dismissedStepsMemory.delete(entry[0]);
        dismissedStepsMemory.set(entry[0], entry[1]);
      }
    }
    trimDismissedMap();
  } catch {
    // Ignore malformed storage entries and keep an empty map.
  }
}

function trimDismissedMap(): void {
  while (dismissedStepsMemory.size > MAX_DISMISSED_SESSIONS) {
    const oldest = dismissedStepsMemory.keys().next().value;
    if (oldest === undefined) break;
    dismissedStepsMemory.delete(oldest);
  }
}

function persistToStorage(): void {
  if (typeof window === "undefined") return;
  try {
    if (dismissedStepsMemory.size === 0) {
      window.localStorage.removeItem(DISMISSED_STEPS_STORAGE_KEY);
      lastSyncedStorageRaw = null;
      return;
    }
    const serialized = JSON.stringify([...dismissedStepsMemory.entries()]);
    window.localStorage.setItem(DISMISSED_STEPS_STORAGE_KEY, serialized);
    lastSyncedStorageRaw = serialized;
  } catch {
    // Keep the in-memory dismissal map when localStorage is unavailable or full.
  }
}

export function buildStepsSignature(
  sessionId: string | null | undefined,
  steps: readonly WorkflowTodoStep[],
): string {
  return `${sessionId ?? ""}:${steps.map((step) =>
    `${step.id}:${step.status}:${step.label}` + (step.stage ? JSON.stringify([step.stage, step.stageHint]) : "")
  ).join("|")}`;
}

export function hasActiveWorkflowRun(snapshot: WorkflowSnapshot | null): boolean {
  const run = snapshot?.current ?? null;
  return Boolean(
    run
    && run.status !== "completed"
    && run.status !== "cancelled"
    && run.status !== "awaiting_approval",
  );
}

/**
 * Resolves which step checklist should be displayed in the composer dock.
 * Idle sessions without an active Plan/Goal workflow never show stale steps
 * left over from a finished Agent turn or terminal workflow.
 */
export function resolveDockTodoSteps(
  snapshot: WorkflowSnapshot | null,
  running: boolean,
): WorkflowTodoStep[] {
  if (!snapshot) return [];
  const activeRun = hasActiveWorkflowRun(snapshot);
  if (!running && !activeRun) return [];
  if (snapshot.todoSteps?.length) return snapshot.todoSteps;
  if (activeRun && snapshot.current?.steps?.length) return snapshot.current.steps;
  return [];
}

/**
 * Whether the authoritative snapshot itself carries live or active-workflow steps,
 * independent of transient client `running` state during session switches.
 */
export function snapshotHasActiveSteps(snapshot: WorkflowSnapshot | null): boolean {
  if (!snapshot) return false;
  if (snapshot.todoSteps?.length) return true;
  return hasActiveWorkflowRun(snapshot) && Boolean(snapshot.current?.steps?.length);
}

export function getDismissedStepsSignature(sessionId: string | null | undefined): string | null {
  if (!sessionId) return null;
  syncFromStorage();
  return dismissedStepsMemory.get(sessionId) ?? null;
}

export function setDismissedStepsSignature(
  sessionId: string | null | undefined,
  signature: string,
): void {
  if (!sessionId || !signature) return;
  syncFromStorage();
  dismissedStepsMemory.delete(sessionId);
  dismissedStepsMemory.set(sessionId, signature);
  trimDismissedMap();
  persistToStorage();
}

export function clearDismissedStepsSignature(sessionId?: string | null): void {
  syncFromStorage();
  if (sessionId) {
    if (!dismissedStepsMemory.delete(sessionId)) return;
  } else {
    if (dismissedStepsMemory.size === 0 && lastSyncedStorageRaw == null) return;
    dismissedStepsMemory.clear();
  }
  persistToStorage();
}
