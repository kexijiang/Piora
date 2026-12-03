import assert from "node:assert/strict";
import test from "node:test";
import { createRoomTeamBrowserFixture, roomTeamFixtureUrl } from "./browser-test-fixture.mjs";

const initial = {
  id: "run", roomId: "room", revision: 5, phase: "waiting_user", waitingKind: "plan_approval",
  plan: { revision: 1 }, createdAt: 1, updatedAt: 5,
};
const fixture = `
import {useState} from "react";
import {createRoot} from "react-dom/client";
import {I18nProvider} from "@/hooks/useI18n";
import {PlanApprovalCard} from "@/components/room-team/PlanApprovalCard";
const current = ${JSON.stringify(initial)};
const post = { id:"approval", roomId:"room", teamRunId:"run", kind:"plan_approval",
  correlationId:"team:run:plan-approval:1", author:{kind:"system"}, content:"1. **实现导出**" };
function App() {
  const [run,setRun] = useState(current);
  return <I18nProvider><PlanApprovalCard message={post} run={run} sessionId="lead" onRunChange={setRun} onRefresh={()=>{}}/></I18nProvider>;
}
createRoot(document.getElementById("root")).render(<App/>);
`;

test("P-8: start work posts exactly once, disables actions during the request and leaves an approved card read-only", { timeout: 180_000 }, async (t) => {
  const { page, pageErrors } = await createRoomTeamBrowserFixture(t, fixture);
  const requests = [];
  let release;
  const responseReady = new Promise((resolve) => { release = resolve; });
  await page.route(`${roomTeamFixtureUrl}api/rooms/room/runs/run/decision`, async (route) => {
    requests.push({ method: route.request().method(), body: route.request().postDataJSON() });
    await responseReady;
    await route.fulfill({ json: { run: { ...initial, revision: 6, phase: "running", waitingKind: undefined, approvedPlanRevision: 1 } } });
  });
  try {
    await page.goto(roomTeamFixtureUrl);
    const start = page.getByRole("button", { name: "开始执行", exact: true });
    const delivery = page.waitForRequest("**/runs/run/decision");
    await start.evaluate((button) => { button.click(); button.click(); });
    await delivery;
    assert.equal(await start.isDisabled(), true);
    assert.equal(await page.getByRole("button", { name: "修改计划", exact: true }).isDisabled(), true);
    assert.equal(await page.getByRole("button", { name: "取消", exact: true }).isDisabled(), true);
    assert.deepEqual(requests, [{ method: "POST", body: { kind: "plan_approval", revision: 1, decision: "approve", sessionId: "lead" } }]);
  } finally {
    release();
  }
  const card = page.getByRole("region", { name: "确认计划 · 第 1 版" });
  await card.getByText("已批准", { exact: true }).waitFor();
  assert.equal(await card.getByRole("button").count(), 0);
  assert.equal(await card.getByText("实现导出", { exact: true }).isVisible(), true);
  assert.deepEqual(pageErrors, []);
});

test("a revision request submits feedback for the visible plan version and shows its archived status", { timeout: 180_000 }, async (t) => {
  const { page, pageErrors } = await createRoomTeamBrowserFixture(t, fixture);
  const requests = [];
  await page.route(`${roomTeamFixtureUrl}api/rooms/room/runs/run/decision`, async (route) => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ json: { run: { ...initial, revision: 7, phase: "planning", waitingKind: undefined, plan: undefined, previousPlan: { revision: 1 } } } });
  });
  await page.goto(roomTeamFixtureUrl);
  await page.getByRole("button", { name: "修改计划", exact: true }).click();
  const submit = page.getByRole("button", { name: "提交修改意见", exact: true });
  assert.equal(await submit.isDisabled(), true);
  await page.getByRole("textbox", { name: "修改意见" }).fill("先完成权限校验");
  await submit.click();
  await page.getByText("已要求修改", { exact: true }).waitFor();
  assert.deepEqual(requests, [{ kind: "plan_approval", revision: 1, decision: "revise", feedback: "先完成权限校验", sessionId: "lead" }]);
  assert.equal(await page.getByRole("region", { name: "确认计划 · 第 1 版" }).getByRole("button").count(), 0);
  assert.deepEqual(pageErrors, []);
});
