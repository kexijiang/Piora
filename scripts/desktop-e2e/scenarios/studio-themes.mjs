import assert from "node:assert/strict";
import { studioPage } from "./studio.mjs";

export const studioThemes={
  id:"studio-themes",
  scope:"Isolated Electron. Select each theme in Settings and inspect the real Studio home and form.",
  coverage:["every registered theme selected through a radio","rendered and saved selection","local task summary",
    "entry fields, hints and primary action","keyboard activation of Settings"],
  limits:["default display and font size","no packaged build","does not certify animations, assistive devices or the whole application"],
  async run(context) {
    const {page,step,waitUntil}=context;
    const {THEME_PRESETS}=await import("../../../lib/theme-preferences.ts");
    const {dialog,button,make,fill,action,capture,open,api}=await studioPage(context);
    const close=async()=>{
      await dialog().locator("[data-studio-close]").click();
      await dialog().waitFor({state:"hidden"});
    };
    const panel=page.getByRole("dialog",{name:"设置",exact:true});
    const settings=page.getByRole("button",{name:"设置",exact:true});
    const more=panel.getByRole("button",{name:"更多主题",exact:true});
    const ids=THEME_PRESETS.map(({id})=>id);
    const themes=panel.locator('[role="radio"][data-theme-id]');
    let app;
    await step("prepare-local-ledger",async()=>{
      await button("全部模板").click();
      app=await make("pen");
      await fill("作品","空中花园");
      await fill("章节","第八章");
      await fill("字数","2800");
      await fill("千字单价","60");
      await action("run.start",dialog().locator("[data-run-app]"));
      await dialog().locator('[data-run-state="completed"]').waitFor();
      await close();
    });
    const initial=await page.evaluate(()=>document.documentElement.dataset.theme);
    const order=[...ids.filter(id=>id!==initial),...ids.filter(id=>id===initial)];
    assert.ok(order.length>1);
    for (const [index,id] of order.entries()) {
      await step("theme-"+id,async()=>{
        await settings.focus();
        await settings.press("Enter");
        await panel.getByRole("button",{name:"外观与界面",exact:true}).click();
        await more.waitFor();
        if ((await more.getAttribute("aria-expanded"))==="false") await more.click();
        const options=await themes.evaluateAll(els=>els.map(el=>el.dataset.themeId));
        assert.deepEqual(options.sort(),[...ids].sort());
        const selected=panel.locator('[role="radio"][data-theme-id="'+id+'"]');
        await selected.click();
        await waitUntil(()=>page.evaluate(expected=>{
          const root=document.documentElement;
          return root.dataset.theme===expected && JSON.parse(localStorage.getItem("pi-theme:v1") || "{}").theme===expected &&
            (!CSS.supports("selector(:active-view-transition)") || !root.matches(":active-view-transition"));
        },id),"theme preference "+id);
        assert.equal(await selected.getAttribute("aria-checked"),"true");
        await panel.getByRole("button",{name:"返回 Piora",exact:true}).click();
        await open();
        const quick=dialog().locator('[data-quick-app="'+app.id+'"]');
        await quick.getByRole("button",{name:/记录.*1/}).waitFor();
        const prefix=String(index+2).padStart(2,"0")+"-"+id;
        await capture(prefix+"-today");
        await quick.getByRole("button",{name:/去填写/}).click();
        const submit=dialog().locator("[data-run-app]");
        await submit.hover();
        await submit.evaluate(el=>Promise.all(el.getAnimations().filter(a=>a instanceof CSSTransition)
          .map(a=>a.finished.catch(()=>undefined))));
        assert.ok(await submit.evaluate(el=>el.matches(":hover")));
        await capture(prefix+"-form");
        await close();
      });
    }
    const state=await api();
    assert.equal(state.apps.length,1);
    assert.equal(state.runs.length,1);
  }
};
