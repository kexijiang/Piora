import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { Readable } from "node:stream";
import { mkdtemp, mkdir, writeFile, readFile, copyFile, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";
import { chromium } from "playwright-core";

const repo = path.resolve(import.meta.dirname, "../..");
const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const { GET } = await createJiti(import.meta.url, { alias: { "@": repo } }).import("../../app/api/files/[...path]/route.ts");

async function renderFixture(directory, paths, sessionId) {
  await writeFile(path.join(directory, "loader.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});
    module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
  await writeFile(path.join(directory, "css.cjs"), 'module.exports=s=>"export default "+JSON.stringify(Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],m[1]])))');
  await writeFile(path.join(directory, "entry.tsx"), `
    import {useState} from "react";
    import {createRoot} from "react-dom/client";
    import {I18nProvider} from "@/hooks/useI18n";
    import {FileViewer} from "@/components/FileViewer";
    import {ReplyFiles} from "@/components/message-view/ReplyFiles";
    import {ReplyFileLink} from "@/components/message-view/ReplyFileLink";
    import {openFileTab} from "@/lib/file-tabs";
    const paths=${JSON.stringify(paths)}, sessionId=${JSON.stringify(sessionId)};
    function App() {
      const [tab,setTab]=useState(null), [active,setActive]=useState(true);
      const open=(filePath,options)=>{setActive(true);setTab(openFileTab([],{id:filePath,label:filePath,filePath},options)[0]);};
      return <main>
        <article>
          <button onClick={()=>setActive(a=>!a)}>Toggle</button>
          <button onClick={()=>setTab(null)}>Close</button>
          <ReplyFiles onOpenFile={open} sessionId={sessionId}>
            {paths.map(path=><ReplyFileLink path={path} href={path} key={path} hasLocation={false} sessionId={sessionId}
              onOpen={()=>open(path,{sourceSessionId:sessionId})}>{path.split("/").pop()}</ReplyFileLink>)}
          </ReplyFiles>
        </article>
        <aside>{tab && <FileViewer {...tab} active={active}/>}</aside>
      </main>;
    }
    createRoot(document.getElementById("root")).render(<I18nProvider><App/></I18nProvider>);`);
  const compiler = webpack({ mode: "development", target: "web", devtool: false, entry: path.join(directory, "entry.tsx"),
    output: { path: directory, filename: "bundle.js" },
    resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules"), "node_modules"], alias: { "@": repo } },
    module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(directory, "loader.cjs") },
      { test: /\.css$/, use: path.join(directory, "css.cjs") }] } });
  await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() =>
    error || stats.hasErrors() ? reject(error || Error(stats.toString({ all: false, errors: true }))) : resolve())));
}

// Both fixtures are 160 × 90 canvas recordings of a moving rectangle, made with
// Edge MediaRecorder and captureStream(10). No microphone or audio track.
test("reply cards stream silent H.264 MP4 and VP9 WebM through the file route and release hidden players", { timeout: 120000 }, async t => {
  // Keep fixtures outside OS temp directories so the process-file filter does not hide deliverables.
  const directory = await mkdtemp(path.join(repo, "piora-media-test-"));
  const previousRoots = globalThis.__piAllowedRootsCache;
  const previousSessions = globalThis.__piSessionPathCache;
  let browser, server;
  try {
    const root = path.join(directory, "workspace");
    await mkdir(root);
    const sessionId = "9d511012-12ca-4039-aa03-000000001111";
    const files = ["silent.mp4", "silent.webm", "broken.mp4", "broken.mp3", "data.csv", "data.tsv"]
      .map(name => path.join(name === "silent.webm" ? directory : root, name).replaceAll("\\", "/"));
    for (const file of files.slice(0, 2)) await copyFile(path.join(repo, "lib/file-preview/fixtures", path.basename(file)), file);
    for (const file of files.slice(2, 4)) await writeFile(file, "invalid media");
    await writeFile(files[4], 'name,value\r\n"中,文",42');
    await writeFile(files[5], 'test\t"first\nsecond"');
    const sessionFile = path.join(directory, "media-session.jsonl");
    const timestamp = "2026-01-01T00:00:00.000Z";
    await writeFile(sessionFile, [
      { type: "session", version: 3, id: sessionId, timestamp, cwd: root },
      { type: "message", id: "12abcdef", parentId: null, timestamp, message: { role: "assistant", content: files[1] } },
    ].map(entry => JSON.stringify(entry)).join("\n") + "\n");
    globalThis.__piSessionPathCache = new Map([[sessionId, sessionFile]]);
    globalThis.__piAllowedRootsCache = { roots: new Set([root]), expiresAt: Date.now() + 180000 };
    await renderFixture(directory, files, sessionId);
    const css = await readFile(path.join(repo, "components/file-viewer/PreviewShell.module.css"), "utf8");
    const requests = [], errors = [];
    const watchers = new Set();
    server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url, "http://127.0.0.1");
        if (url.pathname.startsWith("/api/files/")) {
          const segments = url.pathname.slice(11).split("/").map(decodeURIComponent);
          const type = url.searchParams.get("type");
          const response = await GET(new NextRequest(url, { headers: req.headers }), { params: Promise.resolve({ path: segments }) });
          const name = segments.at(-1);
          requests.push({ name, type, session: url.searchParams.get("sessionId"), range: req.headers.range,
            status: response.status, mime: response.headers.get("content-type") });
          res.writeHead(response.status, Object.fromEntries(response.headers));
          if (!response.body) return res.end();
          const body = Readable.fromWeb(response.body);
          if (type === "watch") watchers.add(body);
          res.on("close", () => { watchers.delete(body); body.destroy(); });
          body.on("error", error => res.destroy(error)).pipe(res);
          return;
        }
        if (/^\/[\w.-]+\.js$/.test(url.pathname)) {
          res.setHeader("Content-Type", "text/javascript");
          return res.end(await readFile(path.join(directory, path.basename(url.pathname))));
        }
        if (url.pathname !== "/") return res.writeHead(404).end();
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(`<!doctype html><style>main{display:grid;grid-template-columns:300px 1fr}aside{height:540px;min-width:0}${css}</style><div id="root"></div><script src="/bundle.js"></script>`);
      } catch (error) { errors.push(error.message); res.writeHead(500).end(); }
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
    const page = await browser.newPage({ viewport: { width: 1180, height: 720 } });
    page.setDefaultTimeout(10000);
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => {
      localStorage.setItem("pi-locale", "zh-CN");
      window.piDesktop = { openPath: async () => { throw Error("unexpected external open"); } };
    });
    await page.goto("http://127.0.0.1:" + server.address().port);
    const openCard = async name => {
      await page.locator(".replyCard").first().waitFor();
      const expandReplyFiles = page.getByRole("button", { name: /^展开其余 \d+ 个文件$/ });
      if (await expandReplyFiles.isVisible()) await expandReplyFiles.click();
      await page.locator(".replyCard").filter({ hasText: name }).getByRole("button", { name: "预览", exact: true }).click();
    };
    const video = page.locator("video");
    const remember = () => page.evaluate(() => { window.previous = document.querySelector("video,audio"); });
    // Chromium can retain the last currentSrc string on an unloaded, detached node.
    // NETWORK_EMPTY and HAVE_NOTHING verify that the old resource was discarded.
    const released = () => page.waitForFunction(() => {
      const old = window.previous;
      return old.paused && !old.isConnected && !old.hasAttribute("src")
        && old.networkState === old.NETWORK_EMPTY && old.readyState === old.HAVE_NOTHING;
    });
    for (const name of ["silent.mp4", "silent.webm"]) {
      await openCard(name);
      if (name.endsWith("webm")) await released();
      await page.waitForFunction(() => document.querySelector("video")?.readyState >= 1 || document.body.innerText.includes("无法解码"));
      const probe = await video.evaluate(node => ({ width: node.videoWidth, duration: node.duration, controls: node.controls,
        autoplay: node.autoplay, paused: node.paused, error: node.error?.message, src: node.currentSrc }));
      t.diagnostic(JSON.stringify({ name, width: probe.width, duration: probe.duration, error: probe.error }));
      assert.equal(probe.width, 160);
      assert.ok(probe.duration > 3 && probe.duration < 10);
      assert.ok(probe.controls && probe.paused && !probe.autoplay);
      assert.equal(new URL(probe.src).searchParams.get("sessionId"), sessionId);
      assert.ok(requests.some(r => r.name === name && r.type === "read" && r.session === sessionId && r.range &&
        r.status === 206 && r.mime === "video/" + name.split(".")[1]));
      assert.equal(await page.locator("aside").getByRole("button", { name: "使用系统默认应用打开" }).count(), name.endsWith("mp4") ? 1 : 0);
      await video.press("Space");
      await page.waitForFunction(() => document.querySelector("video").currentTime > 0.1);
      await video.press("Space");
      await page.waitForFunction(() => document.querySelector("video").paused);
      // Use the actual UA timeline. Its position varies with viewport and platform.
      const cdp = await page.context().newCDPSession(page);
      const { root: tree } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
      function timeline(node) {
        if (node.attributes?.includes("-webkit-media-controls-timeline")) return node;
        for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
          const match = timeline(child);
          if (match) return match;
        }
      }
      const slider = timeline(tree);
      assert.ok(slider, "native video timeline");
      const { model } = await cdp.send("DOM.getBoxModel", { nodeId: slider.nodeId });
      await cdp.detach();
      const [left, top, right, , , bottom] = model.content;
      const y = (top + bottom) / 2;
      await page.mouse.move(left + (right - left) * 0.12, y);
      await page.mouse.down();
      await page.mouse.move(left + (right - left) * 0.65, y, { steps: 8 });
      await page.mouse.up();
      await page.waitForFunction(() => {
        const node = document.querySelector("video");
        return !node.seeking && node.currentTime / node.duration > 0.55 && node.currentTime / node.duration < 0.75 && node.readyState >= 2;
      });
      await video.dblclick();
      await page.waitForFunction(() => document.fullscreenElement?.tagName === "VIDEO");
      await page.evaluate(() => document.exitFullscreen());
      await video.evaluate(node => node.play());
      await remember();
    }
    await page.getByText("Toggle", { exact: true }).click();
    await released();
    assert.equal(await video.count(), 0);
    await page.getByText("Toggle", { exact: true }).click();
    await video.waitFor();
    await remember();
    await page.getByText("Close", { exact: true }).click();
    await released();
    for (const name of ["broken.mp4", "broken.mp3"]) {
      await openCard(name);
      await page.getByText(/播放器无法解码/).waitFor();
      await remember();
      await page.getByText("Close", { exact: true }).click();
      await released();
    }
    for (const [name, value] of [["data.csv", "中,文"], ["data.tsv", "first second"]]) {
      await openCard(name);
      await page.getByRole("table", { name }).getByText(value).waitFor();
      await page.getByText("Close", { exact: true }).click();
    }
    await page.waitForTimeout(100);
    assert.equal(watchers.size, 0);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    server?.closeAllConnections();
    server?.close();
    globalThis.__piAllowedRootsCache = previousRoots;
    globalThis.__piSessionPathCache = previousSessions;
    assert.ok(path.resolve(directory).startsWith(path.join(path.resolve(repo), "piora-media-test-")));
    await rm(directory, { recursive: true, force: true });
  }
});
