import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { studioPage } from "./studio.mjs";
import { withAndroidPage } from "../../studio/android-page.mjs";

const date=(n=0)=>{
  const value=new Date();
  value.setHours(12,0,0,0);
  value.setDate(value.getDate()+n);
  return [value.getFullYear(),String(value.getMonth()+1).padStart(2,"0"),String(value.getDate()).padStart(2,"0")].join("-");
};

async function withPhoneSize(url,directory,job,dark=false) {
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/$/);
  const browser=await chromium.launch({...(process.platform==="win32" ? {channel:"msedge"} : {}),headless:true});
  try {
    const page=await browser.newPage({viewport:{width:dark?320:390,height:810},isMobile:true,hasTouch:true,colorScheme:dark?"dark":"light"});
    const errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    await page.route("**/*",route=>route.request().url().startsWith(url) ? route.continue() : route.abort());
    await page.goto(url);
    await job({
      has:text=>page.getByText(text,{exact:false}).first().waitFor(),
      fill:(selector,value)=>page.locator(selector).fill(value),
      tap:selector=>(selector.startsWith("text=") ? page.getByRole("button",{name:selector.slice(5),exact:true}) : page.locator(selector)).tap(),
      shot:async name=>{
        await page.screenshot({path:join(directory,name+".png")});
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name);
      },
      evaluate:expression=>page.evaluate(expression),
    });
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
}

const agendaPhone = android=>({
  id:android ? "studio-android-calendar" : "studio-phone-calendar",
  scope:android ? "Real development desktop and attached USB Android Chrome" :
    "Real development desktop and a separate touch-sized headless browser",
  coverage:["scope the calendar to one app","review the date and status","change periods","cancel, mark and undo",
    "desktop and phone consistency","revoke link","original form and note unchanged",...(android?[]:["read-only mode and dark theme"])],
  limits:["isolated app data","no LAN trust, tool or model access",android?"one USB device":"emulated viewport only"],
  async prepare({env}) {
    if (!android) return;
    assert.ok(process.env.PIORA_STUDIO_ADB && process.env.PIORA_STUDIO_DEVICE,"An authorized USB Android device is required");
    env.PIORA_STUDIO_ADB=process.env.PIORA_STUDIO_ADB;
  },
  async run(context) {
    const {step,directory,waitUntil}=context;
    const {dialog,section,capture,button,fill,api,action,make}=await studioPage(context);
    const title="交第三章校样",later="核对封面的配色";
    const notes="不共享的编辑意见";
    const revoke=dialog().locator("[data-revoke-phone]");
    const permission=dialog().getByRole("checkbox",{name:/允许勾选完成/});
    const appToggle=dialog().getByRole("checkbox",{name:/事项清单/});
    let app;
    const entries=()=>api("?view=entries&id="+app.id);
    const check=async(status)=>{
      const data=await entries();
      const row=data.rows.find(r=>r.values.事项===title);
      assert.equal(row.values.进度,status);
      assert.equal(row.values.备注,notes);
      assert.equal(data.count,2);
      assert.equal(data.rows.find(r=>r.values.事项===later).values.进度,"待办");
      if(status==="已完成") assert.equal(data.undo.type,"phone");
    };
    await step("prepare-shared-calendar",async()=>{
      await button("全部模板").click();
      app=await make("calendar");
      await fill("事项",title);
      await fill("截止日期",date());
      await fill("备注",notes);
      await action("run.start",dialog().locator("[data-run-app]"));
      await dialog().locator('[data-run-state="completed"]').waitFor();
      await button("查看整张表").click();
      await button("日历").click();
      await button("添加记录").click();
      await fill("事项",later);
      await fill("截止日期",date(3));
      await action("entry.save",button("保存记录"));
      await button("在今天显示").click();
      const prefs=dialog().locator("[data-calendar-settings]");
      await prefs.getByLabel("显示标题").selectOption("事项");
      await prefs.getByLabel("完成状态列").selectOption("进度");
      await prefs.getByLabel("完成后隐藏").selectOption("已完成");
      await action("agenda.set",button("保存日程设置"));
      await button("日程设置").waitFor();
      await section("phone");
      await button("仅日程").click();
      assert.equal(await dialog().getByRole("checkbox",{name:"发起新任务"}).count(),0);
      assert.equal(await permission.isDisabled(),true);
      await appToggle.check();
      assert.ok(!await permission.isChecked());
      await permission.check();
      await capture("02-calendar-scope");
    });
    const open=async(editable)=>{
      const active=await action("phone.start",dialog().locator("[data-start-phone]"));
      assert.equal(active.agenda,editable ? "complete" : "view");
      assert.equal(active.control,false);
      assert.equal(active.launch,false);
      assert.ok(!("agendaSecret" in active));
      await dialog().locator("[data-phone-pin]").waitFor();
      const url=await dialog().locator("[data-mobile-url]").innerText();
      if(android) await action("phone.usb",dialog().locator("[data-usb-open]"));
      try {
        const launch=android ? withAndroidPage : withPhoneSize;
        await launch(url,directory,async({has,evaluate,fill:input,tap,shot})=>{
          await has("连接到电脑");
          await input("form input",await dialog().locator("[data-phone-pin]").innerText());
          await tap("text=请求配对");
          await has("等待电脑确认");
          const challenge=await dialog().locator("[data-phone-challenge]").innerText();
          assert.equal(challenge,await evaluate('document.querySelector(".challenge").textContent'));
          await action("phone.approve",dialog().locator("[data-approve-phone]"));
          await has("我的日程");
          await has(title);
          assert.doesNotMatch(await evaluate("document.body.innerText"),/不共享的编辑意见|发起任务|我的任务/);
          assert.equal(await evaluate('document.querySelectorAll(".finish").length'),Number(editable));
          if (editable) {
            await shot("03-today");
            await tap('[data-period="week"]');
            await has(later);
            await shot("04-upcoming");
            await tap('[data-period="today"]');
            await has(title);
            await tap(".finish");
            await has("确认完成这件事");
            await shot("05-confirm");
            await tap("text=取消");
            await check("待办");
            const finish=async()=>{
              await tap(".finish");
              await tap("text=确认完成");
              await has("已同步到电脑");
              await has("这个时间段没有待办");
              await check("已完成");
            };
            await finish();
            await shot("06-marked");
            await tap("text=撤销");
            await has("已撤销勾选");
            await waitUntil(()=>evaluate('document.querySelector(".agenda-item")?.innerText.includes("交第三章校样")'),"row restored on the phone");
            await check("待办");
            await finish();
          } else {
            await has("只读");
            await shot("08-read-only");
          }
          await action("phone.stop",revoke);
          await dialog().locator('[data-phone-state="off"]').waitFor();
          await assert.rejects(fetch(url,{signal:AbortSignal.timeout(2500)}));
          await has("已断开连接");
          assert.doesNotMatch(await evaluate("document.body.innerText"),/交第三章校样|已同步到电脑|我的日程/);
        },!editable);
      } finally {
        if (await revoke.isVisible()) await action("phone.stop",revoke);
      }
    };
    await step("share-calendar-check-off-and-undo",()=>open(true));
    await step("desktop-undo-after-revoke",async()=>{
      assert.ok(!await appToggle.isChecked());
      assert.ok(!await permission.isChecked());
      await section("today");
      const agenda=dialog().locator("[data-studio-agenda]");
      await agenda.getByRole("button",{name:"今天 0",exact:true}).waitFor();
      await agenda.getByRole("button",{name:"事项清单",exact:true}).click();
      await dialog().getByText(/手机勾选/).waitFor();
      await capture("07-desktop");
      await action("entry.undo",button("撤销"));
      await check("待办");
      assert.equal((await api("?view=agenda")).counts.today,1);
    });
    if (!android) await step("new-pairing-starts-read-only",async()=>{
      await section("phone");
      await button("仅日程").click();
      await appToggle.check();
      assert.ok(!await permission.isChecked());
      await open(false);
    });
  },
});
export const studioPhoneCalendar=agendaPhone(false);
export const studioAndroidCalendar=agendaPhone(true);
