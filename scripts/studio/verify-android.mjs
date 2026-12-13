// Requires an explicitly authorized USB Android phone with Chrome as the default browser.
import { join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
import { withAndroidPage, until } from "./android-page.mjs";

const directory = join(process.cwd(), ".verification", "studio", "android-" + Date.now());
mkdirSync(directory, { recursive: true });
console.log("Evidence:", directory);
process.env.PI_CODING_AGENT_DIR = join(directory, "agent");
process.env.PIORA_DESKTOP_USER_DATA = join(directory, "desktop");
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { PhoneLink } = await jiti.import("../../lib/studio/phone/server.ts");
const { StudioRunner } = await jiti.import("../../lib/studio/runner.ts");
const { performStep } = await jiti.import("../../lib/studio/perform.ts");
const { transact, write } = await jiti.import("../../lib/studio/database.ts");
const { upsertApp, entries } = await jiti.import("../../lib/studio/catalog.ts");
const { recentRuns } = await jiti.import("../../lib/studio/runs.ts");
const app = write(db => upsertApp(db, { spec: {
  title: "章节复核", icon: "book", description: "记录已核对的章节",
  fields: [{ name: "章节", kind: "text", required: true }],
  steps: [
    { kind: "text", title: "整理章节", text: "已整理《{{章节}}》" },
    { kind: "confirm", title: "核对章节", text: "{{@last}}，请填写复核意见。" },
    { kind: "record", title: "记入创作台账", text: "{{章节}} · {{@last}}" },
  ],
} }));
const runner = new StudioRunner(performStep);
const link = new PhoneLink({ host: "127.0.0.1", apps: [{ id: app.id, revision: 1 }], control: true, launch: true, language: "zh-CN" }, runner);
runner.start();
try {
  const state = await link.start();
  await link.openUSB();
  await withAndroidPage(state.url, directory, async ({ fill, tap, shot, has, dimensions, evaluate }) => {
    console.log("Android viewport", dimensions);
    await has("连接到电脑"); await shot("01-pair");
    await fill("form input", state.code); await tap("text=请求配对");
    console.log("Pair request", link.status().state, await evaluate('[document.querySelector("h1")?.textContent,document.querySelector("input")?.value.length,document.querySelector("#toast")?.textContent]'));
    await has("等待电脑确认");
    const pending = await until(() => link.status().state === "pending" && link.status(), "confirmation");
    assert.equal(await evaluate('document.querySelector(".challenge").textContent'), pending.challenge);
    link.approve(pending.challenge);
    await has("我的任务"); await shot("02-ready");
    await tap("text=发起任务"); await fill("#field0", "渡口重逢"); await tap("text=开始运行");
    await has("请填写复核意见"); await shot("03-check");
    await fill("article textarea", "人物关系已核对"); await tap("text=回复并继续");
    await has("已完成"); await shot("04-result");
    const [row] = transact(db => entries(db, app.id));
    assert.equal(row.note, "渡口重逢 · 人物关系已核对");
    const [run] = transact(db => recentRuns(db));
    assert.equal(run.origin, "mobile");
    assert.equal(run.state, "completed");
    await tap("text=断开");
    await has("已断开连接");
    assert.equal(link.status().state, "off");
    await assert.rejects(fetch(state.url, { signal: AbortSignal.timeout(2000) }));
    writeFileSync(join(directory, "verified.json"), JSON.stringify({ dimensions, run, checked: ["pair", "request", "confirm", "entry", "revoke"] }, null, 2));
    console.log("PASS Android pairing, start, checkpoint, confirmation, commit, disconnect");
  });
} finally {
  runner.stop();
  await link.close();
}
