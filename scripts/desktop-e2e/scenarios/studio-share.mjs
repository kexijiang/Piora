import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdir, readFile } from "node:fs/promises";
import { fixtureBrowserPid, menuDialog } from "../browser-menu-dialog.mjs";
import { studioPage, narrowStudio } from "./studio.mjs";

const original = {
  title: "林老师的交稿清单", description: "资料在 D:\\私稿\\清单",
  icon: "pen",
  fields: [
    { name: "作品", kind: "text", initial: "北岸", required: true, hint: "请联系 editor@sample.invalid" },
    { name: "单价", kind: "number", initial: "35", total: false, hint: "私约单价" },
    { name: "收件人", kind: "text", initial: "reader@sample.invalid" },
  ],
  steps: [{ kind: "text", title: "生成核对单", text: "《{{作品}}》 · 每千字 {{单价}} 元" }],
};
function imported(spec, version) {
  return { name: "sample.piora.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({
    format: "piora.app", version, spec, binding: { sources: ["unknown"], project: "D:\\fixture" },
  })) };
}
export const studioShare = {
  id: "studio-share",
  scope: "Isolated development desktop with local templates and Windows native save",
  coverage: ["inspect imported fields and steps", "select one default", "review targeted hints", "reopen exact exported bytes",
    "separate template and personal app", "local execution on the reimported copy"],
  limits: ["synthetic contacts and paths", "format hints are not exhaustive", "no model or external messaging"],
  async prepare({ env }) { env.PIORA_DESKTOP_E2E_FIXED_SOURCE = "1"; },
  async run(context) {
    const { step, page } = context;
    const board = await studioPage(context);
    const { dialog, button, fill, section, api, action, capture } = board;
    const file = dialog().locator('input[type="file"]');
    const panel = dialog().locator("[data-definition-export]");
    const checks = dialog().locator("[data-sharing-hints]");
    const content = dialog().locator("[data-definition-content]");
    const save = button("下载应用文件");
    const consent = dialog().getByRole("checkbox", { name: /已核对提示的内容/ });
    const defaults = dialog().getByText(/选择要保留的默认值/);
    const check = name => panel.getByRole("checkbox", { name });
    const destination = join(context.directory, "downloads", "公开核对单.piora.json");
    const calls = [];
    page.on("request", req => {
      if (new URL(req.url()).pathname === "/api/studio" && req.method() === "POST") calls.push(req.postDataJSON().action);
    });
    let app, clean, expected;
    await step("inspect-the-import-without-running", async () => {
      await section("apps");
      const proposal = { ...original, steps: [{ kind: "agent", title: "在项目中检查", text: "核对{{作品}}\u202e",
        checks: ["node --test"] }] };
      await file.setInputFiles(imported(proposal, 2));
      await dialog().getByText(/正式运行可能涉及.*智能体.*命令执行证据/).waitFor();
      assert.match(await checks.textContent(), /步骤 1 · 不可见字符/);
      assert.match(await content.textContent(), /\\u202e/);
      assert.doesNotMatch(await content.textContent(), /unknown|fixture/);
      assert.deepEqual(calls, []);
      await capture("02-received");
      await button("稍后再说").click();
      await file.setInputFiles(imported(original, 1));
      await checks.waitFor();
      assert.match(await checks.textContent(), /名称或说明 · 本机路径/);
      assert.match(await checks.textContent(), /参数 1 · 联系方式/);
      app = await action("app.save", button("保存应用"));
      assert.deepEqual(app.spec, original);
      assert.equal(app.binding.project, undefined);
      assert.deepEqual(app.binding.sources, []);
    });
    await step("full-file-and-a-sharing-copy-have-different-content", async () => {
      await button("导出应用").click();
      assert.equal(await button("分享副本").getAttribute("aria-pressed"), "true");
      assert.equal(await checks.count(), 0);
      await button("完整定义").click();
      assert.match(await checks.textContent(), /本机路径/);
      assert.deepEqual(JSON.parse(await content.textContent()).spec, original);
      assert.ok(await save.isDisabled());
      await consent.check();
      assert.ok(await save.isEnabled());
      await capture("03-full");
      await button("分享副本").click();
      await fill("副本名称", "公开核对单");
      await defaults.click();
      await check(/收件人/).check();
      assert.match(await checks.textContent(), /参数 3 · 联系方式/);
      assert.ok(await save.isDisabled(), "previous approval does not apply to another version");
      await consent.check();
      assert.ok(await save.isEnabled());
      await check(/单价/).check();
      assert.ok(await save.isDisabled(), "changed file must be rechecked");
      await check(/收件人/).uncheck();
      assert.equal(await checks.count(), 0);
      assert.ok(await save.isEnabled());
      await capture("04-defaults");
      await narrowStudio(board, "05-narrow", 360);
      await defaults.click();
      await panel.getByText("查看文件全文", { exact: true }).click();
      await content.waitFor();
      expected = await content.textContent();
      assert.doesNotMatch(expected, /北岸|@sample|私稿|林老师|私约|binding/);
      const exported = JSON.parse(expected);
      assert.deepEqual(exported.spec.steps, original.steps);
      assert.deepEqual(exported.spec.fields.map(f => f.initial), [undefined, "35", undefined]);
      assert.equal(exported.spec.description, "");
      await capture("06-file");
    });
    await step("write-only-the-reviewed-file-and-check-the-original", async () => {
      const pid = await fixtureBrowserPid(context.getBrowser());
      await mkdir(join(context.directory, "downloads"), { recursive: true });
      await save.click();
      await menuDialog(pid, "save-export", context.directory, destination);
      await panel.waitFor({ state: "hidden" });
      const raw = await readFile(destination, "utf8");
      assert.equal(raw, expected);
      const state = await api();
      assert.equal(state.apps.length, 1);
      assert.deepEqual(state.apps[0].spec, original);
      assert.equal(state.apps[0].revision, 1);
      assert.deepEqual(calls, ["app.save"]);
    });
    await step("reimport-as-independent-app-and-run-with-just-the-approved-default", async () => {
      await section("apps");
      await file.setInputFiles(destination);
      await dialog().locator("[data-definition-review]").waitFor();
      assert.equal(await checks.count(), 0);
      clean = await action("app.save", button("保存应用"));
      assert.notEqual(app.id, clean.id);
      assert.deepEqual(clean.spec, JSON.parse(expected).spec);
      assert.equal(await dialog().getByLabel("单价", { exact: true }).inputValue(), "35");
      assert.equal(await dialog().getByLabel("作品", { exact: true }).inputValue(), "");
      assert.equal(await dialog().getByLabel("收件人", { exact: true }).inputValue(), "");
      await fill("作品", "纸船");
      await capture("07-copy");
      const task = await action("run.start", dialog().locator("[data-run-app]"));
      await dialog().locator('[data-run-state="completed"]').waitFor();
      const receipt = await api("?view=run&id=" + task.id);
      assert.equal(receipt.attempts[0].output, "《纸船》 · 每千字 35 元");
      assert.deepEqual((await api()).apps.find(item => item.id === app.id).spec, original);
      assert.deepEqual(calls, ["app.save", "app.save", "run.start"]);
      await capture("08-finished");
    });
    await step("choose-to-adjust-a-copy-without-modifying-the-app", async () => {
      await button("打开应用").click();
      await button("导出应用").click();
      await fill("副本名称", "临时核对单");
      await button("在新草稿中修改").click();
      await dialog().getByText(/正在修改独立副本/).waitFor();
      const draft = JSON.parse(await content.textContent()).spec;
      assert.equal(draft.title, "临时核对单");
      assert.ok(draft.fields.every(field => !("initial" in field)));
      assert.equal((await api()).apps.length, 2);
      assert.deepEqual(calls, ["app.save", "app.save", "run.start"]);
    });
  },
};
