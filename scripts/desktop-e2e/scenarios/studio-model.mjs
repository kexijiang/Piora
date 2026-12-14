import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { studioPage } from "./studio.mjs";
import { captureTurn, studioProject } from "./studio-flow.mjs";
import { withLateStream } from "../hold-session-stream.mjs";
import { studioProvider } from "../studio-provider.mjs";
import { checkTimeAxis } from "../time-axis.mjs";

let project, provider;
export const studioModel = {
  id:"studio-model",
  mode:"loopback-model",
  scope:"Electron and Pi SDK using a loopback OpenAI-compatible provider with scripted replies, isolated profile, human permission mode",
  coverage:["malformed proposal rejection","natural language design and revision","model choice, budget and extension",
    "cancel in-flight SDK stream","extract from a chat","scoped Q&A with original citation",
    "app-run and approval deduplication in the review queue","agent task, permission in the owning chat while its event stream is held, and a real PowerShell test",
    "return to the waiting run from the chat toolbar", "retry of a failed prompt confirms cost, original version and budget"],
  limits:["quality and availability of third-party models","credentials or payments","release package","first event stream held in the test"],
  async prepare(context) {
    project = await studioProject(context);
    provider = await studioProvider(context,project.project);
  },
  async run(context) {
    const { step, page, waitUntil } = context;
    await page.evaluate(() => {
      localStorage.setItem("pi-locale","zh-CN");
      localStorage.setItem("piora-input-prediction-v2",JSON.stringify({enabled:false,model:null,timeoutMs:30000,maxCharacters:50,prompt:""}));
      localStorage.setItem("piora-reply-suggestions-settings-v1",JSON.stringify({version:1,enabled:false,model:null,systemPrompt:"Suggestions disabled for the test."}));
    });
    await context.reload();
    const documentStart=await page.evaluate(()=>performance.timeOrigin);
    const board = await studioPage(context);
    assert.equal(await page.evaluate(()=>performance.timeOrigin),documentStart,"opening Studio reloaded the window");
    const { dialog, section, fill, capture, button, api, action } = board;
    const verify = () => assert.deepEqual(provider.failures,[]);
    const calls = kind => provider.calls.filter(r => r.kind === kind);
    let runId;
    const detail = () => api("?view=run&id="+runId);
    const state = async name => {
      await waitUntil(async () => {
        verify();
        const bad = dialog().locator('[data-run-state="failed"],[data-run-state="interrupted"]');
        if (await bad.isVisible()) throw new Error("Task failed: "+JSON.stringify((await detail()).attempts.at(-1)).slice(0,700));
        return dialog().locator('[data-run-state="'+name+'"]').isVisible();
      },"run status "+name);
    };
    const start = async () => {
      runId = (await action("run.start",dialog().locator("[data-run-app]"))).id;
    };
    await step("reject-invalid-draft",async () => {
      await button("AI 设计").click();
      await fill("描述要做的应用","无效草稿");
      await dialog().locator("[data-studio-design-model]").waitFor();
      assert.equal(await button("生成草稿").isEnabled(),true);
      assert.equal(calls("invalid").length,0);
      const response = page.waitForResponse(r => r.url().includes("/api/studio") &&
        r.request().method() === "POST" && r.request().postDataJSON()?.action === "app.design");
      await button("生成草稿").click();
      const rejected = await response;
      assert.equal(rejected.request().postDataJSON().binding.model,
        await dialog().locator("[data-studio-design-model]").getAttribute("data-studio-design-model"));
      assert.equal(calls("invalid").length,1);
      assert.equal(rejected.status(),400);
      await dialog().getByRole("alert").waitFor();
      assert.equal((await api()).apps.length,0);
      assert.equal((await api()).runs.length,0);
      verify();
    });
    await step("natural-language-design",async () => {
      await fill("描述要做的应用","做一个根据书名给出校审意见的应用");
      const design = await action("app.design",button("生成草稿"));
      assert.equal(design.spec.title,"图书校审");
      assert.equal(design.usage.tokens,150);
      assert.ok(design.usage.cost > 0);
      assert.equal((await api()).apps.length,0);
      await dialog().getByText("用一句话修改应用",{exact:true}).click();
      await fill("修改要求","初审后再复审，保留输入的书名");
      const proposed = await action("app.design",button("生成修改建议"));
      assert.equal(proposed.spec.steps.length,3);
      await button("应用建议").waitFor();
      await capture("02-suggestion");
      await button(/^对比修改建议/).click();
      const changes = dialog().locator('[data-version-change="step"]');
      await changes.first().waitFor();
      assert.match(await changes.allTextContents().then(rows=>rows.join("\n")),/复审/);
      await capture("02b-compare");
      await fill(/^应用名称/,"图书校审 · 手改");
      const old=dialog().locator("[data-old-suggestion]");
      await old.waitFor();
      assert.ok(await button("应用建议").isDisabled());
      await old.scrollIntoViewIfNeeded();
      await capture("02c-stale");
      await button("撤回编辑").click();
      await old.waitFor({state:"detached"});
      assert.equal(await dialog().getByLabel(/^应用名称/).inputValue(),design.spec.title);
      assert.ok(await button("应用建议").isEnabled());
      await button("应用建议").click();
      await button("连接与用量").click();
      await dialog().getByLabel(/^模型选择/).selectOption("economy");
      await dialog().getByLabel("角色分工",{exact:true}).selectOption("复审员");
      await dialog().getByRole("checkbox",{name:"为此角色单独选择助手和模型"}).check();
      await dialog().getByLabel(/^模型选择/).selectOption("context");
      await fill("每次执行允许的模型步骤数","1");
      await capture("02a-roles");
      const app = await action("app.save",button("保存应用"));
      assert.equal(app.binding.budget,1);
      assert.equal(app.binding.strategy,"economy");
      assert.deepEqual(app.binding.roles,[{name:"复审员",strategy:"context"}]);
      verify();
    });
    await step("budget-and-estimates",async () => {
      await fill("书名","春水谣");
      await start();
      await state("paused");
      const pause = await detail();
      assert.equal(pause.reason,"budget");
      assert.equal(pause.attempts[0].usage.tokens,150);
      assert.equal(calls("first")[0].model,"economy-test");
      assert.equal(calls("second").length,0);
      await capture("03-budget");
      await action("run.control",button("增加 1 步并继续"));
      await state("completed");
      const run = await detail();
      assert.equal(calls("second").length,1);
      assert.equal(calls("second")[0].model,"long-test");
      assert.equal(run.app.binding.budget,1);
      assert.equal(run.extraBudget,1);
      assert.equal(run.attempts[2].output,"《春水谣》 · 复审建议核对插图");
      assert.equal((await api()).runs[0].tokens,300);
      await dialog().getByText(/未记录独立的程序或设备检查/).waitFor();
      await capture("04-review");
      verify();
    });
    await step("stop-real-model-stream",async () => {
      await button("打开应用").click();
      await fill("书名","暂停中的测试");
      await start();
      await state("running");
      await waitUntil(() => provider.holds.length === 1,"SDK opened held request");
      await button("停止任务").click();
      await action("run.control",button("确认"));
      await state("cancelled");
      await waitUntil(() => provider.holds[0].closed,"actual SDK request closure");
      assert.equal(calls("second").length,1);
      assert.equal((await detail()).state,"cancelled");
    });
    await step("extract-and-reuse-chat",async () => {
      await captureTurn(board,project);
      await fill("名称","装帧核对");
      await action("app.design",button("提取为应用"));
      const app = await action("app.save",button("保存应用"));
      assert.equal(app.binding.sourceSession,project.id);
      assert.equal(app.spec.title,"装帧核对");
      assert.equal(calls("extract").length,1);
      await button("查看原会话").waitFor();
      await fill("书名","晚晴");
      await start();
      await state("completed");
      assert.equal((await detail()).attempts[1].output,"为《晚晴》检查时间线和封底。");
      await capture("05-reuse");
      verify();
    });
    await step("only-selected-sources",async () => {
      for (const [name,body] of [["个人备忘","海港文集的封底改成红色。DO_NOT_SHARE_SCOPE"],["装帧说明","海港文集 · 封底使用蓝色船票。"]]) {
        await section("library");
        await button("添加资料").click();
        await fill("资料名称",name);
        await fill("正文",body);
        await action("source.note",button("保存资料"));
        await button("编辑资料").waitFor();
      }
      await section("library");
      await button("向模型提问").click();
      await fill("想从这些资料中了解什么？","文集背面画什么？");
      assert.ok(await button("生成回答").isDisabled());
      await dialog().getByRole("checkbox",{name:"选择资料 装帧说明"}).check();
      await dialog().getByLabel(/^模型选择/).selectOption("context");
      const answer = await action("source.ask",button("生成回答"));
      assert.equal(answer.hits.length,1);
      assert.equal(answer.hits[0].title,"装帧说明");
      assert.equal(answer.usage.length,2);
      assert.equal(calls("expand")[0].model,"long-test");
      assert.equal(calls("answer")[0].model,"long-test");
      await button("[1]").waitFor();
      await capture("06-answer");
      await button("[1]").click();
      assert.match(await dialog().locator("mark").innerText(),/蓝色船票/);
      verify();
    });
    await step("ask-for-real-agent-approval",async () => {
      await section("today");
      await button("新建应用").click();
      await dialog().locator('[data-template="spark"]').click();
      await button("连接与用量").click();
      await dialog().getByLabel(/^项目目录/).selectOption({label:project.project});
      await action("app.save",button("保存应用"));
      await fill("目标","STUDIO_PROOF 运行 node --test proof.test.mjs 验证指南");
      assert.ok(await dialog().locator("[data-run-app]").isDisabled());
      await dialog().getByRole("checkbox",{name:/我已核对步骤/}).check();
      await start();
      await state("running");
      await button("查看并接管").waitFor();
      await waitUntil(async () => {
        verify();
        const run = await detail();
        assert.equal(run.state,"running",JSON.stringify(run.attempts.at(-1)));
        return calls("terminal").length === 1;
      },"agent tool request");
      await section("today");
      const focus=dialog().locator("[data-home-attention]");
      await focus.locator('[data-studio-run="'+runId+'"]').waitFor();
      assert.equal(await focus.locator("[data-studio-chat]").count(),0);
      await button("集中处理").click();
      const inbox=dialog().locator("[data-studio-inbox]");
      await inbox.locator('[data-studio-run="'+runId+'"]').waitFor();
      assert.equal(await inbox.getByRole("button",{name:/项目巡检/}).count(),1);
      assert.equal(calls("terminal-result").length,0);
      await capture("06b-queue");
      await inbox.locator('[data-studio-run="'+runId+'"]').click();
      const session = (await detail()).attempts[0].sessionId;
      let submitted;
      await withLateStream(context,session,async waitForStream=>{
        await button("查看并接管").click();
        await dialog().waitFor({state:"hidden"});
        const approve = page.getByRole("button",{name:"允许本次",exact:true});
        await approve.waitFor({timeout:20000});
        await page.locator('[data-chat-surface][data-session-id="'+session+'"]').waitFor();
        assert.equal(calls("terminal-result").length,0);
        assert.match(await page.locator("body").innerText(),/node --test proof\.test\.mjs/);
        const prompt=page.locator("[data-tool-approval]");
        assert.equal(await prompt.locator("[data-approval-command]").textContent(),"node --test proof.test.mjs");
        assert.equal(await prompt.locator("[data-approval-cwd]").textContent(),project.project);
        assert.match(await prompt.locator("[data-approval-reason]").innerText(),/请核对操作/);
        await page.screenshot({path:join(context.directory,"07-original-approval.png"),animations:"disabled"});
        await waitForStream();
        [submitted]=await Promise.all([
          page.waitForRequest(req=>req.method()==="POST" && new URL(req.url()).pathname==="/api/agent/"+session
            && req.postDataJSON()?.type==="extension_ui_response"),
          approve.click(),
        ]);
      });
      const ack=await submitted.response();
      assert.ok(ack?.ok(),submitted.failure()?.errorText ?? "approval acknowledgement missing");
      assert.equal((await ack.json()).data.status,"answered");
      await waitUntil(() => { verify();return calls("terminal-result").length === 1; },"real proof.test.mjs result observed by SDK");
    });
    await step("distinguish-agent-proof",async () => {
      await page.locator("[data-studio-resume]").click();
      await dialog().locator("[data-page=run]").waitFor();
      await state("waiting");
      assert.equal(await button("提交并继续").isDisabled(),true);
      await capture("07b-returned");
      await section("tasks");
      const task = dialog().locator('[data-studio-run="'+runId+'"]');
      await task.waitFor();
      assert.equal(await button(/项目巡检/).count(),1,"the originating session and run should share a single row");
      await task.click();
      await state("waiting");
      const run = await detail(), proof = run.attempts[0];
      assert.ok(proof.sessionId && proof.commandId);
      assert.equal(proof.output,"已检查样例项目，文件内容符合要求。");
      assert.equal(proof.usage.tokens,300);
      assert.deepEqual(proof.proofs.map(p => p.kind),["command","model"]);
      assert.equal(proof.proofs[0].label,"Node.js test suite");
      await fill("你的答复","已在原会话核对执行过程");
      await button("打开应用").click();
      await dialog().locator("[data-run-app]").waitFor();
      await button("返回").click();
      assert.equal(await dialog().getByLabel("你的答复",{exact:true}).inputValue(),"已在原会话核对执行过程");
      await action("run.control",button("提交并继续"));
      await state("completed");
      await dialog().getByText(/可核对的程序或设备检查/).waitFor();
      await dialog().locator("summary").filter({hasText:"检查项目"}).click();
      await button("执行会话").waitFor();
      await capture("08-evidence");
      await writeFile(join(context.directory,"verified-agent.json"),JSON.stringify(await detail(),null,2));
      verify();
    });
    await step("usage-by-purpose-and-app",async()=>{
      await button("应用用量").click();
      await dialog().locator("[data-usage-totals]").getByText("300",{exact:true}).waitFor();
      await dialog().getByLabel("用量范围").selectOption("");
      await button("近 30 天").click();
      const ledger = await api("?view=usage&days=30");
      const count = purpose=>ledger.sources.filter(row=>row.kind===purpose).reduce((sum,r)=>sum+r.tokens,0);
      assert.equal(count("prompt"),300);
      assert.equal(count("agent"),300);
      assert.equal(count("design"),600,"includes a provider response that failed app validation");
      assert.equal(count("research"),300);
      assert.equal(ledger.totals.tokens,1500);
      assert.equal(ledger.daily.reduce((sum,r)=>sum+r.tokens,0),1500);
      assert.equal(ledger.models.reduce((sum,r)=>sum+r.tokens,0),1500);
      assert.ok(!JSON.stringify(ledger).includes("春水谣"));
      await dialog().locator("[data-usage-totals]").getByText("1,500",{exact:true}).waitFor();
      await capture("09-usage");
      await checkTimeAxis(page,dialog);
      const cdp = await page.context().newCDPSession(page);
      try {
        await cdp.send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:false});
        await page.waitForFunction(()=>innerWidth===390);
        await checkTimeAxis(page,dialog,true);
        const date = dialog().locator('[data-time-axis] button[aria-pressed="true"]');
        assert.equal(await date.count(),1);
        assert.match(await date.getAttribute("aria-label"),/1,500 tokens/);
        await capture("09b-usage-mobile");
      } finally {
        await cdp.send("Emulation.clearDeviceMetricsOverride");
        await cdp.detach();
        await page.waitForFunction(()=>innerWidth>700);
      }
      assert.equal(await page.evaluate(()=>performance.timeOrigin),documentStart,"desktop reloaded during the model workflow");
      await writeFile(join(context.directory,"verified-usage.json"),JSON.stringify(ledger,null,2));
      verify();
    });
    await step("retry-cost-and-original-version",async () => {
      await section("apps");
      await button(/初审后交给第二步复审/).click();
      await fill("书名","南风集");
      await start();
      await dialog().locator('[data-run-state="failed"]').waitFor();
      const before = await detail();
      assert.equal(before.app.revision,1);
      assert.deepEqual(before.attempts.map(a=>a.state),["failed"]);
      assert.equal(before.attempts[0].error,"HTTP 400 · 未能完成校审，请核对后重试。");
      assert.deepEqual(before.attempts[0].usage,{model:"studio-local-fixture/economy-test",tokens:0});
      assert.equal(before.attempts[0].proofs.length,0);
      const runUsage = dialog().locator("[data-run-usage]");
      assert.match(await runUsage.innerText(),/用量未知.*已知费用估算 —.*1 步费用不全/);
      assert.equal(calls("repeat").length,1);
      await button("打开应用").click();
      await button("编辑应用").click();
      await fill(/^应用名称/,"校审 · 第二版");
      const next = await action("app.save",button("保存应用"));
      assert.equal(next.revision,2);
      await section("tasks");
      await dialog().locator('[data-studio-run="'+runId+'"]').click();
      const panel = dialog().locator("[data-studio-checkpoint]");
      await panel.getByText(/将使用 v1，当前应用已是 v2/).waitFor();
      await panel.getByText(before.attempts[0].error,{exact:true}).waitFor();
      await button("重试本步").click();
      await dialog().getByText(/再次请求可能产生费用/).waitFor();
      await capture("10-retry");
      await button("取消").click();
      assert.deepEqual(await detail(),before);
      assert.equal(calls("repeat").length,1);
      await button("重试本步").click();
      await action("run.control",button("确认"));
      await dialog().locator('[data-run-state="paused"]').waitFor();
      assert.equal((await detail()).reason,"budget");
      assert.equal(calls("repeat").length,1,"confirmation alone cannot extend the budget");
      await action("run.control",button("增加 1 步并继续"));
      await waitUntil(async()=>{
        const r = await detail();
        return r.reason==="budget" && r.cursor===1 && r.attempts.length===2;
      },"the retried first step used the only extra allowance");
      assert.deepEqual(calls("repeat").map(req=>req.model),["economy-test","economy-test"]);
      assert.equal(calls("second").length,1);
      await dialog().getByText("1/3 步",{exact:true}).waitFor();
      await action("run.control",button("增加 1 步并继续"));
      await state("completed");
      const done = await detail();
      assert.deepEqual(done.app,before.app);
      assert.equal(done.extraBudget,2);
      assert.deepEqual(done.attempts.map(a=>a.state),["failed","done","done","done"]);
      assert.equal(done.attempts.at(-1).output,"《南风集》 · 复审建议核对插图");
      assert.equal(calls("repeat").length,2);
      assert.equal(calls("second").length,2);
      const totals = (await api("?view=usage&days=30")).totals;
      assert.equal(totals.tokens,1800);
      assert.equal(totals.records,13);
      assert.equal(totals.unreported,1);
      assert.equal(totals.unpriced,1);
      assert.match(await runUsage.innerText(),/3\/3 · 300 tokens · 已知费用估算 \$0\.00147 · 1 步用量不全 · 1 步费用不全/);
      await capture("11-resumed");
      assert.equal(await page.evaluate(()=>performance.timeOrigin),documentStart);
      verify();
    });
  },
};
