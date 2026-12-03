import assert from "node:assert/strict";
import test from "node:test";
import { createRoomTeamBrowserFixture, roomTeamFixtureUrl } from "./browser-test-fixture.mjs";

const initial = {
  phase: "integrating",
  tasks: {
    built: { status: "completed" },
    integrated: { status: "completed", kind: "integration" },
    active: { status: "running" },
    reviewed: { status: "reviewing" },
    skipped: { status: "skipped" },
  },
};

test("U-1: progress counts exclude skipped work and show the highest-priority run status", { timeout: 180_000 }, async (t) => {
  const { page, pageErrors } = await createRoomTeamBrowserFixture(t, `
import {useState} from "react";
import {createRoot} from "react-dom/client";
import {I18nProvider} from "@/hooks/useI18n";
import {RunProgressBar} from "@/components/room-team/RunProgressBar";
const initial = ${JSON.stringify(initial)};
function App() {
  const [run,setRun] = useState(initial);
  const [opened,setOpened] = useState(false);
  window.replaceRun = value => setRun({...initial,...value});
  return <I18nProvider><RunProgressBar run={run} onOpenTasks={()=>setOpened(true)}/>{opened && <p>看板已打开</p>}</I18nProvider>;
}
createRoot(document.getElementById("root")).render(<App/>);
`);
  await page.goto(roomTeamFixtureUrl);
  const bar = page.getByRole("region", { name: "团队运行进度" });
  const progress = bar.getByRole("progressbar", { name: "已完成 2/4 项" });
  await progress.waitFor();
  assert.equal(await progress.getAttribute("max"), "4");
  assert.equal(await progress.getAttribute("value"), "2");
  assert.equal(await bar.getByText("1 进行中", { exact: true }).isVisible(), true);
  assert.equal(await bar.getByText("1 审查中", { exact: true }).isVisible(), true);
  assert.equal(await bar.getByText("整合中", { exact: true }).isVisible(), true);
  await page.evaluate(() => window.replaceRun({ replan: { active: true } }));
  await bar.getByText("协调者正在调整计划", { exact: true }).waitFor();
  for (const [waitingKind, label] of [
    ["plan_approval", "等待你确认计划"], ["budget", "等待处理预算上限"], ["question", "等待回答"],
  ]) {
    await page.evaluate((kind) => window.replaceRun({ phase: "waiting_user", waitingKind: kind, replan: { active: true } }), waitingKind);
    await bar.getByText(label, { exact: true }).waitFor();
    assert.equal(await bar.getByText("协调者正在调整计划", { exact: true }).count(), 0);
  }
  await bar.getByRole("button", { name: "查看看板" }).click();
  await page.getByText("看板已打开", { exact: true }).waitFor();
  assert.deepEqual(pageErrors, []);
});
