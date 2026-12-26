import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";
import { bundleLayout } from "../scripts/testing/layout-bundle.mjs";

const repo = path.resolve(import.meta.dirname, "..");
const artifacts = path.join(repo, ".verification/settings-layout-matrix");
const widths = [1280, 1024, 900, 761, 760, 720, 700, 640, 521, 520, 420, 380];
const heights = [600, 800, 1080];
// Set PIORA_SETTINGS_LAYOUT_EXTENDED=1 for the full multilingual font/size sweep.
const extended = process.env.PIORA_SETTINGS_LAYOUT_EXTENDED === "1";
const stressCases = extended ? [
  [320, 480], [360, 480], [519, 600], [520, 600], [521, 600], [599, 480], [600, 480], [601, 480],
  [759, 480], [760, 480], [761, 480], [1024, 480], [1920, 1080], [2560, 1440],
] : [[320, 480], [1920, 1080]];

// Keep real CSS Modules and the settings portal. Only the data sources are fixtures.
const entry = `
    import { createRoot } from "react-dom/client";
    import { useState } from "react";
    import { I18nProvider, useI18n } from "@/hooks/useI18n";
    import { useFontPreferences } from "@/hooks/useFontPreferences";
    import { SettingsDialog } from "@/components/SettingsDialog";
    import { SkillsConfig } from "@/components/SkillsConfig";
    import { AutomationPanel } from "@/components/AutomationPanel";
    import { ExtensionsConfig } from "@/components/ExtensionsConfig";
    import tasks from "@/components/AutomationPanel.module.css";
    import skills from "@/components/skills/Skills.module.css";
    import extensions from "@/components/settings/EmbeddedSettingsPage.module.css";
    window.layoutClasses = { tasks, skills, extensions };
    function App() {
      window.setLocale = useI18n().setLocale;
      window.setSize = useFontPreferences().setSize;
      const [key, select] = useState("automations");
      return <SettingsDialog open onClose={() => {}} activeKey={key} onActiveKeyChange={select}
        desktop={{available:false}} conversation={{}} modelCwd="/workspace"
        sections={{
          skills: <SkillsConfig embedded cwd="/workspace" onClose={() => {}} />,
          automations: <AutomationPanel embedded cwd="/workspace" sessionId="review" sessionName="代码审查" />,
          extensions: <ExtensionsConfig cwd="/workspace" />
        }} />;
    }
    createRoot(document.getElementById("root")).render(<I18nProvider><App /></I18nProvider>);`;

const longName = "workspace-release-notes-and-architecture-review-2026";
const automation = {
  id: "check", version: 1, kind: "heartbeat", name: "合并请求状态跟踪", prompt: "检查合并情况。",
  status: "ACTIVE", timezone: "Asia/Shanghai", rrule: "RRULE:FREQ=MINUTELY;INTERVAL=5",
  target: { type: "session", sessionId: "review", sessionName: "代码审查" },
  nextRunAt: 1796083500000, running: false,
};
const sources = [
  { id: "clawhub", name: "ClawHub", kind: "clawhub", url: "https://clawhub.ai", builtin: true },
  { id: "studio", name: "项目技能库", kind: "git", url: "https://example.org/studio/" + longName + ".git" },
].map(item => ({ ...item, enabled: true, state: "ready" }));
const items = ["API Review", "Release Notes", "UI Audit", longName].map((name, i) => ({
  name, sourceId: "clawhub", publisher: "Studio", id: "skill" + i,
  description: ["检查接口字段和向后兼容性。", "根据合并记录编写版本说明。", "核对颜色对比度和响应式布局。", "整理项目架构与发布记录。"][i],
}));
const responses = {
  "/api/automations": { automations: [automation, { ...automation, id: "docs", name: longName }] },
  "/api/skills/sources": { sources },
  "/api/skills": { skills: items.map(({ name, description }) => ({
    name, description, filePath: "/skills/" + name + "/SKILL.md", disableModelInvocation: false, sourceInfo: { scope: "user" },
  })) },
  "/api/extensions": { extensions: [{
    id: "review", name: longName, scope: "project", configurable: true, enabled: true, tools: ["review"], commands: [],
    description: "分析代码改动，生成发布说明。", path: "/workspace/extensions/" + longName + "/index.ts",
  }], diagnostics: [] },
};

async function openSettings(page, root) {
  const preflight = await readFile(path.join(repo, "node_modules/tailwindcss/preflight.css"), "utf8");
  const global = (await readFile(path.join(repo, "app/globals.css"), "utf8")).replace(/^@import.*$/gm, "");
  await page.addInitScript(() => localStorage.setItem("pi-locale", "zh-CN"));
  await page.route("**/*", async route => {
    const { hostname, pathname } = new URL(route.request().url());
    if (hostname !== "settings.test") return route.abort();
    if (pathname === "/") return route.fulfill({ contentType: "text/html", body:
      `<!doctype html><html lang="zh-CN" data-theme="light"><meta charset="utf-8"><style>${preflight}\n${global}</style>
      <div id="root"></div><script src="/bundle.js"></script></html>` });
    if (pathname.endsWith(".js")) return route.fulfill({ contentType: "text/javascript", path: path.join(root, path.basename(pathname)) });
    if (pathname.startsWith("/fonts/inter/")) return route.fulfill({ contentType: "font/woff2", path: path.join(repo, "public/fonts/inter", path.basename(pathname)) });
    if (pathname === "/api/skills/search") {
      const { sourceId } = route.request().postDataJSON();
      return route.fulfill({ json: { pages: [{ sourceId, state: "ready", items: sourceId === "clawhub" ? items : [] }] } });
    }
    return route.fulfill({ json: responses[pathname] ?? {} });
  });
  await page.goto("http://settings.test/");
  await page.getByText(automation.name, { exact: true }).waitFor();
  await page.evaluate(() => document.fonts.ready);
}

// Measure the usable content box after resize. Vertical list scrolling is intentional.
async function measure(page, name) {
  return page.evaluate(async name => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const { tasks, skills, extensions } = window.layoutClasses;
    const main = document.querySelector(".settings-content");
    const nav = document.querySelector(".settings-navigation");
    const container = main.getBoundingClientRect();
    const box = el => el.getBoundingClientRect();
    const part = cls => main.querySelector("." + cls);
    const body = part(({ automations: tasks.list, extensions: extensions.scroll })[name] || skills.body);
    const header = main.querySelector("h2");
    const first = name === "automations" ? part(tasks.listItem) : name === "extensions" ? body.querySelector("section") : body.firstElementChild;
    const errors = [];
    const check = (condition, note) => { if (!condition) errors.push(note); };
    const doc = document.documentElement;
    const scroll = [body, body.parentElement].find(el => getComputedStyle(el).overflowY === "auto");
    check(doc.scrollWidth <= doc.clientWidth, "document overflow");
    for (const el of [nav, main, header, body, first]) {
      const b = box(el);
      const inFlow = scroll.contains(el) && el !== scroll;
      const end = inFlow ? box(scroll).top + scroll.scrollHeight : innerHeight;
      check(b.left >= -1 && b.right <= innerWidth + 1 && b.width > 0 && b.top >= -1
        && b.bottom <= end + 1 && b.height > 0, el.className + " outside viewport or scroll range " + JSON.stringify(b));
    }
    check(box(scroll).top >= 0 && box(scroll).bottom <= innerHeight + 1 && scroll.clientHeight > 64,
      "scroll surface clipped");
    check(Math.abs(container.bottom - innerHeight) < 1, "stale content height");
    check(Math.abs(container.width - (innerWidth <= 760 ? innerWidth : innerWidth - box(nav).width)) < 1, "stale navigation");
    const style = getComputedStyle(body);
    const left = parseFloat(style.paddingLeft);
    const expected = innerWidth <= 760 ? Math.max(16, Math.min(24, container.width * .04))
      : Math.min(Math.max(26, Math.min(innerWidth * .0535, 86)), container.width * .065);
    check(getComputedStyle(main).containerType === "inline-size", "container units must use the settings column");
    check(Math.abs(left - expected) < 1 && left === parseFloat(style.paddingRight), "incorrect inline padding " + left);
    const canvas = box(main.querySelector(".settings-embedded-section"));
    check(Math.abs(canvas.left - container.left - (container.right - canvas.right)) < 1, "canvas isn't centered");
    check(Math.abs(box(header).left - canvas.left - left) < 1, "heading is misaligned");
    check(Math.abs(box(first).left - box(header).left) < 1, "content is misaligned");
    if (name === "automations") {
      const title = main.querySelectorAll("." + tasks.listText + " strong")[1];
      if (innerWidth === 380) check(title.scrollWidth > title.clientWidth, "long title must exercise truncation");
      if (title.scrollWidth > title.clientWidth) {
        check(getComputedStyle(title).textOverflow === "ellipsis" && title.title === title.textContent,
          "truncated task title must expose the full name");
      }
      const status = box(main.querySelectorAll("." + tasks.listStatus)[1]);
      check(box(title).right <= status.left || box(title).bottom <= status.top, "title overlaps status switch");
    } else if (name === "sources") {
      for (const row of main.querySelectorAll("." + skills.sourceActions)) {
        // The label, text button and icon buttons have different intrinsic heights.
        const centers = [...row.querySelectorAll("button")].map(el => box(el).top + box(el).height / 2);
        const label = box(row.querySelector("label"));
        const aligned = Math.abs(label.top + label.height / 2 - centers[0]) < 1;
        check(centers.length === 4 && Math.max(...centers) - Math.min(...centers) < 1 &&
          (aligned || (row.clientWidth < 16 * parseFloat(getComputedStyle(row).fontSize) && label.bottom <= centers[0])),
          "misaligned source controls " + centers.join(","));
      }
    } else if (name === "discover") {
      const title = part(skills.catalogTitle).querySelector("strong");
      check(box(title).height > 0 && box(title).top >= box(body).top, "catalog name clipped");
    }
    for (const el of document.querySelectorAll(".settings-dialog *")) {
      if (!(el instanceof HTMLElement) || !el.clientWidth) continue;
      const css = getComputedStyle(el);
      if (["auto", "scroll"].includes(css.overflowX) || el.matches("button,h2,h3,[role=tablist]")) {
        check(el.scrollWidth <= el.clientWidth + 1, el.className + " horizontal overflow " + (el.scrollWidth - el.clientWidth));
      }
      if (el.matches("button,select,input,h3") && el.getClientRects().length) {
        const bounds = nav.contains(el) ? box(nav) : container;
        check(box(el).left >= bounds.left - 1 && box(el).right <= bounds.right + 1, el.className + " outside horizontal bounds");
      }
    }
    const targets = [...body.querySelectorAll("button, summary")].filter(el => el.clientWidth > 0);
    for (const el of [targets[0], targets.at(-1)]) {
      const initial = box(el);
      scroll.scrollTop += initial.top - box(scroll).top + (initial.height - scroll.clientHeight) / 2;
      const b = box(el);
      const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
      check(el.contains(hit), "cannot reach " + el.className + " after scrolling");
    }
    scroll.scrollTop = 0;
    return { name, width: innerWidth, height: innerHeight, column: container.width, padding: left,
      locale: doc.lang, font: getComputedStyle(doc).fontSize, errors };
  }, name);
}

test("settings navigation, embedded tasks, skills and extensions resize without clipped controls", { timeout: 240000 }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "piora-settings-layout-"));
  let browser;
  try {
    await mkdir(artifacts, { recursive: true });
    await bundleLayout(root, entry);
    browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
    const errors = [], results = [];
    page.on("pageerror", e => errors.push(e.message));
    await openSettings(page, root);
    const matrix = async name => {
      for (const width of widths) {
        for (const height of heights) {
          await page.setViewportSize({ width, height });
          results.push(await measure(page, name));
          await page.screenshot({ path: path.join(artifacts, `${name}-${width}x${height}.png`), animations: "disabled" });
        }
      }
      for (const locale of ["en", "zh-CN"]) {
        await page.evaluate(locale => window.setLocale(locale), locale);
        await page.waitForFunction(locale => document.documentElement.lang === locale, locale);
        const sizes = extended ? [14, 20, 24, 32, 48] : [20];
        for (const size of sizes) {
          await page.evaluate(size => window.setSize(size), size);
          for (const [width, height] of stressCases) {
            await page.setViewportSize({ width, height });
            const result = await measure(page, name);
            assert.equal(result.font, size + "px");
            results.push(result);
            if (extended && [320, 360, 761, 1920].includes(width)) await page.screenshot({
              path: path.join(artifacts, `${name}-${locale}-${size}-${width}x${height}.png`), animations: "disabled"
            });
          }
        }
      }
      await page.evaluate(() => window.setSize(14));
      await page.setViewportSize({ width: 1280, height: 800 });
      results.push(await measure(page, name));
    };
    await matrix("automations");
    await page.getByTestId("settings-skills").click();
    await page.getByText("API Review", { exact: true }).waitFor();
    await matrix("discover");
    await page.locator("#skills-tab-sources").click();
    await page.getByRole("region", { name: "ClawHub", exact: true }).waitFor();
    await matrix("sources");
    await page.locator("#skills-tab-installed").click();
    await page.getByRole("heading", { name: "API Review", exact: true }).waitFor();
    await matrix("installed");
    await page.getByTestId("settings-extensions").click();
    await page.getByText(longName, { exact: true }).waitFor();
    await matrix("extensions");
    await page.setViewportSize({ width: 380, height: 600 });
    const directory = page.locator(".settings-navigation button[aria-expanded]");
    await directory.click();
    await page.locator(".settings-content").waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 1024, height: 800 });
    await page.locator(".settings-content").waitFor();
    await page.getByTestId("settings-automations").click();
    await page.getByText(automation.name, { exact: true }).waitFor();
    await page.setViewportSize({ width: 380, height: 600 });
    assert.equal(await directory.getAttribute("aria-expanded"), "false");
    results.push(await measure(page, "automations"));
    await writeFile(path.join(artifacts, "measurements.json"), JSON.stringify(results, null, 2));
    // Use real controls after multiple resizes. Do not save anything to the fixture.
    await page.setViewportSize({ width: 320, height: 480 });
    await page.evaluate(() => { window.setSize(24); window.setLocale("en"); });
    await page.waitForFunction(() => document.documentElement.lang === "en");
    await page.locator('[data-settings-id="automations.new"]').click();
    const main = page.locator(".settings-content");
    await main.locator("input").first().fill(longName);
    await main.locator("textarea").first().fill("Check the full report and update the status.");
    await main.locator("select").nth(1).selectOption("custom");
    await main.locator("textarea").nth(1).fill(automation.rrule);
    await main.locator("footer button").last().click({ trial: true });
    await page.screenshot({ path: path.join(artifacts, "schedule-editor-en-24-320x480.png") });
    await main.locator("footer button").first().click();
    await page.getByText(automation.name, { exact: true }).waitFor();
    await directory.click();
    await page.getByTestId("settings-skills").click();
    await page.locator("#skills-tab-sources").click();
    await page.getByRole("region", { name: "ClawHub", exact: true }).waitFor();
    await page.locator("#skills-panel button").first().click();
    const form = main.locator("form");
    await form.locator("input").first().fill(longName);
    await form.locator("button").last().scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(artifacts, "source-editor-en-24-320x480.png") });
    assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await form.locator("button").last().click();
    await form.waitFor({ state: "detached" });
    assert.deepEqual(errors, []);
    assert.deepEqual(results.filter(r => r.errors.length), []);
  } finally {
    await browser?.close();
    await rm(root, { recursive: true, force: true });
  }
});
