import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = resolve(import.meta.dirname, "../..");
const card = {
  version: 1, title: "采购清单", summary: "按人数计算采购量。", display: "chart",
  fields: [
    { id: "people", label: "人数", kind: "range", initial: 4, min: 1, max: 10, step: 1 },
    { id: "quantity", label: "每人数量", kind: "number", initial: 2, min: 1, max: 10, step: 1 },
    { id: "extra", label: "备份", kind: "toggle", initial: false },
    { id: "reserve", label: "额外预留", kind: "choice", initial: 0, options: [{ label: "无", value: 0 }, { label: "三瓶", value: 3 }] },
  ],
  rows: [
    { label: "饮用水", operation: "product", args: ["people", "quantity"], unit: "瓶" },
    { label: "备用水", operation: "sum", args: ["extra", "reserve"], unit: "瓶" },
  ],
};
const partial = "按四人估算，每人两瓶。\n\n```piora-ui\n";
const reply = partial + JSON.stringify(card) + "\n```";

test("assistant cards stream, recalculate locally, and retain parameters across changes and reload", { timeout: 120_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "piora-intelligent-ui-"));
  let browser;
  t.after(async () => {
    await browser?.close();
    await rm(root, { recursive: true, force: true });
  });
  const loader = join(root, "typescript.cjs");
  const cssLoader = join(root, "style.cjs");
  const entry = join(root, "entry.tsx");
  await writeFile(loader, `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=source=>ts.transpileModule(source,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
  await writeFile(cssLoader, 'module.exports=source=>"export default "+JSON.stringify(Object.fromEntries([...source.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],m[1]])))');
  await writeFile(entry, `import { useState } from "react";
    import { createRoot } from "react-dom/client";
    import { MarkdownBody } from "@/components/MarkdownBody";
    import { RenderErrorBoundary as MessageBoundary } from "@/components/RenderErrorBoundary";
    import { LaboratorySettings } from "@/components/LaboratorySettings";
    import { ReplyInteractionContext, useReplyInteraction } from "@/components/intelligent-ui/ReplyInteractionContext";
    import { useLaboratorySettings } from "@/hooks/useLaboratorySettings";
    import { I18nProvider, useI18n } from "@/hooks/useI18n";
    function App() {
      const [text, setText] = useState("普通回复");
      const [streaming, setStreaming] = useState(false);
      const [session, setSession] = useState("original");
      const [leaf, setLeaf] = useState("");
      const [followUp, setFollowUp] = useState("");
      const [settingsReady, setSettingsReady] = useState(!new URLSearchParams(location.search).has("cold"));
      const settings = useLaboratorySettings();
      const interaction = useReplyInteraction(settings.ready && settingsReady ? settings.intelligentUiEnabled : undefined, streaming, setFollowUp,
        { sessionId:session, leaf, branched:!!leaf, connect:streaming ? undefined : async () => () => {} });
      const {setLocale} = useI18n();
      window.replyFixture = { setText, setSession, setLeaf, setStreaming, setLocale, setSettingsReady,
        followUp: (timestamp = 100) => interaction.followUpData?.([{ role: "assistant", timestamp }]) };
      return <><LaboratorySettings/>
        <main data-streaming={streaming}>
          <ReplyInteractionContext.Provider value={interaction}>
            <MessageBoundary resetKey={text} fallbackLabel="Whole message failed">
              <MarkdownBody className="markdown-assistant-message" isStreaming={streaming} htmlArtifactSourceId={session + ":100:0"}>{text}</MarkdownBody>
            </MessageBoundary>
          </ReplyInteractionContext.Provider>
          <textarea aria-label="Follow-up draft" value={followUp} readOnly/>
        </main>
      </>;
    }
    createRoot(document.getElementById("root")).render(<I18nProvider><App/></I18nProvider>);`);
  const compiler = webpack({
    mode: "development", devtool: false, target: "web", entry, output: { path: root, filename: "bundle.js", publicPath: "/" },
    resolve: { extensions: [".tsx", ".ts", ".js"], alias: { "@": repo }, modules: [join(repo, "node_modules"), "node_modules"] },
    module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: loader }, { test: /\.css$/, use: cssLoader }] },
  });
  await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() =>
    error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve(),
  )));
  t.signal.throwIfAborted();
  browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
  // The test cleanup can run while the browser is still launching on a slow host.
  if (t.signal.aborted) {
    await browser.close();
    t.signal.throwIfAborted();
  }
  const page = await browser.newPage({ viewport: { width: 375, height: 870 } });
  const errors = [], requests = [];
  const operations = [];
  let failedChunk;
  page.on("pageerror", error => errors.push(error.message));
  let settings = { planGoalEnabled: true, intelligentUiEnabled: false };
  const fullCss = await readFile(join(repo, "app/globals.css"), "utf8");
  const css = fullCss.slice(fullCss.indexOf(".reply-card {"), fullCss.indexOf(".markdown-table-wrap {"));
  await page.addInitScript(() => localStorage.setItem("pi-locale", "zh-CN"));
  await page.route("http://reply-cards.test/**", async route => {
    const url = new URL(route.request().url());
    requests.push(url.pathname);
    if (failedChunk && url.pathname.includes(failedChunk)) return route.abort("failed");
    if (url.pathname.endsWith("/history") && url.searchParams.has("branchKey")) {
      return route.fulfill({ json: { branchKey: url.searchParams.get("leafId").startsWith("side") ? "side" : "" } });
    }
    if (url.pathname.endsWith("/card-action")) {
      const body = route.request().postDataJSON();
      operations.push(body);
      if (body.operation === "save") return route.abort("failed");
      if (body.operation === "verify") return route.fulfill({ json: { status: "verified", path: "piora-card-copy.json" } });
      return route.fulfill({ json: { status: "preview", values: { people: 6, extra: false, reserve: 0, quantity: 2 } } });
    }
    if (url.pathname === "/api/settings/laboratory") {
      if (route.request().method() === "PUT") settings = { ...settings, ...route.request().postDataJSON() };
      return route.fulfill({ json: settings });
    }
    if (url.pathname.endsWith(".js")) return route.fulfill({ contentType: "application/javascript", body: await readFile(join(root, basename(url.pathname))) });
    if (url.pathname.startsWith("/api/")) return route.fulfill({ json: {} });
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: `<!doctype html><style>
      :root{--bg:#fff;--bg-panel:#f1f4f9;--border:#8a97aa;--text:#202838;--accent:#184bae;--radius-panel:12px;--radius-control:5px}
      *{box-sizing:border-box}body{margin:8px;font:14px system-ui}${css}</style><div id="root"></div><script src="/bundle.js"></script>` });
  });
  const show = (text, streaming) => page.evaluate(({ text, streaming }) => {
    window.replyFixture.setStreaming(streaming);
    window.replyFixture.setText(text);
    return performance.now();
  }, { text, streaming });
  const buy = page.getByRole("region", { name: "采购清单" });
  const water = buy.getByRole("row", { name: /饮用水/ });
  const toggle = page.getByRole("switch", { name: "Intelligent UI" });
  await page.goto("http://reply-cards.test/");
  await page.getByText("普通回复", { exact: true }).waitFor();
  assert.equal(await toggle.getAttribute("aria-checked"), "false");
  await show(reply, false);
  await water.getByText("8 瓶", { exact: true }).waitFor();
  assert.equal(await buy.getByRole("slider").count(), 0);
  assert.equal(requests.some(url => url.includes("InteractiveReplyCard")), false);

  await toggle.click();
  await page.waitForFunction(() => document.querySelector('[role="switch"][aria-label="Intelligent UI"]')?.getAttribute("aria-checked") === "true");
  const started = await show(partial + '{"version":', true);
  await page.getByText("正在接收交互卡片…").waitFor();
  assert.equal(await buy.getByRole("slider").count(), 0);
  await show(reply, true);
  await buy.waitFor();
  const firstCard = await page.evaluate(() => performance.now());
  const slider = buy.getByRole("slider", { name: /人数/ });
  await slider.waitFor();
  const controlReady = await page.evaluate(() => performance.now());
  assert.equal(await page.locator("main").getAttribute("data-streaming"), "true");
  await slider.focus();
  await slider.press("ArrowRight");
  await water.getByText("10 瓶", { exact: true }).waitFor();
  await show(reply + "\n\n还有一条文字说明。", true);
  await page.getByText("还有一条文字说明。").waitFor();
  assert.equal(await slider.inputValue(), "5");
  assert.equal(await slider.evaluate(element => element === document.activeElement), true);

  await toggle.click();
  await page.waitForFunction(() => document.querySelector('[role="switch"][aria-label="Intelligent UI"]')?.getAttribute("aria-checked") === "false");
  assert.equal(await slider.isVisible(), true, "changing the setting mid-reply preserves the active card");
  await show(reply + "\n\n还有一条文字说明。", false);
  await page.waitForFunction(() => document.querySelector("main").dataset.streaming === "false");
  await slider.waitFor({ state: "detached" });
  await water.getByText("10 瓶", { exact: true }).waitFor();
  const completed = await page.evaluate(() => performance.now());
  assert.equal(await page.evaluate(() => window.replyFixture.followUp()), undefined);
  await toggle.click();
  await slider.waitFor();
  const beforeEdits = requests.filter(path => path.startsWith("/api/agent/")).length;
  const localStart = await page.evaluate(() => performance.now());
  await buy.getByRole("spinbutton", { name: "每人数量" }).fill("3");
  await buy.getByRole("checkbox", { name: "备份" }).check();
  await buy.getByRole("combobox", { name: "额外预留" }).selectOption("3");
  await water.getByText("15 瓶", { exact: true }).waitFor();
  await buy.getByRole("row", { name: /备用水/ }).getByText("4 瓶", { exact: true }).waitFor();
  const edited = await page.evaluate(() => performance.now());
  const expected = [{ people: 5, quantity: 3, extra: true, reserve: 3 }];
  const currentInputs = () => page.evaluate(() => window.replyFixture.followUp());
  assert.deepEqual(await currentInputs(), expected);
  assert.equal(await page.evaluate(() => window.replyFixture.followUp(101)), undefined);
  await buy.getByRole("button", { name: "带入追问" }).click();
  const draft = await page.getByRole("textbox", { name: "Follow-up draft" }).inputValue();
  assert.match(draft, /人数 = 5/);
  assert.match(draft, /额外预留 = 三瓶/);
  assert.equal(requests.filter(path => path.startsWith("/api/agent/")).length, beforeEdits);
  assert.ok(await buy.evaluate(element => element.scrollWidth <= element.clientWidth));

  await page.evaluate(() => history.replaceState(null, "", "?cold"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByText("普通回复", { exact: true }).waitFor();
  await show(reply, true);
  await water.getByText("15 瓶", { exact: true }).waitFor();
  assert.equal(await slider.count(), 0);
  await page.evaluate(() => window.replyFixture.setSettingsReady(true));
  await slider.waitFor();
  assert.equal(await slider.inputValue(), "5");
  await page.waitForFunction(() => window.replyFixture.followUp());
  assert.deepEqual(await currentInputs(), expected);
  await show(reply, false);
  await page.evaluate(() => window.replyFixture.setSession("other"));
  await water.getByText("8 瓶", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.replyFixture.followUp()), undefined);
  await page.evaluate(() => window.replyFixture.setSession("original"));
  await water.getByText("15 瓶", { exact: true }).waitFor();
  await page.evaluate(() => window.replyFixture.setLeaf("side"));
  await page.waitForFunction(() => document.querySelector("input[type=range]")?.value === "4");
  assert.equal(await page.evaluate(() => window.replyFixture.followUp()), undefined);
  await slider.press("ArrowRight");
  await water.getByText("10 瓶", { exact: true }).waitFor();
  await page.evaluate(() => window.replyFixture.setLeaf("main"));
  await water.getByText("15 瓶", { exact: true }).waitFor();
  await page.evaluate(() => window.replyFixture.setLeaf("side-next"));
  await water.getByText("10 瓶", { exact: true }).waitFor();
  await page.evaluate(() => window.replyFixture.setLeaf(""));
  await water.getByText("15 瓶", { exact: true }).waitFor();
  await toggle.click();
  await buy.getByRole("slider").waitFor({ state: "detached" });
  await water.getByText("15 瓶", { exact: true }).waitFor();
  await page.evaluate(() => window.replyFixture.setLocale("en"));
  await show(partial + '{"version":2}\n```\n\nRead this next paragraph.', false);
  await page.getByRole("status").getByText(/could not be displayed/).waitFor();
  await page.getByText("Read this next paragraph.").waitFor();
  assert.deepEqual(errors, []);
  t.diagnostic(`Fixture timings in milliseconds: first card ${Math.round(firstCard - started)}, controls ${Math.round(controlReady - started)}, reply completion ${Math.round(completed - started)}, three local edits ${Math.round(edited - localStart)}`);

  await toggle.click();
  await page.evaluate(() => window.replyFixture.setSession("conflict"));
  await show(reply, false);
  await slider.waitFor();
  await slider.press("ArrowRight");
  assert.equal(await slider.inputValue(), "5");
  await show(reply.replace("按人数计算采购量。", "新一版采购清单"), false);
  await buy.getByText(/The card changed/).waitFor();
  assert.equal(await page.evaluate(() => window.replyFixture.followUp()), undefined);
  assert.equal(await slider.count(), 0, "a changed specification cannot silently replace user edits");
  await buy.getByRole("button", { name: "Keep these values" }).click();
  assert.equal(await slider.inputValue(), "5");
  await page.evaluate(() => window.replyFixture.setSession("playground"));
  const scene = { ...card, actions: ["save", "refresh"], activity: { kind: "catch", speed: "people", shape: "star" } };
  const interactive = partial + JSON.stringify(scene) + "\n```";
  await show(interactive, false);
  await buy.getByRole("button", { name: "Read project data" }).click();
  await buy.getByRole("button", { name: "Apply new values" }).waitFor();
  assert.equal(await slider.inputValue(), "4", "refresh only previews inputs");
  await slider.press("ArrowRight");
  assert.ok(await buy.getByRole("button", { name: "Apply new values" }).isDisabled());
  await buy.getByRole("button", { name: "Keep current values" }).click();
  await buy.getByRole("button", { name: "Read project data" }).click();
  await buy.getByRole("button", { name: "Apply new values" }).click();
  assert.equal(await slider.inputValue(), "6");
  await buy.getByRole("button", { name: "Save a JSON copy" }).click();
  await buy.getByText(/Save status unknown/).waitFor();
  await buy.getByRole("button", { name: "Check saved copy" }).click();
  await buy.getByText(/Verified the saved copy/).waitFor();
  assert.deepEqual(operations.map(item => item.operation), ["refresh", "refresh", "save", "verify"]);
  assert.equal(operations.at(-1).values.people, 6);
  await page.evaluate(() => {
    document.documentElement.style.cssText = "--bg-panel:#1a2030;--text:#fafafa;--accent:#83cfff;--bg:#121417;color:var(--text);background:var(--bg)";
  });
  const arena = buy.getByRole("img", { name: /Catch the falling/ });
  await buy.getByRole("button", { name: "Play", exact: true }).click();
  await arena.press("ArrowRight");
  await page.waitForFunction(() => Number(document.querySelector(".reply-activity rect")?.getAttribute("x")) > 132);
  const fps = await arena.evaluate(async element => {
    const changes = [];
    const start = performance.now();
    const observer = new MutationObserver(() => changes.push(performance.now()));
    observer.observe(element.querySelector("g"), { attributes: true, attributeFilter: ["transform"] });
    await new Promise(resolve => setTimeout(resolve, 1000));
    observer.disconnect();
    return changes.length * 1000 / (performance.now() - start);
  });
  assert.ok(fps > 0 && fps <= 32, "bounded animation rate");
  t.diagnostic("Measured game frames per second " + fps.toFixed(1));
  await buy.getByRole("button", { name: "Pause" }).click();
  const paused = await arena.locator("g").getAttribute("transform");
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await arena.locator("g").getAttribute("transform"), paused);
  assert.ok(await buy.evaluate(element => element.scrollWidth <= element.clientWidth));
  assert.equal(requests.filter(url => url.startsWith("/api/agent/")).length, beforeEdits);

  // Simulate independent failures of the controls and the outer card loader.
  settings.intelligentUiEnabled = true;
  for (failedChunk of ["InteractiveReplyCard", "ReplyCardBlock"]) {
    await page.goto("http://reply-cards.test/");
    await page.waitForFunction(() => document.querySelector('[role="switch"][aria-label="Intelligent UI"]')?.getAttribute("aria-checked") === "true");
    const caught = page.waitForEvent("console", {
      predicate: message => message.text().includes("Piora could not render an isolated surface"),
      timeout: 10_000,
    });
    await show(reply + "\n\nThe rest of this answer stays readable.", false);
    await caught;
    assert.equal(await page.getByText("Whole message failed").count(), 0);
    await page.getByText("按四人估算，每人两瓶。").waitFor();
    await page.getByText("The rest of this answer stays readable.").waitFor();
    if (failedChunk === "InteractiveReplyCard") {
      await water.getByText("15 瓶", { exact: true }).waitFor();
      assert.equal(await buy.getByRole("slider").count(), 0);
    } else {
      assert.equal(await page.locator("main pre code").textContent(), JSON.stringify(card));
    }
  }
  assert.deepEqual(errors, []);
});
