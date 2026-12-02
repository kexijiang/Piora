import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createJiti } from "jiti";

const todos = ["排序测试 A", "排序测试 B"];

export const companionPanel = {
  id: "companion-panel",
  scope: "real development Electron companion panel, todo sorting and Turbopack clipboard route",
  coverage: ["open companion panel using keyboard shortcut", "drag a todo handle and reload the saved order", "open clipboard tab", "reload clipboard without module format errors"],
  limits: ["release packages", "model calls", "physical display hotplug", "native restart menu"],
  async prepare({ paths, env, report }) {
    const jiti = createJiti(import.meta.url);
    const { ClipboardDatabase } = await jiti.import("../../../desktop/src/clipboard-database.ts");
    const database = new ClipboardDatabase(join(paths.profile, "clipboard"));
    try {
      database.mutate({ type: "settings", value: { enabled: false } });
      database.capture({ text: "Piora companion compilation fixture" });
    } finally { database.close(); }
    report.clipboardFixture = "synthetic record; system clipboard capture disabled in isolated profile";
    const { createDefaultCompanionRuntimeState } = await jiti.import("../../../lib/companion-runtime.ts");
    const { getCompanionStorageInfo } = await jiti.import("../../../lib/companion-storage.ts");
    const { directory, dataFile } = getCompanionStorageInfo(env);
    const state = createDefaultCompanionRuntimeState();
    state.todos = todos.map((text, index) => ({ id: `todo:fixture-${index}`, text, completed: false, progress: 0, createdAt: state.updatedAt, updatedAt: state.updatedAt }));
    await mkdir(directory, { recursive: true });
    await writeFile(dataFile, JSON.stringify(state));
  },
  async run({ page, getBrowser, waitUntil, step, directory }) {
    let panel;
    const errors = [];
    await step("open-companion-panel", async () => {
      await page.keyboard.press("Control+Space");
      panel = await waitUntil(() => getBrowser().contexts().flatMap(context => context.pages())
        .find(candidate => candidate.url().includes("/desktop-companion-panel")), "companion panel window");
      panel.on("pageerror", error => errors.push(error.message));
      await panel.getByRole("tab", { name: "剪贴板", exact: true }).waitFor({ timeout: 90_000 });
    });
    await step("drag-todo-and-reload", async () => {
      const tab = panel.getByRole("tab", { name: "待办", exact: true });
      const list = panel.getByRole("region", { name: "我的待办", exact: true });
      const handles = list.getByRole("button", { name: /^排序：/ });
      await tab.click();
      await handles.nth(1).waitFor();
      const source = await handles.nth(1).locator("svg").boundingBox();
      const target = list.getByRole("article").first();
      const destination = await target.boundingBox();
      assert.ok(source && destination);
      const x = Math.round(source.x + source.width / 2);
      const startY = Math.round(source.y + source.height / 2);
      const endY = Math.round(destination.y + destination.height / 4);
      // Dispatch mouse input to Electron without Playwright intercepting HTML drag events.
      const cdp = await panel.context().newCDPSession(panel);
      try {
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y: startY });
        await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y: startY, button: "left", buttons: 1, clickCount: 1 });
        try {
          for (let movement = 1; movement <= 8; movement++) {
            const y = Math.round(startY + (endY - startY) * movement / 8);
            await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "left", buttons: 1 });
          }
          await list.locator('[data-todo-id="todo:fixture-0"][data-drop-position="before"]').waitFor({ timeout: 5_000 });
        } finally {
          await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y: endY, button: "left", buttons: 0, clickCount: 1 });
        }
      } finally { await cdp.detach(); }
      await handles.first().and(list.getByRole("button", { name: `排序：${todos[1]}`, exact: true })).waitFor({ timeout: 10_000 });
      await panel.reload({ waitUntil: "domcontentloaded" });
      await tab.click();
      await handles.nth(1).waitFor();
      assert.deepEqual(await handles.evaluateAll(buttons => buttons.map(button => button.getAttribute("aria-label"))), todos.toReversed().map(text => `排序：${text}`));
    });
    await step("open-clipboard", async () => {
      await panel.getByRole("tab", { name: "剪贴板", exact: true }).click();
      await panel.getByRole("textbox", { name: "搜索剪贴板", exact: true }).waitFor({ timeout: 90_000 });
      assert.equal(await panel.getByText("Build Error", { exact: true }).count(), 0);
      await panel.screenshot({ path: join(directory, "companion-clipboard.png") });
    });
    await step("reload-clipboard", async () => {
      await panel.reload({ waitUntil: "domcontentloaded" });
      await panel.getByRole("tab", { name: "剪贴板", exact: true }).click();
      await panel.getByRole("textbox", { name: "搜索剪贴板", exact: true }).waitFor({ timeout: 90_000 });
      assert.deepEqual(errors, []);
    });
  },
};
