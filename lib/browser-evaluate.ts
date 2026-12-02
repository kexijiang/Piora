import { randomUUID } from "node:crypto";
import type { Frame, JSHandle, Page } from "playwright-core";

export const BROWSER_EVALUATE_TIMEOUT_MS = 30_000;
const CLOSE_TIMEOUT_MS = 2_000;
const MAX_EVALUATE_TOKENS = 256;

type PlaywrightEvaluateTokenRecord = {
  frame: Frame;
  frameGeneration: number;
};

type PageFrameTracker = {
  frameGenerations: WeakMap<Frame, number>;
  detachedFrames: WeakSet<Frame>;
  tokens: Map<string, PlaywrightEvaluateTokenRecord>;
};

const pageTrackers = new WeakMap<Page, PageFrameTracker>();

function ensurePageFrameTracker(page: Page): PageFrameTracker {
  let tracker = pageTrackers.get(page);
  if (tracker) return tracker;
  tracker = {
    frameGenerations: new WeakMap<Frame, number>(),
    detachedFrames: new WeakSet<Frame>(),
    tokens: new Map<string, PlaywrightEvaluateTokenRecord>(),
  };
  pageTrackers.set(page, tracker);
  page.on("framenavigated", (frame: Frame) => {
    tracker!.frameGenerations.set(frame, (tracker!.frameGenerations.get(frame) ?? 0) + 1);
  });
  page.on("framedetached", (frame: Frame) => {
    tracker!.detachedFrames.add(frame);
    tracker!.frameGenerations.set(frame, (tracker!.frameGenerations.get(frame) ?? 0) + 1);
  });
  page.on("close", () => {
    tracker!.tokens.clear();
  });
  return tracker;
}

function isDestroyedContextError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /execution context was destroyed|cannot find context|frame was detached|target page, context or browser has been closed|target closed|jshandle is disposed/i.test(
    message,
  );
}

export type PlaywrightEvaluateCheckResult = {
  allowed: true;
  url: string;
  navigationToken: string;
};

export function createPlaywrightEvaluateCheck(
  page: Page,
  options: { frame?: Frame } = {},
): PlaywrightEvaluateCheckResult {
  if (page.isClosed()) {
    throw new Error("Browser evaluate_check failed: the target page is closed.");
  }
  const tracker = ensurePageFrameTracker(page);
  const targetFrame = options.frame ?? page.mainFrame();
  if (targetFrame.isDetached() || tracker.detachedFrames.has(targetFrame)) {
    throw new Error("Browser evaluate_check failed: the target frame is detached.");
  }
  const navigationToken = `pw-eval-${randomUUID()}`;
  const url = targetFrame.url() || page.url();
  if (tracker.tokens.size >= MAX_EVALUATE_TOKENS) {
    const oldest = tracker.tokens.keys().next().value;
    if (oldest !== undefined) tracker.tokens.delete(oldest);
  }
  tracker.tokens.set(navigationToken, {
    frame: targetFrame,
    frameGeneration: tracker.frameGenerations.get(targetFrame) ?? 0,
  });
  return { allowed: true, url, navigationToken };
}

export function assertPlaywrightEvaluateToken(
  page: Page,
  navigationToken: string,
  options: { frame?: Frame } = {},
): Frame {
  const token = typeof navigationToken === "string" ? navigationToken.trim() : "";
  if (!token) {
    throw new Error("Browser evaluate rejected: navigationToken is empty. Run evaluate_check again before retrying evaluate.");
  }
  if (page.isClosed()) {
    pageTrackers.get(page)?.tokens.delete(token);
    throw new Error("Browser evaluate rejected: target page changed or closed since evaluate_check. Run evaluate_check again before retrying evaluate.");
  }
  const tracker = pageTrackers.get(page);
  const record = tracker?.tokens.get(token);
  if (!tracker || !record) {
    throw new Error("Browser evaluate rejected: unknown or expired navigationToken. Run evaluate_check again before retrying evaluate.");
  }
  const targetFrame = options.frame ?? page.mainFrame();
  if (record.frame.isDetached() || tracker.detachedFrames.has(record.frame)) {
    tracker.tokens.delete(token);
    throw new Error("Browser evaluate rejected: target frame detached since evaluate_check. Run evaluate_check again before retrying evaluate.");
  }
  if (targetFrame !== record.frame) {
    tracker.tokens.delete(token);
    throw new Error("Browser evaluate rejected: target frame changed since evaluate_check. Run evaluate_check again before retrying evaluate.");
  }
  const currentGeneration = tracker.frameGenerations.get(record.frame) ?? 0;
  if (currentGeneration !== record.frameGeneration) {
    tracker.tokens.delete(token);
    throw new Error("Browser evaluate rejected: target frame navigated or reloaded since evaluate_check. Run evaluate_check again before retrying evaluate.");
  }
  return record.frame;
}

/** Playwright's default action timeout does not cover page.evaluate. */
export function evaluateBrowserPage(
  page: Page,
  expression: string,
  options: { signal?: AbortSignal; onInterrupted: () => void; timeoutMs?: number; frame?: Frame; navigationToken?: string },
): Promise<unknown> {
  const { signal, onInterrupted, timeoutMs = BROWSER_EVALUATE_TIMEOUT_MS, frame, navigationToken } = options;
  if (signal?.aborted) return Promise.reject(new Error("Browser action aborted"));
  let verifiedFrame: Frame | undefined;
  if (navigationToken !== undefined) {
    try {
      verifiedFrame = assertPlaywrightEvaluateToken(page, navigationToken, { frame });
    } catch (error) {
      return Promise.reject(error);
    }
  }
  const target = frame ?? page;

  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    };
    const interrupt = (reason: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      // Quarantine synchronously, before a new tool can reuse this page. Closing
      // the target destroys both pending promises and CPU-bound script contexts.
      onInterrupted();
      let closeTimer: ReturnType<typeof setTimeout>;
      const closeDeadline = new Promise<never>((_, fail) => {
        closeTimer = setTimeout(() => fail(new Error("tab close timed out")), CLOSE_TIMEOUT_MS);
      });
      Promise.race([page.close({ runBeforeUnload: false }), closeDeadline]).then(
        () => reject(new Error(`${reason}; the executing browser tab was closed`)),
        () => reject(new Error(`${reason}; the executing browser tab was detached, but closing it could not be confirmed`)),
      ).finally(() => clearTimeout(closeTimer));
    };
    const abort = () => interrupt("Browser action aborted");
    const timer = setTimeout(() => interrupt("Browser evaluate timed out"), timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });

    const run = async (): Promise<unknown> => {
      if (!verifiedFrame || navigationToken === undefined) {
        return target.evaluate((source) => globalThis.eval(source), expression);
      }
      let handle: JSHandle<typeof globalThis> | undefined;
      try {
        handle = await verifiedFrame.evaluateHandle(() => globalThis);
        if (settled) return undefined;
        assertPlaywrightEvaluateToken(page, navigationToken, { frame: verifiedFrame });
        return await handle.evaluate((win, source) => win.eval(source), expression);
      } catch (error) {
        if (!settled && isDestroyedContextError(error)) {
          pageTrackers.get(page)?.tokens.delete(navigationToken.trim());
          throw new Error(
            "Browser evaluate rejected: target document was destroyed or navigated since evaluate_check. Run evaluate_check again before retrying evaluate.",
          );
        }
        throw error;
      } finally {
        if (handle) {
          void handle.dispose().catch(() => {});
        }
      }
    };

    // Observe late resolution/rejection, but never report a cancelled result.
    run().then(
      (value: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      },
    );
  });
}
