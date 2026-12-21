import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "..");

test("first opening Files observes its lazy tree and supports resizing and collapsing either pane", { timeout: 120_000 }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "piora-file-tree-resize-"));
  let browser;
  try {
    await writeFile(path.join(root, "loader.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
    await writeFile(path.join(root, "css.cjs"), `module.exports=function(source){
      const prefix=require("node:path").basename(this.resourcePath).replace(/\\W/g,"_")+"_";
      const names={};
      const css=source.replace(/:global\\(([^)]+)\\)|\\.([a-zA-Z][\\w-]*)/g,(_,global,name)=>global||"."+(names[name]=prefix+name));
      return 'const style=document.createElement("style");style.textContent='+JSON.stringify(css)+';document.head.append(style);export default '+JSON.stringify(names);
    }`);
    // Real tree, tabs and panel layout. The uncontrolled input detects viewer remounts.
    await writeFile(path.join(root, "tools.tsx"), `
export const useI18n=()=>({t:key=>key});
export const FileViewer=({filePath})=><input aria-label={filePath} />;
export const SideChatMenuEntries=()=>null,SideChatTabPanels=()=>null,SideChatTabStripItems=()=>null;
export const PlanSidePanelTab=()=>null,GoalSidePanelTab=()=>null,InlineHtmlViewer=()=>null;
export const ReviewPanel=()=>null,CommandPanel=()=>null,BrowserPanel=()=>null,SafeHarmonyPanel=()=>null,AutomationPanel=()=>null,SSHPanel=()=>null,DesignToHarmonyPanel=()=>null;
export default ()=>()=>null;`);
    const aliases = Object.fromEntries([
      "@/hooks/useI18n", "../FileViewer", "./ReviewPanel", "./CommandPanel", "./BrowserPanel", "./HarmonyPanel", "../AutomationPanel", "./SSHPanel", "./design-to-harmony/DesignToHarmonyPanel", "next/dynamic",
      "../side-chat/SideChatRightPanelSlots", "../workflow/PlanSidePanelTab", "../workflow/GoalSidePanelTab", "../file-viewer/InlineHtmlViewer",
    ].map(name => [name, path.join(root, "tools.tsx")]));
    await writeFile(path.join(root, "entry.tsx"), `import React from "react";import {createRoot} from "react-dom/client";
import {RightPanel} from "@/components/workspace/RightPanel";
import {openFileTab} from "@/lib/file-tabs";
function App(){
  const panel=React.useRef(null);
  const [tab,setTab]=React.useState("home"),[width,setWidth]=React.useState(1000);
  const [files,setFiles]=React.useState([]),[current,setCurrent]=React.useState(null);
  const [filePaneLayout,setFilePaneLayout]=React.useState("split");
  window.setWidth=setWidth;window.setTab=setTab;
  function open(filePath,label){
    setFiles(previous=>openFileTab(previous,{id:filePath,filePath,label}));
    setCurrent(filePath);
  }
  return <div id="fixture" style={{width,height:650}}>
    <RightPanel ref={panel} activeTab={tab} onActiveTabChange={setTab} openTools={[tab]} onOpenToolsChange={()=>{}} onCloseWorkflowTab={()=>{}}
      cwd="/fixture" refreshKey={0} active maximized={false} fileNavMode="tree" onFileNavModeChange={()=>{}} runFileChanges={null}
      filePaneLayout={filePaneLayout} onFilePaneLayoutChange={setFilePaneLayout}
      fileTabs={files} activeFileTabId={current} onOpenFile={open} onSelectFileTab={setCurrent}
      sessionId={null} capabilities={null} shortcutLabels={{}}/>
    <button onClick={()=>{setTab("files");panel.current.focusFileSearch()}}>Search files</button>
  </div>
}
createRoot(document.getElementById("root")).render(<React.StrictMode><App/></React.StrictMode>);`);
    const compiler = webpack({ mode: "development", target: "web", devtool: false, entry: path.join(root, "entry.tsx"), output: { path: root, filename: "bundle.js", publicPath: "/" },
      resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules"), "node_modules"], alias: { ...aliases, "@": repo } },
      module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(root, "loader.cjs") }, { test: /\.css$/, use: path.join(root, "css.cjs") }] } });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors()
      ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve())));
    browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("https://file-tree.test/**", route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === "/api/files/fixture") return route.fulfill({ json: { entries: [{ name: "src", isDir: true }, { name: "fixture.txt", isDir: false }] } });
      if (pathname === "/api/files/fixture/src") return route.fulfill({ json: { entries: [{ name: "other.txt", isDir: false }] } });
      if (pathname.startsWith("/api/")) return route.fulfill({ json: {} });
      return route.fulfill({ contentType: "text/html", body: '<!doctype html><style>*{box-sizing:border-box}body{margin:0}[hidden]{display:none!important}</style><div id="root"></div>' });
    });
    await page.goto("https://file-tree.test");
    await page.addScriptTag({ content: await readFile(path.join(root, "bundle.js"), "utf8") });
    const filesLauncher = page.getByRole("button", { name: /^workspace\.files/ });
    await filesLauncher.waitFor();
    assert.deepEqual(errors, [], "the workspace fixture must mount without runtime errors");
    await filesLauncher.click();
    const separator = page.getByRole("separator", { name: "files.resizeTree" });
    const tree = page.locator("#piora-file-explorer");
    const waitTreeWidth = value => page.waitForFunction(value => Math.abs(document.getElementById("piora-file-explorer").getBoundingClientRect().width - value) < 1, value);
    // The first activation starts at Home, before the lazy files subtree exists.
    await page.waitForFunction(() => document.querySelector('[aria-label="files.resizeTree"]')?.getAttribute("aria-valuemax") === "550", null, { timeout: 5000 });
    const before = (await tree.boundingBox()).width;
    const handle = await separator.boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + 80);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2 + 80, handle.y + 80, { steps: 5 });
    await page.mouse.up();
    await waitTreeWidth(before + 80);
    await separator.focus();
    await page.keyboard.press("ArrowLeft");
    await waitTreeWidth(before + 68);
    const savedShare = await page.evaluate(() => localStorage.getItem("piora-file-tree-share"));
    assert.ok(Number(savedShare) > 0.28);
    const fixture = tree.getByRole("treeitem", { name: "fixture.txt", exact: true });
    const folder = tree.getByRole("treeitem", { name: "src", exact: true });
    const other = tree.getByRole("treeitem", { name: "other.txt", exact: true });
    const viewer = page.locator("#piora-file-viewer");
    const editor = viewer.getByRole("textbox", { name: "/fixture/fixture.txt" });
    const treeToggle = page.locator('button[aria-controls="piora-file-explorer"]:visible');
    const viewerToggle = page.locator('button[aria-controls="piora-file-viewer"]:visible');
    await fixture.click();
    await editor.fill("unsaved draft");
    assert.equal(await treeToggle.getAttribute("aria-expanded"), "true");
    assert.equal(await viewerToggle.getAttribute("aria-expanded"), "true");
    const left = await treeToggle.boundingBox();
    const right = await viewerToggle.boundingBox();
    assert.ok(left.x < left.width && right.x + right.width * 2 > 1000, "buttons sit at opposite edges");

    await viewerToggle.click();
    await waitTreeWidth(1000);
    assert.equal(await viewer.isVisible(), false);
    assert.equal(await separator.count(), 0);
    assert.equal(await treeToggle.count(), 0, "the last pane cannot be collapsed");
    assert.equal(await viewerToggle.getAttribute("aria-expanded"), "false");
    assert.equal((await viewerToggle.boundingBox()).x, right.x, "preview control stays at the right edge");
    await folder.click();
    await other.waitFor();
    assert.equal(await viewer.isVisible(), false, "browsing a directory leaves the preview closed");
    await viewerToggle.click();
    await waitTreeWidth(before + 68);
    assert.equal(await editor.inputValue(), "unsaved draft");

    await treeToggle.click();
    await tree.waitFor({ state: "hidden" });
    assert.equal((await viewer.boundingBox()).width, 1000);
    assert.equal(await separator.count(), 0);
    assert.equal(await viewerToggle.count(), 0);
    assert.equal(await treeToggle.getAttribute("aria-expanded"), "false");
    assert.equal((await treeToggle.boundingBox()).x, left.x, "tree control stays at the left edge");
    assert.equal(await editor.inputValue(), "unsaved draft");
    await treeToggle.press("Enter");
    await waitTreeWidth(before + 68);
    assert.equal(await folder.getAttribute("aria-expanded"), "true");

    await treeToggle.click();
    await tree.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Search files", exact: true }).click();
    await tree.locator('input[aria-label="files.searchPlaceholder"]:focus').waitFor();
    await waitTreeWidth(before + 68);

    // Reopening the current file must work even when the active tab ID does not change.
    await viewerToggle.click();
    await fixture.click();
    await waitTreeWidth(before + 68);
    assert.equal(await editor.inputValue(), "unsaved draft");
    await viewerToggle.click();
    await other.click();
    await waitTreeWidth(before + 68);
    await viewer.getByRole("textbox", { name: "/fixture/src/other.txt" }).waitFor();
    await viewer.getByRole("tab", { name: /fixture\.txt/ }).click();
    assert.equal(await editor.inputValue(), "unsaved draft");
    await page.evaluate(() => window.setTab("home"));
    await filesLauncher.click();
    await waitTreeWidth(before + 68);
    await page.evaluate(() => window.setWidth(500));
    const drawer = page.getByRole("button", { name: "files.explorer", exact: true });
    await drawer.waitFor();
    assert.equal(await separator.count(), 0, "narrow panels use the file tree drawer");
    await drawer.click();
    await fixture.waitFor();
    await fixture.click();
    await tree.waitFor({ state: "hidden" });
    await viewerToggle.click();
    await waitTreeWidth(500);
    assert.equal(await viewer.isVisible(), false);
    assert.equal(await treeToggle.count(), 0);
    await viewerToggle.click();
    await tree.waitFor({ state: "hidden" });
    assert.equal(await drawer.getAttribute("aria-expanded"), "false");
    assert.equal(await editor.inputValue(), "unsaved draft");
    await viewerToggle.click();
    await waitTreeWidth(500);
    await other.click();
    await tree.waitFor({ state: "hidden" });
    assert.equal(await drawer.getAttribute("aria-expanded"), "false");
    assert.equal(await viewer.getByRole("textbox", { name: "/fixture/src/other.txt" }).isVisible(), true);
    await drawer.click();
    await fixture.waitFor();
    await page.evaluate(() => window.setWidth(1000));
    await waitTreeWidth(before + 68);
    // A different tool may resize the workspace while the Files observer is disconnected.
    await page.evaluate(() => window.setTab("home"));
    await filesLauncher.waitFor();
    await page.evaluate(() => window.setWidth(500));
    await page.getByRole("button", { name: "Search files", exact: true }).click();
    await drawer.waitFor();
    await tree.locator('input[aria-label="files.searchPlaceholder"]:focus').waitFor({ timeout: 3000 });
    assert.equal(await drawer.getAttribute("aria-expanded"), "true");
    assert.equal(await page.evaluate(() => localStorage.getItem("piora-file-tree-share")), savedShare);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await rm(root, { recursive: true, force: true });
  }
});
