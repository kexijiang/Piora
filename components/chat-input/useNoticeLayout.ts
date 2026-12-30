"use client";

import { useLayoutEffect, useRef } from "react";

// Container queries cover the usual sizes. Check the actual glyph widths as
// well, so file totals are never cut in half by a fallback font or a long count.
export function useNoticeLayout(sessionId?: string) {
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = row.current;
    if (!node) return;
    const fit = () => {
      // The file capsule takes its natural width. Tasks get the remaining space.
      for (const selector of ["[data-run-changes-summary]", "[data-background-tasks-running]"]) {
        const box = node.querySelector<HTMLElement>(selector);
        const text = box?.querySelector<HTMLElement>("[data-notice-text]");
        if (!box || !text) continue;
        delete box.dataset.fit;
        for (const size of ["compact", "count", "minimal"]) {
          if (text.scrollWidth <= text.clientWidth && box.scrollWidth <= box.clientWidth) break;
          box.dataset.fit = size;
        }
      }
    };
    fit();
    const resize = new ResizeObserver(fit);
    resize.observe(node);
    const content = new MutationObserver(fit);
    content.observe(node, { childList: true, characterData: true, subtree: true });
    document.fonts.addEventListener("loadingdone", fit);
    return () => {
      content.disconnect();
      resize.disconnect();
      document.fonts.removeEventListener("loadingdone", fit);
    };
  }, [sessionId]);
  return row;
}
