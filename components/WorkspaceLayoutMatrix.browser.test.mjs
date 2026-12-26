import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { bundleLayout } from "../scripts/testing/layout-bundle.mjs";
import { workspaceFixture } from "../scripts/testing/workspace-layout-fixture.mjs";

const root = path.resolve(import.meta.dirname, "..");
const captures = path.join(root, ".verification/workspace-layout-matrix");
const widths = [1280, 1024, 900, 760, 720, 700, 640, 520, 420, 380];
const sizes = [600, 800, 1080].flatMap((height,i) =>
  (i === 1 ? widths.toReversed() : widths).map(width => ({ width, height })));
for (const width of [381,421,521,641,701,721,740,741,761,1439,1440,1280]) sizes.push({width,height:800});

test("workspace, room and modal layouts survive repeated width and height changes", {timeout: 300000}, async t => {
  const build = await mkdtemp(path.join(tmpdir(), "piora-workspace-layout-"));
  t.after(() => rm(build, {recursive:true,force:true}));
  await bundleLayout(build, workspaceFixture);
  await mkdir(captures, {recursive:true});
  const css = await readFile(path.join(root, "node_modules/tailwindcss/preflight.css"), "utf8")
    + (await readFile(path.join(root, "app/globals.css"), "utf8")).replace(/^@import.*$/gm,"");
  const browser = await chromium.launch({channel:process.platform === "win32" ? "msedge" : "chromium", headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage({ locale:"zh-CN", reducedMotion:"reduce" });
  const errors = [];
  page.on("pageerror", e => { errors.push(e.message); t.diagnostic(e.stack); });
  page.setDefaultTimeout(12000);
  await page.addInitScript(() => localStorage.setItem("pi-locale", location.search === "?en" ? "en" : "zh-CN"));
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== "layout.test") return route.abort();
    if (url.pathname.endsWith(".js")) return route.fulfill({
      contentType:"text/javascript",path:path.join(build,path.basename(url.pathname)),
    });
    if (url.pathname.startsWith("/fonts/")) return route.fulfill({path:path.join(root,"public",url.pathname)});
    return route.fulfill({contentType:"text/html", body:`<!doctype html><html><meta charset="utf-8">
      <style>${css} *{transition:none!important;animation:none!important}</style>
      <div id="root"></div><script src="/bundle.js"></script></html>`});
  });
  const open = async view => {
    await page.goto("http://layout.test/" + view);
    await page.waitForSelector("#root > *");
    await page.evaluate(() => document.fonts.ready);
  };
  const show = (left,right) => page.evaluate(panels => window.showPanels(panels), {left,right});
  const sweep = async (name,selectors,prepare) => {
    for (const size of sizes) {
      await page.setViewportSize(size);
      if (prepare) await prepare(size);
      const faults = await page.evaluate(async ({name,selectors}) => {
        // Settle React, ResizeObserver and the suggestion bar's measurement pass.
        for (let i=0;i<3;i++) await new Promise(requestAnimationFrame);
        const failures = [];
        const html = document.documentElement;
        if (html.scrollWidth > html.clientWidth) failures.push("document overflow");
        for (const selector of selectors) {
          const el = document.querySelector(selector);
          const r = el?.getBoundingClientRect();
          if (!r?.width || !r.height || r.left < -1 || r.top < -1 || r.bottom > innerHeight+1 || r.right > innerWidth+1)
            failures.push(selector+" out of bounds "+JSON.stringify(r));
          if (el && el.scrollWidth > el.clientWidth+1)
            failures.push(selector+" overflows "+el.scrollWidth+"/"+el.clientWidth);
        }
        if (name === "chat") {
          const row = document.querySelector("." + window.classes.options);
          if (!row || row.scrollWidth > row.clientWidth+1 ||
              new Set(Array.from(row.children, el => el.offsetTop)).size !== 1) failures.push("suggestions wrap");
        }
        if (name === "create") {
          const grid = document.querySelector("." + window.classes.createColumns);
          const [left,right] = Array.from(grid.children, el => el.getBoundingClientRect());
          if (Math.abs(left.width-right.width)>1 ||
              (innerWidth>740 ? Math.abs(left.top-right.top)>1 : right.top<left.bottom-1)) failures.push("uneven fields");
        }
        if (name === "left" || name === "right") {
          const el = document.querySelector(selectors[0]);
          if (!el || el.clientHeight < innerHeight-30 || el.firstElementChild.clientHeight < el.clientHeight-2)
            failures.push("panel height did not recover");
        }
        return failures;
      }, {name,selectors});
      const label = name+"-"+size.width+"x"+size.height;
      await page.screenshot({path:path.join(captures,label+".png")});
      assert.deepEqual(faults,[],label);
    }
  };

  await open("chat");
  const input = ".workspace-main textarea";
  const trigger = ".workspace-main .model-settings-trigger:not([data-permission-trigger])";
  await page.locator(trigger).first().waitFor();
  await sweep("chat",[".workspace-main","#choices",input,trigger], size => show(size.width>=900,false));
  await sweep("model",[".model-settings-popover"], async () => {
    if (!await page.locator(".model-settings-popover").isVisible()) await page.locator(trigger).first().click();
    await page.locator(".model-settings-popover").waitFor();
  });
  await page.locator(".model-settings-search input").press("Escape");
  await page.locator(".model-settings-popover").waitFor({state:"hidden"});
  const sidebar = page.locator(".sidebar-container");
  const right = page.locator(".right-panel-container");
  const changePanels = async (left,openRight) => {
    await show(left,openRight);
    await page.locator(left ? ".sidebar-open" : ".sidebar-closed").waitFor({state:"attached"});
    await page.locator(openRight ? ".right-panel-open" : ".right-panel-closed").waitFor({state:"attached"});
  };
  for (const width of [1441,1440,1439,960,641,1439,1440]) {
    await page.setViewportSize({width,height:640});
    for (const openRight of [true,false]) {
      await changePanels(true,openRight);
      const split = openRight && width >= 1440;
      await page.waitForFunction(min => document.querySelector(".app-shell")
        .style.getPropertyValue("--workspace-min-width") === min, split ? "260px" : "640px");
      const bounds = await page.evaluate(() => {
        const shell = document.querySelector(".app-shell");
        const main = document.querySelector(".workspace-main").getBoundingClientRect();
        const panel = document.querySelector(".right-panel-container");
        const rect = panel.getBoundingClientRect();
        return {edge:shell.getBoundingClientRect().right-parseFloat(getComputedStyle(shell).paddingRight),
          main:main.right,left:rect.left,right:rect.right,width:rect.width,overlay:getComputedStyle(panel).position==="absolute"};
      });
      const label = JSON.stringify({width,openRight,bounds});
      assert.equal(bounds.overlay,width<1440,label);
      if (!split) assert.ok(Math.abs(bounds.main-bounds.edge)<=1,label);
      else assert.ok(bounds.main<=bounds.left,label);
      if (!openRight) assert.ok(bounds.left>=bounds.edge-1,label);
      else {
        assert.ok(Math.abs(bounds.right-(split ? bounds.edge : width))<=1,label);
        assert.equal(bounds.width,560,label);
      }
    }
  }
  // Save and restore the preference at the same viewport width.
  await page.setViewportSize({width:1280,height:480});
  await changePanels(true,false);
  const handle = page.getByRole("separator",{name:"Resize sidebar"});
  await handle.press("End");
  const preference = await page.evaluate(() => localStorage.getItem("pi-sidebar-width"));
  const clipped = [];
  // With a wide saved project sidebar the document itself never overflows:
  // the shell can clip the right edge of the conversation and its send button.
  for (const width of [1280,1024,960,959,900,820,819,760,700,641,640,641,819,960,1280]) {
    await page.setViewportSize({width,height:480});
    const bounds = await page.evaluate(async () => {
      for (let i=0; i<4; i++) await new Promise(requestAnimationFrame);
      const shell = document.querySelector(".app-shell");
      const main = document.querySelector(".workspace-main").getBoundingClientRect();
      const editor = document.querySelector(".workspace-main textarea").getBoundingClientRect();
      const padding = parseFloat(getComputedStyle(shell).paddingRight);
      return {right:main.right, editor:editor.right, available:innerWidth-padding};
    });
    if (Math.abs(bounds.right-bounds.available)>1 || bounds.editor>bounds.available+1) {
      clipped.push({width,...bounds});
      await page.screenshot({path:path.join(captures,"sidebar-clipped-"+width+".png")});
    } else if ([641,960,1280].includes(width)) {
      await page.screenshot({path:path.join(captures,"sidebar-restored-"+width+".png")});
    }
  }
  assert.deepEqual(clipped,[]);
  assert.equal(await page.evaluate(() => localStorage.getItem("pi-sidebar-width")),preference);
  assert.equal(await sidebar.evaluate(el => el.offsetWidth),Number(preference));
  await handle.press("Enter");
  await sweep("left",[".sidebar-container","[aria-label='群聊']"], () => changePanels(true,false));
  const title = sidebar.locator("strong").first();
  assert.equal(await title.getAttribute("title"),await title.innerText());
  await sweep("right",[".right-panel-container",".right-panel-container > div",".right-panel-container [role=tablist]"], () => changePanels(false,true));
  // A panel hidden during a height change must recover without a second resize.
  for (const panel of [sidebar,right]) {
    await changePanels(false,false);
    await page.setViewportSize({width:760,height:600});
    await page.setViewportSize({width:1280,height:1080});
    await changePanels(panel===sidebar,panel===right);
    await page.waitForFunction(el => el.clientHeight >= innerHeight-30, await panel.elementHandle());
  }

  await open("approve");
  await sweep("approval",["[role=dialog]",".extension-prompt-body",".extension-prompt-button"]);
  for (const locale of ["zh-CN","en"]) {
    if (locale === "en") await open("approve?en");
    const dialog = page.getByRole("dialog");
    const actions = dialog.getByRole("button");
    assert.equal(await actions.count(),3);
    for (const [width,height,font] of [[320,480,20],[480,320,20],[360,320,24],[640,360,24],[900,640,32],[1024,600,48],[320,480,48]]) {
      await page.setViewportSize({width,height});
      await page.evaluate(px => { document.documentElement.style.fontSize = px+"px"; },font);
      await dialog.evaluate(el => {el.scrollTop=0;});
      const label = "approval-"+locale+"-"+width+"x"+height+"-"+font;
      await page.screenshot({path:path.join(captures,label+".png")});
      assert.ok(await dialog.evaluate(el => {
        const r = el.getBoundingClientRect();
        return r.top>=0 && r.bottom<=innerHeight+1 && r.left>=0 && r.right<=innerWidth+1 &&
          el.scrollWidth<=el.clientWidth+1;
      }),label);
      // Verify all choices are reachable without granting any tool permission.
      for (const action of await actions.all()) await action.click({trial:true,timeout:5000});
    }
  }
  await open("empty");
  await show(true,false);
  const empty = "." + await page.evaluate(() => window.classes.empty);
  await page.locator(empty).waitFor();
  await sweep("empty",[".sidebar-container",empty]);
  await page.locator(empty).click();
  await page.getByRole("button",{name:"高级建群"}).click();
  await page.locator("#room-create-title").waitFor();
  await sweep("create",["[aria-labelledby=room-create-title]","#room-create-title","[role=dialog] footer"]);
  await open("room");
  const members = page.locator(".room-workspace-header").getByRole("button",{name:"成员",exact:true});
  await members.click();
  await page.locator(".room-workspace-details").waitFor();
  await sweep("members",[".room-workspace-header",".room-workspace-details",".room-workspace-details h2"]);
  assert.deepEqual(errors,[]);
});
