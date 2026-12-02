import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright-core";

const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");

test("wide workspace cards leave the same inset below the desktop titlebar as above the window bottom", async t => {
  const executablePath = process.env.PIORA_TEST_BROWSER_EXECUTABLE;
  const browser = await chromium.launch({
    channel: process.platform === "win32" ? "msedge" : "chromium",
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  // Fixed fixture uses the shell, titlebar, navigation, chat, and file panel
  // selectors from AppShell without booting a desktop session.
  await page.setContent(`
    <div class="app-shell desktop-chrome" style="display:flex;height:100dvh;overflow:hidden">
      <header class="desktop-titlebar"></header>
      <aside class="sidebar-container sidebar-open"></aside>
      <main class="workspace-main" style="flex:1"></main>
      <aside class="right-panel-container right-panel-open"></aside>
    </div>`);
  await page.addStyleTag({ content: css.replace(/^@import "tailwindcss" .*;$/m, "") });

  async function gaps() {
    return page.evaluate(() => {
      const shell = document.querySelector(".app-shell").getBoundingClientRect();
      const header = document.querySelector(".desktop-titlebar");
      const contentTop = getComputedStyle(header).display === "none"
        ? shell.top : header.getBoundingClientRect().bottom;
      return [...document.querySelectorAll(".sidebar-container, .workspace-main, .right-panel-container")].map(card => {
        const rect = card.getBoundingClientRect();
        return [rect.top - contentTop, shell.bottom - rect.bottom];
      });
    });
  }

  await page.setViewportSize({ width: 1700, height: 850 });
  assert.deepEqual(await gaps(), [[8, 8], [8, 8], [8, 8]], "wide desktop titlebar does not consume the top inset");

  await page.setViewportSize({ width: 1280, height: 850 });
  assert.deepEqual(await gaps(), [[8, 8], [8, 8], [0, 0]], "floating chat retains its inset without moving the overlay");

  await page.setViewportSize({ width: 959, height: 850 });
  assert.deepEqual(await gaps(), [[0, 0], [0, 0], [0, 0]], "compact desktop remains flush to the titlebar");

  await page.setViewportSize({ width: 1700, height: 850 });
  await page.locator(".app-shell").evaluate(shell => shell.classList.remove("desktop-chrome"));
  assert.deepEqual(await gaps(), [[8, 8], [8, 8], [8, 8]], "wide browser layout is unchanged");
});
