import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { studioPage } from "./studio.mjs";

export const studioInterface = {
  id:"studio-interface",
  scope:"Real Electron, local data, keyboard, launcher, settings and responsive layout in Chromium emulation",
  coverage:["blank app from scratch","draft survival and field references","draft-only chat quotation",
    "navigate with keyboard and command palette","restore search and scroll","English dark desktop and narrow layouts"],
  limits:["physical small Windows displays","screen reader speech","real model responses","release build"],
  async prepare({env}) { env.PIORA_DESKTOP_E2E_FIXED_SOURCE = "1"; },
  async run(context) {
    const { step, page, waitUntil, directory } = context;
    const { dialog, section, fill, capture, button, api, action, open } = await studioPage(context);
    const close = async () => { await dialog().locator("[data-studio-close]").click(); await dialog().waitFor({state:"hidden"}); };
    const input = page.locator(".chat-composer-textarea:visible").first();
    const title = "长篇进度回执";
    const sourceTitle = "人物小传";
    const original = "先核对姓名，保留我已经写好的这句话。";
    let app;
    await step("build-manual-app-and-recall", async () => {
      await button("空白应用").click();
      await fill(/^应用名称/,title);
      await fill("参数名称 1","章名");
      await dialog().getByLabel("参数名称 1").press("Enter");
      await button("添加参数").click();
      await fill("参数名称 2","完成字数");
      await dialog().getByLabel("参数名称 2").press("Enter");
      await dialog().getByLabel("类型 2").selectOption("number");
      await button(/^步骤 · 1/).click();
      await dialog().getByLabel("新增步骤类型").selectOption("report");
      await button("添加步骤").click();
      const body = dialog().getByLabel(/^步骤内容/);
      await body.fill("写完《");
      await dialog().locator('button[title="{{章名}}"]').click();
      await body.press("End");
      await page.keyboard.insertText("》，完成 ");
      await dialog().locator('button[title="{{完成字数}}"]').click();
      await body.press("End");
      await page.keyboard.insertText(" 字。");
      assert.equal(await body.inputValue(),"写完《{{章名}}》，完成 {{完成字数}} 字。");
      await button("表单").click();
      await fill("参数名称 1","章节名称");
      await dialog().getByLabel("参数名称 1").press("Enter");
      await capture("02-manual");
      await button("稍后再说").click();
      await button("继续编辑").waitFor();
      await context.reload();
      await open();
      await button("继续编辑").click();
      assert.equal(await dialog().getByLabel(/^应用名称/).inputValue(),title);
      app = await action("app.save",button("保存应用"));
      assert.match(app.spec.steps[1].text,/\{\{章节名称\}\}/);
      assert.equal((await api()).runs.length,0);
      await action("app.flag",button("固定"));
      await button("取消固定").waitFor();
    });
    await step("return-receipt-to-existing-draft",async () => {
      await fill("章节名称","曲水");
      await fill("完成字数","3210");
      await close();
      await input.fill(original);
      await page.locator("[data-studio-open]").focus();
      await page.keyboard.press("Control+k");
      const palette = page.getByRole("dialog",{name:/命令面板|命令菜单/});
      await palette.getByRole("textbox").fill(title);
      await palette.getByRole("button",{name:/长篇进度回执.*已固定/}).waitFor();
      await page.screenshot({path:join(directory,"03-palette.png"),animations:"disabled"});
      await page.keyboard.press("Enter");
      await dialog().locator("[data-run-app]").waitFor();
      assert.equal(await dialog().getByLabel("章节名称",{exact:true}).inputValue(),"曲水");
      await action("run.start",dialog().locator("[data-run-app]"));
      await dialog().locator('[data-run-state="completed"]').waitFor();
      await button("引用到对话").click();
      await dialog().waitFor({state:"hidden"});
      const message = await input.inputValue();
      assert.ok(message.startsWith(original));
      assert.match(message,/> 写完《曲水》，完成 3210 字。/);
      assert.match(message,/长篇进度回执 · v1/);
      assert.ok(await input.evaluate(el => el === document.activeElement));
      assert.equal((await api()).runs.length,1);
    });
    await step("search-and-insert-selected-text",async () => {
      await open();
      await section("library");
      await button("添加资料").click();
      await fill("资料名称",sourceTitle);
      await fill("正文","保密草稿内容。沈微明是裁缝，住在竹林巷。另一位角色暂不出现。");
      await action("source.note",button("保存资料"));
      await button("编辑资料").waitFor();
      await close();
      const plus = page.locator(".composer-add-control > button:visible").first();
      await plus.click();
      await page.getByRole("menuitem",{name:/引用资料/}).click();
      await dialog().locator('[data-page="library"]').waitFor();
      await dialog().getByRole("checkbox",{name:/选择资料 人物小传/}).check();
      await fill("输入关键词查找原文","竹林巷");
      await action("source.search",button("检索"));
      await button("定位原文").click();
      await dialog().locator("mark").waitFor();
      await page.keyboard.press("Escape");
      await button("定位原文").waitFor();
      assert.equal(await dialog().getByLabel("输入关键词查找原文").inputValue(),"竹林巷");
      assert.ok(await dialog().getByRole("checkbox",{name:/选择资料 人物小传/}).isChecked());
      await button("定位原文").click();
      const mark = dialog().locator("mark");
      await mark.waitFor();
      // Drag like a user over the exact character bounds. DOM Range only measures the target.
      const rect = await mark.evaluate(node => {
        const range = document.createRange();
        const text = node.firstChild;
        range.setStart(text,text.nodeValue.indexOf("沈微明"));
        range.setEnd(text,text.nodeValue.indexOf("另一位"));
        const r = range.getBoundingClientRect();
        return { left:r.left+1,right:r.right-1,y:r.y+r.height/2 };
      });
      await page.mouse.move(rect.left,rect.y);
      await page.mouse.down();
      await page.mouse.move(rect.right,rect.y,{steps:14});
      await page.mouse.up();
      await button("引用选中内容").waitFor();
      await capture("04-quote");
      await button("引用选中内容").click();
      await dialog().waitFor({state:"hidden"});
      const result = await input.inputValue();
      assert.ok(result.startsWith(original));
      assert.match(result,/> 写完《曲水》，完成 3210 字。/);
      assert.match(result,/> 沈微明是裁缝，住在竹林巷。/);
      assert.doesNotMatch(result,/保密草稿内容|另一位/);
      await page.screenshot({path:join(directory,"05-composer.png"),animations:"disabled"});
    });
    await step("dark-theme-and-interface-language",async () => {
      const settings = page.getByRole("button",{name:"设置",exact:true});
      const panel = page.getByRole("dialog",{name:/^(Settings|设置)$/});
      await settings.click();
      await panel.getByRole("button",{name:"外观与界面",exact:true}).click();
      await panel.locator('[role="radio"][data-theme-id="dark"]').click();
      await waitUntil(() => page.evaluate(() => document.documentElement.dataset.theme === "dark"),"dark appearance");
      await panel.locator('[data-settings-id="language"] select').selectOption("en");
      await panel.getByRole("button",{name:"Back to Piora",exact:true}).click();
      await page.locator('[data-studio-open][aria-label="Studio"]').waitFor();
      await open();
      await dialog().getByText("Today’s work",{exact:true}).waitFor();
      await capture("06-dark");
      await button("New app").click();
      await dialog().locator('[data-template="pen"]').click();
      await capture("07-en-editor");
    });
    await step("measure-narrow-desktop-and-keyboard", async () => {
      const metrics = [], cdp = await page.context().newCDPSession(page);
      async function resize(width,height) {
        await cdp.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
        await page.waitForFunction(w => innerWidth === w,width);
      }
      async function check(name) {
        const result = await dialog().evaluate(node => {
          const main = node.querySelector("main"), nav = node.querySelector("nav");
          const fields = [...node.querySelectorAll("input,textarea,button,select,[role=button]")].filter(el => {
            if (!el.offsetWidth || el.closest("nav,table")) return false;
            const r = el.getBoundingClientRect();
            return r.left < -1 || r.right > innerWidth + 1;
          }).map(el => (el.getAttribute("aria-label") || el.textContent).slice(0,70));
          return {width:innerWidth,visible:main.clientWidth,content:main.scrollWidth,nav:nav.scrollWidth,
            visibleNav:nav.clientWidth,focusedInside:node.contains(document.activeElement),fields};
        });
        metrics.push({name,...result});
        await capture(name);
        assert.deepEqual(result.fields,[],name + " off-screen controls");
        assert.ok(result.nav<=result.visibleNav+1,name + " clipped navigation");
      }
      try {
        await resize(768,830);
        await check("08-tablet-editor");
        await resize(390,844);
        await check("09-small-editor");
        await button(/^Steps/).click();
        await check("10-small-steps");
        await button("Connections").click();
        await check("11-small-connections");
        for (const [i,name] of ["today","apps","library","rules","tasks","phone"].entries()) {
          await section(name);
          await dialog().locator('[data-page="'+name+'"] h1').waitFor();
          await check(String(i+12)+"-small-"+name);
        }
        await page.keyboard.press("Tab");
        assert.ok(await dialog().evaluate(node => node.contains(document.activeElement)));
        await page.keyboard.press("Escape");
        await dialog().waitFor({state:"hidden"});
      } finally {
        await cdp.send("Emulation.clearDeviceMetricsOverride").catch(() => {});
        await cdp.detach();
        await writeFile(join(directory,"layout.json"),JSON.stringify(metrics,null,2));
      }
      assert.ok((await input.inputValue()).includes("沈微明"));
    });
  },
};
