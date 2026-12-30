import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";
const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "..");
async function bundleUI(directory) {
  await writeFile(path.join(directory,"loader.cjs"),`const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
  await writeFile(path.join(directory,"css.cjs"),`module.exports=function(s){const prefix=this.resourcePath.replace(/.*[\\\\/]/,'').replace(/\\W/g,'')+'_';const names=Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],prefix+m[1]]));const css=s.replace(/\\.([a-zA-Z][\\w-]*)/g,(m,n)=>'.'+names[n]);return 'const style=document.createElement("style");style.textContent='+JSON.stringify(css)+';document.head.appendChild(style);export default '+JSON.stringify(names)}`);
  await writeFile(path.join(directory,"entry.tsx"),`
    import React,{useState} from "react";import{createRoot}from"react-dom/client";
    import{I18nProvider}from ${JSON.stringify(path.join(repo,"hooks/useI18n.tsx"))};
    import{ChatInput}from ${JSON.stringify(path.join(repo,"components/ChatInput.tsx"))};
    import{latestReplySource}from ${JSON.stringify(path.join(repo,"lib/reply-suggestions.ts"))};
    import{readComposerRecord}from ${JSON.stringify(path.join(repo,"lib/reply-storage.ts"))};
    window.readComposerRecord=readComposerRecord;window.sent=[];
    const source=latestReplySource([{role:"assistant",stopReason:"stop",content:[{type:"text",
      text:location.search.includes("oversized")?"整段回答".repeat(50000):"已完成"}]}],
      [location.search.includes("oversized")?"long-answer":"a"],{allowPredictionOnly:true});
    function Fixture(){
      const [session,setSession]=useState('one');
      const [leaf,setLeaf]=useState('a');
      const [busy,setBusy]=useState(false);
      const [modelId,setModelId]=useState('chat');
      return <main style={{maxWidth:540,margin:'40px auto',padding:20}}>
        <button onClick={()=>setSession(session==='one'?'two':'one')}>切换会话</button>
        <button onClick={()=>setLeaf(leaf==='a'?'branch':'a')}>切换分支</button>
        <button onClick={()=>setBusy(!busy)}>运行状态</button>
        <button onClick={()=>setModelId('other-chat')}>切换模型</button>
        <ChatInput draftKey={'fixture:'+session} isStreaming={busy}
          replySource={busy||!source?null:{sessionId:session,leafId:leaf,...source}}
          onAbort={()=>setBusy(false)} model={{provider:'fixture',modelId}}
          modelList={[{provider:'fixture',id:'chat',name:'Chat model'},{provider:'fixture',id:'other-chat',name:'Other chat model'}]}
          onSend={async(text,images,files,onDurable)=>{window.sent.push(text);onDurable?.('receipt');setBusy(true);return true}}/>
      </main>
    }
    localStorage.setItem('pi-locale','zh-CN');document.documentElement.classList.toggle('dark',location.search.includes('dark'));createRoot(document.getElementById('root')).render(<I18nProvider><Fixture/></I18nProvider>);
  `);
  const compiler=webpack({mode:"development",target:"web",devtool:false,entry:path.join(directory,"entry.tsx"),output:{path:directory,filename:"bundle.js"},resolve:{extensions:[".tsx",".ts",".js"],modules:[path.join(repo,"node_modules"),"node_modules"],alias:{"@":repo}},module:{parser:{javascript:{dynamicImportMode:"eager"}},rules:[{test:/\.tsx?$/,exclude:/node_modules/,use:path.join(directory,"loader.cjs")},{test:/\.css$/,use:path.join(directory,"css.cjs")}]},plugins:[new webpack.DefinePlugin({"process.env.NEXT_PUBLIC_APP_VERSION":JSON.stringify("test")})]});
  await new Promise((resolve,reject)=>compiler.run((error,stats)=>compiler.close(()=>error||stats.hasErrors()?reject(error||new Error(stats.toString({all:false,errors:true}))):resolve())));
  return {bundle:await readFile(path.join(directory,"bundle.js")),css:(await readFile(path.join(repo,"app/globals.css"),"utf8")).replace(/@import[^;]+;/g,"")+"\nbody{margin:0;overflow-x:hidden;background:var(--bg);color:var(--text);font-family:Inter,'Microsoft YaHei UI',sans-serif}*{box-sizing:border-box}button{font:inherit}"};
}
test("prediction stays out of drafts until Tab and follows the current branch and session", { timeout: 120_000 }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "piora-predict-"));
  const original = "请继续补充测试，并解释每个测试场景覆盖了哪一类失败，以及失败时的恢复方式。".repeat(2);
  const defaultPrediction = original.slice(0, 50);
  const branch = "请整理这个分支的修改。";
  const other = "请查看另一个会话里的结果。";
  const requests = [];
  const quickReplies = [];
  const outcomes = [];
  let browser;
  let finishFirst;
  const firstResponse = new Promise(resolve => { finishFirst = resolve; });
  try {
    const { bundle, css } = await bundleUI(directory);
    browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
    const page = await browser.newPage();
    await page.addInitScript(() => {
      if (!location.search.includes("legacy")) return;
      localStorage.setItem("piora-input-prediction-v1", JSON.stringify({
        enabled: true, model: { provider: "fixture", modelId: "small" }, timeoutMs: 5_000, maxCharacters: 72,
      }));
    });
    await page.route("http://localhost:31997/**", async route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/bundle.js") return route.fulfill({ body: bundle, contentType: "text/javascript" });
      if (url.pathname === "/style.css") return route.fulfill({ body: css, contentType: "text/css" });
      if (url.pathname.endsWith("/input-prediction")) {
        const { leafId } = route.request().postDataJSON();
        const session = url.pathname.split("/")[3];
        requests.push({ session, leafId });
        if (outcomes.length) {
          const outcome = outcomes.shift();
          return outcome === "offline" ? route.abort("failed") : route.fulfill(outcome);
        }
        if (requests.length === 1) await firstResponse;
        if (requests.length === 2) return route.fulfill({ status: 409, json: { error: "Stale source" } });
        return route.fulfill({ json: { text: session === "two" ? other : leafId === "branch" ? branch : original } }).catch(() => {});
      }
      if (url.pathname.endsWith("/reply-suggestions")) {
        quickReplies.push(route.request().postDataJSON().sourceEntryId);
        return route.fulfill({ json: { groups: [] } });
      }
      if (url.pathname.startsWith("/api/")) return route.fulfill({ json: {} });
      return route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/style.css"><div id="root"></div><script src="/bundle.js"></script>',
      });
    });
    await page.goto("http://localhost:31997/?legacy");
    const input = page.locator("textarea").first();
    const send = page.getByRole("button", { name: "发送", exact: true });
    await input.waitFor();
    const defaultPlaceholder = await input.getAttribute("placeholder");
    const defaultHeight = await input.evaluate(element => element.clientHeight);
    await page.waitForTimeout(1_000);
    assert.deepEqual(requests, [], "legacy opt-in does not make a new model call");
    await input.press("Tab");
    assert.equal(await input.inputValue(), "");

    const firstRequest = page.waitForRequest(r => r.url().endsWith("/one/input-prediction"));
    await page.evaluate(() => {
      localStorage.setItem("piora-input-prediction-v2", JSON.stringify({
        enabled: true, model: { provider: "fixture", modelId: "small" }, timeoutMs: 5_000,
      }));
      window.dispatchEvent(new Event("piora:input-prediction"));
    });
    const defaults = (await firstRequest).postDataJSON();
    assert.equal(defaults.maxCharacters, 50);
    assert.equal(defaults.prompt, "");
    assert.equal(await page.getByText("正在生成下一条输入建议…").count(), 0, "no status during a pending request");
    assert.equal(await page.locator(".compaction-progress-spinner").count(), 0);
    assert.equal(await input.evaluate(element => element.clientHeight), defaultHeight);
    await page.getByRole("button", { name: "切换分支" }).click();
    await page.getByPlaceholder(branch, { exact: true }).waitFor();
    finishFirst();
    assert.deepEqual(requests, [
      { session: "one", leafId: "a" },
      { session: "one", leafId: "branch" },
      { session: "one", leafId: "branch" },
    ]);

    await page.getByRole("button", { name: "切换会话" }).click();
    await page.getByPlaceholder(other, { exact: true }).waitFor();
    await page.getByRole("button", { name: "切换会话" }).click();
    await page.getByPlaceholder(branch, { exact: true }).waitFor();
    await page.getByRole("button", { name: "切换分支" }).click();
    await page.getByPlaceholder(defaultPrediction, { exact: true }).waitFor();
    assert.deepEqual(requests.at(-1), { session: "one", leafId: "a" }, "returning to a cancelled branch requests it again");
    assert.ok(await input.evaluate(element => element.clientHeight) > defaultHeight, "long predictions show multiple lines");
    assert.equal(await input.inputValue(), "");
    assert.equal(await send.isDisabled(), true);
    assert.equal(await page.evaluate(async () => (await window.readComposerRecord("drafts", "fixture:one"))?.value ?? ""), "");
    await input.press("Shift+Tab");
    assert.equal(await input.inputValue(), "");
    await input.fill("我的输入");
    await page.waitForFunction(async () => (await window.readComposerRecord("drafts", "fixture:one"))?.value === "我的输入");
    assert.equal(await input.getAttribute("placeholder"), defaultPlaceholder);
    await page.reload();
    await page.waitForFunction(() => document.querySelector("textarea")?.value === "我的输入");
    assert.equal(await input.getAttribute("placeholder"), defaultPlaceholder);
    await input.fill("");
    await page.getByPlaceholder(defaultPrediction, { exact: true }).waitFor();
    await input.press("Tab");
    assert.equal(await input.inputValue(), defaultPrediction);
    assert.deepEqual(await page.evaluate(() => window.sent), []);
    await page.waitForFunction(async value => (await window.readComposerRecord("drafts", "fixture:one"))?.value === value, defaultPrediction);

    const update = page.waitForRequest(r => r.url().endsWith("/one/input-prediction"));
    await page.evaluate(() => {
      const key = "piora-input-prediction-v2";
      const settings = JSON.parse(localStorage.getItem(key));
      localStorage.setItem(key, JSON.stringify({ ...settings, maxCharacters: 12, prompt: "用一句话追问" }));
      window.dispatchEvent(new Event("piora:input-prediction"));
    });
    await input.fill("");
    const preferences = (await update).postDataJSON();
    assert.equal(preferences.maxCharacters, 12);
    assert.equal(preferences.prompt, "用一句话追问");
    const customPrediction = original.slice(0, 12);
    await page.getByPlaceholder(customPrediction, { exact: true }).waitFor();
    await input.press("Tab");
    assert.equal(await input.inputValue(), customPrediction);
    await input.fill(`${customPrediction} 也请写一份小结。`);
    await send.click();
    assert.deepEqual(await page.evaluate(() => window.sent), [`${customPrediction} 也请写一份小结。`]);

    await page.evaluate(() => {
      localStorage.removeItem("piora-input-prediction-v1");
      localStorage.removeItem("piora-input-prediction-v2");
    });
    const following = page.waitForRequest(request => request.url().endsWith("/one/input-prediction"));
    await page.goto("http://localhost:31997/?fresh");
    assert.equal((await following).postDataJSON().model, null);
    await page.getByPlaceholder(defaultPrediction, { exact: true }).waitFor();
    const switchedModel = page.waitForRequest(request => request.url().endsWith("/one/input-prediction"));
    await page.getByRole("button", { name: "切换模型" }).click();
    assert.equal((await switchedModel).postDataJSON().model, null);
    await page.getByPlaceholder(defaultPrediction, { exact: true }).waitFor();
    const retry = page.getByRole("button", { name: "重新生成建议" });
    const loading = page.getByText("正在生成下一条输入建议…", { exact: true });
    const capture = async name => {
      if (process.env.PIORA_ISSUE_SCREENSHOTS) await page.locator("main").screenshot({
        path: path.join(process.env.PIORA_ISSUE_SCREENSHOTS, name + ".png"), animations: "disabled",
      });
    };
    const expectSilent = async (reason) => {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      assert.equal(await retry.count(), 0, reason);
      assert.equal(await loading.count(), 0, reason);
      assert.equal(await page.locator("main [role=status]").filter({ hasText: /输入建议|输入预测|建议生成/ }).count(), 0, reason);
      assert.equal(await input.getAttribute("placeholder"), defaultPlaceholder, reason);
      assert.equal(await input.getAttribute("aria-keyshortcuts"), null, reason);
      assert.equal(await input.inputValue(), "", reason);
      assert.equal(await input.evaluate(element => element.clientHeight), defaultHeight, reason);
      assert.equal(await send.isDisabled(), true, reason);
    };
    const changePrompt = async prompt => {
      await page.evaluate(prompt => {
        localStorage.setItem("piora-input-prediction-v2", JSON.stringify({ enabled: true, model: null, timeoutMs: 30_000, prompt }));
        window.dispatchEvent(new Event("piora:input-prediction"));
      }, prompt);
    };
    const isPrediction = r => r.url().endsWith("/input-prediction");
    outcomes.push({ status: 422, json: { reason: "timeout" } });
    const timedOut = page.waitForResponse(isPrediction);
    await page.getByRole("button", { name: "切换分支" }).click();
    assert.equal(await loading.count(), 0);
    await (await timedOut).finished();
    await expectSilent("timeout");
    await capture("887-timeout");
    for (const [label, outcome] of [
      ["failed", { status: 422, json: { reason: "failed" } }],
      ["context_too_large", { status: 413, json: { reason: "context_too_large" } }],
      ["rejected", { status: 403, json: {} }],
      ["model_unavailable", { status: 422, json: { reason: "model_unavailable" } }],
      ["network_error", { status: 422, json: { reason: "network_error" } }],
      ["provider_error", { status: 422, json: { reason: "provider_error" } }],
      ["busy", { status: 429, json: { reason: "busy" } }],
      ["server_error", { status: 500, contentType: "text/html", body: "<html>Server error</html>" }],
      ["invalid", { json: { text: 12 } }],
      ["empty", { json: { text: "" } }],
      ["offline", "offline"],
    ]) {
      outcomes.push(outcome);
      const done = outcome === "offline" ? page.waitForEvent("requestfailed", isPrediction)
        : page.waitForResponse(isPrediction).then(response => response.finished());
      await changePrompt(label);
      await done;
      await expectSilent(label);
      if (label === "failed") await capture("prediction-silent");
    }
    const beforeConflict = requests.length;
    outcomes.push({ status: 409, json: {} }, { status: 409, json: {} });
    const conflict = page.waitForResponse(r => isPrediction(r) && requests.length === beforeConflict + 2);
    await changePrompt("stale");
    await (await conflict).finished();
    await expectSilent("stale after the single reconciliation retry");
    await input.press("Tab");
    assert.equal(await input.inputValue(), "");
    await input.fill("手动输入的消息");
    assert.equal(await send.isEnabled(), true);
    assert.equal(requests.length, beforeConflict + 2);
    outcomes.push({ json: { text: branch } });
    await changePrompt("recovered");
    await input.fill("");
    await page.getByPlaceholder(branch, { exact: true }).waitFor();
    await capture("887-result");
    assert.equal(await input.inputValue(), "");
    assert.equal(await retry.count(), 0);
    assert.equal(await loading.count(), 0);
    await page.evaluate(() => {
      localStorage.setItem("piora-input-prediction-v2", JSON.stringify({ enabled: false, model: null, timeoutMs: 30_000 }));
    });
    const requestsBeforeReload = requests.length;
    await page.reload();
    await input.waitFor();
    await page.waitForTimeout(1_000);
    assert.equal(requests.length, requestsBeforeReload, "a saved opt-out survives reload");
    assert.equal(await input.getAttribute("placeholder"), defaultPlaceholder);
    await page.evaluate(() => localStorage.removeItem("piora-input-prediction-v2"));
    const longRequest = page.waitForRequest(isPrediction);
    await page.goto("http://localhost:31997/?oversized");
    assert.equal((await longRequest).postDataJSON().sourceEntryId, "long-answer");
    await page.getByPlaceholder(defaultPrediction, { exact: true }).waitFor();
    assert.ok(quickReplies.includes("a"));
    assert.ok(!quickReplies.includes("long-answer"), "do not extract quick replies from a cut paragraph");
    await input.press("Tab");
    assert.equal(await input.inputValue(), defaultPrediction);
    assert.deepEqual(await page.evaluate(() => window.sent), []);
  } finally {
    finishFirst();
    await browser?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
