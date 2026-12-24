import assert from "node:assert/strict";
import test from "node:test";
import { createRoomTeamBrowserFixture, roomTeamFixtureUrl } from "./browser-test-fixture.mjs";

const groups = {
  pending: ["pending", "ready"],
  active: ["dispatching", "queued", "running"],
  review: ["submitted", "reviewing", "changes_requested"],
  done: ["completed", "skipped"],
  attention: ["blocked", "failed", "interrupted", "cancelled"],
};
const titles = { running: "集成导出", completed: "接口已完成", reviewing: "审查导出" };
const tasks = Object.fromEntries(Object.values(groups).flat().map((status) => [`task-${status}`, {
  id: `task-${status}`, title: titles[status] ?? status, description: `工作说明 ${status}`,
  acceptanceCriteria: ["验证导出结果"], assignedMemberId: "b", dependsOn: status === "reviewing" || status === "running" ? ["task-completed"] : [],
  attempt: status === "running" ? 2 : 1, maxAttempts: 3, status,
  ...(status === "running" ? { risk: "high", kind: "integration" } : {}),
}]));
Object.assign(tasks["task-reviewing"], {
  submission: { handoff: {
    deliverables: ["导出接口"], decisions: ["写入 UTF-8"], openIssues: ["需确认文件名"], notesForDownstream: "依赖已通过验证", changedPaths: ["app/export.ts"],
  } },
  history: [{ attempt: 1, memberId: "b", outcome: "failed", reason: "缺少导出样本", lastProgress: "已加载接口", at: 1000 }],
  coordinatorNotes: [{ planRevision: 2, note: "增加空输入用例", at: 1020 }],
});
const run = {
  tasks,
  evidence: {
    passed: { id: "passed", taskId: "task-reviewing", source: "runtime", summary: "样本测试通过" },
    other: { id: "other", taskId: "task-running", source: "model", summary: "另一任务的证据" },
  },
  reviewDecisions: {
    first: { id: "first", taskId: "task-reviewing", reviewerMemberId: "review", round: 0, verdict: "changes_requested", summary: "先检查空输入", findings: [{ severity: "high", title: "空输入分支", file: "app/export.ts", line: 12, detail: "补验收用例" }] },
    second: { id: "second", taskId: "task-reviewing", reviewerMemberId: "review", round: 1, verdict: "approved", summary: "审查通过", findings: [] },
  },
  replan: { log: [{ at: 1500, revision: 2, trigger: { kind: "task_failed" }, decision: "revise", reason: "增加一项浏览器验证", summaryLines: ["+ 新增浏览器验证"] }] },
};

test("U-2/U-3/U-4: task columns, the focus-trapped detail drawer, and narrow groups use live layout", { timeout: 180_000 }, async (t) => {
  const { page, pageErrors } = await createRoomTeamBrowserFixture(t, `
import {useState} from "react";
import {createRoot} from "react-dom/client";
import {I18nProvider} from "@/hooks/useI18n";
import {RunTaskBoard} from "@/components/room-team/RunTaskBoard";
import {ReplanLog} from "@/components/room-team/ReplanLog";
const run = ${JSON.stringify(run)};
const room = {id:"room",members:[
  {memberId:"b",profile:{name:"执行者 B",role:"worker"}},
  {memberId:"review",profile:{name:"审查者",role:"reviewer"}}
]};
const artifacts = [{id:"result",taskId:"task-reviewing",name:"导出结果.txt",summary:"已发布"}];
function App() {
  const [message,setMessage] = useState("");
  return <I18nProvider><div id="board-panel" style={{width:"780px"}}>
    <RunTaskBoard run={run} room={room} artifacts={artifacts} sessionId="lead"
      getRelatedMessageId={id=>id==="task-reviewing"?"消息-审查":undefined} onJumpToMessage={setMessage}/>
    <ReplanLog run={run}/>
    {message && <p>{message}</p>}
  </div></I18nProvider>;
}
createRoot(document.getElementById("root")).render(<App/>);
`, ["components/RoomWorkspace.module.css"]);
  await page.goto(roomTeamFixtureUrl);
  const board = page.locator('[data-room-task-board][data-layout="columns"]');
  await board.waitFor();
  for (const [group, statuses] of Object.entries(groups)) {
    const column = board.locator(`[data-task-group="${group}"]`);
    assert.deepEqual(await column.locator("[data-task-status]").evaluateAll((cards) => cards.map((card) => card.dataset.taskStatus)), statuses);
  }
  const running = board.getByRole("button", { name: "集成导出", exact: true });
  assert.equal(await running.locator('[data-retry="true"]').textContent(), "2/3");
  assert.equal(await running.getByRole("img", { name: "高风险" }).isVisible(), true);
  assert.equal(await running.getByText("集成", { exact: true }).isVisible(), true);
  assert.equal(await running.getByText("执行者 B", { exact: true }).isVisible(), true);
  assert.equal(await running.getByText("1 项依赖").getAttribute("title"), "接口已完成");

  await page.getByText("计划调整记录", { exact: true }).click();
  await page.getByText("增加一项浏览器验证", { exact: true }).waitFor();
  const card = board.getByRole("button", { name: "审查导出", exact: true });
  await page.evaluate(() => { window.piDesktop = {}; });
  await card.click();
  const drawer = page.getByRole("dialog", { name: "审查导出", exact: true });
  await drawer.waitFor();
  const closeDrawer = drawer.getByRole("button", { name: "关闭", exact: true });
  assert.ok((await closeDrawer.boundingBox()).y >= 36, "close must not overlap the native window controls");
  await closeDrawer.click();
  await drawer.waitFor({ state: "detached" });
  assert.ok(await card.isVisible());
  await card.click();
  for (const content of ["交付内容", "导出接口", "写入 UTF-8", "需确认文件名", "依赖已通过验证", "尝试历史", "缺少导出样本", "增加空输入用例", "第 2 轮审查", "空输入分支", "运行时证据 · 样本测试通过", "导出结果.txt"]) {
    await drawer.getByText(content, { exact: content !== "空输入分支" }).waitFor();
  }
  assert.ok((await drawer.getByText("app/export.ts", { exact: true }).count()) > 0);
  assert.equal(await drawer.getByText("另一任务的证据").count(), 0);
  await drawer.getByRole("button", { name: "接口已完成", exact: true }).click();
  await page.getByRole("dialog", { name: "接口已完成", exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.equal(await page.getByRole("dialog").count(), 0);
  await page.waitForFunction(() => document.activeElement?.getAttribute("data-task-id") === "task-reviewing");
  await card.click();
  await drawer.getByRole("button", { name: "跳到相关群消息" }).click();
  await page.getByText("消息-审查", { exact: true }).waitFor();

  await page.evaluate(() => { document.getElementById("board-panel").style.width = "559px"; });
  const compact = page.locator('[data-room-task-board][data-layout="stacked"]');
  await compact.waitFor();
  const pending = compact.locator('[data-task-group="pending"]');
  const collapse = pending.getByRole("button", { name: "待开始 2" });
  assert.equal(await collapse.getAttribute("aria-expanded"), "true");
  await collapse.click();
  assert.equal(await collapse.getAttribute("aria-expanded"), "false");
  assert.equal(await pending.locator("ul").isVisible(), false);
  await page.evaluate(() => { document.getElementById("board-panel").style.width = "560px"; });
  await board.waitFor();
  assert.equal(await board.locator('[data-task-group="pending"] ul').isVisible(), true);
  assert.deepEqual(pageErrors, []);
});
