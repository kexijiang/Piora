import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
import { createJiti } from "jiti";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "..");
const jiti = createJiti(import.meta.url, { alias: { "@": repo } });
const { createChatCommandCatalog } = await jiti.import("../lib/chat-command-input.ts");

function buildCommandsPayload(extraSkills = []) {
  const baseCommands = [
    {
      name: "deploy",
      description: "Deploy current build",
      source: "extension",
      sourceInfo: { path: "/ext/deploy.ts", source: "user", scope: "user", origin: "top-level" },
    },
    {
      name: "review",
      description: "Review recent diff",
      source: "prompt",
      sourceInfo: { path: "/prompts/review.md", source: "user", scope: "user", origin: "top-level" },
      argumentHint: "[focus]",
      usesTemplateArguments: true,
    },
    {
      name: "skill:xiaoyi-env",
      description: "排查并修复小艺环境依赖、SDK 与运行配置问题",
      source: "skill",
      sourceInfo: { path: "/user/.pi/agent/skills/xiaoyi-env/SKILL.md", source: "user", scope: "user", origin: "top-level" },
    },
    ...Array.from({ length: 34 }, (_, index) => ({
      name: `skill:demo-skill-${String(index + 1).padStart(2, "0")}`,
      description: `Demo skill description #${index + 1}`,
      source: "skill",
      sourceInfo: { path: `/user/.pi/agent/skills/demo-skill-${index + 1}/SKILL.md`, source: "user", scope: "user", origin: "top-level" },
    })),
    ...extraSkills,
  ];
  const catalog = createChatCommandCatalog(baseCommands);
  return { commands: baseCommands, catalog };
}

test("new-session launcher loads, filters, positions, and submits slash skills without clipping", { timeout: 180000 }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "piora-new-session-slash-"));
  let browser;
  try {
    await writeFile(
      path.join(directory, "loader.cjs"),
      `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`,
    );
    await writeFile(
      path.join(directory, "css.cjs"),
      `module.exports=function(s){const prefix=require('path').basename(this.resourcePath).replace(/\\W/g,'')+'_';const names=Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],prefix+m[1]]));const css=s.replace(/\\.([a-zA-Z][\\w-]*)/g,(_,name)=>'.'+names[name]);return 'const style=document.createElement("style");style.textContent='+JSON.stringify(css)+';document.head.append(style);export default '+JSON.stringify(names)}`,
    );
    await writeFile(path.join(directory, "icons.tsx"), `export const ModelProviderIcon=()=>null;`);
    await writeFile(
      path.join(directory, "entry.tsx"),
      `import React from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "@/hooks/useI18n";
import { NewSessionProjectPicker } from "@/components/NewSessionProjectPicker";

window.launches = [];
function App() {
  return (
    <I18nProvider>
      <div style={{ height: "100vh", display: "flex", flexDirection: "column", overflow: "hidden" }}>
        <NewSessionProjectPicker
          onLaunch={(request) => {
            window.launches.push(request);
          }}
        />
      </div>
    </I18nProvider>
  );
}
createRoot(document.getElementById("root")!).render(<App />);`,
    );

    const compiler = webpack({
      mode: "development",
      target: "web",
      devtool: false,
      entry: path.join(directory, "entry.tsx"),
      output: { path: directory, filename: "bundle.js", publicPath: "/" },
      resolve: {
        extensions: [".tsx", ".ts", ".js"],
        modules: [path.join(repo, "node_modules"), "node_modules"],
        alias: { "./ModelProviderIcon": path.join(directory, "icons.tsx"), "@": repo },
      },
      module: {
        rules: [
          { test: /\.tsx?$/, exclude: /node_modules/, use: path.join(directory, "loader.cjs") },
          { test: /\.css$/, use: path.join(directory, "css.cjs") },
        ],
      },
    });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => (
      error || stats.hasErrors()
        ? reject(error || new Error(stats.toString({ all: false, errors: true })))
        : resolve()
    ))));

    const css = (await readFile(path.join(repo, "node_modules/tailwindcss/preflight.css"), "utf8"))
      + (await readFile(path.join(repo, "app/globals.css"), "utf8")).replace(/^@import.*$/gm, "");

    const projectCwd = "/workspace/demo";
    const projectlessPayload = buildCommandsPayload();
    const projectPayload = buildCommandsPayload([
      {
        name: "skill:project-only",
        description: "Workspace-specific automation skill",
        source: "skill",
        sourceInfo: { path: `${projectCwd}/.agents/skills/project-only/SKILL.md`, source: "project", scope: "project", origin: "top-level" },
      },
    ]);

    const commandRequests = [];
    const newSessionRequests = [];

    browser = await chromium.launch({
      channel: process.platform === "win32" ? "msedge" : "chromium",
      headless: true,
    });
    const context = await browser.newContext({
      locale: "zh-CN",
      viewport: { width: 1280, height: 720 },
    });
    const errors = [];
    await context.route("http://new-session-slash.test/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/cwd/validate") {
        assert.equal(route.request().postDataJSON().cwd, projectCwd);
        return route.fulfill({ json: { cwd: projectCwd } });
      }
      if (url.pathname === "/api/agent/commands") {
        const requestedCwd = url.searchParams.get("cwd");
        commandRequests.push(requestedCwd);
        return route.fulfill({
          json: {
            success: true,
            data: requestedCwd === projectCwd ? projectPayload : projectlessPayload,
          },
        });
      }
      if (url.pathname === "/api/agent/new") {
        newSessionRequests.push(url.href);
        return route.fulfill({ status: 500, json: { error: "should not create session while browsing commands" } });
      }
      if (url.pathname === "/api/chat-workspace") {
        return route.fulfill({ json: { cwd: "/workspace/chat-workspace" } });
      }
      if (url.pathname === "/api/sessions") {
        return route.fulfill({
          json: {
            sessions: [
              { id: "s1", cwd: projectCwd, projectRoot: projectCwd, timestamp: Date.now(), messageCount: 2 },
            ],
          },
        });
      }
      if (url.pathname === "/api/models") {
        return route.fulfill({
          json: {
            modelList: [{ provider: "fixture", id: "demo-model", name: "Demo Model", supportsImages: true }],
            defaultModel: { provider: "fixture", modelId: "demo-model" },
          },
        });
      }
      if (url.pathname === "/api/settings/laboratory") {
        return route.fulfill({ json: { planGoalEnabled: false } });
      }
      if (url.pathname === "/api/tool-permissions") {
        return route.fulfill({ json: { mode: "ask" } });
      }
      if (url.pathname === "/api/system-prompt") {
        return route.fulfill({ json: { templates: [], defaultTemplateId: null, selectorVisible: false } });
      }
      if (url.pathname.startsWith("/api/")) {
        return route.fulfill({ json: { success: true, data: {} } });
      }
      if (url.pathname.endsWith(".js")) {
        return route.fulfill({
          contentType: "text/javascript; charset=utf-8",
          body: await readFile(path.join(directory, path.basename(url.pathname))),
        });
      }
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `<!doctype html><html><meta charset="utf-8"><style>${css}body{margin:0;background:var(--bg);color:var(--text)}</style><div id="root"></div><script src="/bundle.js"></script></html>`,
      });
    });

    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.stack || error.message));
    await page.addInitScript(() => localStorage.setItem("pi-locale", "zh-CN"));
    await page.goto("http://new-session-slash.test/");

    const textarea = page.locator("textarea");
    await textarea.waitFor();
    const menu = page.getByTestId("slash-command-menu");

    const assertMenuInViewport = async (label) => {
      const bounds = await menu.boundingBox();
      const viewport = page.viewportSize();
      assert.ok(bounds, `${label}: slash menu missing boundingBox`);
      assert.ok(
        bounds.x >= 7 && bounds.y >= 7 && bounds.x + bounds.width <= viewport.width - 7 && bounds.y + bounds.height <= viewport.height - 7,
        `${label}: slash menu clipped outside viewport ${JSON.stringify({ bounds, viewport })}`,
      );
      const hitInsideMenu = await menu.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const target = document.elementFromPoint(rect.left + 16, rect.top + 16);
        return Boolean(target && element.contains(target));
      });
      assert.equal(hitInsideMenu, true, `${label}: slash menu must paint above launcher container`);
    };

    // 1. Projectless new session: typing `/` loads user skills without creating a session.
    await textarea.fill("/");
    await menu.waitFor();
    await menu.getByRole("option", { name: /\/skill:xiaoyi-env/ }).waitFor();
    assert.deepEqual(commandRequests, [null]);
    assert.deepEqual(newSessionRequests, []);
    await assertMenuInViewport("desktop-720p");

    const waitForLayout = () => page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );

    // Verify menu stays unclipped in compact & narrow viewports as well.
    await page.setViewportSize({ width: 900, height: 560 });
    await waitForLayout();
    await assertMenuInViewport("compact-560h");
    await page.setViewportSize({ width: 360, height: 560 });
    await waitForLayout();
    await assertMenuInViewport("narrow-360w");
    await page.setViewportSize({ width: 1280, height: 720 });
    await waitForLayout();

    // 2. Filtering, selecting, and submitting `/skill:xiaoyi-env` forwards exact key & revision.
    await textarea.fill("/xiaoyi");
    const skillOption = menu.getByRole("option", { name: /\/skill:xiaoyi-env/ });
    await skillOption.waitFor();
    assert.equal(await menu.getByRole("option").count(), 1);
    await skillOption.click();
    await menu.waitFor({ state: "detached" });
    assert.equal(await textarea.inputValue(), "/skill:xiaoyi-env ");

    await textarea.fill("/skill:xiaoyi-env 检查配置");
    await textarea.press("Enter");
    await page.waitForFunction(() => window.launches.length === 1);
    const launch = await page.evaluate(() => window.launches[0]);
    const expectedSkill = projectlessPayload.catalog.commands.find((item) => item.name === "skill:xiaoyi-env");
    assert.equal(launch.prompt.message, "/skill:xiaoyi-env 检查配置");
    assert.equal(launch.prompt.commandInput.commandKey, expectedSkill.key);
    assert.equal(launch.prompt.commandInput.catalogRevision, projectlessPayload.catalog.revision);

    // 3. Switching to a project loads project-scoped skills via `?cwd=...`.
    await page.locator("[data-new-session-project-bar] button").first().click();
    await page.getByRole("option", { name: /demo/ }).click();
    await textarea.fill("/project-only");
    await menu.waitFor();
    await menu.getByRole("option", { name: /\/skill:project-only/ }).waitFor();
    assert.equal(commandRequests.at(-1), projectCwd);

    // 4. Outside click dismisses the portaled slash menu.
    await page.mouse.click(20, 20);
    await menu.waitFor({ state: "detached" });

    // A prose request naming a skill is still ordinary input. Preserve each line and backslash.
    const { query } = await import("../scripts/desktop-e2e/scenarios/multiline-new-task.mjs");
    await textarea.fill(query);
    assert.equal(await textarea.inputValue(), query);
    assert.equal(await menu.count(), 0);
    await textarea.press("Enter");
    await page.waitForFunction(() => window.launches.length === 2);
    const prose = await page.evaluate(() => window.launches[1]);
    assert.equal(prose.cwd, projectCwd);
    assert.equal(prose.prompt.message, query);
    assert.equal(prose.prompt.commandInput?.commandKey, undefined);
    assert.notEqual(prose.prompt.id, launch.prompt.id);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
