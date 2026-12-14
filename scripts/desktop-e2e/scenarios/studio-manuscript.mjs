import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fixtureBrowserPid, menuDialog } from "../browser-menu-dialog.mjs";
import { narrowStudio, studioPage } from "./studio.mjs";

const example = fileURLToPath(new URL("../../../docs/studio/examples/manuscript.piora.json", import.meta.url));

export const studioManuscript = {
  id: "studio-manuscript",
  scope: "Windows development desktop, the published local example, no model",
  coverage: ["preview the built-in version", "check field rules before saving and reject invalid counts and rates", "import the documented file without running it", "restart before giving the missing-word plan",
    "edit the live fee without rewriting the original receipt", "run both length boundaries",
    "only put open titles on Today", "export the definition independently of the three entries"],
  limits: ["synthetic stories", "no actual submission or billing", "not an installed package"],
  async prepare({ env }) { env.PIORA_DESKTOP_E2E_FIXED_SOURCE = "1"; },
  async run(context) {
    const board = await studioPage(context);
    const { api, dialog, button, fill, action, capture, section } = board;
    const { step, directory } = context;
    const raw = (await readFile(example, "utf8")).trimEnd();
    const { spec } = JSON.parse(raw);
    const today = (await api()).today.date;
    const entries = () => api("?view=entries&id=" + app.id);
    const run = id => api("?view=run&id=" + id);
    const state = key => dialog().locator('[data-run-state="' + key + '"]').waitFor();
    const input = name => dialog().getByLabel(name, { exact: true });
    const plan = "补一段女儿在桥头认出父亲的车。";
    let app, short, receipt;
    async function prepare(title, size, status) {
      await fill("篇名", title);
      await fill("交稿日", today);
      await fill("目标字数", "8000");
      await fill("现稿字数", size);
      await fill("千字单价", "35");
      await input("进度").selectOption(status);
    }
    const start = () => action("run.start", dialog().locator("[data-run-app]"));
    await step("try-the-built-in-story-template-without-saving", async () => {
      await button("全部模板").click();
      await button("本地即可").click();
      const tile = dialog().locator('[data-template="story"]');
      await tile.scrollIntoViewIfNeeded();
      assert.match(await tile.textContent(), /短篇交稿簿/);
      await capture("01b-built-in");
      await tile.click();
      const fieldSettings = button("参数设置 现稿字数");
      await fieldSettings.click();
      const integral = dialog().getByRole("checkbox", {name: "只允许整数"});
      const unsigned = dialog().getByRole("checkbox", {name: "不允许负数"});
      assert(await integral.isChecked());
      assert(await unsigned.isChecked());
      await integral.uncheck();
      assert.equal(await integral.isChecked(), false);
      assert(await unsigned.isChecked());
      await integral.check();
      await fieldSettings.click();
      await dialog().locator("[data-preview-flow]").click();
      const trial = dialog().locator("[data-trial]");
      for (const [name, value] of Object.entries({
        篇名: "先试一篇", 交稿日: today, 目标字数: "8000", 现稿字数: "8000", 千字单价: "35",
      })) await trial.getByLabel(name, { exact: true }).fill(value);
      await button("查看推演").click();
      await trial.locator('[data-trial-detail="9"]').waitFor();
      const text = await trial.locator("[data-trial-output]").textContent();
      assert.match(text, /字数正好达到目标/);
      assert.match(text, /280 元/);
      const reading = trial.getByRole("group", { name: "阅读方式" });
      const output = trial.locator("[data-trial-output]");
      assert.equal(await output.locator("strong").filter({ hasText: "280 元" }).count(), 1);
      await reading.getByRole("button", {name:"原文"}).click();
      assert.match(await output.textContent(), /^## 《先试一篇》[\s\S]*\*\*280 元\*\*/);
      await reading.getByRole("button", {name:"排版"}).click();
      assert.equal(await output.textContent(), text);
      await capture("01c-trial");
      await button("关闭试跑预览").click();
      await trial.waitFor({ state: "hidden" });
      await button("稍后再说").click();
      const fresh = await api();
      assert.equal(fresh.apps.length, 0);
      assert.equal(fresh.runs.length, 0);
    });
    await step("import-and-check-local-scope", async () => {
      await section("apps");
      await dialog().locator('input[type="file"]').setInputFiles(example);
      await dialog().locator("[data-definition-review]").waitFor();
      assert.equal((await api()).apps.length, 0);
      assert(spec.steps.every(s => ["calculate", "confirm", "text", "record", "report"].includes(s.kind)));
      assert.equal(spec.fields.length, 6);
      assert.equal(spec.steps.length, 9);
      assert.equal(await dialog().locator("[data-sharing-hints]").count(), 0);
      await capture("02-review");
      app = await action("app.save", button("保存应用"));
      assert.deepEqual(app.spec, spec);
      assert.equal(app.binding.project, undefined);
      assert.deepEqual(app.binding.sources, []);
      assert.equal((await api()).runs.length, 0);
      assert.equal((await entries()).count, 0);
    });
    await step("fix-invalid-counts-before-starting", async () => {
      await prepare("桥下的灯", "7600.5", "写作中");
      await fill("千字单价", "-35");
      const words = input("现稿字数"), price = input("千字单价");
      for (const [field, message] of [[words, "现稿字数 · 请填写整数"], [price, "千字单价 · 请填写 0 或正数"]]) {
        await dialog().getByText(message, {exact:true}).waitFor();
        assert.equal(await field.getAttribute("aria-invalid"), "true");
        assert.equal(await field.evaluate(node=>node.validationMessage), message);
      }
      await words.scrollIntoViewIfNeeded();
      await capture("02b-input-rules");
      await dialog().locator("[data-run-app]").click();
      assert(await words.evaluate(node=>node === document.activeElement));
      await fill("现稿字数", "7600");
      await fill("千字单价", "35");
      assert(await words.evaluate(node=>node.validity.valid));
      assert(await price.evaluate(node=>node.validity.valid));
      assert.equal((await api()).runs.length,0);
      assert.equal((await entries()).count,0);
    });
    await step("pause-before-recording-an-underlength-draft", async () => {
      await capture("03-draft");
      await narrowStudio(board, "04-narrow");
      short = await start();
      await state("waiting");
      await dialog().getByText(/还差 400 字/).first().waitFor();
      assert.equal((await entries()).count, 0);
      assert.equal((await run(short.id)).attempts[1].output, "266");
      await capture("05-question");
    });
    await step("restart-and-continue-the-same-entry", async () => {
      await board.restart();
      await board.open();
      await section("tasks");
      await dialog().locator('[data-studio-run="' + short.id + '"]').click();
      await state("waiting");
      await fill("你的答复", plan);
      await action("run.control", button("提交并继续"));
      await state("completed");
      receipt = await run(short.id);
      assert.deepEqual(receipt.attempts.map(a => a.state),
        ["done", "done", "done", "done", "skipped", "skipped", "skipped", "done", "done"]);
      assert.equal(receipt.attempts[2].proofs[0].kind, "human");
      assert(receipt.attempts.at(-1).output.includes(plan));
      assert(receipt.attempts.at(-1).output.includes("266 元"));
      assert.equal((await entries()).count, 1);
      await capture("06-receipt");
    });
    await step("recalculate-the-row-and-keep-the-execution-receipt", async () => {
      await button("查看本次记录").click();
      await button("编辑记录").click();
      await fill("现稿字数", "8400");
      await input("进度").selectOption("已结清");
      await dialog().getByText("预估稿费 · 294", { exact: true }).waitFor();
      await action("entry.save", button("保存记录"));
      await dialog().getByText(/记录有过变动/).waitFor();
      await dialog().getByText("294", { exact: true }).waitFor();
      const rows = await entries();
      assert.equal(rows.count, 1);
      assert.equal(rows.rows[0].runId, short.id);
      assert.equal(rows.rows[0].values.预估稿费, "294");
      assert(rows.rows[0].note.includes(plan));
      await capture("07-edited");
      await button("查看原任务").click();
      await state("completed");
      await dialog().getByText(/266 元/).first().waitFor();
      assert.deepEqual(await run(short.id), receipt);
    });
    await step("no-question-at-or-over-target", async () => {
      for (const [title, size, delta, fee, text] of [
        ["最后一班船", "8000", "0", "280", "字数正好达到目标"],
        ["天台上的信", "8200", "-200", "287", "比目标多 200 字"],
      ]) {
        await button("打开应用").click();
        await prepare(title, size, "待交稿");
        const task = await start();
        await state("completed");
        const result = await run(task.id);
        assert.equal(result.attempts[0].output, delta);
        assert.equal(result.attempts[1].output, fee);
        assert.equal(result.attempts[2].state, "skipped");
        assert(result.attempts.at(-1).output.includes(text));
        assert(!result.attempts.at(-1).output.includes(plan));
      }
      assert.equal((await entries()).count, 3);
      await capture("08-excess");
      await button("查看整张表").click();
      await dialog().getByRole("cell", { name: "天台上的信", exact: true }).waitFor();
      const dates = dialog().getByRole("cell",{name:today,exact:true});
      assert.equal(await dates.count(),3);
      assert(await dates.evaluateAll(cells=>cells.every(cell=>{
        const range=document.createRange();
        range.selectNodeContents(cell.firstElementChild);
        return range.getClientRects().length===1;
      })));
      await capture("09-entries");
    });
    await step("show-unsettled-stories-on-today", async () => {
      await button("日历").click();
      await button("在今天显示").click();
      const options = dialog().locator("[data-calendar-settings]");
      await options.getByLabel("显示标题").selectOption("篇名");
      await options.getByLabel("完成状态列").selectOption("进度");
      await options.getByLabel("完成后隐藏").selectOption("已结清");
      await action("agenda.set", button("保存日程设置"));
      await button("日程设置").waitFor();
      await section("today");
      const agenda = dialog().locator("[data-studio-agenda]");
      for (const title of ["最后一班船", "天台上的信"]) await agenda.getByText(title, { exact: true }).waitFor();
      assert.equal((await api("?view=agenda")).counts.today, 2);
      assert.doesNotMatch(await dialog().innerText(), /桥下的灯|女儿|8400|千字单价/);
      await capture("10-today");
    });
    await step("return-a-clean-copy-of-the-entire-example", async () => {
      await section("tasks");
      await dialog().locator('[data-studio-run="' + short.id + '"]').click();
      await button("打开应用").click();
      await button("导出应用").click();
      await button("完整定义").click();
      const destination = join(directory, "downloads", "短篇交稿簿.piora.json");
      const pid = await fixtureBrowserPid(context.getBrowser());
      await mkdir(join(directory, "downloads"), { recursive: true });
      await button("下载应用文件").click();
      await menuDialog(pid, "save-export", directory, destination);
      await dialog().locator("[data-definition-export]").waitFor({ state: "hidden" });
      const actual = await readFile(destination, "utf8");
      assert.deepEqual(JSON.parse(actual), JSON.parse(raw));
      assert.doesNotMatch(actual, /桥下的灯|最后一班船|天台上的信|先试一篇|女儿|8400|7600/);
      const current = await api();
      assert.equal(current.apps.length, 1);
      assert.equal(current.runs.length, 3);
      assert.equal(current.rules.length, 0);
      assert.equal((await api("?view=usage&days=30")).totals.records, 0);
    });
  },
};
