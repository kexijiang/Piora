import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { chromium } from "playwright-core";
import sharp from "sharp";

const { PlaywrightPreview, safePreviewPage } = await createJiti(import.meta.url).import("./preview-playwright.ts");

test("a real background page produces two JPEG sizes, never resizes or exposes private frames", async t => {
  const browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
  t.after(() => browser.close());
  const viewport = { width: 1600, height: 900 };
  const context = await browser.newContext({ viewport });
  await context.route("**/*", route => route.fulfill({ contentType: "text/html", body:
    route.request().url().startsWith("https://embedded.test/")
      ? '<input autocomplete="one-time-code">' : '<body style="background:#653ec1"><button>Saturday</button></body>' }));
  const page = await context.newPage();
  await page.goto("https://studio.test/classes?token=private");
  let current = page;
  const view = new PlaywrightPreview(() => current);
  assert.equal(await view.inspect(), null);
  view.bind();
  const state = await view.inspect();
  assert.equal(state.host, "studio.test");
  assert.equal(state.protected, false);
  assert.doesNotMatch(JSON.stringify(state), /classes|token=private/);
  for (const [size, width] of [["card", 800], ["expanded", 1440]]) {
    const buffer = await view.frame(state.pageToken, size);
    const metadata = await sharp(buffer).metadata();
    assert.equal(metadata.format, "jpeg");
    assert.equal(metadata.width, width);
    assert.equal(metadata.height, width * 9 / 16);
    assert.deepEqual(page.viewportSize(), viewport);
  }
  assert.equal(context.pages().length, 1);
  assert.equal(await page.evaluate(() => document.activeElement.tagName), "BODY");
  await page.evaluate(() => { document.body.innerHTML += '<input type="password">'; });
  assert.equal((await view.inspect()).protected, true);
  assert.equal(await view.frame(state.pageToken, "card"), null);
  await page.goto("https://studio.test/login");
  assert.equal(await safePreviewPage(page), false);
  await page.goto("https://studio.test/classes");
  const next = await view.inspect();
  assert.equal(next.protected, false);
  assert.notEqual(next.pageToken, state.pageToken);
  assert.equal(await view.frame(state.pageToken, "expanded"), null);
  await page.evaluate(() => new Promise(resolve => {
    const child = document.createElement("iframe");
    child.src = "https://embedded.test/step";
    child.onload = () => resolve();
    document.body.append(child);
  }));
  assert.equal((await view.inspect()).protected, true);
  current = await context.newPage();
  assert.equal(await view.inspect(), null);
  assert.equal(await view.frame(next.pageToken, "card"), null);
  view.bind();
  assert.equal((await view.inspect()).protected, true);
  await current.close();
  assert.equal(await view.inspect(), null);
  view.dispose();
});
