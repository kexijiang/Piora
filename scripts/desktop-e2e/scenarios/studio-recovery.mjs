import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createJiti } from "jiti";
import { narrowStudio, studioPage } from "./studio.mjs";

// Pre-shutdown state only. The desktop must start the workers, recognize
// the expired step and actually run every retry and downstream action.
async function seedQueue(agent) {
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agent;
  try {
    const jiti = createJiti(import.meta.url);
    const { databasePath, write } = await jiti.import("../../../lib/studio/database.ts");
    const { upsertApp } = await jiti.import("../../../lib/studio/catalog.ts");
    const { enableRule } = await jiti.import("../../../lib/studio/rules.ts");
    const { admit, claim, finish, LEASE_MS } = await jiti.import("../../../lib/studio/runs.ts");
    assert.equal(databasePath(), join(agent,"piora","studio","workspace.sqlite"));
    assert.equal(existsSync(databasePath()), false);
    const source = write(db => upsertApp(db, { spec: {
      title:"校样登记", fields:[{name:"篇名",kind:"text",required:true}],
      steps:[{kind:"record",title:"登记校样",text:"待核对"},
        {kind:"report",title:"生成回执",text:"已登记《{{篇名}}》"}],
    } }));
    const target = write(db => upsertApp(db, { spec: {
      title:"编辑收件簿", fields:[{name:"收到",kind:"multiline",required:true}],
      steps:[{kind:"record",title:"保存回执",text:"{{收到}}"}],
    } }));
    const rule = await enableRule({name:"收集校样回执",appId:target.id,appRevision:1,
      inputs:{},authorize:true,trigger:{kind:"completed",appId:source.id,sourceRevision:1,mode:"local",field:"收到"}});
    return write(db => {
      const add = (title, at) => admit(db, {
        key:randomUUID(),appId:source.id,revision:1,inputs:{篇名:title},
      },"manual",undefined,at);
      const old = Date.now() - LEASE_MS * 2;
      const started = add("北岸",old);
      claim(db,started.id,"previous",old+1);
      const first = finish(db,started.id,"previous",{output:"待核对",proofs:[]},old+2);
      const entry = first.attempts[0].proofs.find(p=>p.label==="entry").detail;
      const lost = claim(db,started.id,"previous",old+3);
      assert.equal(lost.state,"running");
      assert.equal(lost.cursor,1);
      const siblings = ["纸船","潮声","晚渡"].map(title=>add(title).id);
      return {source:source.id,target:target.id,interrupted:started.id,entry,siblings,rule:rule.id};
    });
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
  }
}

const fixtureFile = "recovery-queue.json";
export const studioRecovery = {
  id:"studio-recovery",
  scope:"Isolated Electron. One expired step after a saved record, three queued tasks and a local handoff.",
  coverage:["cold startup drains queued work", "expired attempt remains blocked", "review original row", "cancel and confirm retry", "keyboard focus and competing confirmations",
    "retries start at the interrupted step", "only finished receipts are forwarded once", "restart retains the four original rows"],
  limits:["synthetic pre-shutdown database", "no live model, tool side effects or power loss"],
  async prepare({paths,directory}) {
    const seed = await seedQueue(paths.agent);
    await writeFile(join(directory,fixtureFile),JSON.stringify(seed),{flag:"wx"});
  },
  async run(context) {
    const {step,directory,waitUntil,paths} = context;
    const seed = JSON.parse(await readFile(join(directory,fixtureFile),"utf8"));
    await step("recover-before-opening-studio",async()=>{
      const {DatabaseSync} = process.getBuiltinModule("node:sqlite");
      const file = join(paths.agent,"piora","studio","workspace.sqlite");
      await waitUntil(()=>{
        const db = new DatabaseSync(file,{readOnly:true,allowExtension:false});
        try {
          db.exec("PRAGMA busy_timeout=1800");
          const states = db.prepare("SELECT id,state FROM runs").all();
          assert.ok(!states.some(r=>r.state==="failed"), JSON.stringify(states));
          return states.length===7 && states.every(r=>r.state===(r.id===seed.interrupted?"interrupted":"completed"));
        } finally { db.close(); }
      },"cold queue completes without opening the Studio API");
    });
    const board = await studioPage(context);
    const {dialog,button,api,action,capture,section,open} = board;
    const run = id => api("?view=run&id="+id);
    const entries = id => api("?view=entries&id="+id);
    const detail = () => run(seed.interrupted);
    const row = () => dialog().locator('[data-studio-run="'+seed.interrupted+'"]');
    const recovery = () => dialog().locator("[data-studio-checkpoint]");
    const completed = () => dialog().locator('[data-run-state="completed"]');
    const check = async repaired => {
      const original = await entries(seed.source);
      assert.equal(original.count,4);
      const titles = ["北岸","纸船","潮声","晚渡"];
      assert.deepEqual(original.rows.map(r=>r.values.篇名).sort(),titles.slice().sort());
      assert.equal(original.rows.find(r=>r.id===seed.entry).runId,seed.interrupted);
      const copies = await entries(seed.target);
      const forwarded = repaired ? titles : titles.slice(1);
      assert.equal(copies.count,forwarded.length);
      assert.deepEqual(copies.rows.map(r=>r.values.收到).sort(),forwarded.map(t=>"已登记《"+t+"》").sort());
      const waiting = await detail();
      assert.deepEqual(waiting.attempts.map(a=>[a.index,a.state]),[
        [0,"done"],[1,"interrupted"],...(repaired ? [[1,"done"]] : []),
      ]);
      assert.equal(waiting.attempts[1].error,"leaseExpired");
      assert.equal(waiting.state,repaired ? "completed" : "interrupted");
      assert.equal(waiting.children?.length ?? 0,repaired ? 1 : 0);
      for (const id of seed.siblings) {
        const sibling = await run(id);
        assert.deepEqual(sibling.attempts.map(a=>a.state),["done","done"]);
        assert.equal(sibling.children.length,1);
      }
      const overview = await api();
      assert.equal(overview.runs.length,repaired ? 8 : 7);
      const rule = overview.rules.find(r=>r.id===seed.rule);
      assert.equal(rule.pending,undefined);
      assert.equal(rule.inFlight,undefined);
      return waiting;
    };
    await step("review-previous-work-without-retrying",async()=>{
      await check(false);
      await section("tasks");
      await row().click();
      await recovery().getByRole("heading",{name:"第 2 步 · 生成回执"}).waitFor();
      assert.match(await recovery().innerText(),/最近完成 · 登记校样/);
      assert.equal(await recovery().getByRole("button",{name:"查看整张表"}).count(),1);
      await capture("02-interrupted");
      await narrowStudio(board,"03-narrow");
      await recovery().getByRole("button",{name:"查看本次记录"}).click();
      const original = dialog().locator('[data-record-id="'+seed.entry+'"]');
      await original.getByText("北岸",{exact:true}).waitFor();
      await capture("04-original");
      await button("返回").click();
      await recovery().waitFor();
      const before = await detail();
      const focused = async name => assert.ok(await button(name).evaluate(el=>el.matches(":focus")),name);
      await button("停止任务").focus();
      await button("停止任务").press("Enter");
      await focused("取消");
      await button("取消").press("Tab");
      await focused("确认");
      await button("确认").press("Escape");
      await focused("停止任务");
      assert.equal(await button("确认").count(),0);
      await button("停止任务").click();
      await button("重试本步").click();
      assert.equal(await button("确认").count(),1);
      await focused("取消");
      await dialog().getByText("从第 2 步继续？之前的步骤不会重做。",{exact:true}).waitFor();
      await button("取消").click();
      await focused("重试本步");
      assert.deepEqual(await check(false),before);
    });
    await step("confirm-only-the-missing-step",async()=>{
      await button("重试本步").click();
      await action("run.control",button("确认"));
      await completed().waitFor();
      await waitUntil(async()=>(await entries(seed.target)).count===4,"one new local receipt");
      const result = await check(true);
      assert.equal(result.attempts[2].output,"已登记《北岸》");
      assert.equal(await recovery().count(),0);
      assert.equal(await button("查看本次记录").count(),1);
      assert.equal(await button("查看整张表").count(),1);
      await capture("05-restored");
    });
    await step("reopen-without-duplicating-the-record-or-receipt",async()=>{
      await dialog().locator("[data-studio-close]").click();
      await dialog().waitFor({state:"hidden"});
      await board.restart({graceful:true});
      await open();
      await section("tasks");
      await row().click();
      await completed().waitFor();
      await check(true);
      await button("查看本次记录").click();
      await dialog().locator('[data-record-id="'+seed.entry+'"]').waitFor();
      await capture("06-restarted");
    });
  },
};
