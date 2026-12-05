import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "..");
const hook = await readFile(path.join(repo, "hooks/useAgentSession.ts"), "utf8");
const scrollToBottomSlice = hook.slice(hook.indexOf("const scrollToBottom ="), hook.indexOf("const stopInitialBottomPin ="));
const liveFollowGuard = hook.indexOf("if (!viewVisible || !liveOutputAutoScrollEnabled || (!agentRunning && !bashRunning) || loading) return");
const liveFollowSlice = hook.slice(hook.lastIndexOf("useLayoutEffect(() => {", liveFollowGuard), hook.indexOf("useLayoutEffect(() => {", liveFollowGuard));
const sendScroll = hook.slice(hook.indexOf("const scrollSentPromptToBottom ="), hook.indexOf("const clampLiveTailScroll ="));
const retryPendingSlice = hook.slice(hook.indexOf("const retryPendingScrollToUser ="), hook.indexOf("const markUserScrollIntent ="));
const pinCleanupMarker = "  useLayoutEffect(() => {\n    if (agentRunning) return;";
const pinCleanupStart = hook.indexOf(pinCleanupMarker);
const pinCleanupSlice = hook.slice(pinCleanupStart, hook.indexOf("}, [agentRunning]);", pinCleanupStart) + "}, [agentRunning]);".length);

async function buildBundle(root, entrySource) {
  await writeFile(path.join(root, "loader.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
  await writeFile(path.join(root, "entry.tsx"), entrySource);
  const compiler = webpack({
    mode: "development",
    target: "web",
    devtool: false,
    entry: path.join(root, "entry.tsx"),
    output: { path: root, filename: "bundle.js" },
    resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules"), "node_modules"], alias: { "@": repo } },
    module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(root, "loader.cjs") }] },
  });
  await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve())));
}

function launchBrowser() {
  return chromium.launch({
    headless: true,
    ignoreDefaultArgs: ["--hide-scrollbars"],
    ...(process.env.PIORA_BROWSER_EXECUTABLE
      ? { executablePath: process.env.PIORA_BROWSER_EXECUTABLE }
      : process.platform === "win32"
        ? { channel: "msedge" }
        : {}),
  });
}

test("sending in a long virtual conversation lands the new prompt at the bottom with zero blank tail space", { timeout: 120000 }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "piora-chat-send-"));
  let browser;
  try {
    await buildBundle(root, `import React,{useCallback,useLayoutEffect} from "react";import {createRoot} from "react-dom/client";
import {VirtualList} from ${JSON.stringify(path.join(repo, "components/VirtualList.tsx"))};
import {ChatTailSpacer} from ${JSON.stringify(path.join(repo, "components/ChatTailSpacer.tsx"))};
import {CHAT_TAIL_SPACER_SYNC_EVENT,getLiveTailPinnedScrollTop,measureChatContentScrollHeight,setLiveTailPinnedScrollTop} from ${JSON.stringify(path.join(repo, "lib/chat-scroll.ts"))};
function App(){
  const scrollContainerRef=React.useRef(null),lastUserMsgRef=React.useRef(null),list=React.useRef(null);
  const pendingScrollToUserRef=React.useRef(false),initialScrollDoneRef=React.useRef(true);
  const liveTailPinnedScrollTopRef=React.useRef(null),ignoreProgrammaticScrollUntilRef=React.useRef(0),disclosurePausedFollowRef=React.useRef(false);
  const stopInitialBottomPin=useCallback(()=>{},[]),PROGRAMMATIC_SCROLL_IGNORE_MS=1000;
  const [count,setCount]=React.useState(400),[agentRunning,setAgentRunning]=React.useState(false);
  const viewVisible=true,loading=false;
  window.finish=()=>setAgentRunning(false);
  window.pinState=()=>({
    hookPin:liveTailPinnedScrollTopRef.current,
    mapPin:getLiveTailPinnedScrollTop(scrollContainerRef.current),
    pending:pendingScrollToUserRef.current,
  });
  const keys=React.useMemo(()=>Array.from({length:count},(_,i)=>"row-"+i),[count]);
  ${scrollToBottomSlice}
  ${sendScroll}
  ${retryPendingSlice}
  ${pinCleanupSlice}
  useLayoutEffect(()=>{retryPendingScrollToUser();},[count,retryPendingScrollToUser]);
  return <><button id="send" onClick={()=>{pendingScrollToUserRef.current=true;setAgentRunning(true);setCount(c=>c+1);}}>Send</button>
    <div id="chat" ref={scrollContainerRef} style={{height:500,width:600,overflowY:"auto"}}>
      <div data-chat-content="" style={{display:"flow-root"}}>
        <VirtualList initialTail keys={keys} estimate={160} scrollContainer={scrollContainerRef} handleRef={list} pinnedKeys={pendingScrollToUserRef.current?[keys.at(-1)]:[]} keepBottomOnContentResize={!agentRunning}
          renderItem={(key,i)=><article data-chat-user-index={i>=400?String(i):undefined} ref={i===count-1?el=>{lastUserMsgRef.current=el;if(el&&pendingScrollToUserRef.current)list.current?.cancelNavigation();}:undefined} style={{height:i>=400?80:60+i%11*60}}>{key}</article>}/>
      </div>
      {agentRunning&&<ChatTailSpacer scrollContainer={scrollContainerRef} lastUserMsgRef={lastUserMsgRef} pinnedScrollTopRef={liveTailPinnedScrollTopRef} pendingScrollToUserRef={pendingScrollToUserRef} syncKey={count} onSpacerReady={retryPendingScrollToUser}/>}
    </div></>;
}
createRoot(document.getElementById("root")).render(<App/>);`);
    browser = await launchBrowser();
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("http://send.test/**", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><style>body{margin:0}article{box-sizing:border-box}</style><div id="root"></div>' }));
    await page.goto("http://send.test/");
    await page.addScriptTag({ content: await readFile(path.join(root, "bundle.js"), "utf8") });
    await page.locator("#send").waitFor();
    for (const position of [null, 0, 30000, null]) {
      await page.evaluate(() => window.finish());
      await page.locator("#chat").evaluate((el, position) => { el.scrollTop = position ?? el.scrollHeight; }, position);
      await page.waitForTimeout(500);
      await page.locator("#send").click();
      await page.waitForTimeout(1500);
      const state = await page.locator("#chat").evaluate(el => {
        const key = "row-" + (Number(el.querySelector("[data-virtual-total]").dataset.virtualTotal) - 1);
        const row = [...el.querySelectorAll("[data-virtual-key]")].find(row => row.dataset.virtualKey === key);
        const spacer = el.querySelector("[data-chat-tail-spacer]");
        const elRect = el.getBoundingClientRect();
        const rowRect = row?.getBoundingClientRect();
        return {
          top: Math.round(el.scrollTop),
          spacerHeight: spacer ? Math.round(spacer.offsetHeight) : 0,
          bottomGap: rowRect ? Math.round(elRect.bottom - rowRect.bottom) : null,
          rowTop: rowRect ? Math.round(rowRect.top - elRect.top) : null,
        };
      });
      assert.equal(state.spacerHeight, 0, JSON.stringify({ position, ...state }));
      assert.ok(state.bottomGap !== null && Math.abs(state.bottomGap) <= 4 && state.rowTop !== null && state.rowTop >= 0, JSON.stringify({ position, ...state }));
    }
    // Ending the run with zero scroll events must synchronously clear both hook ref and WeakMap pin.
    await page.evaluate(() => window.finish());
    await page.waitForTimeout(50);
    const afterFinish = await page.evaluate(() => window.pinState());
    assert.deepEqual(afterFinish, { hookPin: null, mapPin: null, pending: false });
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    assert.ok(path.resolve(root).startsWith(`${path.resolve(tmpdir())}${path.sep}piora-chat-send-`));
    await rm(root, { recursive: true, force: true });
  }
});

test("bottom-aligned send handles short first turn, hidden-to-visible send, follow-up delivery, and clamps all scroll inputs against any live-tail spacer", { timeout: 120000 }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "piora-chat-send-spacer-"));
  let browser;
  try {
    await buildBundle(root, `import React,{useCallback,useLayoutEffect,useState} from "react";import {createRoot} from "react-dom/client";
import {ChatTailSpacer} from ${JSON.stringify(path.join(repo, "components/ChatTailSpacer.tsx"))};
import {CHAT_TAIL_SPACER_SYNC_EVENT,clampLiveTailScrollPosition,getLiveTailPinnedScrollTop,measureChatContentScrollHeight,scrollLiveTailKey,scrollLiveTailWheel,setLiveTailPinnedScrollTop} from ${JSON.stringify(path.join(repo, "lib/chat-scroll.ts"))};
import {observeChatBottomLayout} from ${JSON.stringify(path.join(repo, "lib/chat-bottom-follow.ts"))};

function App(){
  const scrollContainerRef=React.useRef(null);
  const lastUserMsgRef=React.useRef(null);
  const pendingScrollToUserRef=React.useRef(false);
  const initialScrollDoneRef=React.useRef(true);
  const liveTailPinnedScrollTopRef=React.useRef(null);
  const ignoreProgrammaticScrollUntilRef=React.useRef(0);
  const disclosurePausedFollowRef=React.useRef(false);
  const liveOutputFollowRef=React.useRef(true);
  const stopInitialBottomPin=useCallback(()=>{},[]),PROGRAMMATIC_SCROLL_IGNORE_MS=1000;
  const [viewVisible,setViewVisible]=useState(true);
  const [liveOutputAutoScrollEnabled,setAutoScroll]=useState(false);
  const [agentRunning,setAgentRunning]=useState(false);
  const [rows,setRows]=useState([{id:"intro",role:"assistant",height:96}]);
  const [streamChunks,setStreamChunks]=useState(0);
  const loading=false,bashRunning=false;
  ${scrollToBottomSlice}
  ${sendScroll}
  ${retryPendingSlice}
  ${pinCleanupSlice}
  ${liveFollowSlice}
  useLayoutEffect(()=>{
    if(!viewVisible) return;
    retryPendingScrollToUser();
  },[viewVisible,rows.length,agentRunning,retryPendingScrollToUser]);

  const lastUserIndex=rows.reduce((acc,row,idx)=>row.role==="user"?idx:acc,-1);
  window.ctrl={
    sendShortFirstTurn:(autoScroll=false)=>{
      setAutoScroll(autoScroll);
      pendingScrollToUserRef.current=true;
      setAgentRunning(true);
      setStreamChunks(0);
      setRows([{id:"intro",role:"assistant",height:96},{id:"u1",role:"user",height:56}]);
    },
    appendStream:(chunks=1)=>setStreamChunks(c=>c+chunks),
    deliverFollowUp:()=>{
      // Steer / follow-up appends a newer user message while the agent is running.
      setRows(prev=>[...prev,{id:"follow-up-"+prev.length,role:"user",height:64}]);
    },
    finishRun:()=>setAgentRunning(false),
    setupHiddenSend:(autoScroll=false)=>{
      setAutoScroll(autoScroll);
      setAgentRunning(false);
      setStreamChunks(0);
      setViewVisible(false);
      const history=Array.from({length:14},(_,i)=>({id:"h-"+i,role:"assistant",height:100}));
      pendingScrollToUserRef.current=true;
      setAgentRunning(true);
      setRows([...history,{id:"u-hidden",role:"user",height:56}]);
    },
    showContainer:()=>setViewVisible(true),
    installLiveTailClamp:()=>{
      const c=scrollContainerRef.current;
      const spacer=c.querySelector("[data-chat-tail-spacer]");
      spacer.style.height="500px";
      const maxContent=Math.max(0,measureChatContentScrollHeight(c)-c.clientHeight);
      const onScroll=()=>clampLiveTailScrollPosition(c,null);
      const onKey=(ev)=>scrollLiveTailKey(c,ev,null);
      const onWheel=(ev)=>scrollLiveTailWheel(c,ev,null);
      c.addEventListener("scroll",onScroll);
      window.addEventListener("keydown",onKey,true);
      c.addEventListener("wheel",onWheel,{passive:false});
      c.tabIndex=0;
      c.focus({preventScroll:true});
      return Math.round(maxContent);
    },
    state:()=>{
      const c=scrollContainerRef.current;
      const spacer=c?.querySelector("[data-chat-tail-spacer]");
      const contentHeight=c?measureChatContentScrollHeight(c):0;
      return {
        scrollTop:c?Math.round(c.scrollTop):0,
        scrollHeight:c?Math.round(c.scrollHeight):0,
        clientHeight:c?Math.round(c.clientHeight):0,
        spacerHeight:spacer?Math.round(spacer.offsetHeight):0,
        contentHeight:Math.round(contentHeight),
        pending:pendingScrollToUserRef.current,
        hookPin:liveTailPinnedScrollTopRef.current===null?null:Math.round(liveTailPinnedScrollTopRef.current),
        mapPin:getLiveTailPinnedScrollTop(c)===null?null:Math.round(getLiveTailPinnedScrollTop(c)),
        lastUserTop:lastUserMsgRef.current&&c?Math.round(lastUserMsgRef.current.getBoundingClientRect().top-c.getBoundingClientRect().top+c.scrollTop):null,
      };
    },
  };
  useLayoutEffect(() => {
    if (viewVisible && agentRunning) window.firstVisibleLayout = window.ctrl.state();
  }, [viewVisible, agentRunning, rows]);

  return <div style={{display:viewVisible?"block":"none"}}>
    <div id="chat" ref={scrollContainerRef} style={{width:640,height:500,overflowY:"auto"}}>
      <div data-chat-content="" style={{display:"flow-root"}}>
        {rows.map((row,index)=>(
          <div key={row.id} data-chat-entry-id={row.id} data-chat-user-index={row.role==="user"?String(index):undefined}
            ref={index===lastUserIndex?lastUserMsgRef:undefined}
            style={{height:row.height,boxSizing:"border-box"}}>{row.id}</div>
        ))}
        {streamChunks>0&&<div id="stream-box" style={{height:streamChunks*40}}>{streamChunks}</div>}
      </div>
      {agentRunning&&<ChatTailSpacer scrollContainer={scrollContainerRef} lastUserMsgRef={lastUserMsgRef} pinnedScrollTopRef={liveTailPinnedScrollTopRef} pendingScrollToUserRef={pendingScrollToUserRef} syncKey={(viewVisible?1:0)+":"+rows.length} onSpacerReady={retryPendingScrollToUser}/>}
    </div>
  </div>;
}
createRoot(document.getElementById("root")).render(<App/>);`);
    browser = await launchBrowser();
    const page = await browser.newPage();
    const errors = [];
    const roErrors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("http://send-spacer.test/**", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><style>body{margin:0}#chat::-webkit-scrollbar{width:16px}#chat::-webkit-scrollbar-thumb{background:#777}</style><div id="root"></div>' }));
    await page.addInitScript(() => {
      window.__roErrors = [];
      window.addEventListener("error", event => {
        if (String(event.message || "").includes("ResizeObserver")) window.__roErrors.push(event.message);
      });
    });
    await page.goto("http://send-spacer.test/");
    await page.addScriptTag({ content: await readFile(path.join(root, "bundle.js"), "utf8") });
    await page.waitForFunction(() => Boolean(window.ctrl));

    // 1. Short first turn in 500px viewport: content (152px) fits in viewport -> scrollTop stays 0 with 0px blank spacer.
    await page.evaluate(() => window.ctrl.sendShortFirstTurn());
    await page.waitForTimeout(100);
    const shortTurn = await page.evaluate(() => window.ctrl.state());
    assert.equal(shortTurn.pending, false, `pending must clear once target reached: ${JSON.stringify(shortTurn)}`);
    assert.equal(shortTurn.scrollTop, 0, `short first turn must remain at natural top with no blank lift: ${JSON.stringify(shortTurn)}`);
    assert.equal(shortTurn.spacerHeight, 0, `no blank spacer below sent message: ${JSON.stringify(shortTurn)}`);
    assert.equal(shortTurn.hookPin, null);
    assert.equal(shortTurn.mapPin, null);

    // Streaming +40px repeatedly stays stable with ZERO ResizeObserver loop warnings and 0px spacer!
    for (let i = 0; i < 4; i += 1) {
      await page.evaluate(() => window.ctrl.appendStream());
      await page.waitForTimeout(40);
    }
    const afterStream = await page.evaluate(() => window.ctrl.state());
    assert.equal(afterStream.spacerHeight, 0);
    roErrors.push(...await page.evaluate(() => window.__roErrors));
    assert.deepEqual(roErrors, [], `must never emit ResizeObserver loop errors: ${JSON.stringify(roErrors)}`);

    // 2. Follow-up / steer delivered while running must not add blank scrollable space!
    await page.evaluate(() => window.ctrl.deliverFollowUp());
    await page.waitForTimeout(80);
    const afterFollowUp = await page.evaluate(() => window.ctrl.state());
    assert.equal(afterFollowUp.hookPin, null);
    assert.equal(afterFollowUp.mapPin, null);
    assert.equal(afterFollowUp.spacerHeight, 0);

    // 3. Ending run keeps pins and spacer cleared.
    await page.evaluate(() => window.ctrl.finishRun());
    await page.waitForTimeout(50);
    const afterEnd = await page.evaluate(() => window.ctrl.state());
    assert.equal(afterEnd.hookPin, null);
    assert.equal(afterEnd.mapPin, null);
    assert.equal(afterEnd.spacerHeight, 0);

    // 4. Hidden-to-visible send in existing overflowing chat (content=1456, viewport=500 -> real bottom=956, NOT 1384 with blank space!).
    await page.evaluate(() => window.ctrl.setupHiddenSend());
    await page.waitForTimeout(80);
    const whileHidden = await page.evaluate(() => window.ctrl.state());
    assert.equal(whileHidden.pending, true, "pending must remain true while viewport is hidden");
    assert.equal(whileHidden.clientHeight, 0);

    await page.evaluate(() => window.ctrl.showContainer());
    await page.waitForTimeout(120);
    const afterReveal = await page.evaluate(() => window.ctrl.state());
    assert.equal(afterReveal.pending, false, `pending must clear after landing on reveal: ${JSON.stringify(afterReveal)}`);
    assert.ok(Math.abs(afterReveal.scrollTop - 956) <= 2, `hidden-to-visible must land at real content bottom 956 (not 1384): ${JSON.stringify(afterReveal)}`);
    assert.equal(afterReveal.spacerHeight, 0);
    assert.equal(afterReveal.hookPin, null);
    assert.equal(afterReveal.mapPin, null);
    await page.evaluate(() => window.ctrl.appendStream(12));
    await page.locator("#stream-box").waitFor();
    assert.equal((await page.evaluate(() => window.ctrl.state())).scrollTop, afterReveal.scrollTop, "auto-follow off holds the initial send position while more output arrives");

    await page.evaluate(() => { window.ctrl.setupHiddenSend(true); window.ctrl.appendStream(24); });
    await page.waitForFunction(() => window.ctrl.state().pending && window.ctrl.state().clientHeight === 0);
    await page.evaluate(() => window.ctrl.showContainer());
    await page.waitForFunction(() => {
      const state = window.ctrl.state();
      return !state.pending && state.contentHeight === 2416 && state.scrollTop === 1916;
    });

    // Both the child's onSpacerReady and the parent's live follower run on the
    // same commit. The first visible layout must already show the sent prompt at the bottom.
    for (const hidden of [false, true]) {
      await page.evaluate(() => window.ctrl.finishRun());
      await page.locator("[data-chat-tail-spacer]").waitFor({ state: "detached" });
      if (hidden) {
        await page.evaluate(() => window.ctrl.setupHiddenSend(true));
        await page.waitForFunction(() => window.ctrl.state().pending && window.ctrl.state().clientHeight === 0);
        await page.evaluate(() => window.ctrl.showContainer());
      } else {
        await page.evaluate(() => window.ctrl.sendShortFirstTurn(true));
      }
      const expectedTop = hidden ? 956 : 0;
      const user = page.locator(hidden ? '[data-chat-entry-id="u-hidden"]' : '[data-chat-entry-id="u1"]');
      await user.waitFor();
      const placement = await page.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return [window.firstVisibleLayout, window.ctrl.state()];
      });
      for (const state of placement) {
        assert.equal(state.pending, false, JSON.stringify(state));
        assert.ok(Math.abs(state.scrollTop - expectedTop) <= 2, JSON.stringify(state));
        assert.equal(state.spacerHeight, 0, JSON.stringify(state));
        assert.equal(state.hookPin, null, JSON.stringify(state));
        assert.equal(state.mapPin, null, JSON.stringify(state));
      }
      // Once the reply streams, it continues following the real tail cleanly.
      await page.evaluate(() => window.ctrl.appendStream(16));
      await page.waitForFunction(() => {
        const state = window.ctrl.state();
        return state.hookPin === null && state.mapPin === null && state.spacerHeight === 0 && Math.abs(state.scrollTop - (state.contentHeight - state.clientHeight)) <= 2;
      });
    }

    // 5. Even if a live-tail spacer is mounted externally, PageDown/End/scrollbar-drag clamping never allows scrolling into blank space.
    const maxContent = await page.evaluate(() => window.ctrl.installLiveTailClamp());
    const chat = page.locator("#chat");
    await chat.evaluate((el, top) => { el.scrollTop = top + 400; }, maxContent);
    await page.waitForFunction(top => window.ctrl.state().scrollTop === top, maxContent);

    const scrollbar = await chat.evaluate(el => {
      el.scrollTop = 0;
      const bounds = el.getBoundingClientRect();
      const gutter = el.offsetWidth - el.clientWidth;
      return { gutter, x: bounds.right - gutter / 2, y: bounds.top + 25, end: bounds.bottom - 5 };
    });
    assert.ok(scrollbar.gutter > 0, "the test must drag a visible native scrollbar");
    await page.mouse.move(scrollbar.x, scrollbar.y);
    await page.mouse.down();
    await page.mouse.move(scrollbar.x, scrollbar.end, { steps: 12 });
    await page.mouse.up();
    await page.waitForFunction(top => window.ctrl.state().scrollTop === top, maxContent);

    await chat.hover();
    await page.mouse.wheel(0, 500);
    for (const key of ["End", "PageDown", "ArrowDown", "Space"]) {
      await page.keyboard.press(key);
      assert.equal((await page.evaluate(() => window.ctrl.state())).scrollTop, maxContent, `${key} stops at the real bottom`);
    }

    assert.deepEqual(errors, []);
    assert.deepEqual(await page.evaluate(() => window.__roErrors), []);
  } finally {
    await browser?.close();
    assert.ok(path.resolve(root).startsWith(`${path.resolve(tmpdir())}${path.sep}piora-chat-send-spacer-`));
    await rm(root, { recursive: true, force: true });
  }
});
