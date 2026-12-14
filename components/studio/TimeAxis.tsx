"use client";

import { useLayoutEffect, useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactNode, type Ref } from "react";
import css from "./time-axis.module.css";

// Keep the active date visible inside the plot without scrolling the page
// away from the user's filters or moving focus on mount and resize.
function reveal(frame: HTMLDivElement, target: HTMLElement) {
  const cell = target.getBoundingClientRect();
  const viewport = frame.getBoundingClientRect();
  if (cell.left < viewport.left + 3) frame.scrollLeft -= viewport.left + 3 - cell.left;
  else if (cell.right > viewport.right - 3) frame.scrollLeft += cell.right - viewport.right + 3;
}

export function useTimeCursor(dates: string[], fallback = dates.length - 1) {
  const viewport = useRef<HTMLDivElement>(null);
  const [picked, select] = useState<string>();
  const position = picked ? dates.indexOf(picked) : -1;
  const index = position < 0 ? Math.max(0, fallback) : position;
  const start = dates[0], end = dates.at(-1);

  useLayoutEffect(() => {
    const frame = viewport.current;
    if (!frame) return;
    const sync = () => {
      const active = frame.querySelector<HTMLElement>('button[tabindex="0"]');
      if (active) reveal(frame, active);
    };
    const observer = new ResizeObserver(sync);
    observer.observe(frame);
    sync();
    return () => observer.disconnect();
  }, [start, end, fallback]);

  const column = (i: number) => ({
    tabIndex: i === index ? 0 : -1,
    onFocus: (event: FocusEvent<HTMLButtonElement>) => {
      select(dates[i]);
      if (viewport.current) reveal(viewport.current, event.currentTarget);
    },
    onPointerMove: (event: PointerEvent<HTMLButtonElement>) => {
      // Scrolling beneath a stationary pointer must not move the selection.
      if (event.pointerType === "mouse" && (event.movementX || event.movementY)) select(dates[i]);
    },
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
      const next = event.key === "Home" ? 0 : event.key === "End" ? dates.length - 1 :
        event.key === "ArrowLeft" ? i - 1 : event.key === "ArrowRight" ? i + 1 : undefined;
      if (next === undefined) return;
      event.preventDefault();
      viewport.current?.querySelectorAll("button")[next]?.focus();
    },
  });
  return { index, viewport, column, select };
}

export function TimeAxis({ viewport, labels, width = 24, children }: {
  viewport: Ref<HTMLDivElement>;
  labels: string[];
  width?: number;
  children: ReactNode;
}) {
  const last = labels.length - 1;
  const tick = Math.max(2, Math.ceil(last / 6));
  const style = { "--count": labels.length, "--cell": width + "px" } as CSSProperties;
  return <div ref={viewport} className={css.scroll} data-time-axis="">
    <div className={css.track} style={style}>
      {children}
      <div aria-hidden="true" className={css.ticks} data-time-labels="">
        {labels.map((label, i) => (i === 0 || i === last || (i % tick === 0 && i + tick <= last)) &&
          <span key={i} style={{ gridColumn: i + 1 }}>{label}</span>)}
      </div>
    </div>
  </div>;
}
