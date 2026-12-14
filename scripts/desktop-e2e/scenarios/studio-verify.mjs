import assert from "node:assert/strict";
import { fixtureBrowserPid,menuDialog } from "../browser-menu-dialog.mjs";
import { readFile,writeFile } from "node:fs/promises";
import { join } from "node:path";
import { studioPage,narrowStudio } from "./studio.mjs";
import { studioProject } from "./studio-flow.mjs";
import { studioProvider } from "../studio-provider.mjs";

let project,provider;
const command="node --test proof.test.mjs";
export const studioVerify={
  id:"studio-verify",mode:"loopback-model",
  scope:"Electron, isolated project, Pi SDK and scripted loopback replies. Real PowerShell in human approval mode.",
  coverage:["require a literal command","stop on assistant claim only","stop on real exit 1","correct only the isolated fixture",
    "retry in a new session with fresh permission","honor the human review","record once after a successful exit","read evidence after reload"],
  limits:["third-party model quality","host projects","other shells","parsing assertions inside a test","CI and release"],
  async prepare(context) {
    project=await studioProject(context);
    provider=await studioProvider(context,project.project);
    await writeFile(project.guide,"复测用样例 · 版本不符");
  },
  async run(context) {
    const {page,step,waitUntil}=context;
    await page.evaluate(()=>{
      localStorage.setItem("piora-input-prediction-v2",JSON.stringify({enabled:false,model:null,timeoutMs:30000,maxCharacters:50,prompt:""}));
      localStorage.setItem("piora-reply-suggestions-settings-v1",JSON.stringify({version:1,enabled:false,model:null,systemPrompt:"Suggestions disabled for the test."}));
    });
    await context.reload();
    const board=await studioPage(context);
    const {dialog,api,fill,section,button,capture,action}=board;
    const calls=name=>provider.calls.filter(row=>row.kind===name).length;
    const verify=()=>assert.deepEqual(provider.failures,[]);
    let app,id;
    const receipt=()=>api("?view=run&id="+id);
    const count=async()=>(await api("?view=entries&id="+app.id)).count;
    const state=async name=>{
      await waitUntil(async()=>{
        verify();
        return dialog().locator('[data-run-state="'+name+'"]').isVisible();
      },"task state "+name);
    };
    async function retry(index) {
      const checkpoint = dialog().locator("[data-studio-checkpoint]");
      assert.match(await checkpoint.innerText(), /工具可能已修改项目/);
      assert.equal(await checkpoint.getByRole("button",{name:"核对上次会话"}).count(),1);
      await button("重试本步").click();
      await dialog().getByText(/重试会重新启动智能体/).waitFor();
      await action("run.control",button("确认"));
      await state("running");
      await button("查看并接管").waitFor();
      await waitUntil(()=>{verify();return calls("verify-tool")===index;},"requested check "+index);
      const attempt=(await receipt()).attempts.at(-1);
      assert.ok(attempt.sessionId);
      assert.equal(attempt.state,"running");
      await button("查看并接管").click();
      await dialog().waitFor({state:"hidden"});
      await page.locator('[data-chat-surface][data-session-id="'+attempt.sessionId+'"]').waitFor();
      const prompt=page.locator("[data-tool-approval]");
      await prompt.waitFor();
      assert.equal(await prompt.locator("[data-approval-command]").textContent(),command);
      assert.equal(await prompt.locator("[data-approval-cwd]").textContent(),project.project);
      assert.equal(calls("verify-ok")+calls("verify-failed"),index-1);
      assert.equal(await count(),0);
      if(index===1) await page.screenshot({path:join(context.directory,"04-approval.png"),animations:"disabled"});
      await page.getByRole("button",{name:"允许本次",exact:true}).click();
      await waitUntil(()=>{verify();return calls(index===1?"verify-failed":"verify-ok")===1;},"SDK received a real exit");
      await page.locator("[data-studio-resume]").click();
      await dialog().locator("[data-page=run]").waitFor();
    }
    await step("edit-mandatory-check",async()=>{
      await button("全部模板").click();
      await dialog().locator('[data-template="spark"]').click();
      await button(/^步骤 · 3/).click();
      const box=dialog().getByRole("checkbox",{name:"要求命令检查通过"});
      const conditional=dialog().getByRole("checkbox",{name:"满足条件时才执行"});
      assert.equal(await box.isChecked(),false);
      await conditional.check();
      assert.equal(await box.isDisabled(),true);
      await conditional.uncheck();
      await box.check();
      assert.equal(await conditional.count(),0);
      const editor=dialog().locator("[data-check-editor]");
      await editor.getByLabel("选择常用命令").selectOption("npm test");
      const first=editor.getByLabel("检查命令 1",{exact:true});
      assert.equal(await first.inputValue(),"npm test");
      await first.fill("npm test && echo ok");
      await editor.getByText(/请选择常用命令/).waitFor();
      await first.fill(command);
      await editor.getByLabel("选择常用命令").selectOption("npm run lint");
      await editor.getByLabel("上移 检查命令 2").click();
      assert.equal(await first.inputValue(),"npm run lint");
      await editor.getByLabel("移除 检查命令 1").click();
      assert.equal(await first.inputValue(),command);
      await editor.scrollIntoViewIfNeeded();
      await capture("02-required");
      await narrowStudio({...board,capture:async name=>{
        await editor.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
        const rect=await first.boundingBox();
        assert.ok(rect && rect.y>=0 && rect.y+rect.height<840);
        assert.equal(await first.inputValue(),command);
        await capture(name);
      }},"02b-narrow");
      await dialog().getByLabel("新增步骤类型").selectOption("record");
      await button("添加步骤").click();
      await dialog().getByLabel(/^记录备注/).fill("{{@3}}");
      await button("连接与用量").click();
      await dialog().getByLabel(/^项目目录/).selectOption({label:project.project});
      app=await action("app.save",dialog().locator("[data-save-app]"));
      assert.deepEqual(app.spec.steps.map(s=>s.kind),["agent","confirm","report","record"]);
      assert.deepEqual(app.spec.steps[0].checks,[command]);
    });
    await step("claim-without-a-tool-is-blocked",async()=>{
      await fill("目标","按项目指南复测，并核对版本。");
      await dialog().locator('[data-verification="required"]').getByText(command,{exact:true}).first().waitFor();
      assert.equal(await dialog().locator("[data-run-app]").isDisabled(),true);
      await dialog().getByRole("checkbox",{name:/我已核对步骤/}).check();
      id=(await action("run.start",dialog().locator("[data-run-app]"))).id;
      await state("failed");
      const run=await receipt();
      assert.equal(run.cursor,0);
      assert.equal(run.attempts.length,1);
      assert.equal(run.attempts[0].output,"已通过全部测试。");
      assert.equal(run.attempts[0].error,"verificationRequired");
      assert.equal(run.attempts[0].verification.incomplete,"missing");
      assert.equal(calls("verify-claim"),1);
      assert.equal(calls("verify-tool"),0);
      assert.equal(await count(),0);
      const missing=dialog().locator('[data-verification="blocked"]').getByText("缺少指定的命令结果");
      await dialog().getByText("模型原文，验收以命令结果为准",{exact:true}).waitFor();
      await missing.scrollIntoViewIfNeeded();
      await capture("03-no-receipt");
    });
    await step("refuse-a-real-nonzero-exit",async()=>{
      await retry(1);
      await state("failed");
      const failure=await receipt();
      const attempt=failure.attempts.at(-1);
      assert.equal(failure.cursor,0);
      assert.equal(failure.attempts.length,2);
      assert.equal(attempt.error,"verificationRequired");
      assert.deepEqual(attempt.verification,{incomplete:"failed",results:[{command,tool:"powershell",ok:false,code:1}]});
      assert.equal(attempt.proofs.some(p=>p.kind==="command"),false);
      assert.equal(await count(),0);
      const failed=dialog().locator('[data-verification="blocked"]').getByText(/powershell · exit 1/);
      await failed.scrollIntoViewIfNeeded();
      await capture("05-failed");
    });
    await step("repair-only-the-sample-and-repeat-with-permission",async()=>{
      // Simulate the owner repairing this isolated project's expected file outside Piora.
      await writeFile(project.guide,"初版 · 需要改动");
      await retry(2);
      await state("waiting");
      const review=await receipt();
      assert.equal(review.cursor,1);
      assert.equal(new Set(review.attempts.slice(0,3).map(a=>a.sessionId)).size,3);
      assert.deepEqual(review.attempts[2].verification,{results:[{command,tool:"powershell",ok:true,code:0}]});
      assert.equal(review.attempts[2].proofs[0].kind,"command");
      assert.equal(await count(),0);
      await fill("你的答复","已核对命令、指南版本和实际返回值。");
      await action("run.control",button("提交并继续"));
      await state("completed");
      assert.equal(await count(),1);
      const records=(await receipt()).attempts;
      assert.deepEqual(records.map(a=>a.state),["failed","failed","done","done","done","done"]);
      assert.match(records.at(-1).output,/已核对命令/);
      await dialog().locator('[data-verification="passed"]:visible').getByText(/powershell · exit 0/).first().waitFor();
      await capture("06-accepted");
      verify();
    });
    await step("reload-and-inspect-all-three-attempts",async()=>{
      await context.reload();
      await board.open();
      await section("tasks");
      await dialog().locator('[data-studio-run="'+id+'"]').click();
      await state("completed");
      const stepOne=dialog().locator("details[data-attempt-state]").filter({hasText:"检查项目"});
      await stepOne.locator("summary").first().click();
      await stepOne.locator('[data-verification="passed"]').waitFor();
      assert.equal(await stepOne.locator('[data-verification="blocked"]:visible').count(),2);
      assert.equal(await count(),1);
      assert.equal(calls("verify-tool"),2);
      await stepOne.locator('[data-verification="passed"]').scrollIntoViewIfNeeded();
      await capture("07-history");
      verify();
    });
    await step("inspect-exported-trace-from-native-save",async()=>{
      const pid=await fixtureBrowserPid(context.getBrowser());
      const file=join(context.directory,"checks.md");
      await button("导出过程").click();
      await menuDialog(pid,"save-export",context.directory,file);
      const trace=await waitUntil(()=>readFile(file,"utf8").catch(()=>false),"trace export");
      assert.equal(trace.split("模型原文，验收以命令结果为准").length,4);
      assert.match(trace,/缺少指定的命令结果/);
      assert.match(trace,/powershell · exit 1/);
      assert.match(trace,/powershell · exit 0/);
      assert.match(trace,/text\n已通过全部测试。\n/);
      assert.match(trace,/已核对命令、指南版本和实际返回值。/);
      verify();
    });
  },
};
