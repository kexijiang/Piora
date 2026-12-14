import assert from "node:assert/strict";
import { narrowStudio,studioPage } from "./studio.mjs";

export const studioVersions = {
  id:"studio-versions",
  scope:"Version comparison in the real app editor and version history. Local actions only.",
  coverage:["one recorded run", "configure agenda and a trigger", "review saved and restored input/step changes",
    "compare the original version", "preserve data and past task", "disabled triggers stay off", "360px view"],
  limits:["no real schedule firing", "no phone or model", "no packaged application"],
  async run(context) {
    const {step}=context;
    const board=await studioPage(context);
    const {dialog,button,make,action,api,fill,section,capture}=board;
    const date="2032-05-16", item="核对再版合同", title="合同核对清单", schedule="提醒编辑核对";
    let target,rows,run,rule;
    const records=async ()=>(await api("?view=entries&id="+target.id)).rows;
    const inputs=async () => {
      await fill("事项",item);
      await fill("截止日期",date);
    };
    const versions=()=>api("?view=versions&id="+target.id);
    const task=()=>api("?view=run&id="+run.id);
    const saved=revision=>dialog().locator('[data-saved-version="'+revision+'"]');
    const verify=async () => {
      const state=await api();
      assert.equal(state.apps.length,1);
      assert.ok(!state.apps[0].agenda);
      assert.equal(state.rules.find(r=>r.id===rule.id).enabled,false);
      assert.equal(state.runs.length,1);
      assert.deepEqual((await task()).app,run.app);
      assert.deepEqual((await task()).attempts,run.attempts);
      assert.deepEqual(await records(),rows);
    };
    await step("prepare-saved-version",async () => {
      await button("全部模板").click();
      target=await make("calendar");
      await inputs();
      run=await action("run.start",dialog().locator("[data-run-app]"));
      await dialog().locator('[data-run-state="completed"]').waitFor();
      run=await task();
      assert.equal(run.app.revision,1);
      rows=await records();
      assert.equal(rows[0].values.截止日期,date);
      await button("查看整张表").click();
      await button("日历").click();
      await button("在今天显示").click();
      await dialog().locator("[data-calendar-settings]").getByLabel("显示标题").selectOption("事项");
      const agenda=await action("agenda.set",button("保存日程设置"));
      assert.ok(agenda.agenda);
      await button("日程设置").waitFor();
      await section("rules");
      await button("新建规则").click();
      await fill("规则名称",schedule);
      await fill("时间",String((new Date().getHours()+4)%24).padStart(2,"0")+":15");
      await inputs();
      await dialog().getByRole("checkbox",{name:/已核对输入/}).check();
      rule=await action("rule.enable",button("启用规则"));
      assert.equal(rule.enabled,true);
      await button("暂停规则").waitFor();
    });
    await step("review-column-loss-and-trigger-impact",async () => {
      await section("apps");
      await button(/事项清单/).first().click();
      await button("编辑应用").click();
      await button(/^对比草稿 · 0$/).waitFor();
      await fill(/^应用名称/,title);
      await button(/^步骤 · 2/).click();
      await button("移除 查看安排").click();
      await button("表单").click();
      await button("移除 截止日期").click();
      const impact=dialog().locator("[data-save-impact]");
      assert.match(await impact.textContent(),/日程.*重新设置/);
      assert.match(await impact.textContent(),/截止日期/);
      assert.ok((await impact.textContent()).includes(schedule));
      const warning=dialog().locator("[data-impact-link]");
      assert.match(await warning.innerText(),/将暂停 1 条规则.*日程需重设.*1 列移出表单/);
      await warning.click();
      const visible=await impact.evaluate(el=>{
        const box=el.getBoundingClientRect(),head=el.closest("main").querySelector("header").getBoundingClientRect();
        return document.activeElement===el && box.top>head.bottom && box.bottom<innerHeight;
      });
      assert.ok(visible,"save impact is both focused and clear of the sticky editor actions");
      await capture("02-impact");
      await button(/^对比草稿/).click();
      const about=dialog().locator('[data-version-change="about"]');
      assert.ok((await about.locator('[data-version-side="before"]').textContent()).includes(target.spec.title));
      assert.ok((await about.locator('[data-version-side="after"]').textContent()).includes(title));
      assert.equal(await about.locator("mark").count(),2);
      assert.equal(await dialog().locator('[data-operation="remove"]').count(),2);
      assert.match(await dialog().locator('[data-version-change="step"]').textContent(),/查看安排/);
      await capture("03-draft");
      await narrowStudio(board,"04-small",360);
      assert.equal((await versions()).length,1);
      assert.ok((await api()).rules[0].enabled);
      const changed=await action("app.save",button("保存应用"));
      assert.equal(changed.revision,2);
      assert.equal(changed.spec.steps.length,1);
      await verify();
    });
    await step("restore-historical-draft",async () => {
      await button("版本").click();
      const first=saved(1);
      await first.getByRole("button",{name:/对照当前版本/}).click();
      const dateCell=first.locator('[data-version-change="field"]').filter({hasText:"截止日期"});
      await dateCell.locator('[data-operation="add"]').waitFor();
      assert.match(await dateCell.textContent(),/日期/);
      assert.equal(await first.locator('[data-operation="add"]').count(),2);
      assert.equal(await first.locator('[data-operation="remove"]').count(),0);
      await capture("05-recover");
      await first.getByRole("button",{name:"恢复为草稿"}).click();
      await dialog().getByText(/v1 · 正在预览历史版本/).waitFor();
      assert.equal(await dialog().getByLabel(/^应用名称/).inputValue(),target.spec.title);
      assert.equal((await versions()).length,2);
      await capture("06-restore");
      const restored=await action("app.save",button("保存应用"));
      assert.equal(restored.revision,3);
      assert.deepEqual(restored.spec,target.spec);
      await button("版本").click();
      await saved(3).getByText("当前版本",{exact:true}).waitFor();
      await saved(1).getByRole("button",{name:/对照当前版本 · 0$/}).click();
      await saved(1).getByText(/应用信息、表单、步骤和连接完全相同/).waitFor();
      assert.deepEqual((await versions()).map(v=>[v.revision,v.spec.title]),
        [[3,target.spec.title],[2,title],[1,target.spec.title]]);
      await verify();
      await capture("07-preserved");
    });
  },
};
