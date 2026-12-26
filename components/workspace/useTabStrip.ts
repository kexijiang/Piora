import { useLayoutEffect, useRef } from "react";

/** Keep the whole selected tab (including its close button) in the strip.
 * Only scroll the strip, never its ancestors or the surrounding workspace. */
export function useTabStrip(selection: string | number | undefined, layoutKey: string | number) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const strip = ref.current;
    if (!strip) return;
    const reveal = () => {
      const selected = strip.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      if (!selected || !strip.clientWidth) return;
      const tab = selected.parentElement && selected.parentElement !== strip ? selected.parentElement : selected;
      const bounds = strip.getBoundingClientRect();
      const rect = tab.getBoundingClientRect();
      if (rect.left < bounds.left) strip.scrollLeft -= Math.ceil(bounds.left - rect.left);
      else if (rect.right > bounds.right) strip.scrollLeft += Math.ceil(rect.right - bounds.right);
    };
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.deltaX || !event.deltaY) return;
      const before = strip.scrollLeft;
      strip.scrollLeft += event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 24 : 1);
      if (strip.scrollLeft !== before) event.preventDefault();
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(strip);
    strip.addEventListener("wheel", wheel, { passive: false });
    return () => {
      observer.disconnect();
      strip.removeEventListener("wheel", wheel);
    };
  }, [selection, layoutKey]);
  return ref;
}
