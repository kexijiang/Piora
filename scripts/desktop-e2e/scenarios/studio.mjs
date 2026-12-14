import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { withAndroidPage } from "../../studio/android-page.mjs";
import { fixtureBrowserPid, menuDialog } from "../browser-menu-dialog.mjs";

export async function narrowStudio({page:current,dialog,capture},name,width=390) {
  const page=current();
  const cdp=await page.context().newCDPSession(page);
  try {
    await cdp.send("Emulation.setDeviceMetricsOverride",{width,height:840,deviceScaleFactor:1,mobile:false});
    await page.waitForFunction(w=>innerWidth===w,width);
    await capture(name);
    const outside=await dialog().evaluate(root=>Array.from(root.querySelectorAll("button,input,textarea,select,summary")).filter(el=>{
      if (!el.offsetWidth || el.closest("table,nav")) return false;
      const r=el.getBoundingClientRect();
      return r.left < -1 || r.right>innerWidth+1;
    }).map(el=>el.getAttribute("aria-label") || el.textContent.slice(0,60)));
    assert.deepEqual(outside,[],name);
  } finally {
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    await cdp.detach();
    await page.waitForFunction(()=>innerWidth>700);
  }
}

// The dedicated launcher opens Studio before the chat and its sidebar
// exist. Check this first page with the same controls as an in-app launch.
export async function captureStudio(page, directory, name) {
  const sizes = await page.locator("dialog[data-studio] main").evaluate(el => [el.scrollWidth,el.clientWidth]);
  await page.screenshot({ path:join(directory,name+".png"),animations:"disabled",timeout:10000 });
  assert.ok(sizes[0] <= sizes[1] + 1, name + " horizontal overflow " + JSON.stringify(sizes));
  const check=process.env.PIORA_STUDIO_A11Y;
  if (check==="strict" || check==="report") {
    const { checkStudioAccess }=await import("../studio-accessibility.mjs");
    await checkStudioAccess(page,directory,name,check==="strict");
  }
}

export async function studioPage(context) {
  // React reports reconciliation problems to the console, not pageerror.
  // The resulting duplicate DOM can outlive an otherwise successful step.
  function watchRenderer(target) {
    target.on("console", message => {
      if (message.type() === "error" && /Encountered two children with the same key|Each child in a list should have a unique|Hydration failed/i.test(message.text())) {
        context.pageErrors.push(message.text().slice(0, 400));
      }
    });
    return target;
  }
  let page = watchRenderer(context.page);
  const dialog = () => page.locator("dialog[data-studio]");
  const section = name => dialog().locator('[data-studio-section="' + name + '"]').click();
  const button = name => dialog().getByRole("button",{ name, exact: typeof name === "string" });
  const fill = (label,value) => dialog().getByLabel(label,{ exact:true }).fill(value);
  const capture = name => captureStudio(page, context.directory, name);
  const api = async (view = "") => page.evaluate(async suffix => {
    const result = await fetch("/api/studio" + suffix, { cache:"no-store" });
    if (!result.ok) throw new Error("Studio data read failed " + result.status + " " + (await result.text()).slice(0,300));
    return result.json();
  },view);
  async function open() {
    await page.locator("[data-studio-open]").click();
    await dialog().waitFor();
    await context.waitUntil(async () => {
      const error = await dialog().getByRole("alert").first().textContent({ timeout:150 }).catch(() => "");
      if (error) throw new Error(error);
      return dialog().locator("h1").isVisible();
    }, "Studio homepage");
  }
  const action = async (name, target) => {
    const response = page.waitForResponse(r => r.url().includes("/api/studio") &&
      r.request().method() === "POST" && r.request().postDataJSON()?.action === name);
    const [result] = await Promise.all([response,target.click()]);
    const value = await result.json();
    assert.ok(result.ok(), name + " " + (value.error || result.status()));
    return value;
  };
  async function make(icon) {
    await dialog().locator('[data-template="' + icon + '"]').click();
    await dialog().locator('[data-page="editor"]').waitFor();
    return action("app.save", dialog().locator("[data-save-app]"));
  }
  const board = {
    dialog, section, fill, capture, button, api, open, action, make,
    page: () => page,
    async restart(options) { page = watchRenderer(await context.restart(options)); },
  };
  await context.step("open-studio", async () => {
    // Set the locale only in this fresh profile. User-facing operations below use UI controls.
    if ((await page.locator("[data-studio-open]").getAttribute("aria-label")) !== "工作室") {
      await page.evaluate(() => localStorage.setItem("pi-locale","zh-CN"));
      await context.reload();
    }
    await open();
    await capture("01-studio");
  });
  return board;
}

const androidScenario = picker => ({
  id: picker ? "studio-android-picker" : "studio-android",
  scope: "Real Electron development UI, USB Android Chrome, isolated profile, no model",
  coverage: ["create a local review app from a template","choose permissions, pair and compare codes through UI",
    "start and answer on phone","desktop database verification","disconnect and reject the old link"],
  limits: ["LAN certificate trust","third-party models","HDC/Harmony","packaged app","device-wide actions"],
  async prepare({ env }) {
    assert.ok(process.env.PIORA_STUDIO_ADB && process.env.PIORA_STUDIO_DEVICE,"An authorized USB Android phone and ADB are required");
    if (picker) {
      assert.equal(process.platform,"win32","This scenario uses a Windows Open dialog");
      delete env.PIORA_STUDIO_ADB;
      delete env.ANDROID_HOME;
      delete env.ANDROID_SDK_ROOT;
    } else env.PIORA_STUDIO_ADB = process.env.PIORA_STUDIO_ADB;
  },
  async run(context) {
    const { step, directory } = context;
    const { dialog, section, capture, button, api, action, make } = await studioPage(context);
    let app, url;
    await step("create-review-app", async () => {
      await button("全部模板").click();
      app = await make("list");
      assert.equal(app.spec.title,"每日复盘");
      await dialog().locator("[data-run-app]").waitFor();
      await capture("02-app");
    });
    await step("choose-mobile-scope", async () => {
      await section("phone");
      await dialog().getByRole("checkbox",{ name:/每日复盘/ }).check();
      await dialog().getByRole("checkbox",{ name:/答复、暂停/ }).check();
      await dialog().getByRole("checkbox",{ name:"发起新任务" }).check();
      await capture("03-scope");
      await action("phone.start",dialog().locator("[data-start-phone]"));
      await dialog().locator("[data-phone-pin]").waitFor();
      url = await dialog().locator("[data-mobile-url]").innerText();
      if (picker) {
        const pid = await fixtureBrowserPid(context.getBrowser());
        await capture("03a-picker");
        const [result] = await Promise.all([
          action("phone.usb",dialog().locator("[data-usb-pick]")),
          menuDialog(pid,"open-adb",directory,process.env.PIORA_STUDIO_ADB),
        ]);
        assert.equal(result.forwarded,true);
      } else await action("phone.usb",dialog().locator("[data-usb-open]"));
    });
    try {
      await withAndroidPage(url,directory,async ({ has, tap, fill, shot, dimensions, evaluate }) => {
        await step("compare-desktop-and-phone-codes",async () => {
          await has("连接到电脑");
          await shot("04-android-start");
          await fill("form input",await dialog().locator("[data-phone-pin]").innerText());
          await tap("text=请求配对");
          await has("等待电脑确认");
          const challenge = await dialog().locator("[data-phone-challenge]").innerText({ timeout:15000 });
          assert.equal(challenge,await evaluate('document.querySelector(".challenge").textContent'));
          await action("phone.approve",dialog().locator("[data-approve-phone]"));
          await has("我的任务");
          await capture("05-desktop-linked");
        });
        await step("answer-mobile-task",async () => {
          await tap("text=发起任务");
          await fill("#field0","完成第三章初稿");
          await fill("#field1","时间线需要核对");
          await tap("text=开始运行");
          await has("明天只做一件事");
          await shot("06-phone-waiting");
          await fill("article textarea","核对第三章时间线");
          await tap("text=回复并继续");
          await has("已完成");
          await shot("07-phone-completed");
          const [run] = (await api()).runs;
          assert.equal(run.state,"completed");
          assert.equal(run.origin,"mobile");
          const data = await api("?view=entries&id="+app.id);
          assert.equal(data.count,1);
          assert.equal(data.rows[0].note,"明天的重点 · 核对第三章时间线");
          assert.equal(data.rows[0].values["今天的进展"],"完成第三章初稿");
          await writeFile(join(directory,"verified-mobile.json"),JSON.stringify({ dimensions,run,rows:data.rows },null,2));
        });
        await step("revoke-desktop-link",async () => {
          await action("phone.stop",dialog().locator("[data-revoke-phone]"));
          await dialog().locator('[data-phone-state="off"]').waitFor();
          await assert.rejects(fetch(url,{ signal:AbortSignal.timeout(2500) }));
          await has("已断开连接");
        });
      });
    } finally {
      if (await dialog().locator("[data-revoke-phone]").isVisible()) await action("phone.stop",dialog().locator("[data-revoke-phone]"));
    }
    await step("desktop-receipt",async () => {
      await section("tasks");
      await button(/每日复盘/).first().click();
      await dialog().locator('[data-run-state="completed"]').waitFor();
      await dialog().getByText(/明天的重点 · 核对第三章时间线/).first().waitFor();
      await capture("08-desktop-receipt");
    });
  },
});
export const studioAndroid = androidScenario(false);
export const studioAndroidPicker = androidScenario(true);

export const studio = {
  id:"studio",
  scope:"Real Electron Studio, model-free local apps, isolated profile",
  coverage:["app design, arithmetic, editing, history and data export","local note indexing and retrieval","version restore, pin and archive","browser reload","uncaught renderer errors"],
  limits:["models","USB device","packaged installs"],
  async run(context) {
    const { step } = context;
    const { dialog, section, fill, capture, button, api, action, make, open } = await studioPage(context);
    let app;
    await step("writing-ledger",async () => {
      app = await make("pen");
      await fill("作品","山海来信");
      await fill("章节","第七章 松林回响");
      await fill("字数","2400");
      await fill("千字单价","35");
      await capture("02-ledger");
      await action("run.start",dialog().locator("[data-run-app]"));
      await dialog().locator('[data-run-state="completed"]').waitFor();
      await dialog().getByText(/预估稿费 84 元/).first().waitFor();
      await capture("03-receipt");
      await button("查看整张表").click();
      await dialog().getByRole("cell",{ name:"山海来信" }).waitFor();
      await dialog().getByRole("cell",{ name:"84",exact:true }).waitFor();
      await capture("04-entries");
    });
    await step("recalculate-edit-and-export",async () => {
      await button("编辑记录").click();
      await fill("字数","2500");
      await dialog().getByText("预估稿费 · 87.5",{exact:true}).waitFor();
      await action("entry.save",button("保存记录"));
      await dialog().getByRole("cell",{ name:"87.5",exact:true }).waitFor();
      const destination = join(context.directory,"downloads");
      await mkdir(destination,{ recursive:true });
      const pid = await fixtureBrowserPid(context.getBrowser());
      async function check(file) {
        await menuDialog(pid,"save-export",context.directory,join(destination,file));
        return context.waitUntil(() => readFile(join(destination,file),"utf8").catch(() => false),"download "+file);
      }
      await button("导出表格").click();
      await button("导出 CSV").click();
      const csv = await check("写作台账.csv");
      assert.ok(csv.includes("预估稿费") && csv.includes("87.5") && csv.includes("松林回响"));
      await button("JSON").click();
      const data = JSON.parse(await check("写作台账.json"));
      assert.equal(data[0].values.预估稿费,"87.5");
      await button("导出应用").click();
      await button("完整定义").click();
      await button("下载应用文件").click();
      const raw = await check("写作台账.piora.json");
      const blueprint = JSON.parse(raw);
      assert.deepEqual(Object.keys(blueprint).sort(),["format","spec","version"]);
      assert.deepEqual(blueprint.spec,app.spec);
      assert.doesNotMatch(raw,/山海来信|松林回响|2400|2500|87\.5/);
    });
    await step("version-and-archive",async () => {
      await action("app.flag",button("固定"));
      await button("取消固定").waitFor();
      await button("编辑应用").click();
      await fill(/^应用名称/,"修订后的台账");
      const revised = await action("app.save",button("保存应用"));
      assert.equal(revised.revision,2);
      await button("版本").click();
      await button("恢复为草稿").first().click();
      const restored = await action("app.save",button("保存应用"));
      assert.equal(restored.revision,3);
      assert.equal(restored.spec.title,app.spec.title);
      await button("归档").click();
      await action("app.flag",button("确认"));
      await button("恢复应用").waitFor();
      assert.equal(await dialog().locator("[data-run-app]").count(),0);
      await action("app.flag",button("恢复应用"));
      await dialog().locator("[data-run-app]").waitFor();
      const history = await api("?view=runs&id="+app.id);
      const run = await api("?view=run&id="+history[0].id);
      assert.equal(run.app.revision,1);
      assert.equal(run.inputs.字数,"2400");
    });
    await step("local-library",async () => {
      await section("library");
      await button("添加资料").click();
      await fill("资料名称","交付说明");
      await fill("正文","渡口重逢一章的时间是腊月初八，物件是蓝色的船票。");
      await action("source.note",button("保存资料"));
      await section("library");
      await fill("输入关键词查找原文","蓝色的船票");
      await action("source.search",button("检索"));
      await button("定位原文").click();
      await dialog().locator("mark").waitFor();
      assert.match(await dialog().locator("mark").innerText(),/腊月初八/);
      await button("编辑资料").click();
      await dialog().getByRole("textbox",{ name:"正文",exact:true }).fill("渡口重逢一章的时间是腊月初九。");
      await action("source.note",button("保存资料"));
      await dialog().getByText("渡口重逢一章的时间是腊月初九。",{ exact:true }).waitFor();
      assert.equal((await api()).sources[0].revision,2);
    });
    await step("reload-and-verify",async () => {
      await context.reload();
      await open();
      assert.equal((await api("?view=entries&id=" + app.id)).count,1);
      await button(/写作台账/).first().click();
      await button("记录").click();
      await dialog().getByRole("cell",{ name:"山海来信" }).waitFor();
      await dialog().getByRole("cell",{ name:"87.5",exact:true }).waitFor();
      await capture("05-reload");
    });
    await step("import-preview-only", async () => {
      await section("apps");
      await dialog().locator('input[type="file"]').setInputFiles(join(context.directory,"downloads","写作台账.piora.json"));
      await dialog().getByText(/导入只包含表单/).waitFor();
      assert.equal((await api()).apps.length,1);
      const copy = await action("app.save",button("保存应用"));
      assert.notEqual(copy.id,app.id);
      assert.equal(copy.revision,1);
      assert.equal((await api("?view=entries&id="+copy.id)).count,0);
      assert.equal((await api()).runs.length,1);
    });
  },
};
