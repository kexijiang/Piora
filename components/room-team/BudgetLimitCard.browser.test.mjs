import assert from "node:assert/strict";
import test from "node:test";
import { createRoomTeamBrowserFixture, roomTeamFixtureUrl } from "./browser-test-fixture.mjs";

const initial = {
  id: "run", roomId: "room", revision: 7, phase: "waiting_user", waitingKind: "budget",
  budget: { dispatchCount: 2, extensions: 0, limits: { maxDispatches: 2, maxWallClockMs: 0 } },
};
const entry = `
import {useState} from "react";
import {createRoot} from "react-dom/client";
import {I18nProvider} from "@/hooks/useI18n";
import {BudgetLimitCard} from "@/components/room-team/BudgetLimitCard";
const initial = ${JSON.stringify(initial)};
function App() {
  const [run, setRun] = useState(initial);
  window.fixtureRun = setRun;
  return <I18nProvider>{Array.from({length: run.budget.extensions + 1}, (_, ext) => (
    <div key={ext} data-budget-cycle={ext}><BudgetLimitCard run={run} sessionId="lead"
      message={{id:"card-"+ext, roomId:"room", teamRunId:"run", kind:"budget_limit", correlationId:"team:run:budget:"+ext, content:"本次任务已达到预算上限。"}}
      onRunChange={setRun} onRefresh={()=>{}} /></div>
  ))}</I18nProvider>;
}
createRoot(document.getElementById("root")).render(<App/>);
`;

test("budget decisions can extend or stop the current cycle while archived cards stay read-only", { timeout: 180_000 }, async (t) => {
  const { page, pageErrors } = await createRoomTeamBrowserFixture(t, entry);
  const requests = [];
  const extendedBudget = { dispatchCount: 3, extensions: 1, limits: { maxDispatches: 3, maxWallClockMs: 0 } };
  const waitingAgain = { ...initial, revision: 12, budget: extendedBudget };
  await page.route(`${roomTeamFixtureUrl}api/rooms/room/runs/run/decision`, async (route) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    const run = body.decision === "extend"
      ? { ...initial, revision: 8, phase: "running", waitingKind: undefined, budget: extendedBudget }
      : { ...waitingAgain, revision: 14, phase: "cancelled", waitingKind: undefined };
    await route.fulfill({ json: { run } });
  });
  await page.goto(roomTeamFixtureUrl);
  const oldCard = page.locator('[data-budget-cycle="0"]');
  await oldCard.getByRole("button", { name: "继续", exact: true }).click();
  await oldCard.getByText("已处理预算上限", { exact: true }).waitFor();
  assert.equal(await oldCard.getByRole("button").count(), 0);
  await page.evaluate((run) => window.fixtureRun(run), waitingAgain);
  const currentCard = page.locator('[data-budget-cycle="1"]');
  assert.equal(await oldCard.getByRole("button").count(), 0);
  await currentCard.getByRole("button", { name: "停止", exact: true }).click();
  await currentCard.getByText("已处理预算上限", { exact: true }).waitFor();
  assert.equal(await currentCard.getByRole("button").count(), 0);
  assert.deepEqual(requests, [
    { kind: "budget", decision: "extend", sessionId: "lead" },
    { kind: "budget", decision: "stop", sessionId: "lead" },
  ]);
  assert.deepEqual(pageErrors, []);
});
