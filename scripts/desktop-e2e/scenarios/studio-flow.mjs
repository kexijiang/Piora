import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { studioPage } from "./studio.mjs";

export async function studioProject({ directory, paths, report, env }, turn={}) {
  env.PIORA_DESKTOP_E2E_FIXED_SOURCE = "1";
  const project = join(directory,"海港资料"), sessions = join(paths.agent,"sessions","--studio-fixture--");
  await mkdir(project);
  await mkdir(sessions,{ recursive:true });
  const id = randomUUID(), timestamp = new Date().toISOString();
  const question = turn.question ?? "给海港文集做一份发布检查表";
  const reply = turn.reply ?? "先看时间线，再检查封底的蓝色船票。";
  const messages = [
    { type:"session",version:3,id,cwd:project,timestamp },
    { type:"message",id:"10000001",parentId:null,timestamp,message:{ role:"user",content:question,timestamp: Date.now() } },
    { type:"message",id:"10000002",parentId:"10000001",timestamp,message:{ role:"assistant",
      provider:"fixture",api:"openai-completions",model:"offline",
      usage:{input:10,output:16,cacheRead:0,cacheWrite:0,totalTokens:26,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},
      content:[{type:"thinking",thinking:"PRIVATE_METADATA_MUST_NOT_LEAK"},{type:"text",text:reply}],stopReason:"stop",timestamp:Date.now() } },
    { type:"session_info",id:"10000003",parentId:"10000002",timestamp,name:"海港文集" },
  ];
  await writeFile(join(sessions,timestamp.replaceAll(":","-")+"_"+id+".jsonl"),messages.map(m => JSON.stringify(m)).join("\n") + "\n");
  const guide = join(project,"guide.md");
  await writeFile(guide,"初版 · 需要改动");
  report.fixture = { source:"synthetic single-turn conversation and project files in the isolated test directory",id };
  return { project, id, question, reply, guide };
}

export async function captureTurn(board, fixture, visibleText=fixture.reply) {
  const page = board.page();
  await board.dialog().locator("[data-studio-close]").click();
  const row = page.locator('[data-session-drag-id="'+fixture.id+'"]');
  const show = page.getByRole("button",{name:/^(Show sidebar|显示侧边栏)$/}).first();
  if (!await row.isVisible() && await show.isVisible()) await show.click();
  await row.click();
  const chat = page.locator('[data-chat-surface][data-session-id="'+fixture.id+'"]');
  // Wait for the full Markdown renderer instead of interacting with its transient text fallback.
  const reply = chat.locator(".markdown-body").getByText(visibleText,{exact:true});
  await reply.waitFor();
  if (await chat.locator("[data-model-brand]").count()) await chat.locator("[data-model-brand] svg").first().waitFor({state:"attached"});
  await reply.hover();
  await chat.locator("[data-studio-capture]").click();
  const dialog = board.dialog();
  assert.equal(await dialog.getByLabel("你的提问").inputValue(),fixture.question);
  assert.equal(await dialog.getByLabel("回复示例").inputValue(),fixture.reply);
}

async function importBlueprint(board) {
  const spec = {
    icon:"list",title:"交稿核对",description:"留一份交稿记录，检查文件内容再交给编辑。",
    fields:[{name:"卷名",kind:"text",required:true}],
    steps:[
      { kind:"record",title:"登记一次",text:"{{卷名}} · {{@event}}" },
      { kind:"check",title:"核对发布标记",text:"guide.md",contains:"PASS" },
      { kind:"confirm",title:"请编辑核准",text:"是否已核对{{卷名}}的封底？" },
      { kind:"report",title:"生成交稿回执",text:"《{{卷名}}》 · {{@last}}" },
    ],
  };
  await board.section("apps");
  await board.dialog().locator('input[type="file"]').setInputFiles({
    name:"check.piora.json",mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({format:"piora.app",version:1,spec})),
  });
  await board.button("连接与用量").click();
}

let fixture;
const digest = text => createHash("sha256").update(text).digest("hex");

export const studioFlow = {
  id:"studio-flow",
  scope:"Real Electron, a synthetic chat history and files inside a test-only project. No model or external services.",
  coverage:["selective capture and original chat","local source refresh","immutable task snapshot","partial failure and retry",
    "stop owned process tree and restart","manual decision","file trigger and pause","automatic suspension on revision change"],
  limits:["paid providers","device bridge","release build","server unavailable during writes"],
  async prepare(config) { fixture = await studioProject(config); },
  async run(context) {
    const { step, waitUntil, directory } = context;
    const board = await studioPage(context);
    const { dialog, section, fill, capture, button, api, action, open } = board;
    const state = name => dialog().locator('[data-run-state="'+name+'"]').waitFor();
    const chooseProject = async () => dialog().getByLabel(/^项目目录/).selectOption({label:fixture.project});
    let app, runId, rule;
    const detail = () => api("?view=run&id="+runId);
    const entries = () => api("?view=entries&id="+app.id);
    const update = "终版 · PASS · 时间线已核对";
    await step("capture-real-chat-and-return", async () => {
      await captureTurn(board,fixture);
      await fill("名称","编辑建议");
      await capture("02-capture");
      await button("存入资料库").click();
      assert.equal(await dialog().getByLabel("正文").inputValue(),fixture.question + "\n\n" + fixture.reply);
      assert.ok(await button("保存资料").isDisabled());
      await dialog().getByRole("checkbox",{name:/已核对这段问答/}).check();
      const saved = await action("source.note",button("保存资料"));
      assert.equal(saved.kind,"chat");
      assert.equal(saved.sessionId,fixture.id);
      const savedData = await api("?view=source&id="+saved.id);
      assert.doesNotMatch(savedData.body,/PRIVATE_METADATA/);
      await button("原会话").click();
      await dialog().waitFor({state:"hidden"});
      await board.page().getByText(fixture.reply,{ exact:true }).waitFor();
      await board.page().locator("[data-studio-resume]").click();
      await dialog().locator("[data-page=source]").waitFor();
      await button("原会话").waitFor();
      assert.doesNotMatch(await dialog().innerText(),/PRIVATE_METADATA/);
      await capture("02b-returned");
    });
    await step("link-project-and-reindex",async () => {
      await section("library");
      await button("添加资料").click();
      await button("项目文件").click();
      await chooseProject();
      await fill(/^项目内的相对路径/,"guide.md");
      const linked = await action("source.file",button("保存资料"));
      assert.equal(linked.revision,1);
      await dialog().getByText("初版 · 需要改动").waitFor();
      await writeFile(fixture.guide,"二版 · 等待定稿");
      const refreshed = await action("source.refresh",button("刷新原文件"));
      assert.equal(refreshed.revision,2);
      assert.equal(refreshed.id,linked.id);
      await dialog().getByText("二版 · 等待定稿").waitFor();
      await capture("03-refresh");
    });
    await step("run-to-first-failure",async () => {
      await importBlueprint(board);
      await chooseProject();
      app = await action("app.save",button("保存应用"));
      assert.equal(app.binding.project,fixture.project);
      await fill("卷名","晚潮");
      runId = (await action("run.start",dialog().locator("[data-run-app]"))).id;
      await state("failed");
      const failed = await detail();
      assert.equal(failed.cursor,1);
      assert.deepEqual(failed.attempts.map(a => a.state),["done","failed"]);
      assert.equal(failed.attempts[1].proofs[0].label,"fileMismatch");
      assert.equal(failed.attempts[1].proofs[0].digest,digest("二版 · 等待定稿"));
      assert.equal((await entries()).count,1);
      const checkpoint = dialog().locator("[data-studio-checkpoint]");
      assert.match(await checkpoint.innerText(), /第 2 步/);
      assert.equal(await checkpoint.getByRole("button",{name:"查看本次记录"}).count(),1);
      assert.equal(await button("查看本次记录").count(),1);
      await capture("04-failed");
    });
    await step("retry-only-failed-step",async () => {
      await writeFile(fixture.guide,update);
      await action("run.control",button("重试本步"));
      await state("waiting");
      const retry = await detail();
      assert.deepEqual(retry.attempts.map(a => a.state),["done","failed","done","waiting"]);
      assert.equal(retry.attempts[2].proofs[0].digest,digest(update));
      assert.equal((await entries()).count,1);
      await capture("05-retry");
    });
    await step("restore-waiting-after-process-restart",async () => {
      await board.restart();
      await open();
      await section("tasks");
      await button(/交稿核对/).first().click();
      await state("waiting");
      await dialog().getByText("是否已核对晚潮的封底？",{exact:true}).first().waitFor();
      await fill("你的答复","封底已复核");
      await action("run.control",button("提交并继续"));
      await state("completed");
      const done = await detail();
      assert.deepEqual(done.attempts.map(a => a.index),[0,1,1,2,3]);
      assert.equal(done.attempts[3].proofs[0].kind,"human");
      assert.equal(done.attempts[4].output,"《晚潮》 · 封底已复核");
      assert.equal((await entries()).count,1);
      await writeFile(join(directory,"verified-retry.json"),JSON.stringify(done,null,2));
      await capture("06-restored");
    });
    await step("enable-file-trigger",async () => {
      await section("rules");
      await button("新建规则").click();
      await dialog().getByLabel("触发条件").selectOption("file");
      await fill(/^文件或目录相对路径/,"guide.md");
      await fill("卷名","海雾");
      const ack = dialog().getByRole("checkbox",{name:/已核对输入/});
      await ack.check();
      assert.ok(await button("启用规则").isEnabled());
      await fill("每日触发上限","2");
      assert.equal(await ack.isChecked(),false);
      await ack.check();
      await capture("07-trigger");
      rule = await action("rule.enable",button("启用规则"));
      assert.ok(rule.enabled);
      assert.equal((await api()).runs.length,1);
    });
    await step("observe-file-and-stop",async () => {
      await writeFile(fixture.guide,"再版 · PASS");
      await waitUntil(async () => (await api()).runs.some(r => r.origin === "trigger" && r.state === "waiting"),"file change run");
      await section("rules");
      await button("执行记录").click();
      await button(/交稿核对.*自动/).first().click();
      await state("waiting");
      await dialog().getByText("是否已核对海雾的封底？",{exact:true}).first().waitFor();
      const [triggered] = (await api()).runs;
      const summary = await api("?view=run&id=" + triggered.id);
      assert.equal(summary.ruleId,rule.id);
      assert.match(summary.event,/guide\.md/);
      assert.equal(summary.attempts[1].proofs[0].digest,digest("再版 · PASS"));
      assert.equal((await entries()).count,2);
      await button("停止任务").click();
      await action("run.control",button("确认"));
      await state("cancelled");
      await capture("08-stopped");
    });
    await step("pause-and-invalidate-authorization",async () => {
      await section("rules");
      await action("rule.disable",button("暂停规则"));
      await button("核对并启用").click();
      await dialog().getByRole("checkbox",{name:/已核对输入/}).check();
      const enabled = await action("rule.enable",button("启用规则"));
      assert.equal(enabled.id,rule.id);
      await section("apps");
      await button(/交稿核对/).first().click();
      await button("编辑应用").click();
      await fill(/^应用名称/,"交稿复核");
      await action("app.save",button("保存应用"));
      await section("rules");
      await button("核对并启用").waitFor();
      const after = await api();
      assert.equal(after.rules.length,1);
      assert.equal(after.rules[0].enabled,false);
      assert.equal(after.runs.length,2);
      assert.equal((await detail()).app.spec.title,"交稿核对");
      assert.equal((await entries()).count,2);
      await capture("09-paused");
    });
  },
};
