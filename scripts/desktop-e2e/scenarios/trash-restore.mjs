import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const trashRestore = {
  id: "trash-restore",
  scope: "Restore a synthetic deleted chat from the desktop settings UI",
  coverage: ["restore button geometry at five widths", "restored JSONL bytes and UI confirmation"],
  limits: ["real user histories"],
  async prepare({ paths, directory, report }) {
    const id = randomUUID();
    const project = join(directory, "a fixture project with a long directory name");
    const folder = join(paths.agent, "trash", "sessions");
    const original = join(paths.agent, "sessions", "--fixture-project--", id + ".jsonl");
    const trashed = join(folder, id, "fixture.jsonl");
    const title = "A conversation with a long title to verify that the restore action remains readable";
    const timestamp = new Date().toISOString();
    const contents = [
      { type: "session", version: 3, id, cwd: project, timestamp },
      { type: "message", id: "a1000001", parentId: null, timestamp, message: { role: "user", content: "Restore this fixture.", timestamp: Date.now() } },
      { type: "session_info", id: "a1000002", parentId: "a1000001", timestamp, name: title },
    ].map(entry => JSON.stringify(entry)).join("\n") + "\n";
    await mkdir(project, { recursive: true });
    await mkdir(join(folder, id), { recursive: true });
    await writeFile(trashed, contents);
    await writeFile(join(folder, id + ".manifest.json"), JSON.stringify({ id, title, cwd: project, trashedAt: Date.now(), entries: [{ original, trashed }] }));
    await writeFile(join(directory, "trash-restore-fixture.json"), JSON.stringify({ original, contents, title }));
    report.fixture = { id, source: "synthetic deleted conversation" };
  },
  async run({ page, directory, screenshot, step }) {
    const { original, contents, title } = JSON.parse(await readFile(join(directory, "trash-restore-fixture.json"), "utf8"));
    const dialog = page.getByRole("dialog", { name: /^(Settings|设置)$/ });
    const trash = dialog.locator('[data-settings-id="trash"]');
    const row = trash.locator("article").filter({ hasText: title });
    const restore = row.getByRole("button", { name: /^(Restore|恢复)$/ });
    await step("open-recycle-bin", async () => {
      await page.getByRole("button", { name: /^(Settings|设置)$/ }).click();
      await dialog.getByTestId("settings-archived").click();
      await dialog.getByRole("button", { name: /^(Recycle Bin|Trash|回收站)$/i }).click();
      await restore.waitFor();
    });
    await step("inspect-restore-button-and-restore", async () => {
      for (const width of [1320, 1024, 700, 490, 390]) {
        await page.setViewportSize({ width, height: 850 });
        const fits = await restore.evaluate(button => {
          const box = button.getBoundingClientRect(), rowBox = button.closest("article").getBoundingClientRect();
          const text = document.createRange();
          text.selectNodeContents(button);
          const style = getComputedStyle(button);
          const required = text.getBoundingClientRect().width + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
          return box.width >= required - 1 && box.left >= rowBox.left - 1 && box.right <= Math.min(rowBox.right, innerWidth) + 1;
        });
        assert.ok(fits, "The restore label and button must fit at " + width + "px");
        if (width === 390) await screenshot("trash-restore-390.png");
      }
      await restore.click();
      await trash.getByRole("status").filter({ hasText: /Restored|已恢复/i }).waitFor();
      await row.waitFor({ state: "hidden" });
      assert.equal(await readFile(original, "utf8"), contents);
    });
  },
};
