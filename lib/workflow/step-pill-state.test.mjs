import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  buildStepsSignature,
  clearDismissedStepsSignature,
  getDismissedStepsSignature,
  hasActiveWorkflowRun,
  resolveDockTodoSteps,
  setDismissedStepsSignature,
  snapshotHasActiveSteps,
} = await jiti.import("./step-pill-state.ts");

function makeSnapshot(overrides = {}) {
  return {
    sessionId: "s1",
    revision: 1,
    mode: "agent",
    turnBudget: 10,
    current: null,
    history: [],
    ...overrides,
  };
}

function installMockStorage(initial = {}) {
  const backing = new Map(Object.entries(initial));
  const previousWindow = globalThis.window;
  globalThis.window = {
    localStorage: {
      getItem: (key) => (backing.has(key) ? backing.get(key) : null),
      setItem: (key, value) => { backing.set(key, String(value)); },
      removeItem: (key) => { backing.delete(key); },
    },
  };
  return {
    backing,
    restore() {
      if (previousWindow === undefined) delete globalThis.window;
      else globalThis.window = previousWindow;
    },
  };
}

test("resolveDockTodoSteps hides stale steps on idle Agent and terminal/review runs while preserving active steps", () => {
  const step = { id: "1", label: "Inspect", status: "in_progress" };

  assert.deepEqual(resolveDockTodoSteps(null, false), []);
  // Ordinary Agent session: visible while running, hidden once idle even if legacy todoSteps exist.
  const agentWithSteps = makeSnapshot({ todoSteps: [step] });
  assert.deepEqual(resolveDockTodoSteps(agentWithSteps, true), [step]);
  assert.deepEqual(resolveDockTodoSteps(agentWithSteps, false), []);

  // Completed / cancelled runs and awaiting_approval plans do not count as active step runs.
  for (const status of ["completed", "cancelled", "awaiting_approval"]) {
    const snap = makeSnapshot({
      mode: status === "awaiting_approval" ? "plan" : "agent",
      current: { id: "run-1", kind: "plan", status, steps: [step] },
      todoSteps: [step],
    });
    assert.equal(hasActiveWorkflowRun(snap), false, `status ${status} is not an active step run`);
    assert.deepEqual(resolveDockTodoSteps(snap, false), []);
  }

  // Active Goal / Plan statuses keep steps visible while idle (e.g. paused/waiting/failed).
  for (const status of ["running", "planning", "paused", "waiting", "failed", "budget_exhausted"]) {
    const snap = makeSnapshot({
      mode: "goal",
      current: { id: "goal-1", kind: "goal", status, steps: [step] },
    });
    assert.equal(hasActiveWorkflowRun(snap), true, `status ${status} is active`);
    assert.deepEqual(resolveDockTodoSteps(snap, false), [step]);
    assert.equal(snapshotHasActiveSteps(snap), true);
  }
});

test("dismissed steps store persists per session in localStorage, syncs external changes, and clears cleanly", (t) => {
  const storage = installMockStorage();
  t.after(() => {
    clearDismissedStepsSignature();
    storage.restore();
  });

  clearDismissedStepsSignature();
  const sigA = buildStepsSignature("session-a", [{ id: "1", label: "Step 1", status: "in_progress" }]);
  const sigB = buildStepsSignature("session-b", [{ id: "2", label: "Step 2", status: "completed" }]);

  assert.equal(getDismissedStepsSignature("session-a"), null);
  setDismissedStepsSignature("session-a", sigA);
  setDismissedStepsSignature("session-b", sigB);
  assert.equal(getDismissedStepsSignature("session-a"), sigA);
  assert.equal(getDismissedStepsSignature("session-b"), sigB);

  // External storage update (e.g. another tab or page reload) is observed automatically.
  const raw = storage.backing.get("piora:dismissed-step-progress:v1");
  assert.ok(raw && raw.includes("session-a") && raw.includes("session-b"));
  storage.backing.set("piora:dismissed-step-progress:v1", JSON.stringify([["session-a", sigA]]));
  assert.equal(getDismissedStepsSignature("session-a"), sigA);
  assert.equal(getDismissedStepsSignature("session-b"), null);

  clearDismissedStepsSignature("session-a");
  assert.equal(getDismissedStepsSignature("session-a"), null);
  assert.equal(storage.backing.has("piora:dismissed-step-progress:v1"), false);
});

test("dismissed steps store falls back safely when localStorage throws or contains corrupt data", (t) => {
  const previousWindow = globalThis.window;
  globalThis.window = {
    localStorage: {
      getItem: () => "{corrupt-json",
      setItem: () => { throw new Error("QuotaExceededError"); },
      removeItem: () => { throw new Error("SecurityError"); },
    },
  };
  t.after(() => {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    clearDismissedStepsSignature();
  });

  const sig = buildStepsSignature("session-x", [{ id: "1", label: "Check", status: "completed" }]);
  assert.equal(getDismissedStepsSignature("session-x"), null);
  setDismissedStepsSignature("session-x", sig);
  assert.equal(getDismissedStepsSignature("session-x"), sig);
  clearDismissedStepsSignature("session-x");
  assert.equal(getDismissedStepsSignature("session-x"), null);
});
