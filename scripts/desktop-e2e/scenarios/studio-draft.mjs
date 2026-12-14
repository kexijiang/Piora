import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { studioPage, narrowStudio } from "./studio.mjs";

const selected = "作品：灯塔🌅\n章节：第七章 码头\n字数:2千\n千字单价=35\n状态：已发布\n内部意见：NEVER_MATCH";
const raw = "顶部 PRIVATE_DRAFT\n"+selected+"\n页尾 PRIVATE_END  ";
const attachment = "仅供对话.txt";
const changed = selected.replace("2千","2400");
const omit = /PRIVATE_|NEVER_MATCH|内部意见|仅供对话|DO_NOT_IMPORT|顶部|页尾/;

export const studioDraft={
  id:"studio-draft",
  scope:"Real Electron, the main conversation composer, local app and SQLite. No model.",
  coverage:["exclude command mode","preserve a selected range, attachment and trailing spaces","template without chat content",
    "line mapping, corrections, defaults, opt-out and manual fill","separate ordinary form draft","return receipt to chat without sending"],
  limits:["isolated profile","file chooser supplied by Playwright","360 px using Chromium emulation"],
  async prepare({env,directory}) {
    env.PIORA_DESKTOP_E2E_FIXED_SOURCE="1";
    await writeFile(join(directory,attachment),"DO_NOT_IMPORT");
  },
  async run(context) {
    const {page,step,directory}=context;
    const board=await studioPage(context);
    const {dialog,fill,capture,api,button,action,section,open}=board;
    const close=async()=>{
      await dialog().locator("[data-studio-close]").click();
      await dialog().waitFor({state:"hidden"});
    };
    const input=page.locator(".chat-composer-textarea:visible").first();
    const plus=page.locator(".composer-add-control > button:visible").first();
    const menu=page.locator(".composer-add-menu:visible").first();
    const processDraft=menu.getByRole("menuitem",{name:/用应用处理/});
    const file=page.getByText(attachment,{exact:true});
    const get=name=>dialog().getByLabel(name,{exact:true});
    const review=()=>get("将要填入的文字");
    const matched=()=>dialog().locator("[data-fill-matched]");
    const submissions=[];
    const drafts=[];
    let app;
    await close();
    page.on("request",request=>{
      if (request.method()!=="POST") return;
      const path=new URL(request.url()).pathname;
      if (/^\/api\/agent(?:\/|$)/.test(path)) submissions.push(path);
      if (path==="/api/studio") drafts.push(request.postDataJSON());
    });
    async function selectLines() {
      assert.equal(await input.inputValue(),raw);
      await input.focus();
      await input.press("Control+Home");
      await input.press("ArrowDown");
      await input.press("Home");
      for (let i=0;i<5;i++) await input.press("Shift+ArrowDown");
      await input.press("Shift+End");
      assert.equal(await input.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),selected);
      await plus.click();
      await processDraft.click();
      await review().waitFor();
      assert.equal(await review().inputValue(),selected);
      assert.doesNotMatch(await dialog().innerText(),/PRIVATE_|仅供对话|DO_NOT_IMPORT/);
    }
    await step("keep-command-entry-and-attachments-separate",async()=>{
      for(const line of ["/invalid-command arg","!echo sample"]) {
        await input.fill(line);
        await plus.click();
        await menu.waitFor();
        assert.equal(await processDraft.count(),0);
        await plus.click();
        await menu.waitFor({state:"hidden"});
      }
      await input.fill(raw);
      await plus.click();
      const chooser=page.waitForEvent("filechooser");
      await menu.getByRole("menuitem",{name:/文件和图片/}).click();
      await (await chooser).setFiles(join(directory,attachment));
      await file.waitFor();
      await selectLines();
      await button(/写作台账.*匹配/).waitFor();
      await capture("02-selected");
      assert.deepEqual(drafts,[]);
    });
    await step("save-the-template-without-draft-text",async()=>{
      await button(/写作台账.*匹配/).click();
      await dialog().locator('[data-page="editor"]').waitFor();
      app=await action("app.save",dialog().locator("[data-save-app]"));
      assert.equal(app.spec.title,"写作台账");
      assert.doesNotMatch(JSON.stringify(app),/灯塔|码头|NEVER_MATCH|PRIVATE_/);
      await matched().waitFor();
      assert.equal(await review().inputValue(),selected);
      assert.equal((await api()).runs.length,0);
      await section("apps");
      await button(/写作台账/).click();
      await fill("作品","另一份表单");
      await fill("字数","1800");
      await close();
      await file.waitFor();
    });
    await step("correct-invalid-input-and-omit-a-choice",async()=>{
      await selectLines();
      assert.ok(await get("带入 字数").isDisabled());
      assert.ok(await get("带入 状态").isChecked());
      assert.match(await dialog().locator("[data-unmatched]").textContent(),/6/);
      await capture("03-invalid");
      await review().fill(changed);
      assert.ok(await get("带入 字数").isChecked());
      await get("带入 状态").uncheck();
      await button("填入一项").click();
      await get("填入参数").waitFor();
      assert.ok(await button("填入表单").isDisabled());
      await button("逐行匹配").click();
      assert.equal(await get("带入 状态").isChecked(),false);
      assert.equal(await matched().innerText(),"填入表单 · 4");
      assert.equal(await get("带入 字数").evaluate(el=>document.getElementById(el.getAttribute("aria-describedby")).textContent),"2400");
      await capture("04-corrected");
      await narrowStudio(board,"05-small",360);
      await matched().click();
      await dialog().locator("[data-run-app]").waitFor();
      await capture("06-ready");
      for (const [label,value] of Object.entries({作品:"灯塔🌅",章节:"第七章 码头",字数:"2400",千字单价:"35",状态:"草稿"}))
        assert.equal(await get(label).inputValue(),value);
      assert.equal((await api()).runs.length,0);
      assert.deepEqual(drafts.map(p=>p.action),["app.save"]);
    });
    await step("run-once-and-return-receipt-without-sending",async()=>{
      await action("run.start",dialog().locator("[data-run-app]"));
      await dialog().locator('[data-run-state="completed"]').waitFor();
      await dialog().getByText(/预估稿费 84 元/).first().waitFor();
      await capture("07-receipt");
      await button("引用到对话").click();
      await dialog().waitFor({state:"hidden"});
      await file.waitFor();
      const value=await input.inputValue();
      assert.ok(value.startsWith(raw+"\n\n"));
      assert.match(value.slice(raw.length),/预估稿费 84 元/);
      assert.doesNotMatch(value.slice(raw.length),omit);
      await page.screenshot({path:join(directory,"08-unsent.png"),animations:"disabled"});
      // The 360 px window closed the sidebar. Reopen it through the same
      // visible control as the user instead of clicking its inert contents.
      const reveal=page.getByRole("button",{name:/^(Show sidebar|显示侧边栏)$/}).first();
      if(await reveal.isVisible()) await reveal.click();
      await open();
      await section("apps");
      await button(/写作台账/).click();
      await dialog().locator("[data-run-app]").waitFor();
      assert.equal(await get("作品").inputValue(),"另一份表单");
      assert.equal(await get("字数").inputValue(),"1800");
      assert.equal((await api()).runs.length,1);
      const rows=await api("?view=entries&id="+app.id);
      assert.equal(rows.count,1);
      assert.match(JSON.stringify(rows),/灯塔🌅/);
      assert.doesNotMatch(JSON.stringify(rows),omit);
      assert.deepEqual(drafts.map(p=>p.action),["app.save","run.start"]);
      assert.doesNotMatch(JSON.stringify(drafts),omit);
      assert.doesNotMatch(JSON.stringify(drafts[1]),/已发布|2千|另一份表单/);
      assert.deepEqual(submissions,[]);
    });
  },
};
