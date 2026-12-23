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

const hookSource = await readFile(path.join(repo, "hooks/useAgentSession.ts"), "utf8");
const scrollCallbacksStart = hookSource.indexOf("  const scrollToBottom = useCallback(");
const scrollCallbacksEnd = hookSource.indexOf("  // Load session on mount");
assert.ok(scrollCallbacksStart > 0 && scrollCallbacksEnd > scrollCallbacksStart, "expected scroll callbacks slice in hooks/useAgentSession.ts");
const scrollCallbacksSlice = hookSource.slice(scrollCallbacksStart, scrollCallbacksEnd);

const scrollEffectsMarker = '  useEffect(() => {\n    const onKeyDown = (event: KeyboardEvent) => {';
const scrollEffectsStart = hookSource.indexOf(scrollEffectsMarker);
const scrollEffectsEnd = hookSource.indexOf("  // Load model list");
assert.ok(scrollEffectsStart > 0 && scrollEffectsEnd > scrollEffectsStart, "expected scroll effects slice in hooks/useAgentSession.ts");
const scrollEffectsSlice = hookSource.slice(scrollEffectsStart, scrollEffectsEnd);

function launchBrowser() {
  return chromium.launch({
    headless: true,
    ...(process.env.PIORA_BROWSER_EXECUTABLE
      ? { executablePath: process.env.PIORA_BROWSER_EXECUTABLE }
      : process.platform === "win32"
        ? { channel: "msedge" }
        : {}),
  });
}

async function buildBundle(root, entrySource, plugins = []) {
  await writeFile(
    path.join(root, "loader.cjs"),
    `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`,
  );
  await writeFile(
    path.join(root, "css.cjs"),
    `module.exports=s=>"export default "+JSON.stringify(Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],m[1]])))`,
  );
  await writeFile(path.join(root, "entry.tsx"), entrySource);
  const compiler = webpack({
    mode: "development",
    target: "web",
    devtool: false,
    entry: path.join(root, "entry.tsx"),
    output: { path: root, filename: "bundle.js", publicPath: "/" },
    resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules"), "node_modules"], alias: { "@": repo } },
    plugins,
    module: {
      rules: [
        { test: /\.tsx?$/, exclude: /node_modules/, use: path.join(root, "loader.cjs") },
        { test: /\.css$/, use: path.join(root, "css.cjs") },
      ],
    },
  });
  await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve())));
}

const HOOK_CONSTANTS = `
const PROGRAMMATIC_SCROLL_IGNORE_MS = 700;
const USER_SCROLL_INTENT_MS = 1200;
`;

test("production useAgentSession follow/disclosure callbacks, continuous 0px/1px reveal, >3-frame delayed logs, and 700ms window overrides", { timeout: 120_000 }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "piora-chat-disclosure-scroll-"));
  let browser;
  try {
    await buildBundle(root, `import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { VirtualList } from ${JSON.stringify(path.join(repo, "components/VirtualList.tsx"))};
import { ChatDisclosure } from ${JSON.stringify(path.join(repo, "components/ChatDisclosure.tsx"))};
import { ChatTailSpacer } from ${JSON.stringify(path.join(repo, "components/ChatTailSpacer.tsx"))};
import { ChatScrollRail } from ${JSON.stringify(path.join(repo, "components/ChatScrollRail.tsx"))};
import { CHAT_BOTTOM_FOLLOW_EVENT, followChatBottom, observeChatBottomLayout } from ${JSON.stringify(path.join(repo, "lib/chat-bottom-follow.ts"))};
import {
  CHAT_DISCLOSURE_SCROLL_EVENT,
  CHAT_DISCLOSURE_SETTLE_EVENT,
  CHAT_DISCLOSURE_TOGGLE_EVENT,
  CHAT_TAIL_SPACER_SYNC_EVENT,
  clampLiveTailScrollPosition,
  getChatScrollKeyDirection,
  getChatWheelDirection,
  getLiveTailPinnedScrollTop,
  getLiveTailScrollLimit,
  isChatScrollRailTarget,
  measureChatContentScrollHeight,
  nestedChatCanScroll,
  scrollLiveTailKey,
  scrollLiveTailWheel,
  setLiveTailPinnedScrollTop,
  shouldShowScrollToBottom,
  type ChatDisclosureSettleDetail,
} from ${JSON.stringify(path.join(repo, "lib/chat-scroll.ts"))};
${HOOK_CONSTANTS}

function ScriptCard({ id, label, height, asyncExtra = 0, asyncDelayMs = 0, nested = false }: { id: string; label: string; height: number; asyncExtra?: number; asyncDelayMs?: number; nested?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [extraMounted, setExtraMounted] = useState(false);
  useEffect(() => {
    if (!expanded || asyncExtra <= 0) {
      setExtraMounted(false);
      return;
    }
    if (asyncDelayMs < 0) return;
    if (asyncDelayMs > 0) {
      const timer = window.setTimeout(() => setExtraMounted(true), asyncDelayMs);
      return () => window.clearTimeout(timer);
    }
    const frame = requestAnimationFrame(() => setExtraMounted(true));
    return () => cancelAnimationFrame(frame);
  }, [expanded, asyncExtra, asyncDelayMs]);
  return (
    <ChatDisclosure id={id} expanded={expanded} onExpandedChange={setExpanded} label={label}>
      {nested ? <div className="log-scroll-pane" style={{ height, overflowY: "auto", overscrollBehaviorY: "contain" }}>
        <div style={{ height: 640 }}>Command details for {label}</div>
      </div> : <div style={{ height, background: "#eef" }}>Command details for {label}</div>}
      {extraMounted ? <div className="delayed-log" style={{ height: asyncExtra, background: "#dde" }}>Delayed log output</div> : null}
    </ChatDisclosure>
  );
}

function App() {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const lastUserMsgRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollToUserRef = useRef(false);
  const initialScrollDoneRef = useRef(true);
  const completionScrollAllowedRef = useRef(true);
  const liveOutputFollowRef = useRef(true);
  const userScrollIntentUntilRef = useRef(0);
  const touchScrollYRef = useRef<number | null>(null);
  const ignoreProgrammaticScrollUntilRef = useRef(0);
  const liveTailPinnedScrollTopRef = useRef<number | null>(null);
  const disclosurePausedFollowRef = useRef(false);
  const initialBottomPinCleanupRef = useRef<(() => void) | null>(null);
  const lastScrollUpdateRef = useRef<{ count: number; running: boolean; autoScroll: boolean } | null>(null);
  const [liveOutputAutoScrollEnabled, setLiveOutputAutoScrollEnabled] = useState(true);
  const [agentRunning, setAgentRunning] = useState(true);
  const agentRunningRef = useRef(true);
  const bashRunning = false;
  const bashRunningRef = useRef(false);
  const viewVisible = true;
  const loading = false;
  const [liveOutputFollowPaused, setLiveOutputFollowPaused] = useState(false);
  const [streamLines, setStreamLines] = useState(0);
  const [promptCount, setPromptCount] = useState(0);
  const [boundaryHeight, setBoundaryHeight] = useState(80);
  const [boundaryExtra, setBoundaryExtra] = useState(0);
  const [liveScriptLayout, setLiveScriptLayout] = useState({ height: 180, delay: 140, nested: false });
  const [finalizedCount, setFinalizedCount] = useState(0);

  const keys = useMemo(() => {
    const list = Array.from({ length: 18 }, (_, i) => "hist-" + i);
    list.push("mid-script");
    for (let i = 18; i < 29; i += 1) list.push("hist-" + i);
    list.push("boundary-card");
    for (let i = 29; i < 33; i += 1) list.push("hist-" + i);
    list.push("user-last-" + promptCount);
    list.push("live-script");
    if (streamLines > 0) list.push("stream-out");
    for (let i = 0; i < finalizedCount; i += 1) list.push("final-" + i);
    return list;
  }, [promptCount, streamLines, finalizedCount]);
  const messages = keys;

  ${scrollCallbacksSlice}
  ${scrollEffectsSlice}

  (window as any).ctrl = {
    setBoundaryHeight,
    setBoundaryExtra,
    setLiveScriptLayout,
    pauseFollow: () => pauseHistoryFollow(),
    appendStream: () => setStreamLines((n) => n + 1),
    startRun: () => {
      agentRunningRef.current = true;
      completionScrollAllowedRef.current = true;
      liveOutputFollowRef.current = true;
      disclosurePausedFollowRef.current = false;
      setLiveOutputFollowPaused(false);
      setAgentRunning(true);
    },
    finishRunWithMessage: () => {
      agentRunningRef.current = false;
      setAgentRunning(false);
      setFinalizedCount((n) => n + 1);
    },
    resumeFollow: () => {
      completionScrollAllowedRef.current = true;
      liveOutputFollowRef.current = true;
      disclosurePausedFollowRef.current = false;
      setLiveOutputFollowPaused(false);
      scrollToBottom("instant");
    },
    sendPromptWithoutAutoScroll: () => {
      setLiveOutputAutoScrollEnabled(false);
      liveOutputFollowRef.current = false;
      completionScrollAllowedRef.current = false;
      pendingScrollToUserRef.current = true;
      agentRunningRef.current = true;
      setAgentRunning(true);
      setStreamLines(0);
      setPromptCount((n) => n + 1);
    },
    pinPrompt: () => {
      const container = scrollContainerRef.current!;
      liveTailPinnedScrollTopRef.current = container.scrollHeight;
      container.dispatchEvent(new Event(CHAT_TAIL_SPACER_SYNC_EVENT));
      container.scrollTop = liveTailPinnedScrollTopRef.current!;
    },
    endRun: () => {
      agentRunningRef.current = false;
      setAgentRunning(false);
    },
    state: () => {
      const c = scrollContainerRef.current!;
      const spacer = c.querySelector<HTMLElement>("[data-chat-tail-spacer]");
      const spacerHeight = spacer?.offsetHeight ?? 0;
      const contentHeight = measureChatContentScrollHeight(c);
      const maxContentScrollTop = Math.max(0, contentHeight - c.clientHeight);
      const rail = document.querySelector<HTMLElement>(".chat-column-scroll-rail");
      return {
        scrollTop: Math.round(c.scrollTop),
        scrollHeight: Math.round(c.scrollHeight),
        clientHeight: Math.round(c.clientHeight),
        spacerHeight: Math.round(spacerHeight),
        contentHeight: Math.round(contentHeight),
        maxContentScrollTop: Math.round(maxContentScrollTop),
        blankBelowContent: Math.max(0, Math.round(c.scrollTop - maxContentScrollTop)),
        following: liveOutputFollowRef.current,
        completionAllowed: completionScrollAllowedRef.current,
        disclosurePausedFollow: disclosurePausedFollowRef.current,
        suppressingScroll: Date.now() < ignoreProgrammaticScrollUntilRef.current,
        followPaused: liveOutputFollowPaused,
        hookPin: liveTailPinnedScrollTopRef.current === null ? null : Math.round(liveTailPinnedScrollTopRef.current),
        mapPin: getLiveTailPinnedScrollTop(c) === null ? null : Math.round(getLiveTailPinnedScrollTop(c)!),
        railMax: rail ? Number(rail.getAttribute("aria-valuemax")) : null,
        showScrollToBottom: shouldShowScrollToBottom({
          scrollHeight: contentHeight,
          scrollTop: c.scrollTop,
          clientHeight: c.clientHeight,
          transientTailHeight: 0,
          threshold: 96,
        }),
      };
    },
  };

  return (
    <div style={{ display: "flex", position: "relative", width: 660, height: 500 }}>
      <div id="chat-scroll-container" ref={scrollContainerRef} className="overflow-y-auto" style={{ width: 640, height: 500, overflowY: "auto" }}>
        <div data-chat-content="" style={{ display: "flow-root" }}>
          <VirtualList
            keys={keys}
            pinnedKeys={pendingScrollToUserRef.current ? ["user-last-" + promptCount] : []}
            estimate={80}
            initialTail
            scrollContainer={scrollContainerRef}
            renderItem={(key) => {
              if (key === "mid-script") return <ScriptCard id="mid-script" label="Middle Script" height={240} />;
              if (key === "boundary-card") return <ScriptCard id="boundary-card" label="Boundary Card" height={boundaryHeight} asyncExtra={boundaryExtra} asyncDelayMs={2100} />;
              if (key === "live-script") return <ScriptCard id="live-script" label="Running Script" height={liveScriptLayout.height} asyncExtra={140} asyncDelayMs={liveScriptLayout.delay} nested={liveScriptLayout.nested} />;
              if (key === "stream-out") return <div style={{ height: streamLines * 40, background: "#efe" }}>Streamed {streamLines}</div>;
              if (key.startsWith("final-")) return <div style={{ height: 140, background: "#fef" }}>Final reply {key}</div>;
              if (key.startsWith("user-last-")) {
                return <div ref={lastUserMsgRef} id="last-user" data-chat-user-index={String(promptCount)} style={{ height: 56, background: "#def" }}>Latest Prompt #{promptCount}</div>;
              }
              return <div style={{ height: 72, borderBottom: "1px solid #ddd" }}>{key}</div>;
            }}
          />
        </div>
        {agentRunning && (
          <ChatTailSpacer
            scrollContainer={scrollContainerRef}
            lastUserMsgRef={lastUserMsgRef}
            pinnedScrollTopRef={liveTailPinnedScrollTopRef}
            pendingScrollToUserRef={pendingScrollToUserRef}
            syncKey={promptCount}
            onSpacerReady={retryPendingScrollToUser}
          />
        )}
      </div>
      <ChatScrollRail ariaLabel="Chat scroll" scrollContainer={scrollContainerRef} />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);`);

    browser = await launchBrowser();
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(() => {
      window.__roErrors = [];
      window.addEventListener("error", (event) => {
        if (String(event.message || "").includes("ResizeObserver")) window.__roErrors.push(event.message);
      });
    });
    await page.route("http://disclosure-scroll.test/**", (route) => route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: '<!doctype html><style>body{margin:0;font:14px/20px system-ui}button{height:36px;display:block;width:100%;text-align:left;box-sizing:border-box}.chat-column-scroll-rail{width:16px;height:500px;position:relative;background:#eee;flex-shrink:0}.chat-column-scroll-thumb{position:absolute;left:2px;right:2px;background:#888;display:block}</style><div id="root"></div>',
    }));
    await page.goto("http://disclosure-scroll.test/");
    await page.addScriptTag({ content: await readFile(path.join(root, "bundle.js"), "utf8") });
    await page.locator("#live-script button").waitFor();
    await page.waitForTimeout(200);

    // 1. Exact boundary fit (0px) vs 1px overflow (exact 1px lift, NOT 17px!).
    // Pause follow so positioning #boundary-card is not pulled back to bottom.
    await page.evaluate(() => {
      window.ctrl.pauseFollow();
      window.ctrl.setBoundaryHeight(100);
    });
    await page.waitForTimeout(80);
    await page.evaluate(() => {
      const chat = document.getElementById("chat-scroll-container");
      const card = document.getElementById("boundary-card");
      // Make card top sit at viewport y = 364: header(36) + body(100) = 136 -> bottom = 500 (EXACT fit!).
      const cardAbsTop = card.getBoundingClientRect().top - chat.getBoundingClientRect().top + chat.scrollTop;
      chat.scrollTop = cardAbsTop - 364;
    });
    await page.waitForTimeout(100);
    const fitBefore = await page.evaluate(() => {
      const chat = document.getElementById("chat-scroll-container");
      const card = document.getElementById("boundary-card");
      return { scrollTop: chat.scrollTop, cardTop: Math.round(card.getBoundingClientRect().top - chat.getBoundingClientRect().top) };
    });
    assert.ok(Math.abs(fitBefore.cardTop - 364) <= 1, `expected boundary card at y=364, got ${JSON.stringify(fitBefore)}`);
    await page.locator("#boundary-card button").click();
    await page.waitForTimeout(100);
    const fitAfterTop = await page.locator("#chat-scroll-container").evaluate((el) => el.scrollTop);
    assert.ok(Math.abs(fitAfterTop - fitBefore.scrollTop) <= 1, `exact-fit disclosure must move 0px, moved ${fitAfterTop - fitBefore.scrollTop}px`);
    await page.locator("#boundary-card button").click();
    await page.waitForTimeout(80);

    // Now move 1px lower so expanded bottom is at viewport y = 501 (1px overflow -> must lift ~1px, NOT 17px!).
    await page.evaluate(() => {
      const chat = document.getElementById("chat-scroll-container");
      const card = document.getElementById("boundary-card");
      const cardAbsTop = card.getBoundingClientRect().top - chat.getBoundingClientRect().top + chat.scrollTop;
      chat.scrollTop = cardAbsTop - 365;
    });
    await page.waitForTimeout(100);
    const onePxBefore = await page.evaluate(() => {
      const chat = document.getElementById("chat-scroll-container");
      const card = document.getElementById("boundary-card");
      return { scrollTop: chat.scrollTop, cardTop: Math.round(card.getBoundingClientRect().top - chat.getBoundingClientRect().top) };
    });
    assert.ok(Math.abs(onePxBefore.cardTop - 365) <= 1, `expected boundary card at y=365, got ${JSON.stringify(onePxBefore)}`);
    await page.locator("#boundary-card button").click();
    await page.waitForTimeout(100);
    const onePxAfter = await page.locator("#chat-scroll-container").evaluate((el) => el.scrollTop);
    const onePxDelta = onePxAfter - onePxBefore.scrollTop;
    assert.ok(onePxDelta >= 0.5 && onePxDelta <= 3, `1px overflow must lift ~1px (not 17px cliff), moved ${onePxDelta}px`);
    await page.locator("#boundary-card button").click();
    await page.waitForTimeout(80);

    // A late layout in the middle of history must keep the new disclosure
    // position when VirtualList publishes its updated row measurements.
    await page.evaluate(() => {
      window.ctrl.setBoundaryHeight(40);
      window.ctrl.setBoundaryExtra(360);
    });
    await page.locator("#boundary-card").evaluate(card => {
      const chat = document.getElementById("chat-scroll-container");
      chat.scrollTop += card.getBoundingClientRect().top - chat.getBoundingClientRect().top - 250;
    });
    const beforeLate = await page.locator("#chat-scroll-container").evaluate(el => el.scrollTop);
    await page.locator("#boundary-card button").click();
    await page.locator("#boundary-card .delayed-log").waitFor();
    await page.waitForTimeout(150);
    const lateInHistory = await page.locator("#boundary-card").evaluate(card => {
      const chat = document.getElementById("chat-scroll-container");
      const viewport = chat.getBoundingClientRect();
      const bounds = card.getBoundingClientRect();
      return { top: bounds.top - viewport.top, bottom: bounds.bottom - viewport.bottom, scrollTop: chat.scrollTop };
    });
    assert.ok(lateInHistory.top >= 0 && Math.abs(lateInHistory.bottom) <= 2, JSON.stringify(lateInHistory));
    assert.ok(Math.abs(lateInHistory.scrollTop - beforeLate - 186) <= 2, JSON.stringify(lateInHistory));
    await page.locator("#boundary-card button").click();

    // 2. A cold log can mount more than two seconds after the disclosure.
    await page.evaluate(() => {
      window.ctrl.setLiveScriptLayout({ height: 180, delay: 2100, nested: false });
      window.ctrl.resumeFollow();
    });
    await page.waitForTimeout(100);
    const initial = await page.evaluate(() => window.ctrl.state());
    assert.equal(initial.spacerHeight, 0);
    assert.equal(initial.blankBelowContent, 0);
    assert.equal(initial.following, true);
    assert.equal(initial.completionAllowed, true);
    assert.equal(initial.showScrollToBottom, false);

    await page.locator("#live-script button").click();
    await page.waitForTimeout(60);
    const rightAfterExpand = await page.evaluate(() => window.ctrl.state());
    assert.equal(rightAfterExpand.following, false, "expanding details must pause live follow");
    assert.equal(rightAfterExpand.completionAllowed, false, "expanding details must pause completion jump too");

    await page.locator("#live-script .delayed-log").waitFor();
    await page.waitForTimeout(120);
    const expanded = await page.evaluate(() => {
      const chat = document.getElementById("chat-scroll-container").getBoundingClientRect();
      const card = document.getElementById("live-script").getBoundingClientRect();
      return {
        ...window.ctrl.state(),
        cardTopInView: Math.round(card.top - chat.top),
        cardBottomOverflow: Math.round(card.bottom - chat.bottom),
      };
    });
    assert.equal(expanded.spacerHeight, 0);
    assert.ok(expanded.cardTopInView >= 0, `header must stay inside viewport: ${JSON.stringify(expanded)}`);
    assert.ok(expanded.cardBottomOverflow <= 2, `delayed (>3-frame) log must be revealed into view: ${JSON.stringify(expanded)}`);

    // Collapse -> zero blank space, programmatic disclosure scroll must NOT re-pause follow, BOTH follow & completion resume!
    await page.locator("#live-script button").click();
    await page.waitForTimeout(150);
    const collapsed = await page.evaluate(() => window.ctrl.state());
    assert.equal(collapsed.spacerHeight, 0);
    assert.equal(collapsed.blankBelowContent, 0);
    assert.equal(collapsed.following, true, `collapsing back at bottom must resume live follow: ${JSON.stringify(collapsed)}`);
    assert.equal(collapsed.completionAllowed, true, `collapsing back at bottom must resume completion scroll: ${JSON.stringify(collapsed)}`);

    // Subsequent +40px streaming keeps bottom pinned with ZERO ResizeObserver loop warnings.
    for (let i = 0; i < 3; i += 1) {
      await page.evaluate(() => window.ctrl.appendStream());
      await page.waitForTimeout(40);
    }
    const afterStream = await page.evaluate(() => window.ctrl.state());
    assert.ok(Math.abs(afterStream.scrollTop - afterStream.maxContentScrollTop) <= 2, `resumed follow must keep bottom pinned: ${JSON.stringify(afterStream)}`);
    assert.deepEqual(await page.evaluate(() => window.__roErrors), []);

    // Preserve follow-resume for actual downward travel after suppression has
    // expired, and for an upward wheel that is consumed by the nested log.
    const closedLiveTrigger = page.locator('#live-script button[aria-expanded="false"]');
    const openLiveTrigger = page.locator('#live-script button[aria-expanded="true"]');
    for (const nested of [false, true]) {
      await page.evaluate(nested => window.ctrl.setLiveScriptLayout({ height: nested ? 180 : 650, delay: 140, nested }), nested);
      await closedLiveTrigger.press("Enter");
      await openLiveTrigger.waitFor();
      await page.locator("#live-script .delayed-log").waitFor();
      if (nested) {
        const pane = page.locator("#live-script .log-scroll-pane");
        await pane.evaluate(el => { el.scrollTop = 100; });
        await pane.hover();
        const top = (await page.evaluate(() => window.ctrl.state())).scrollTop;
        await page.mouse.wheel(0, -12);
        await page.waitForFunction(() => document.querySelector(".log-scroll-pane").scrollTop === 88);
        assert.equal((await page.evaluate(() => window.ctrl.state())).scrollTop, top);
      } else {
        await page.waitForFunction(() => !window.ctrl.state().suppressingScroll);
        await page.locator("#chat-scroll-container").hover();
        const before = await page.evaluate(() => window.ctrl.state());
        assert.ok(before.maxContentScrollTop - before.scrollTop > 60, "the expanded log must still extend below the viewport");
        await page.mouse.wheel(0, 12);
        await page.waitForFunction(top => window.ctrl.state().scrollTop === top + 12, before.scrollTop);
      }
      assert.equal((await page.evaluate(() => window.ctrl.state())).disclosurePausedFollow, true);
      await openLiveTrigger.press("Enter");
      await page.waitForFunction(() => {
        const state = window.ctrl.state();
        return state.following && state.completionAllowed && state.scrollTop === state.maxContentScrollTop;
      });
      const bottom = (await page.evaluate(() => window.ctrl.state())).maxContentScrollTop;
      await page.evaluate(() => window.ctrl.appendStream());
      await page.waitForFunction(previous => {
        const state = window.ctrl.state();
        return state.maxContentScrollTop > previous && state.scrollTop === state.maxContentScrollTop;
      }, bottom);
    }
    await page.evaluate(() => window.ctrl.setLiveScriptLayout({ height: 180, delay: -1, nested: false }));

    // 3. 700ms programmatic suppression window override:
    // 3a) Scroll the custom rail before the delayed log mounts.
    await closedLiveTrigger.press("Enter");
    await openLiveTrigger.waitFor();
    const beforeRailWheel = await page.evaluate(() => window.ctrl.state());
    assert.equal(beforeRailWheel.suppressingScroll, true);
    assert.equal(await page.locator("#live-script .delayed-log").count(), 0);
    const topBeforeRailWheel = beforeRailWheel.scrollTop;
    const railBox = await page.locator(".chat-column-scroll-rail").boundingBox();
    assert.ok(railBox && railBox.height > 100, "custom scroll rail must be rendered");
    await page.mouse.move(railBox.x + railBox.width / 2, railBox.y + railBox.height / 2);
    await page.mouse.wheel(0, -180);
    await page.waitForFunction(top => window.ctrl.state().scrollTop < top - 100, topBeforeRailWheel);
    const topRightAfterRailWheel = await page.locator("#chat-scroll-container").evaluate((el) => el.scrollTop);
    assert.ok(topRightAfterRailWheel < topBeforeRailWheel - 100, `rail wheel up must actually scroll upward: before=${topBeforeRailWheel} after=${topRightAfterRailWheel}`);
    // Neither the virtual anchor nor the delay observer may override the wheel.
    await page.evaluate(() => window.ctrl.setLiveScriptLayout({ height: 180, delay: 0, nested: false }));
    await page.locator("#live-script .delayed-log").waitFor();
    await page.waitForTimeout(100);
    const afterRailWheel = await page.evaluate(() => window.ctrl.state());
    assert.ok(Math.abs(afterRailWheel.scrollTop - topRightAfterRailWheel) <= 2, `rail wheel must release VirtualList disclosure anchor and delayed watcher: expected=${topRightAfterRailWheel} got=${afterRailWheel.scrollTop}`);
    assert.equal(afterRailWheel.disclosurePausedFollow, false, "upward wheel on custom rail inside 700ms window must cancel follow-resume immediately");
    await openLiveTrigger.press("Enter");
    await closedLiveTrigger.waitFor();
    await page.waitForTimeout(120);
    const afterRailWheelCollapse = await page.evaluate(() => window.ctrl.state());
    assert.equal(afterRailWheelCollapse.following, false, "collapse after rail wheel-up must keep follow paused");
    assert.equal(afterRailWheelCollapse.completionAllowed, false, "collapse after rail wheel-up must keep completion scroll disabled");

    // 3b) Dragging .chat-column-scroll-rail within 60ms of expanding!
    await page.evaluate(() => {
      window.ctrl.setLiveScriptLayout({ height: 180, delay: 1200, nested: false });
      window.ctrl.resumeFollow();
    });
    await page.waitForTimeout(80);
    await page.locator("#live-script button").click();
    await page.waitForTimeout(60); // Inside 700ms window!
    const railBox2 = await page.locator(".chat-column-scroll-rail").boundingBox();
    await page.mouse.move(railBox2.x + railBox2.width / 2, railBox2.y + 80);
    await page.mouse.down();
    await page.mouse.move(railBox2.x + railBox2.width / 2, railBox2.y + 40);
    await page.mouse.up();
    await page.waitForTimeout(100);
    const scrollAfterRailDrag = (await page.evaluate(() => window.ctrl.state())).scrollTop;
    await page.evaluate(() => window.ctrl.finishRunWithMessage());
    await page.waitForTimeout(150);
    const afterCompletionRespectingDrag = await page.evaluate(() => window.ctrl.state());
    assert.equal(afterCompletionRespectingDrag.completionAllowed, false);
    assert.ok(Math.abs(afterCompletionRespectingDrag.scrollTop - scrollAfterRailDrag) <= 4, `completion must respect rail drag position: before=${scrollAfterRailDrag} after=${afterCompletionRespectingDrag.scrollTop}`);

    // 3c) Keyboard PageUp within 60ms of expanding!
    await page.evaluate(() => window.ctrl.startRun());
    await page.waitForTimeout(80);
    // Collapse #live-script first if still open, then resume follow
    const isExpanded = await page.locator("#live-script button").getAttribute("aria-expanded");
    if (isExpanded === "true") {
      await page.locator("#live-script button").click();
      await page.waitForTimeout(80);
    }
    await page.evaluate(() => {
      window.ctrl.setLiveScriptLayout({ height: 180, delay: 1200, nested: false });
      window.ctrl.resumeFollow();
    });
    await page.waitForTimeout(80);
    const focusedTrigger = page.locator("#live-script button");
    await focusedTrigger.press("Enter");
    assert.equal(await focusedTrigger.evaluate(el => el === document.activeElement), true);
    const beforePageUp = await page.evaluate(() => window.ctrl.state());
    assert.equal(beforePageUp.suppressingScroll, true);
    await page.keyboard.press("PageUp");
    await page.waitForFunction(top => window.ctrl.state().scrollTop < top - 250, beforePageUp.scrollTop);
    await page.waitForTimeout(180);
    const topAfterPageUp = (await page.evaluate(() => window.ctrl.state())).scrollTop;
    await page.locator("#live-script .delayed-log").waitFor();
    await page.waitForTimeout(80);
    const afterLateLog = await page.evaluate(() => window.ctrl.state());
    assert.ok(Math.abs(afterLateLog.scrollTop - topAfterPageUp) <= 2, `delayed log must respect focused PageUp: ${JSON.stringify(afterLateLog)}`);
    assert.equal(afterLateLog.disclosurePausedFollow, false);
    await focusedTrigger.click();
    await page.waitForTimeout(120);
    const afterPageUpCollapse = await page.evaluate(() => window.ctrl.state());
    assert.equal(afterPageUpCollapse.following, false, "PageUp inside 700ms window must keep follow paused after collapse");
    assert.equal(afterPageUpCollapse.completionAllowed, false, "PageUp inside 700ms window must keep completion scroll disabled");
    await page.evaluate(() => window.ctrl.setLiveScriptLayout({ height: 180, delay: 140, nested: false }));

    // 4. History middle expand/collapse preserves clicked header Y position (<= 2px).
    await page.evaluate(() => { document.getElementById("chat-scroll-container").scrollTop = 1200; });
    await page.waitForTimeout(120);
    await page.locator("#mid-script button").waitFor();
    const midBefore = await page.locator("#mid-script button").evaluate((el) => el.getBoundingClientRect().top);
    await page.locator("#mid-script button").click();
    await page.waitForTimeout(120);
    const midAfterExpand = await page.locator("#mid-script button").evaluate((el) => el.getBoundingClientRect().top);
    assert.ok(Math.abs(midAfterExpand - midBefore) <= 2, `middle expand moved header by ${midAfterExpand - midBefore}px`);
    await page.locator("#mid-script button").click();
    await page.waitForTimeout(120);
    const midAfterCollapse = await page.locator("#mid-script button").evaluate((el) => el.getBoundingClientRect().top);
    assert.ok(Math.abs(midAfterCollapse - midBefore) <= 2, `middle collapse moved header by ${midAfterCollapse - midBefore}px`);

    // 5. autoScroll=false newly sent prompt stays at real content bottom with 0px blank spacer,
    //    AND repeated long-log expand/collapse refreshes ChatScrollRail without leaving blank space!
    await page.evaluate(() => window.ctrl.sendPromptWithoutAutoScroll());
    await page.waitForTimeout(200);
    const bottomBefore = await page.evaluate(() => window.ctrl.state());
    assert.equal(bottomBefore.spacerHeight, 0, `sending a prompt must not inflate blank tail space: ${JSON.stringify(bottomBefore)}`);
    assert.equal(bottomBefore.hookPin, null);
    assert.equal(bottomBefore.mapPin, null);
    assert.ok(Math.abs(bottomBefore.scrollTop - bottomBefore.maxContentScrollTop) <= 2, `sent prompt must land at real bottom: ${JSON.stringify(bottomBefore)}`);

    for (let cycle = 0; cycle < 3; cycle += 1) {
      await page.locator("#live-script button").click();
      await page.locator("#live-script .delayed-log").waitFor();
      await page.waitForTimeout(120);
      const bottomExpanded = await page.evaluate(() => window.ctrl.state());
      assert.equal(bottomExpanded.spacerHeight, 0, `cycle ${cycle}: spacer must stay 0 on expand`);
      assert.ok(bottomExpanded.railMax > bottomBefore.railMax + 200, `cycle ${cycle}: ChatScrollRail must refresh real-content aria-valuemax on expand: before=${bottomBefore.railMax} after=${bottomExpanded.railMax}`);

      await page.locator("#live-script button").click();
      await page.waitForTimeout(120);
      const bottomCollapsed = await page.evaluate(() => window.ctrl.state());
      assert.equal(bottomCollapsed.spacerHeight, 0, `cycle ${cycle}: spacer must stay 0 on collapse`);
      assert.ok(Math.abs(bottomCollapsed.scrollTop - bottomCollapsed.maxContentScrollTop) <= 2, `cycle ${cycle}: collapse must clamp cleanly to real bottom without blank space: ${JSON.stringify(bottomCollapsed)}`);
      assert.ok(Math.abs(bottomCollapsed.railMax - bottomBefore.railMax) <= 4, `cycle ${cycle}: ChatScrollRail aria-valuemax must shrink back on collapse: before=${bottomBefore.railMax} after=${bottomCollapsed.railMax}`);
    }

    await page.evaluate(() => window.ctrl.pinPrompt());
    await page.waitForFunction(() => {
      const s = window.ctrl.state();
      return s.spacerHeight > 100 && s.railMax === s.mapPin && Math.abs(s.scrollTop - s.mapPin) < 2;
    }, null, { timeout: 5000 });
    const pinned = await page.evaluate(() => window.ctrl.state());
    const thumb = await page.locator("[data-chat-scroll-thumb]").boundingBox();
    await page.mouse.move(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2);
    await page.mouse.down();
    await page.mouse.move(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2 - 5);
    await page.mouse.up();
    const dragged = await page.evaluate(() => window.ctrl.state());
    assert.ok(dragged.scrollTop < pinned.scrollTop && dragged.scrollTop > pinned.maxContentScrollTop,
      "a small upward drag stays within the pinned range instead of jumping to the content bottom");

    // Ending the run clears both the hook ref and the WeakMap pin.
    await page.evaluate(() => window.ctrl.endRun());
    await page.waitForTimeout(80);
    const afterEnd = await page.evaluate(() => window.ctrl.state());
    assert.equal(afterEnd.hookPin, null);
    assert.equal(afterEnd.mapPin, null);
    assert.equal(afterEnd.spacerHeight, 0);

    assert.deepEqual(errors, []);
    assert.deepEqual(await page.evaluate(() => window.__roErrors), []);
  } finally {
    await browser?.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("production CompactProcessSummary, CommandExecutionCard (delayed log + output height + diagnostics), FileToolResultView, and ProcessStack disclosures", { timeout: 120_000 }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "piora-chat-disclosure-components-"));
  let browser;
  try {
    // Model a slow dynamic chunk inside the sibling rows opened by the summary.
    await writeFile(
      path.join(root, "mock-dynamic.tsx"),
      `import React, { useEffect, useState } from "react";
export default function dynamic(loader: () => Promise<any>) {
  return function DynamicComponent(props: any) {
    const [Comp, setComp] = useState<any>(null);
    useEffect(() => {
      let alive = true;
      const timer = window.setTimeout(() => {
        void loader().then((resolved) => {
          if (!alive) return;
          setComp(() => resolved?.default ?? resolved);
        });
      }, 2100);
      return () => { alive = false; window.clearTimeout(timer); };
    }, []);
    return Comp ? <Comp {...props} /> : null;
  };
}`,
    );
    await writeFile(
      path.join(root, "mock-log-viewer.tsx"),
      `import React, { useEffect } from "react";
export function CommandLogViewer({ output, onOverflowChange }: { output: string; onOverflowChange?: (v: boolean) => void }) {
  useEffect(() => { onOverflowChange?.(true); }, [onOverflowChange]);
  return <pre className="mock-command-log" style={{ margin: 0, whiteSpace: "pre-wrap" }}>{output}</pre>;
}`,
    );

    await buildBundle(
      root,
      `import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "@/hooks/useI18n";
import { VirtualList } from "@/components/VirtualList";
import { ChatTailSpacer } from "@/components/ChatTailSpacer";
import { CompactProcessSummary } from "@/components/CompactProcessSummary";
import { CommandExecutionCard } from "@/components/CommandExecutionView";
import { FileToolResultView } from "@/components/FileToolResultView";
import { ProcessStack } from "@/components/ProcessStack";
import { CompactProcessContext, RevealProcessCommandContext } from "@/components/CompactProcessContext";
import { CHAT_BOTTOM_FOLLOW_EVENT, followChatBottom, observeChatBottomLayout } from "@/lib/chat-bottom-follow";
import {
  CHAT_DISCLOSURE_SCROLL_EVENT,
  CHAT_DISCLOSURE_SETTLE_EVENT,
  CHAT_DISCLOSURE_TOGGLE_EVENT,
  CHAT_TAIL_SPACER_SYNC_EVENT,
  clampLiveTailScrollPosition,
  getChatScrollKeyDirection,
  getChatWheelDirection,
  getLiveTailScrollLimit,
  isChatScrollRailTarget,
  measureChatContentScrollHeight,
  nestedChatCanScroll,
  scrollLiveTailKey,
  scrollLiveTailWheel,
  setLiveTailPinnedScrollTop,
  type ChatDisclosureSettleDetail,
} from "@/lib/chat-scroll";
${HOOK_CONSTANTS}

const longFileLines = Array.from({ length: 50 }, (_, i) => ({ number: i + 1, text: "line " + (i + 1) + " content" }));
const commandData = {
  id: "cmd-live-1",
  toolName: "bash",
  command: "npm run verify:long-script",
  cwd: "F:/fixture/disclosure-demo",
  status: "running" as const,
  isStreaming: true,
  output: Array.from({ length: 18 }, (_, i) => "log line " + (i + 1)).join("\\n"),
  diagnostics: "pid=4242\\nshell=pwsh\\nelapsed=12.4s\\nline4\\nline5\\nline6",
};

function App() {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef(null);
  const lastUserMsgRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollToUserRef = useRef(false);
  const initialScrollDoneRef = useRef(true);
  const completionScrollAllowedRef = useRef(true);
  const liveOutputFollowRef = useRef(true);
  const userScrollIntentUntilRef = useRef(0);
  const touchScrollYRef = useRef<number | null>(null);
  const ignoreProgrammaticScrollUntilRef = useRef(0);
  const liveTailPinnedScrollTopRef = useRef<number | null>(null);
  const disclosurePausedFollowRef = useRef(false);
  const initialBottomPinCleanupRef = useRef<(() => void) | null>(null);
  const lastScrollUpdateRef = useRef<{ count: number; running: boolean; autoScroll: boolean } | null>(null);
  const [liveOutputAutoScrollEnabled] = useState(true);
  const [agentRunning] = useState(true);
  const agentRunningRef = useRef(true);
  const bashRunning = false;
  const bashRunningRef = useRef(false);
  const viewVisible = true;
  const loading = false;
  const [, setLiveOutputFollowPaused] = useState(false);

  const [compactExpanded, setCompactExpanded] = useState(false);
  const [inspectCommand, setInspectCommand] = useState<string | null>(null);
  const [settles, setSettles] = useState<Array<{ direction: string; hasAnchor: boolean; scrollTop: number }>>([]);

  useEffect(() => {
    const c = scrollContainerRef.current;
    if (!c) return;
    const onSettle = (event: Event) => {
      const detail = (event as CustomEvent<ChatDisclosureSettleDetail>).detail;
      if (!detail) return;
      setSettles((prev) => [...prev, { direction: detail.direction, hasAnchor: Boolean(detail.anchor?.isConnected), scrollTop: Math.round(detail.scrollTop) }]);
    };
    c.addEventListener(CHAT_DISCLOSURE_SETTLE_EVENT, onSettle);
    return () => c.removeEventListener(CHAT_DISCLOSURE_SETTLE_EVENT, onSettle);
  }, []);

  const groupKey = "compact-process:live";
  const compactGroup = useMemo(() => ({
    key: groupKey,
    expanded: compactExpanded,
    active: true,
    attention: false,
    errorCount: 0,
    startedAt: Date.now() - 4000,
    activities: { command: 1 },
    preview: [{
      key: "step-cmd-live-1",
      status: "running" as const,
      block: { type: "toolCall" as const, toolCallId: "cmd-live-1", toolName: "bash", input: { command: commandData.command } },
    }],
  }), [compactExpanded]);

  const keys = useMemo(() => {
    const list = Array.from({ length: 14 }, (_, i) => "hist-" + i);
    list.push("file-row", "file-tail");
    list.push("stack-row");
    list.push(groupKey);
    if (compactExpanded) {
      list.push("compact-detail-pre");
      list.push("compact-detail-cmd");
    }
    return list;
  }, [compactExpanded]);
  const messages = keys;

  ${scrollCallbacksSlice}
  ${scrollEffectsSlice}

  (window as any).compCtrl = {
    getSettles: () => settles,
    clearSettles: () => setSettles([]),
    reveal: (key: string) => { pauseHistoryFollow(); listRef.current?.scrollToKey(key); },
    scrollToBottom: () => scrollToBottom("instant"),
    state: () => {
      const c = scrollContainerRef.current!;
      const spacer = c.querySelector<HTMLElement>("[data-chat-tail-spacer]");
      const contentHeight = measureChatContentScrollHeight(c);
      const maxContentScrollTop = Math.max(0, contentHeight - c.clientHeight);
      return {
        scrollTop: Math.round(c.scrollTop),
        maxContentScrollTop: Math.round(maxContentScrollTop),
        blankBelowContent: Math.max(0, Math.round(c.scrollTop - maxContentScrollTop)),
        spacerHeight: Math.round(spacer?.offsetHeight ?? 0),
        following: liveOutputFollowRef.current,
      };
    },
  };

  return (
    <div id="chat-scroll-container" ref={scrollContainerRef} className="overflow-y-auto" style={{ width: 640, height: 480, overflowY: "auto" }}>
      <div data-chat-content="" style={{ display: "flow-root" }}>
        <VirtualList
          keys={keys}
          handleRef={listRef}
          estimate={80}
          initialTail
          scrollContainer={scrollContainerRef}
          renderItem={(key) => {
            if (key === "file-row") {
              return <div id="file-row"><FileToolResultView toolCallId="read-1" model={{ kind: "read", path: "src/app.ts", lines: longFileLines }} /></div>;
            }
            if (key === "file-tail") return <div style={{ height: 1800 }}>History after the file preview</div>;
            if (key === "stack-row") {
              return (
                <div id="stack-row">
                  <CompactProcessContext.Provider value={false}>
                    <ProcessStack stateKey="stack-1" count={2} timeRanges={[]}>
                      <div style={{ height: 180, background: "#eef" }}>Process stack body</div>
                    </ProcessStack>
                  </CompactProcessContext.Provider>
                </div>
              );
            }
            if (key === groupKey) {
              return (
                <CompactProcessSummary
                  group={compactGroup as any}
                  groupKey={groupKey}
                  onToggle={() => { setInspectCommand(null); setCompactExpanded((v) => !v); }}
                  onInspectCommand={(id) => { setInspectCommand(id); setCompactExpanded(true); }}
                />
              );
            }
            if (key === "compact-detail-pre") {
              return <div data-process-group-key={groupKey} style={{ height: 52, background: "#f4f4f8" }}>Prepared command step</div>;
            }
            if (key === "compact-detail-cmd") {
              return (
                <div data-process-group-key={groupKey}>
                  <CompactProcessContext.Provider value={true}>
                    <RevealProcessCommandContext.Provider value={inspectCommand}>
                      <CommandExecutionCard data={commandData} />
                    </RevealProcessCommandContext.Provider>
                  </CompactProcessContext.Provider>
                </div>
              );
            }
            return <div style={{ height: 64, borderBottom: "1px solid #ddd" }}>{key}</div>;
          }}
        />
      </div>
      {agentRunning && (
        <ChatTailSpacer
          scrollContainer={scrollContainerRef}
          lastUserMsgRef={lastUserMsgRef}
          pinnedScrollTopRef={liveTailPinnedScrollTopRef}
          pendingScrollToUserRef={pendingScrollToUserRef}
          syncKey={keys.length}
          onSpacerReady={retryPendingScrollToUser}
        />
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<I18nProvider><App /></I18nProvider>);`,
      [
        new webpack.NormalModuleReplacementPlugin(/^next\/dynamic$/, path.join(root, "mock-dynamic.tsx")),
        new webpack.NormalModuleReplacementPlugin(/^\.\/CommandLogViewer$/, path.join(root, "mock-log-viewer.tsx")),
      ],
    );

    browser = await launchBrowser();
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(() => { localStorage.setItem("pi-locale", "zh-CN"); });
    await page.route("http://disclosure-components.test/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith(".js")) {
        return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: await readFile(path.join(root, path.basename(url.pathname)), "utf8") });
      }
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `<!doctype html><style>
          body{margin:0;font:14px/20px system-ui}
          button{box-sizing:border-box}
          .chat-disclosure-trigger,.compact-process-toggle,.chat-process-stack-heading{height:32px;display:flex;align-items:center;width:100%}
          .command-log-frame{height:120px;overflow:hidden;background:#f7f7f7}
          .command-output-section.is-output-expanded .command-log-frame{height:280px}
          .command-diagnostics{height:140px;margin:0;background:#f0f0f0}
          .file-tool-line{height:22px}
        </style><div id="root"></div><script src="/bundle.js"></script>`,
      });
    });
    await page.goto("http://disclosure-components.test/");
    await page.locator(".compact-command-expand").waitFor({ timeout: 10_000 }).catch((error) => {
      throw new Error(`${error.message}; pageerrors=${JSON.stringify(errors)}`);
    });
    await page.waitForTimeout(150);

    // 1. Inspect a command whose sibling row loads its log after 2.1 seconds.
    await page.locator(".compact-command-expand").click();
    await page.locator('[data-command-id="cmd-live-1"] .mock-command-log').waitFor({ timeout: 5000 });
    await page.waitForTimeout(150);
    const afterInspect = await page.evaluate(() => {
      const chat = document.getElementById("chat-scroll-container").getBoundingClientRect();
      const toggle = document.querySelector(".compact-process-toggle").getBoundingClientRect();
      const cmd = document.querySelector('[data-command-id="cmd-live-1"]').getBoundingClientRect();
      return {
        ...window.compCtrl.state(),
        toggleTop: Math.round(toggle.top - chat.top),
        cmdBottomOverflow: Math.round(cmd.bottom - chat.bottom),
      };
    });
    assert.ok(afterInspect.toggleTop >= -1, `compact toggle header must remain in viewport: ${JSON.stringify(afterInspect)}`);
    assert.ok(afterInspect.cmdBottomOverflow <= 2, `delayed CommandLogViewer under CompactProcessSummary must be revealed: ${JSON.stringify(afterInspect)}`);

    // 2. CommandExecutionCard output-height expand (.command-output-expand) -> reveals 120px -> 280px height expansion!
    await page.locator('[data-command-id="cmd-live-1"] .command-output-expand').waitFor();
    await page.locator('[data-command-id="cmd-live-1"] .command-output-expand').click();
    await page.waitForTimeout(120);
    const afterOutputExpand = await page.evaluate(() => {
      const chat = document.getElementById("chat-scroll-container").getBoundingClientRect();
      const out = document.querySelector(".command-output-section").getBoundingClientRect();
      const btn = document.querySelector(".command-output-expand").getBoundingClientRect();
      return { btnTop: Math.round(btn.top - chat.top), outBottomOverflow: Math.round(out.bottom - chat.bottom) };
    });
    assert.ok(afterOutputExpand.btnTop >= -1, `output toolbar button must stay inside viewport: ${JSON.stringify(afterOutputExpand)}`);
    assert.ok(afterOutputExpand.outBottomOverflow <= 2, `expanded output section must be revealed into view: ${JSON.stringify(afterOutputExpand)}`);

    // 3. CommandExecutionCard diagnostics toggle (.command-section-toggle) -> reveals diagnostics section!
    await page.locator('[data-command-id="cmd-live-1"] .command-diagnostics-section .command-section-toggle').click();
    await page.waitForTimeout(120);
    const afterDiagExpand = await page.evaluate(() => {
      const chat = document.getElementById("chat-scroll-container").getBoundingClientRect();
      const diag = document.querySelector(".command-diagnostics-section").getBoundingClientRect();
      return { diagTop: Math.round(diag.top - chat.top), diagBottomOverflow: Math.round(diag.bottom - chat.bottom) };
    });
    assert.ok(afterDiagExpand.diagTop >= -1, `diagnostics toggle must remain inside viewport: ${JSON.stringify(afterDiagExpand)}`);
    assert.ok(afterDiagExpand.diagBottomOverflow <= 2, `diagnostics body must be revealed into view: ${JSON.stringify(afterDiagExpand)}`);

    // Collapse CompactProcessSummary back -> zero blank tail space!
    await page.locator(".compact-process-toggle").click();
    await page.waitForTimeout(120);
    const afterCompactCollapse = await page.evaluate(() => window.compCtrl.state());
    assert.equal(afterCompactCollapse.blankBelowContent, 0, `collapsing compact process must leave zero blank space: ${JSON.stringify(afterCompactCollapse)}`);

    // Re-expand CompactProcessSummary directly via .compact-process-toggle (sibling [data-process-group-key] rows without targetCommandId)
    await page.locator(".compact-process-toggle").click();
    await page.waitForTimeout(150);
    const afterDirectToggleExpand = await page.evaluate(() => {
      const chat = document.getElementById("chat-scroll-container").getBoundingClientRect();
      const toggle = document.querySelector(".compact-process-toggle").getBoundingClientRect();
      const rows = [...document.querySelectorAll('[data-process-group-key="compact-process:live"]')];
      const maxBottom = Math.max(...rows.map((r) => r.getBoundingClientRect().bottom));
      return { toggleTop: Math.round(toggle.top - chat.top), rowsBottomOverflow: Math.round(maxBottom - chat.bottom) };
    });
    assert.ok(afterDirectToggleExpand.toggleTop >= -1, `direct toggle header must stay in viewport: ${JSON.stringify(afterDirectToggleExpand)}`);
    assert.ok(afterDirectToggleExpand.rowsBottomOverflow <= 2, `direct toggle sibling rows must be revealed: ${JSON.stringify(afterDirectToggleExpand)}`);
    await page.locator(".compact-process-toggle").click();
    await page.waitForTimeout(120);
    assert.equal((await page.evaluate(() => window.compCtrl.state())).blankBelowContent, 0);

    // 4. A replacement trigger and the final retained line must survive a
    // collapse in the middle of history, where the browser cannot clamp for us.
    await page.evaluate(() => { window.compCtrl.clearSettles(); window.compCtrl.reveal("file-row"); });
    const showMore = page.locator('#file-row .file-tool-more[aria-expanded="false"]');
    const showLess = page.locator('#file-row .file-tool-more[aria-expanded="true"]');
    await showMore.click();
    await showLess.waitFor().catch(error => { throw new Error(error.message + "; page errors: " + JSON.stringify(errors)); });
    const settlesAfterMore = await page.evaluate(() => window.compCtrl.getSettles());
    assert.ok(settlesAfterMore.some((s) => s.direction === "expand" && s.hasAnchor), `FileToolResultView "Show more" must still emit settle with fallback anchor: ${JSON.stringify(settlesAfterMore)}`);
    assert.equal(await page.locator("#file-row .file-tool-line").count(), 50, "all file lines should render when expanded");
    const viewport = await page.locator("#chat-scroll-container").boundingBox();
    const targetTriggerTop = 250;
    const wheelDelta = await showLess.evaluate((button, top) => {
      const chat = document.getElementById("chat-scroll-container").getBoundingClientRect();
      return button.getBoundingClientRect().top - chat.top - top;
    }, targetTriggerTop);
    // Scroll as a reader would so virtual restoration releases the expansion anchor.
    await page.mouse.move(viewport.x + viewport.width - 24, viewport.y + viewport.height / 2);
    await page.mouse.wheel(0, wheelDelta);
    await page.waitForFunction(() => {
      const chat = document.getElementById("chat-scroll-container").getBoundingClientRect();
      const button = document.querySelector('#file-row .file-tool-more[aria-expanded="true"]');
      if (!button) return false;
      const trigger = button.getBoundingClientRect();
      return trigger.top - chat.top >= chat.height / 3 && trigger.bottom - chat.top <= chat.height * 2 / 3;
    }, null, { timeout: 5000 });
    const measureFile = () => page.evaluate(() => {
      const chat = document.getElementById("chat-scroll-container").getBoundingClientRect();
      const region = document.querySelector("#file-row .file-tool-lines").getBoundingClientRect();
      const trigger = document.querySelector("#file-row .file-tool-more").getBoundingClientRect();
      const lastLine = [...document.querySelectorAll("#file-row .file-tool-line")].at(-1).getBoundingClientRect();
      return { ...window.compCtrl.state(), regionTop: region.top - chat.top, regionHeight: region.height, viewportHeight: chat.height,
        triggerTop: trigger.top - chat.top, triggerBottom: trigger.bottom - chat.top,
        triggerHeight: trigger.height, anchorTop: lastLine.top - chat.top };
    });
    const beforeCollapse = await measureFile();
    assert.ok(beforeCollapse.regionTop < -200, JSON.stringify(beforeCollapse));
    await page.evaluate(() => window.compCtrl.clearSettles());
    await showLess.click();
    await showMore.waitFor();
    await page.waitForTimeout(120);
    const settlesAfterLess = await page.evaluate(() => window.compCtrl.getSettles());
    assert.ok(settlesAfterLess.some((s) => s.direction === "collapse" && s.hasAnchor), `FileToolResultView "Show less" must emit settle with fallback anchor: ${JSON.stringify(settlesAfterLess)}`);
    const afterCollapse = await measureFile();
    assert.ok(afterCollapse.maxContentScrollTop > beforeCollapse.scrollTop, "native bottom clamp must not hide an incorrect anchor");
    assert.ok(Math.abs(beforeCollapse.anchorTop - afterCollapse.anchorTop) <= 2, JSON.stringify({ beforeCollapse, afterCollapse }));
    assert.ok(afterCollapse.triggerTop >= 0 && afterCollapse.triggerBottom <= afterCollapse.viewportHeight, JSON.stringify(afterCollapse));
    const expectedShift = beforeCollapse.regionHeight - afterCollapse.regionHeight - beforeCollapse.triggerHeight;
    assert.ok(Math.abs(beforeCollapse.scrollTop - afterCollapse.scrollTop - expectedShift) <= 2, JSON.stringify({ beforeCollapse, afterCollapse }));
    assert.equal(afterCollapse.blankBelowContent, 0);

    // 5. ProcessStack heading toggle -> collapses & expands preserving heading Y and leaving zero blank space!
    await page.evaluate(() => window.compCtrl.reveal("stack-row"));
    const stackBtn = page.locator("#stack-row .chat-process-stack-heading");
    await stackBtn.waitFor();
    const stackBefore = await stackBtn.evaluate((el) => el.getBoundingClientRect().top);
    await stackBtn.click(); // Initially expanded -> collapse
    await page.waitForTimeout(120);
    assert.equal((await page.evaluate(() => window.compCtrl.state())).blankBelowContent, 0);
    const stackCollapsedTop = await stackBtn.evaluate((el) => el.getBoundingClientRect().top);
    await stackBtn.click(); // Expand again -> reveal into view without pushing header off-top
    await page.waitForTimeout(120);
    const stackExpandedState = await page.evaluate(() => {
      const chat = document.getElementById("chat-scroll-container").getBoundingClientRect();
      const stack = document.querySelector("#stack-row .chat-process-stack").getBoundingClientRect();
      return { top: Math.round(stack.top - chat.top), bottomOverflow: Math.round(stack.bottom - chat.bottom) };
    });
    assert.ok(stackExpandedState.top >= -1, `ProcessStack heading stayed inside viewport (collapsedTop=${stackCollapsedTop}, initial=${stackBefore}): ${JSON.stringify(stackExpandedState)}`);
    assert.ok(stackExpandedState.bottomOverflow <= 2, `ProcessStack body revealed cleanly: ${JSON.stringify(stackExpandedState)}`);

    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await rm(root, { recursive: true, force: true });
  }
});
