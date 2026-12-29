import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "..");
const worktreeProject = { root: "C:/fixture/project", cwd: "C:/fixture/project-worktrees/feature" };

test("new task selections remain clickable and reach the launch request", { timeout: 120000 }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "piora-new-task-selection-"));
  let browser;
  try {
    await writeFile(path.join(directory, "loader.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
    await writeFile(path.join(directory, "css.cjs"), `module.exports=function(s){const prefix=require('node:path').basename(this.resourcePath).replace(/\\W/g,'_');const names=Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],prefix+'_'+m[1]]));const css=s.replace(/\\.([a-zA-Z][\\w-]*)/g,(_,n)=>'.'+names[n]);return 'const style=document.createElement("style");style.textContent='+JSON.stringify(css)+';document.head.append(style);export default '+JSON.stringify(names)}`);
    await writeFile(path.join(directory, "icons.tsx"), "export const ModelProviderIcon=()=>null;");
    await writeFile(path.join(directory, "entry.tsx"), `import React from 'react';import{createRoot}from'react-dom/client';import{I18nProvider}from'@/hooks/useI18n';import{NewSessionProjectPicker}from'@/components/NewSessionProjectPicker';const initialProject=location.search?${JSON.stringify(worktreeProject)}:null;window.launches=[];createRoot(document.getElementById('root')).render(<I18nProvider><NewSessionProjectPicker initialProject={initialProject} onLaunch={request=>window.launches.push(request)}/></I18nProvider>);`);
    const compiler = webpack({ mode: "development", target: "web", devtool: false, entry: path.join(directory, "entry.tsx"), output: { path: directory, filename: "bundle.js", publicPath: "https://new-task.test/" }, resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules")], alias: { "@": repo, "./ModelProviderIcon": path.join(directory, "icons.tsx") } }, module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(directory, "loader.cjs") }, { test: /\.css$/, use: path.join(directory, "css.cjs") }] } });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve())));
    const css = await readFile(path.join(repo, "app/globals.css"), "utf8");
    browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
    for (const width of [1200, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const remembered = "C:/fixture/empty";
    await page.addInitScript(cwd => {
      localStorage.setItem("pi-locale", "en");
      localStorage.setItem("piora:sidebar-remembered-projects:v1", JSON.stringify([cwd, "C:/unrelated"]));
    }, remembered);
    const projectRequests = [];
    let directoryStatus = 400;
    const models = [{ provider: "fixture", id: "first", name: "First model" }, { provider: "fixture", id: "chosen", name: "Chosen model", supportsImages: false }];
    let visualFallback = false;
    const workspaceRequested = Promise.withResolvers();
    const releaseWorkspace = Promise.withResolvers();
    await page.route("https://new-task.test/**", async route => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith(".js")) return route.fulfill({ contentType: "text/javascript", body: await readFile(path.join(directory, path.basename(url.pathname))) });
      if (url.pathname === "/api/cwd/validate") {
        const { cwd } = route.request().postDataJSON();
        projectRequests.push(["validate", cwd]);
        if (cwd === remembered && directoryStatus !== 200) return route.fulfill({ status: directoryStatus, json: { error: "Access denied" } });
        return route.fulfill({ json: { cwd } });
      }
      if (url.pathname === "/api/models") {
        if (url.searchParams.has("cwd")) projectRequests.push(["models", url.searchParams.get("cwd")]);
        return route.fulfill({ json: { models: {}, modelList: models, defaultModel: { provider: "fixture", modelId: "first" } } });
      }
      if (url.pathname === "/api/settings/laboratory") return route.fulfill({ json: { planGoalEnabled: false } });
      if (url.pathname === "/api/vision-agent") return route.fulfill({ json: { available: visualFallback } });
      if (url.pathname === "/api/chat-workspace") {
        workspaceRequested.resolve();
        await releaseWorkspace.promise;
        return route.fulfill({ json: { cwd: "C:/fixture/chat" } });
      }
      if (url.pathname === "/api/sessions") return route.fulfill({ json: { sessions: [{ id: "fixture", cwd: "C:/fixture/project", projectRoot: "C:/fixture/project", modified: "2026-11-06T00:00:00Z", messages: [] }] } });
      if (url.pathname === "/api/system-prompt") return route.fulfill({ json: {
        templates: [
          { id: "global-default", name: "Fixture default", prompt: "Searchable original prompt", applyMode: "append" },
          { id: "project-default", name: "Fixture project template", prompt: "Project scoped instructions", applyMode: "replace" },
        ],
        defaultTemplateId: "global-default",
        projectDefaults: { "c:/fixture/project": "project-default" },
        selectorVisible: true,
      } });
      if (url.pathname === "/api/tool-permissions") return route.fulfill({ json: { mode: "full" } });
      if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { available: false, commands: [] } });
      return route.fulfill({ contentType: "text/html", body: `<!doctype html><meta charset="utf-8"><style>${css}html,body,#root{height:100%;margin:0}</style><div id="root"></div><script src="/bundle.js"></script>` });
    });
    await page.goto("https://new-task.test/");
    await workspaceRequested.promise;
    await page.locator(".model-settings-control > .model-settings-trigger").waitFor();
    await page.locator(".model-settings-control > .model-settings-trigger").click();
    const fixtureProvider = page.getByRole("menuitem", { name: "fixture", exact: true });
    assert.equal(await fixtureProvider.getAttribute("aria-expanded"), "false", "the model provider starts collapsed");
    await fixtureProvider.click();
    await page.getByRole("menuitemradio", { name: "Chosen model" }).click();
    assert.match(await page.locator(".model-settings-control > .model-settings-trigger").innerText(), /Chosen model/);
    const promptPicker = page.getByRole("button", { name: "System prompt template", exact: true });
    await promptPicker.waitFor();
    assert.match(await promptPicker.innerText(), /Default · Fixture default/);
    await promptPicker.click();
    const prompts = page.getByRole("listbox", { name: "System prompt template" });
    const defaultPrompt = prompts.getByRole("option", { name: /Fixture default/ });
    assert.equal(await defaultPrompt.count(), 1);
    assert.match(await defaultPrompt.innerText(), /Default preset · Append/);
    await page.getByRole("searchbox").fill("Searchable original prompt");
    assert.equal(await defaultPrompt.count(), 1);
    await defaultPrompt.click();
    await page.locator("textarea").fill("Wait for the workspace");
    assert.equal(await page.getByRole("button", { name: "Send", exact: true }).isDisabled(), true);
    await page.locator("textarea").press("Enter");
    assert.equal(await page.evaluate(() => window.launches.length), 0);
    assert.equal(await page.locator("textarea").inputValue(), "Wait for the workspace");
    releaseWorkspace.resolve();
    await page.waitForFunction(() => !document.querySelector('[aria-label="Send"]').disabled);
    const project = page.locator('[class*="projectTrigger"]');
    assert.deepEqual(projectRequests, [], "only explicitly selected directories are registered");
    await project.click();
    await page.getByRole("option", { name: /empty/ }).click();
    await page.getByRole("alert").filter({ hasText: "C:/fixture/empty" }).waitFor();
    assert.deepEqual(projectRequests, [["validate", remembered]]);
    assert.equal(await page.getByRole("button", { name: "Select model", exact: true }).isDisabled(), true);
    await page.locator("textarea").press("Enter");
    assert.equal(await page.evaluate(() => window.launches.length), 0);
    assert.equal(await page.locator("textarea").inputValue(), "Wait for the workspace");
    directoryStatus = 403;
    await page.getByRole("button", { name: "Reauthorize" }).click();
    await page.getByText(/outside the authorized folders/).waitFor();
    directoryStatus = 200;
    await page.getByRole("button", { name: "Reauthorize" }).click();
    await page.locator(".model-settings-control > .model-settings-trigger").waitFor();
    assert.deepEqual(projectRequests, [["validate", remembered], ["validate", remembered], ["validate", remembered], ["models", remembered]]);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await page.waitForFunction(() => window.launches.length === 1);
    assert.equal(await page.evaluate(() => window.launches.pop().cwd), remembered);
    await page.locator(".model-settings-control > .model-settings-trigger").click();
    if (await fixtureProvider.getAttribute("aria-expanded") === "false") await fixtureProvider.click();
    await page.getByRole("menuitemradio", { name: "Chosen model" }).click();
    await project.click();
    await page.getByRole("option", { name: /project/ }).last().click();
    assert.equal(await project.innerText(), "project");
    await promptPicker.filter({ hasText: "Default · Fixture project template" }).waitFor();
    await page.locator(".model-settings-control > .model-settings-trigger").filter({ hasText: "Chosen model" }).waitFor();
    const imagePasted = page.locator(".composer-image-thumbnail");
    const imageWarning = page.locator('[data-image-unsupported-warning="composer"]');
    await page.locator("textarea").evaluate(async editor => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 2;
      canvas.getContext("2d").fillRect(0, 0, 2, 2);
      const png = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
      const data = new DataTransfer();
      data.items.add(new File([png], "pasted.png", { type: "image/png" }));
      editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await imagePasted.waitFor();
    await imageWarning.waitFor();
    visualFallback = true;
    await page.evaluate(() => window.dispatchEvent(new Event("piora:vision-agent-changed")));
    await imageWarning.waitFor({ state: "detached" });
    await page.locator("textarea").fill("Launch with these selections");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await page.waitForFunction(() => window.launches.length === 1);
    const launch = await page.evaluate(() => window.launches[0]);
    assert.deepEqual(launch.model, { provider: "fixture", modelId: "chosen" });
    assert.equal(launch.cwd, "C:/fixture/project");
    assert.equal(launch.projectRoot, "C:/fixture/project");
    assert.equal(launch.prompt.message, "Launch with these selections");
    assert.deepEqual(launch.prompt.systemPromptSelection, { mode: "default" });
    assert.equal(launch.prompt.images.length, 1);
    assert.equal(launch.prompt.images[0].mimeType, "image/png");
    assert.deepEqual(errors, []);
    await mkdir(path.join(repo, ".verification"), { recursive: true });
    await page.screenshot({ path: path.join(repo, `.verification/new-task-selection-${width}.png`) });

    const worktreeModels = page.waitForRequest(request => new URL(request.url()).searchParams.get("cwd") === worktreeProject.cwd && new URL(request.url()).pathname === "/api/models");
    await page.goto("https://new-task.test/?project=worktree");
    await worktreeModels;
    assert.deepEqual(projectRequests.slice(-2), [["validate", worktreeProject.cwd], ["models", worktreeProject.cwd]]);
    const launcher = page.getByRole("main", { name: "Start a new task" });
    await launcher.getByRole("button", { name: "Change project (current: project)" }).waitFor();
    await launcher.getByRole("button", { name: "More project settings" }).waitFor();
    await launcher.getByRole("button", { name: "System prompt template", exact: true })
      .filter({ hasText: "Default · Fixture project template" }).waitFor();
    await promptPicker.click();
    const projectPrompt = prompts.getByRole("option", { name: /Fixture project template/ });
    assert.equal(await projectPrompt.count(), 1, "project default appears once");
    assert.equal(await projectPrompt.getAttribute("aria-selected"), "true");
    assert.match(await projectPrompt.innerText(), /Project defaults · Replace/);
    await prompts.getByRole("option", { name: /Fixture default/ }).click();
    assert.doesNotMatch(await promptPicker.innerText(), /Default ·/);
    const composer = launcher.locator("textarea");
    assert.equal(await composer.inputValue(), "");
    await composer.fill("Launch in the linked checkout");
    await launcher.getByRole("button", { name: "Send", exact: true }).click();
    await page.waitForFunction(() => window.launches.length === 1);
    const worktreeLaunch = await page.evaluate(() => window.launches[0]);
    assert.equal(worktreeLaunch.cwd, worktreeProject.cwd);
    assert.equal(worktreeLaunch.projectRoot, worktreeProject.root);
    assert.equal(worktreeLaunch.prompt.message, "Launch in the linked checkout");
    assert.deepEqual(worktreeLaunch.prompt.systemPromptSelection, { mode: "template", templateId: "global-default" });
    assert.deepEqual(errors, []);
    await page.close();
    }
  } finally {
    await browser?.close();
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    await rm(directory, { recursive: true, force: true });
  }
});
