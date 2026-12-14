import assert from "node:assert/strict";
import { narrowStudio,studioPage } from "./studio.mjs";

function date(delta=0) {
  const value = new Date();
  value.setHours(12,0,0,0);
  value.setDate(value.getDate()+delta);
  return [value.getFullYear(),String(value.getMonth()+1).padStart(2,"0"),String(value.getDate()).padStart(2,"0")].join("-");
}

export const studioCalendar = {
  id:"studio-calendar",
  scope:"Real Electron UI. Local record calendar and opt-in agenda. Isolated development profile.",
  coverage:["form with dates","keyboard date navigation","calendar drag and undo","add on selected day",
    "share only selected columns with Today","change status after a reload","disable agenda without losing rows"],
  limits:["dates follow the test computer","no notification delivery","no model or mobile device","no packaged app"],
  async run(context) {
    const {step,page,waitUntil} = context;
    const board=await studioPage(context);
    const {dialog,section,button,action,make,api,fill,capture,open} = board;
    const today=date(), offset=today.slice(0,7)===date(1).slice(0,7) ? 1 : -1, target=date(offset);
    const day=value=>dialog().locator('[data-day="'+value+'"]');
    const row=value=>dialog().locator("[data-calendar-entry]").filter({hasText:value});
    const agenda=()=>dialog().locator("[data-studio-agenda]");
    const entries=()=>api("?view=entries&id="+app.id);
    const title="交第三章校样";
    let app;
    await step("create-dated-item",async()=>{
      await button("全部模板").click();
      app=await make("calendar");
      await fill("事项",title);
      await fill("截止日期",today);
      await fill("备注","这段备注只在记录内显示");
      await action("run.start",dialog().locator("[data-run-app]"));
      await dialog().locator('[data-run-state="completed"]').waitFor();
      await button("查看整张表").click();
      await button("日历").click();
      await row(title).waitFor();
      assert.equal((await api("?view=agenda")).rows.length,0);
      assert.equal(await day(today).getAttribute("aria-current"),"date");
      await capture("02-calendar");
    });
    await step("reschedule-undo-and-keyboard",async()=>{
      await row(title).dragTo(day(target));
      await row(title).getByText(target,{exact:true}).waitFor();
      assert.equal((await entries()).rows[0].values.截止日期,target);
      await action("entry.undo",button("撤销"));
      await row(title).getByText(today,{exact:true}).waitFor();
      await day(today).focus();
      await page.keyboard.press(offset===1 ? "ArrowRight" : "ArrowLeft");
      assert.equal(await day(target).evaluate(el=>el===document.activeElement),true);
      await page.keyboard.press("Enter");
      await dialog().getByText(/这一天没有匹配的记录/).waitFor();
      await button("添加记录").click();
      assert.equal(await dialog().getByLabel("截止日期",{exact:true}).inputValue(),target);
      await fill("事项","确认编辑回执");
      await action("entry.save",button("保存记录"));
      await row("确认编辑回执").waitFor();
      assert.equal(await row(title).count(),0);
      await button("查看整月").click();
      await row(title).waitFor();
      await row("确认编辑回执").waitFor();
      await capture("03-two-dates");
    });
    await step("choose-columns-without-version-change",async()=>{
      await button("在今天显示").click();
      const options=dialog().locator("[data-calendar-settings]");
      await options.getByLabel("显示标题").selectOption("事项");
      await options.getByLabel("完成状态列").selectOption("进度");
      await options.getByLabel("完成后隐藏").selectOption("已完成");
      await capture("04-preferences");
      const configured=await action("agenda.set",button("保存日程设置"));
      assert.equal(configured.revision,app.revision);
      assert.equal(configured.agendaRevision,1);
      await button("日程设置").waitFor();
      await section("today");
      await agenda().getByText(title,{exact:true}).waitFor();
      assert.doesNotMatch(JSON.stringify(await api("?view=agenda")),/这段备注/);
      assert.doesNotMatch(await dialog().innerText(),/这段备注/);
      assert.equal((await api()).runs[0].preview,"");
      assert.match((await api("?view=runs&id="+app.id))[0].preview,/交第三章校样/);
      await capture("05-today");
      const due=agenda().getByRole("button").filter({hasText:title});
      assert.ok(await due.locator("svg").isVisible());
      await narrowStudio({...board,capture:async name=>{
        await capture(name);
        assert.equal(await due.locator("svg").isVisible(),false);
        assert.ok(await due.getByText(title,{exact:true}).isVisible());
      }},"05b-narrow",360);
      await agenda().getByRole("button",{name:offset===1 ? /^未来 7 天 1/ : /^已逾期 1/}).click();
      await agenda().getByText("确认编辑回执",{exact:true}).waitFor();
      await capture("06-upcoming");
    });
    await step("persist-complete-and-opt-out",async()=>{
      await context.reload();
      await open();
      await agenda().getByText(title,{exact:true}).click();
      assert.equal(await dialog().getByLabel("备注",{exact:true}).inputValue(),"这段备注只在记录内显示");
      await dialog().getByLabel("进度",{exact:true}).selectOption("已完成");
      await action("entry.save",button("保存记录"));
      await agenda().getByRole("button",{name:"今天 0",exact:true}).waitFor();
      assert.equal((await api("?view=agenda")).counts.today,0);
      await agenda().getByRole("button",{name:"事项清单",exact:true}).click();
      await row(title).waitFor();
      assert.equal(await row(title).getAttribute("data-done"),"true");
      const viewport=await page.context().newCDPSession(page);
      try {
        await viewport.send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:false});
        await day(today).scrollIntoViewIfNeeded();
        await capture("07-calendar-narrow");
      } finally {
        await viewport.send("Emulation.clearDeviceMetricsOverride");
        await viewport.detach();
      }
      await button("日程设置").click();
      await action("agenda.set",button("从今天移除"));
      await button("在今天显示").waitFor();
      await section("today");
      await waitUntil(async()=>await agenda().count()===0,"home agenda removed");
      assert.deepEqual((await api("?view=agenda")).counts,{late:0,today:0,week:0});
      assert.equal((await entries()).count,2);
    });
  },
};
