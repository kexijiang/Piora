import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

class ScrollElement {
  constructor(props = {}) { Object.assign(this, { scrollTop: 0, scrollHeight: 2000, clientHeight: 800, parentElement: null, style: {} }, props); }
  querySelector(selector) { return (selector === "[data-chat-content]" ? this.content : this.spacer) ?? null; }
  scrollTo({ top }) { this.scrollTop = top; this.writes = (this.writes ?? 0) + 1; }
}

function loadTypeScriptModule(relativePath) {
  const filename = path.resolve(process.cwd(), relativePath);
  const source = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: filename,
  }).outputText;
  const loadedModule = { exports: {} };
  vm.runInNewContext(output, {
    module: loadedModule,
    exports: loadedModule.exports,
    require: createRequire(filename),
    Element: ScrollElement,
    getComputedStyle: (element) => element.style,
  }, { filename });
  return loadedModule.exports;
}

const {
  getContentScrollMetrics,
  getLiveTailScrollLimit,
  shouldShowScrollToBottom,
  scrollLiveTailWheel,
  scrollLiveTailKey,
  clampLiveTailScrollPosition,
  computeLiveTailSpacerHeight,
  computeDisclosureScrollAdjustment,
  measureChatContentScrollHeight,
  setLiveTailPinnedScrollTop,
  getLiveTailPinnedScrollTop,
} = loadTypeScriptModule("lib/chat-scroll.ts");

test("downward wheel input cannot bounce into the blank live tail before correction", () => {
  const container = new ScrollElement({ scrollTop: 350, spacer: { offsetHeight: 800 } });
  const event = { cancelable: true, deltaX: 0, deltaY: 120, deltaMode: 0, target: container, preventDefault() { this.prevented = true; } };
  for (let index = 0; index < 100; index++) assert.equal(scrollLiveTailWheel(container, event, null), true);
  assert.equal(container.scrollTop, 400);
  assert.equal(container.writes, 1, "repeated wheel input at the limit must not trigger scroll correction loops");
  assert.equal(event.prevented, true);
  scrollLiveTailWheel(container, { ...event, deltaY: -3, deltaMode: 1 }, null);
  assert.equal(container.scrollTop, 352);
});

test("keyboard scrolling (PageDown/End/ArrowDown/Space) and non-wheel clamping cannot enter the blank live tail", () => {
  const container = new ScrollElement({ scrollTop: 300, scrollHeight: 2000, clientHeight: 800, spacer: { offsetHeight: 800 } });
  container.contains = (node) => node === container;
  container.closest = () => null;
  const keyEvent = (key, extra = {}) => ({
    key,
    shiftKey: false,
    defaultPrevented: false,
    cancelable: true,
    target: container,
    preventDefault() { this.defaultPrevented = true; },
    ...extra,
  });

  const endEvent = keyEvent("End");
  assert.equal(scrollLiveTailKey(container, endEvent, null), true);
  assert.equal(endEvent.defaultPrevented, true);
  assert.equal(container.scrollTop, 400, "End key stops at real content bottom (400), never spacer bottom (1200)");

  const pageDown = keyEvent("PageDown");
  assert.equal(scrollLiveTailKey(container, pageDown, null), true);
  assert.equal(pageDown.defaultPrevented, true);
  assert.equal(container.scrollTop, 400);

  const arrowDown = keyEvent("ArrowDown");
  assert.equal(scrollLiveTailKey(container, arrowDown, null), true);
  assert.equal(container.scrollTop, 400);

  const spaceEvent = keyEvent(" ");
  assert.equal(scrollLiveTailKey(container, spaceEvent, null), true);
  assert.equal(container.scrollTop, 400);

  const pageUp = keyEvent("PageUp");
  assert.equal(scrollLiveTailKey(container, pageUp, null), true);
  assert.equal(container.scrollTop, 0);

  // Scrollbar drag or trackpad inertia overshooting into spacer is clamped back to 400.
  container.scrollTop = 1050;
  assert.equal(clampLiveTailScrollPosition(container, null), true);
  assert.equal(container.scrollTop, 400);
  assert.equal(clampLiveTailScrollPosition(container, null), false);

  // Nested scrollable panes keep native keyboard scrolling.
  const nested = new ScrollElement({ scrollHeight: 600, clientHeight: 200, parentElement: container, style: { overflowY: "auto" } });
  nested.closest = () => null;
  container.contains = (node) => node === container || node === nested;
  const nestedPageDown = keyEvent("PageDown", { target: nested });
  assert.equal(scrollLiveTailKey(container, nestedPageDown, null), false);
  assert.equal(nestedPageDown.defaultPrevented, false);
});

test("nested output panes and zoom retain native wheel handling", () => {
  const container = new ScrollElement({ spacer: { offsetHeight: 800 } });
  const output = new ScrollElement({ scrollHeight: 600, clientHeight: 200, parentElement: container, style: { overflowY: "auto", overscrollBehaviorY: "contain" } });
  const event = { cancelable: true, deltaX: 0, deltaY: 50, deltaMode: 0, target: output, preventDefault() { throw new Error("unexpected interception"); } };
  assert.equal(scrollLiveTailWheel(container, event, null), false);
  output.scrollTop = 400;
  assert.equal(scrollLiveTailWheel(container, event, null), false);
  assert.equal(scrollLiveTailWheel(container, { ...event, target: container, ctrlKey: true }, null), false);
});

test("conversation scroll metrics exclude and clamp the live tail spacer", () => {
  assert.deepEqual({ ...getContentScrollMetrics({
    scrollHeight: 1500,
    scrollTop: 860,
    clientHeight: 600,
    transientTailHeight: 600,
  }) }, {
    scrollHeight: 900,
    scrollTop: 300,
    maxScrollTop: 300,
  });
});

test("conversation scroll metrics remain unchanged without a live tail spacer", () => {
  assert.deepEqual({ ...getContentScrollMetrics({
    scrollHeight: 1500,
    scrollTop: 200,
    clientHeight: 600,
  }) }, {
    scrollHeight: 1500,
    scrollTop: 200,
    maxScrollTop: 900,
  });
});

test("live tail spacer alone does not reveal the scroll-to-bottom control", () => {
  assert.equal(shouldShowScrollToBottom({
    scrollHeight: 1180,
    scrollTop: 0,
    clientHeight: 600,
    transientTailHeight: 600,
    threshold: 96,
  }), false);
});

test("overflowing message content reveals the control when the user is away from the bottom", () => {
  assert.equal(shouldShowScrollToBottom({
    scrollHeight: 1500,
    scrollTop: 200,
    clientHeight: 600,
    transientTailHeight: 600,
    threshold: 96,
  }), true);
});

test("the control stays hidden near the bottom", () => {
  assert.equal(shouldShowScrollToBottom({
    scrollHeight: 1500,
    scrollTop: 830,
    clientHeight: 600,
    transientTailHeight: 600,
    threshold: 96,
  }), false);
});

test("reaching the real content bottom hides the control even with a tail spacer", () => {
  // scrollTop = contentHeight - clientHeight (300) = the scroll-to-bottom
  // target with a 600px live-tail spacer in place. The spacer must not keep
  // the button visible once the user is at the conversation's actual bottom.
  assert.equal(shouldShowScrollToBottom({
    scrollHeight: 1500,
    scrollTop: 300,
    clientHeight: 600,
    transientTailHeight: 600,
    threshold: 96,
  }), false);
});

test("live tail limits native scrolling to real content by default", () => {
  assert.equal(getLiveTailScrollLimit({
    scrollHeight: 2_000,
    scrollTop: 1_200,
    clientHeight: 800,
    transientTailHeight: 800,
  }), 400);
});

test("live tail preserves only the intentional pinned message position", () => {
  assert.equal(getLiveTailScrollLimit({
    scrollHeight: 2_000,
    scrollTop: 1_200,
    clientHeight: 800,
    transientTailHeight: 800,
    pinnedScrollTop: 900,
  }), 900);
});

test("real content growth advances beyond the earlier pinned position", () => {
  assert.equal(getLiveTailScrollLimit({
    scrollHeight: 2_700,
    scrollTop: 1_900,
    clientHeight: 800,
    transientTailHeight: 800,
    pinnedScrollTop: 900,
  }), 1_100);
});

test("dynamic live-tail spacer computes minimal height, shrinks 1:1 with expanded content, and drops to zero at one viewport", () => {
  // No active prompt pin or prompt already at top -> 0px spacer.
  assert.equal(computeLiveTailSpacerHeight({ clientHeight: 800, contentScrollHeight: 200, targetScrollTop: null }), 0);
  assert.equal(computeLiveTailSpacerHeight({ clientHeight: 800, contentScrollHeight: 200, targetScrollTop: 0 }), 0);

  // Prompt pinned at 1984 with 2150px real content -> needs 1984 + 800 - 2150 = 634px.
  const initialSpacer = computeLiveTailSpacerHeight({ clientHeight: 800, contentScrollHeight: 2_150, targetScrollTop: 1_984 });
  assert.equal(initialSpacer, 634);

  // Expanding a 350px script detail eats 350px from spacer so total scrollHeight stays constant (2784).
  const expandedSpacer = computeLiveTailSpacerHeight({ clientHeight: 800, contentScrollHeight: 2_500, targetScrollTop: 1_984 });
  assert.equal(expandedSpacer, 284);
  assert.equal(2_150 + initialSpacer, 2_500 + expandedSpacer);

  // Once real content fills >= 1 viewport below targetScrollTop, spacer collapses to 0.
  assert.equal(computeLiveTailSpacerHeight({ clientHeight: 800, contentScrollHeight: 2_784, targetScrollTop: 1_984 }), 0);
  assert.equal(computeLiveTailSpacerHeight({ clientHeight: 800, contentScrollHeight: 3_400, targetScrollTop: 1_984 }), 0);
});

test("disclosure scroll adjustment reveals bottom expansions continuously without pushing header off-top and clamps collapsed blank tails", () => {
  // 1. Expanding a bottom card reveals its newly opened body by the exact overflow amount.
  const bottomExpand = computeDisclosureScrollAdjustment({
    currentScrollTop: 1_000,
    clientHeight: 800,
    scrollHeight: 2_200,
    viewportTop: 0,
    viewportBottom: 800,
    beforeControlTop: 740,
    afterControlTop: 740,
    afterControlBottom: 1_140,
    direction: "expand",
  });
  assert.deepEqual({ ...bottomExpand }, { scrollTop: 1_340, revealed: true, clamped: false });

  // 2. Exact boundary fit moves 0px; 1px overflow moves exactly 1px (no 17px cliff from fixed padding).
  const exactFitExpand = computeDisclosureScrollAdjustment({
    currentScrollTop: 1_000,
    clientHeight: 800,
    scrollHeight: 2_200,
    viewportTop: 0,
    viewportBottom: 800,
    beforeControlTop: 500,
    afterControlTop: 500,
    afterControlBottom: 800,
    direction: "expand",
  });
  assert.deepEqual({ ...exactFitExpand }, { scrollTop: 1_000, revealed: false, clamped: false });

  const onePxOverflowExpand = computeDisclosureScrollAdjustment({
    currentScrollTop: 1_000,
    clientHeight: 800,
    scrollHeight: 2_200,
    viewportTop: 0,
    viewportBottom: 800,
    beforeControlTop: 500,
    afterControlTop: 500,
    afterControlBottom: 801,
    direction: "expand",
  });
  assert.deepEqual({ ...onePxOverflowExpand }, { scrollTop: 1_001, revealed: true, clamped: false });

  // 3. Expanding a giant card near the top caps upward lift so header stays inside the viewport top.
  const giantExpand = computeDisclosureScrollAdjustment({
    currentScrollTop: 500,
    clientHeight: 800,
    scrollHeight: 3_000,
    viewportTop: 0,
    viewportBottom: 800,
    beforeControlTop: 120,
    afterControlTop: 120,
    afterControlBottom: 1_200,
    direction: "expand",
  });
  assert.deepEqual({ ...giantExpand }, { scrollTop: 620, revealed: true, clamped: false });

  // 4. Expanding a compact card that already fits in the viewport does not move scrollTop (even near the bottom edge).
  const fitsExpand = computeDisclosureScrollAdjustment({
    currentScrollTop: 500,
    clientHeight: 800,
    scrollHeight: 2_000,
    viewportTop: 0,
    viewportBottom: 800,
    beforeControlTop: 480,
    afterControlTop: 480,
    afterControlBottom: 795,
    direction: "expand",
  });
  assert.deepEqual({ ...fitsExpand }, { scrollTop: 500, revealed: false, clamped: false });

  // 5. Collapsing a bottom card while a live-tail spacer is mounted clamps scrollTop back to real content bottom (zero blank space).
  const bottomCollapse = computeDisclosureScrollAdjustment({
    currentScrollTop: 1_400,
    clientHeight: 800,
    scrollHeight: 2_600,
    transientTailHeight: 800,
    pinnedScrollTop: null,
    viewportTop: 0,
    viewportBottom: 800,
    beforeControlTop: 340,
    afterControlTop: 340,
    afterControlBottom: 380,
    direction: "collapse",
  });
  assert.deepEqual({ ...bottomCollapse }, { scrollTop: 1_000, revealed: false, clamped: true });

  // 6. Collapsing in the middle of history preserves the clicked header's exact position.
  const middleCollapse = computeDisclosureScrollAdjustment({
    currentScrollTop: 1_200,
    clientHeight: 800,
    scrollHeight: 4_000,
    viewportTop: 0,
    viewportBottom: 800,
    beforeControlTop: 260,
    afterControlTop: 260,
    afterControlBottom: 300,
    direction: "collapse",
  });
  assert.deepEqual({ ...middleCollapse }, { scrollTop: 1_200, revealed: false, clamped: false });

  // 7. Actual details region bottom (e.g. CompactProcessSummary sibling rows or CommandOutputPanel) drives exact minimal reveal.
  const compactExpand = computeDisclosureScrollAdjustment({
    currentScrollTop: 1_000,
    clientHeight: 800,
    scrollHeight: 2_200,
    viewportTop: 0,
    viewportBottom: 800,
    beforeControlTop: 740,
    afterControlTop: 740,
    afterControlBottom: 772,
    afterDetailsBottom: 1_132,
    direction: "expand",
  });
  assert.deepEqual({ ...compactExpand }, { scrollTop: 1_332, revealed: true, clamped: false });
});

test("measureChatContentScrollHeight measures real content independently of spacer and live-tail pin registry clears synchronously", () => {
  const containerWithContent = {
    scrollTop: 120,
    scrollHeight: 2_400,
    clientTop: 0,
    style: { paddingBottom: "16px" },
    getBoundingClientRect: () => ({ top: 40, bottom: 540 }),
    querySelector: (selector) => {
      if (selector === "[data-chat-content]") return { getBoundingClientRect: () => ({ top: -80, bottom: 1_020 }) };
      if (selector === "[data-chat-tail-spacer]") return { offsetHeight: 1_200 };
      return null;
    },
  };
  // contentBottom(1020) - containerTop(40) + scrollTop(120) + paddingBottom(16) = 1116 (independent of spacer!)
  assert.equal(measureChatContentScrollHeight(containerWithContent), 1_116);

  const fallbackContainer = new ScrollElement({ scrollHeight: 1_900, spacer: { offsetHeight: 500 } });
  fallbackContainer.querySelector = (selector) => (selector === "[data-chat-tail-spacer]" ? fallbackContainer.spacer : null);
  assert.equal(measureChatContentScrollHeight(fallbackContainer), 1_400);

  setLiveTailPinnedScrollTop(fallbackContainer, 320);
  assert.equal(getLiveTailPinnedScrollTop(fallbackContainer), 320);
  setLiveTailPinnedScrollTop(fallbackContainer, null);
  assert.equal(getLiveTailPinnedScrollTop(fallbackContainer), null);
});
