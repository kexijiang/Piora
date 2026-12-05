import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
const require = createRequire(import.meta.url); const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "..");
const hookSource = await readFile(path.join(repo, "hooks/useAgentSession.ts"), "utf8");
const scrollIntentCallback = hookSource.slice(hookSource.indexOf("const markUserScrollIntent ="), hookSource.indexOf("const handleScrollPositionChange ="));
const scrollToBottomCallback = hookSource.slice(hookSource.indexOf("const scrollToBottom ="), hookSource.indexOf("const stopInitialBottomPin ="));
const liveFollowGuard = hookSource.indexOf("if (!viewVisible || !liveOutputAutoScrollEnabled || (!agentRunning && !bashRunning) || loading) return");
const liveFollowEffect = hookSource.slice(hookSource.lastIndexOf("useLayoutEffect(() => {", liveFollowGuard), hookSource.indexOf("useLayoutEffect(() => {", liveFollowGuard));

test("chat layout preserves the reading anchor and pins a live reply during its resize", { timeout: 120000 }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "piora-chat-layout-")); let browser;
  try {
    await writeFile(path.join(root, "loader.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
    await writeFile(path.join(root, "entry.tsx"), `import React from "react";import {createRoot} from "react-dom/client";import {VirtualList} from ${JSON.stringify(path.join(repo, "components/VirtualList.tsx"))};
import {followChatBottom,isChatBottomFollowing,observeChatBottomLayout} from ${JSON.stringify(path.join(repo, "lib/chat-bottom-follow.ts"))};
import {CHAT_TAIL_SPACER_SYNC_EVENT,getChatScrollKeyDirection,getChatWheelDirection,isChatScrollRailTarget,measureChatContentScrollHeight,nestedChatCanScroll,setLiveTailPinnedScrollTop} from ${JSON.stringify(path.join(repo, "lib/chat-scroll.ts"))};
const useCallback=React.useCallback,USER_SCROLL_INTENT_MS=1000;
const userScrollIntentUntilRef={current:0},touchScrollYRef={current:null},disclosurePausedFollowRef={current:false},ignoreProgrammaticScrollUntilRef={current:0},agentRunningRef={current:true},bashRunningRef={current:false},completionScrollAllowedRef={current:true},liveOutputFollowRef={current:true},liveOutputAutoScrollEnabled=true;
let cleanup;const stopInitialBottomPin=()=>cleanup?.(),setLiveOutputFollowPaused=value=>window.followPaused=value;
const keys=Array.from({length:120},(_,i)=>"message-"+i);function App(){const ref=React.useRef(null),history=React.useRef(null),scrollContainerRef=ref;const [width,setWidth]=React.useState(1000);const [viewVisible,setViewVisible]=React.useState(true);window.setChatVisible=setViewVisible;window.resizeChat=setWidth;window.revealKey=key=>history.current?.scrollToKey(key);
${scrollIntentCallback}
React.useEffect(()=>{window.addEventListener("pointerdown",markUserScrollIntent,true);window.addEventListener("wheel",markUserScrollIntent,true);window.addEventListener("keydown",markUserScrollIntent,true);return()=>{window.removeEventListener("pointerdown",markUserScrollIntent,true);window.removeEventListener("wheel",markUserScrollIntent,true);window.removeEventListener("keydown",markUserScrollIntent,true);};},[markUserScrollIntent]);
window.followBottom=()=>{userScrollIntentUntilRef.current=0;liveOutputFollowRef.current=true;window.followPaused=false;cleanup=followChatBottom(ref.current,()=>{ref.current.scrollTop=ref.current.scrollHeight-ref.current.clientHeight;});};window.followState=()=>({following:isChatBottomFollowing(ref.current),intent:userScrollIntentUntilRef.current,paused:window.followPaused});
return <><button id="panel" onClick={()=>setWidth(w=>w===1000?600:1000)}>Toggle files</button><div className="chat-column-scroll-rail" style={{height:10}}>Rail</div><div id="chat-scroll-container" ref={ref} style={{width,height:560,overflowY:"auto",transition:"width 200ms ease"}}><div style={{paddingTop:16}}><VirtualList handleRef={history} keys={keys} estimate={160} scrollContainer={ref} renderItem={(key,i)=><article><strong>{key}</strong><p>{("This is a readable conversation with variable lines and references. ").repeat(3+i%7)}</p></article>}/></div></div></>};

function LiveReply() {
  const scrollContainerRef = React.useRef(null);
  const pendingScrollToUserRef = React.useRef(false);
  const ignoreProgrammaticScrollUntilRef = React.useRef(0);
  const liveTailPinnedScrollTopRef = React.useRef(null);
  const liveOutputFollowRef = React.useRef(true);
  const viewVisible = true, loading = false, agentRunning = true, bashRunning = false;
  const useLayoutEffect = React.useLayoutEffect, PROGRAMMATIC_SCROLL_IGNORE_MS = 1000;
  window.setLiveFollowing = enabled => { liveOutputFollowRef.current = enabled; };
  ${scrollToBottomCallback}
  ${liveFollowEffect}
  return <div id="live-scroll" ref={scrollContainerRef} style={{height:160,overflowY:"auto",overflowAnchor:"none"}}><div>
    <div id="live-reply" style={{height:260}}>A streaming reply</div>
    <div data-chat-tail-spacer style={{height:160}} />
  </div></div>;
}
function VirtualLiveStream() {
  const scrollContainerRef = React.useRef(null);
  const pendingScrollToUserRef = React.useRef(false);
  const ignoreProgrammaticScrollUntilRef = React.useRef(0);
  const liveTailPinnedScrollTopRef = React.useRef(null);
  const liveOutputFollowRef = React.useRef(true);
  const [agentRunning, setAgentRunning] = React.useState(false);
  const [lineCount, setLineCount] = React.useState(1);
  const viewVisible = true, loading = false, bashRunning = false;
  const useLayoutEffect = React.useLayoutEffect, PROGRAMMATIC_SCROLL_IGNORE_MS = 1000;
  const streamKeys = React.useMemo(() => {
    const base = Array.from({ length: 30 }, (_, index) => "hist-" + index);
    if (agentRunning) base.push("stream-tail");
    return base;
  }, [agentRunning]);
  ${scrollToBottomCallback}
  ${liveFollowEffect}
  window.startVirtualLiveStream = () => setAgentRunning(true);
  window.appendVirtualLiveLine = () => setLineCount(count => count + 1);
  window.setVirtualLiveFollowing = enabled => { liveOutputFollowRef.current = enabled; };
  window.virtualLiveState = () => {
    const viewport = scrollContainerRef.current;
    const spacer = viewport.querySelector("[data-chat-tail-spacer]");
    const contentHeight = viewport.scrollHeight - (spacer?.offsetHeight ?? 0);
    return {
      scrollTop: Math.round(viewport.scrollTop),
      maxContentScrollTop: Math.round(contentHeight - viewport.clientHeight),
      following: isChatBottomFollowing(viewport),
    };
  };
  return <div id="virtual-live-scroll" ref={scrollContainerRef} style={{width:600,height:420,overflowY:"auto"}}><div>
    <VirtualList
      keys={streamKeys}
      estimate={160}
      initialTail
      scrollContainer={scrollContainerRef}
      keepBottomOnContentResize={!agentRunning}
      renderItem={(key) => key === "stream-tail" ? (
        <div style={{padding:"8px 12px"}}>
          {Array.from({ length: lineCount }, (_, index) => <div key={index} style={{height:24}}>Stream line {index}</div>)}
        </div>
      ) : (
        <div style={{height:96,borderBottom:"1px solid #ddd"}}>{key}</div>
      )}
    />
  </div></div>;
}
window.mountLiveReply = () => {
  const host = document.createElement("div");
  document.body.append(host);
  createRoot(host).render(<LiveReply/>);
};
window.mountVirtualLiveStream = () => {
  const host = document.createElement("div");
  document.body.append(host);
  createRoot(host).render(<VirtualLiveStream/>);
};
createRoot(document.getElementById("root")).render(<App/>);`);
    const compiler = webpack({ mode: "development", target: "web", devtool: false, entry: path.join(root, "entry.tsx"), output: { path: root, filename: "bundle.js" }, resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules"), "node_modules"], alias: { "@": repo } }, module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(root, "loader.cjs") }] } });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve())));
    browser = await chromium.launch({ channel: "msedge", headless: true }); const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    const errors = []; page.on("pageerror", (error) => errors.push(error.message));
    await page.route("http://layout.test/**", (route) => route.fulfill({ contentType: "text/html", body: '<!doctype html><style>body{font:16px/24px system-ui;margin:24px}article{padding:16px 24px}p{margin:8px 0 20px}#chat{border:1px solid #ccc}</style><div id="root"></div>' }));
    await page.goto("http://layout.test"); await page.addScriptTag({ content: await readFile(path.join(root, "bundle.js"), "utf8") }); await page.locator("[data-virtual-key]").first().waitFor();
    await page.evaluate(() => { document.getElementById("chat-scroll-container").scrollTop = 6000; });
    async function settle() { await page.evaluate(() => new Promise((resolve) => { let last = "", stable = 0; const frame = () => { const chat = document.getElementById("chat-scroll-container"); const signature = [chat.scrollTop,chat.scrollHeight,chat.clientWidth].join(":"); stable = signature === last ? stable + 1 : 0; last = signature; if (stable >= 20) resolve(); else requestAnimationFrame(frame); }; requestAnimationFrame(frame); })); }
    await settle();
    const anchor = await page.evaluate(() => { const chat = document.getElementById("chat-scroll-container"); const top = chat.getBoundingClientRect().top; const row = [...chat.querySelectorAll("[data-virtual-key]")].find((row) => row.getBoundingClientRect().bottom > top+1); return { key: row.dataset.virtualKey, y: row.getBoundingClientRect().top-top }; });
    for (const width of [600,1000,720,1000]) {
      await page.evaluate((width) => window.resizeChat(width), width); await settle();
      const delta = await page.evaluate((anchor) => { const chat = document.getElementById("chat-scroll-container"); const row = [...chat.querySelectorAll("[data-virtual-key]")].find((row) => row.dataset.virtualKey===anchor.key); return row ? row.getBoundingClientRect().top-chat.getBoundingClientRect().top-anchor.y : null; }, anchor);
      assert.notEqual(delta, null, "visible row must remain mounted"); assert.ok(Math.abs(delta) <= 2, `width ${width} moved the reading anchor by ${delta}px`);
    }
    await page.evaluate(() => { const chat = document.getElementById("chat-scroll-container"); chat.scrollTop = chat.scrollHeight; }); await settle();
    for (let attempt = 0; attempt < 3; attempt++) { await page.evaluate(() => { const chat = document.getElementById("chat-scroll-container"); chat.scrollTop = chat.scrollHeight; }); await settle(); }
    assert.ok(Math.abs(await page.evaluate(() => { const chat = document.getElementById("chat-scroll-container"); return chat.scrollHeight-chat.clientHeight-chat.scrollTop; })) <= 2, "manual bottom must settle before resizing");
    for (let index = 0; index < 4; index++) {
      await page.locator("#panel").click(); await settle();
      const idleBottomGap = await page.evaluate(() => { const chat = document.getElementById("chat-scroll-container"); return chat.scrollHeight-chat.clientHeight-chat.scrollTop; });
      assert.ok(Math.abs(idleBottomGap) <= 2, `manual bottom toggle ${index} moved by ${idleBottomGap}px`);
    }
    await page.evaluate(() => { window.resizeChat(600); requestAnimationFrame(() => window.revealKey("message-40")); }); await settle();
    const navigationGap = await page.locator('[data-virtual-key="message-40"]').evaluate((row) => { const chat = document.getElementById("chat-scroll-container"); return row.getBoundingClientRect().top-chat.getBoundingClientRect().top-chat.clientHeight*.3; });
    assert.ok(Math.abs(navigationGap) <= 2, "explicit history navigation must win over the resize anchor");
    await page.evaluate(() => window.followBottom()); await settle();
    for (let index = 0; index < 4; index++) {
      await page.locator("#panel").click(); await settle();
      const state = await page.evaluate(() => ({ ...window.followState(), gap: (() => { const chat = document.getElementById("chat-scroll-container"); return chat.scrollHeight - chat.clientHeight - chat.scrollTop; })() }));
      assert.equal(state.following, true, "file-panel clicks must retain bottom following");
      assert.equal(state.intent, 0, "layout changes must not open a user-scroll intent window");
      assert.ok(Math.abs(state.gap) <= 2, `bottom moved by ${state.gap}px`);
    }
    await page.locator("#panel").press("Space"); await settle();
    assert.equal((await page.evaluate(() => window.followState())).following, true, "keyboard activation of the panel must not pause chat following");
    await page.locator("#chat-scroll-container").hover();
    await page.mouse.wheel(0, 120);
    await page.locator("#chat-scroll-container").evaluate(element => { element.tabIndex = 0; element.focus({ preventScroll: true }); });
    for (const key of ["PageDown", "End", "ArrowDown", "Space"]) await page.keyboard.press(key);
    const atBottom = await page.evaluate(() => window.followState());
    assert.equal(atBottom.intent, 0, "downward input at the real bottom does not start a manual scroll");
    assert.equal(atBottom.paused, false, "downward input at the real bottom does not pause live output");
    await page.evaluate(() => window.followBottom());
    await page.evaluate(() => window.setChatVisible(false));
    await page.locator(".chat-column-scroll-rail").click();
    assert.equal((await page.evaluate(() => window.followState())).following, true, "hidden chat must ignore scroll intent while settings is open");
    assert.equal((await page.evaluate(() => window.followState())).intent, 0);
    await page.evaluate(() => window.setChatVisible(true));
    await page.locator(".chat-column-scroll-rail").click();
    assert.equal((await page.evaluate(() => window.followState())).following, false, "dragging the chat rail must still release bottom following");
    assert.equal((await page.evaluate(() => window.followState())).paused, true);
    await page.evaluate(() => window.followBottom()); await settle();
    await page.locator("#chat-scroll-container").hover(); await page.mouse.wheel(0, -300);
    await page.waitForFunction(() => !window.followState().following);
    assert.equal((await page.evaluate(() => window.followState())).following, false, "reading history must still release bottom following");

    await page.evaluate(() => window.mountLiveReply());
    const liveScroll = page.locator("#live-scroll");
    await page.waitForFunction(() => document.getElementById("live-scroll")?.scrollTop === 100);
    const sampleResize = height => liveScroll.evaluate((viewport, targetHeight) => new Promise(resolve => {
      const reply = viewport.querySelector("#live-reply");
      const spacer = viewport.querySelector("[data-chat-tail-spacer]");
      const observer = new ResizeObserver(([entry]) => {
        if (entry.contentRect.height !== targetHeight) return;
        observer.disconnect();
        resolve({
          scrollTop: viewport.scrollTop,
          bottomGap: viewport.scrollHeight - spacer.offsetHeight - viewport.clientHeight - viewport.scrollTop,
        });
      });
      observer.observe(reply);
      requestAnimationFrame(() => { reply.style.height = `${targetHeight}px`; });
    }), height);

    assert.deepEqual(await sampleResize(300), { scrollTop: 140, bottomGap: 0 }, "live content growth must settle within the same resize delivery");
    await page.evaluate(() => window.setLiveFollowing(false));
    assert.deepEqual(await sampleResize(340), { scrollTop: 140, bottomGap: 40 }, "a paused follow must keep the reader's position");
    await page.evaluate(() => window.setLiveFollowing(true));
    assert.deepEqual(await sampleResize(315), { scrollTop: 155, bottomGap: 0 }, "following also corrects a smaller reflow before paint");

    await page.evaluate(() => window.mountVirtualLiveStream());
    await page.locator("#virtual-live-scroll [data-virtual-key]").first().waitFor();
    await page.waitForTimeout(200);
    await page.evaluate(() => window.startVirtualLiveStream());
    await page.waitForFunction(() => window.virtualLiveState().following === true);
    const streamTrace = await page.evaluate(async () => {
      const samples = [];
      let running = true;
      const sample = () => {
        samples.push(window.virtualLiveState());
        if (running) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
      for (let step = 0; step < 8; step++) {
        window.appendVirtualLiveLine();
        await new Promise(resolve => setTimeout(resolve, 60));
      }
      await new Promise(resolve => setTimeout(resolve, 120));
      running = false;
      return samples;
    });
    assert.ok(streamTrace.length >= 10, "must sample across streaming frames");
    for (let index = 1; index < streamTrace.length; index++) {
      assert.ok(
        streamTrace[index].scrollTop >= streamTrace[index - 1].scrollTop - 1,
        `virtual list must not yank scrollTop backward during live streaming: ${JSON.stringify(streamTrace)}`,
      );
    }
    const settledStream = streamTrace.at(-1);
    assert.ok(
      Math.abs(settledStream.maxContentScrollTop - settledStream.scrollTop) <= 2,
      `virtual live stream must stay pinned to bottom: ${JSON.stringify(settledStream)}`,
    );
    await page.evaluate(() => window.setVirtualLiveFollowing(false));
    const pausedTop = (await page.evaluate(() => window.virtualLiveState())).scrollTop;
    assert.equal((await page.evaluate(() => window.virtualLiveState())).following, false);
    await page.evaluate(() => { window.appendVirtualLiveLine(); window.appendVirtualLiveLine(); });
    await page.waitForTimeout(150);
    assert.ok(
      Math.abs((await page.evaluate(() => window.virtualLiveState())).scrollTop - pausedTop) <= 2,
      "pausing live follow inside VirtualList must preserve the reader's position",
    );
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await rm(root, { recursive: true, force: true }); }
});
