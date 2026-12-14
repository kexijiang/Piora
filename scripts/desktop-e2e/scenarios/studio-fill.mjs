import assert from "node:assert/strict";
import { captureTurn, studioProject } from "./studio-flow.mjs";
import { narrowStudio, studioPage } from "./studio.mjs";

let fixture;
const original = "《北岸》的校样请在周三送到，核对后我会更新《北岸》。";
export const studioFill = {
  id: "studio-fill",
  scope: "Desktop chat, local template editor and runner using a synthetic one-turn chat",
  coverage: ["selection by keyboard", "repeated terms", "local-only sample inputs", "no implicit row reads",
    "draft review", "actual template run", "narrow window"],
  limits: ["no remote model", "local test data only"],
  async prepare(context) {
    fixture = await studioProject(context, { question: "请写一条交稿通知", reply: original });
  },
  async run(context) {
    const { step, page } = context;
    const board = await studioPage(context);
    const { dialog, button, fill, capture, action, api } = board;
    const area = dialog().getByRole("textbox", { name: "模板原文", exact: true });
    const view = dialog().locator("[data-fill-preview]");
    const saved = [];
    page.on("request", req => {
      if (req.method() === "POST" && new URL(req.url()).pathname === "/api/studio") saved.push(req.postDataJSON());
    });
    async function select(literal) {
      const text = await area.inputValue();
      const pos = text.indexOf(literal);
      assert.ok(pos >= 0);
      await area.focus();
      await page.keyboard.press("Control+Home");
      for (let i = 0; i < pos; i++) await page.keyboard.press("ArrowRight");
      for (let i = 0; i < literal.length; i++) await page.keyboard.press("Shift+ArrowRight");
      assert.equal(await area.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), literal);
    }
    async function mark(name) {
      await fill("参数名称", name);
      await button("设为参数").click();
      await dialog().getByLabel("试填 " + name, { exact: true }).waitFor();
    }
    await step("reject-an-unmarked-slot-in-a-pasted-original", async () => {
      await button("填空模板").click();
      await area.fill("写给编辑：{{@rows}}");
      await select("编辑");
      await mark("收件人");
      await dialog().getByText(/原文中还有双大括号/).waitFor();
      assert.ok(await button("检查应用草稿").isDisabled());
      await button("移除参数 收件人").click();
      assert.ok(await area.isEditable());
      await button("返回").click();
      assert.equal(saved.length, 0);
    });
    await step("review-text-directly-from-a-chat-and-mark-one-occurrence", async () => {
      await captureTurn(board, fixture);
      await button("用提问做模板").click();
      assert.equal(await area.inputValue(), fixture.question);
      await button("返回").click();
      await button("用回复做模板").click();
      assert.equal(await area.inputValue(), original);
      await select("北岸");
      const same = dialog().getByRole("checkbox", { name: "同步替换相同文字，共 2 处" });
      assert.ok(await same.isChecked());
      await same.uncheck();
      await mark("作品");
      assert.equal(await view.textContent(), original.replace("北岸", "〈作品〉"));
      await select("北岸");
      await page.keyboard.press("Backspace");
      await dialog().getByText(/已保留原文/).waitFor();
      assert.equal(await area.inputValue(), original);
      assert.equal(await view.textContent(), original.replace("北岸", "〈作品〉"));
      await button("移除参数 作品").click();
      assert.equal(await view.textContent(), original);
    });
    await step("mark-both-repetitions-and-try-another-date", async () => {
      await select("北岸");
      await fill("参数名称", "作品");
      await capture("02-mark");
      await dialog().getByLabel("参数名称", { exact: true }).press("Enter");
      await fill("试填 作品", "星河");
      assert.equal(await view.textContent(), original.replaceAll("北岸", "星河"));
      await area.press("Control+Home");
      await page.keyboard.insertText("提醒：");
      assert.equal(await view.textContent(), "提醒：" + original.replaceAll("北岸", "星河"));
      await area.press("Control+Home");
      for (let i = 0; i < 3; i++) await page.keyboard.press("Delete");
      assert.equal(await view.textContent(), original.replaceAll("北岸", "星河"));
      await select("周三");
      await fill("参数名称", "作品");
      assert.ok(await button("设为参数").isDisabled());
      await mark("交期");
      await fill("试填 交期", "周六");
      await fill("模板名称", "交稿通知");
      const sample = original.replaceAll("北岸", "星河").replace("周三", "周六");
      assert.equal(await view.textContent(), sample);
      assert.equal(await view.locator("mark").count(), 3);
      await button("交给模型").click();
      await dialog().getByText(/保存后每次运行会把填好的正文/).waitFor();
      await button("只替换文字").click();
      await capture("03-sample");
      await narrowStudio(board, "04-narrow");
      await button("检查应用草稿").click();
      await button("稍后再说").click();
      assert.equal(await view.textContent(), sample, "the temporary sample belongs to the previous navigation entry");
      await button("检查应用草稿").click();
      await dialog().locator("[data-save-app]").waitFor();
      assert.equal(saved.length, 0, "review and sample entry must be wholly local");
      await capture("05-draft");
    });
    await step("save-a-clean-template-then-run-it-with-fresh-values", async () => {
      const app = await action("app.save", dialog().locator("[data-save-app]"));
      assert.equal(app.spec.title, "交稿通知");
      assert.equal(app.binding.sourceSession, fixture.id);
      assert.deepEqual(app.spec.fields, [{ name: "作品", kind: "text", required: true }, { name: "交期", kind: "text", required: true }]);
      assert.deepEqual(app.spec.steps.map(s => [s.kind, s.text]), [["text", "《{{作品}}》的校样请在{{交期}}送到，核对后我会更新《{{作品}}》。"]]);
      assert.doesNotMatch(JSON.stringify(saved), /原文|周三|周六|北岸|星河|PRIVATE_METADATA/);
      assert.equal(await dialog().getByLabel("作品", { exact: true }).inputValue(), "");
      assert.equal(await dialog().getByLabel("交期", { exact: true }).inputValue(), "");
      await fill("作品", "纸船");
      await fill("交期", "周一");
      const run = await action("run.start", dialog().locator("[data-run-app]"));
      await dialog().locator('[data-run-state="completed"]').waitFor();
      const detail = await api("?view=run&id=" + run.id);
      const actual = original.replaceAll("北岸", "纸船").replace("周三", "周一");
      assert.equal(detail.attempts.length, 1);
      assert.equal(detail.attempts[0].output, actual);
      assert.deepEqual(detail.attempts[0].proofs.map(p => p.kind), ["local"]);
      assert.deepEqual(saved.map(r => r.action), ["app.save", "run.start"]);
      assert.ok((await dialog().innerText()).includes(actual));
      await capture("06-result");
    });
  },
};
