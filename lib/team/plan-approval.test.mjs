import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { planNeedsApproval } = await createJiti(import.meta.url).import("./plan-approval.ts");
const tasks = (length) => Array.from({ length }, () => ({ risk: "low" }));
const room = (planApproval) => ({ coordination: { planApproval } });

test("P-1: auto approval is triggered by six tasks, high risk, or an explicit planning request", () => {
  assert.equal(planNeedsApproval({}, tasks(5), room("auto")), false);
  assert.equal(planNeedsApproval({}, tasks(6), room("auto")), true);
  assert.equal(planNeedsApproval({}, [{ risk: "medium" }], room("auto")), false);
  assert.equal(planNeedsApproval({}, [{ risk: "high" }], room("auto")), true);
  assert.equal(planNeedsApproval({ requestApproval: true }, tasks(1), room("auto")), true);
  assert.equal(planNeedsApproval({ requestApproval: true }, [...tasks(8), { risk: "high" }], room("never")), false);
  assert.equal(planNeedsApproval({}, tasks(1), room("always")), true);
});
