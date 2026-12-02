import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { FileChooser, Frame, Locator, Page } from "playwright-core";
import { captureFileChooser, FILE_CHOOSER_TIMEOUT_MS, UPLOAD_PAGE_CHANGED_ERROR } from "../desktop/src/browser-agent-logic.ts";
import { clickPlaywrightTarget } from "./browser-frames-playwright.ts";

export async function resolveUploadFiles(files: string[] | undefined, cwd: string): Promise<string[]> {
  if (!Array.isArray(files) || files.length === 0 || files.some(file => typeof file !== "string" || !file.trim() || file.includes("\0"))) {
    throw new Error("upload requires at least one local file path.");
  }
  return Promise.all(files.map(async file => {
    const path = resolve(cwd, file);
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) throw new Error(`Upload path is not an accessible file: ${file}`);
    return path;
  }));
}

export async function uploadPlaywrightFiles(
  page: Page,
  locator: Locator,
  url: string,
  files: string[],
  signal?: AbortSignal,
  targetFrame?: Frame,
): Promise<void> {
  let navigated = false;
  const onNavigate = (frame: Frame) => {
    if (frame === page.mainFrame() || (targetFrame && frame === targetFrame)) navigated = true;
  };
  const assertCurrent = () => {
    if (signal?.aborted) throw new Error("Browser action aborted");
    const detached = Boolean(targetFrame && typeof targetFrame.isDetached === "function" && targetFrame.isDetached());
    const matchesUrl = page.url() === url || Boolean(targetFrame && targetFrame.url() === url);
    if (navigated || detached || !matchesUrl) throw new Error(UPLOAD_PAGE_CHANGED_ERROR);
  };
  page.on("framenavigated", onNavigate);
  try {
    assertCurrent();
    const options = { timeout: FILE_CHOOSER_TIMEOUT_MS };
    const target = await locator.elementHandle(options);
    try {
      const kind = await target.evaluate(element => ({
        fileInput: element instanceof HTMLInputElement && element.type === "file",
        disabled: element.matches(":disabled"),
      }));
      assertCurrent();
      if (kind.disabled) throw new Error("Upload control is disabled.");
      if (kind.fileInput) {
        await target.setInputFiles(files, options);
        return;
      }
      const expectedFrame = targetFrame ?? (await target.ownerFrame().catch(() => null)) ?? page.mainFrame();
      let acceptedChooser: FileChooser | undefined;
      let active = true;
      let chooserDisposed = false;
      const disposeChooser = async (candidate: FileChooser | undefined) => {
        if (!candidate || (candidate === acceptedChooser && chooserDisposed)) return;
        if (candidate === acceptedChooser) chooserDisposed = true;
        await candidate.element().dispose().catch(() => undefined);
      };
      let chooser: FileChooser | undefined;
      try {
        chooser = await captureFileChooser<FileChooser>(
          accept => {
            let unsubscribed = false;
            const onChooser = (candidate: FileChooser) => {
              void candidate.element().ownerFrame().then(
                frame => {
                  if (active && !acceptedChooser && frame === expectedFrame) {
                    acceptedChooser = candidate;
                    accept(candidate);
                  } else {
                    void candidate.element().dispose().catch(() => undefined);
                  }
                },
                () => {
                  void candidate.element().dispose().catch(() => undefined);
                },
              );
            };
            page.on("filechooser", onChooser);
            return () => {
              if (unsubscribed) return;
              unsubscribed = true;
              active = false;
              page.off("filechooser", onChooser);
            };
          },
          async () => {
            assertCurrent();
            await clickPlaywrightTarget(page, {
              frame: expectedFrame,
              handle: target,
              timeout: FILE_CHOOSER_TIMEOUT_MS,
            });
          },
          signal,
        );
        assertCurrent();
        await chooser.setFiles(files, options);
      } finally {
        await disposeChooser(chooser ?? acceptedChooser);
      }
    } finally {
      await target.dispose().catch(() => undefined);
    }
  } finally {
    page.off("framenavigated", onNavigate);
  }
}
