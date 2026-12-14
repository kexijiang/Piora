"use client";

import { useLayoutEffect, useRef } from "react";
import type { Entrance } from "./events";
import type { Section } from "./state";
import styles from "./opening.module.css";

const pending = "piora:studio:opening";
const sections = new Set<Section>(["today","apps","tasks","library","rules","phone"]);

/** A single section is enough. No item IDs, project paths or message content
 * enter storage. Never resume a handoff or a completed navigation. */
function simpleSection(request: Entrance) {
  if (Object.keys(request).some(key => key !== "projects" && key !== "section")) return;
  const section = request.section ?? "today";
  if (sections.has(section)) return section;
}

export function interruptedSection(): Section | undefined {
  try {
    const name = sessionStorage.getItem(pending);
    if (!name) return;
    sessionStorage.removeItem(pending);
    const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (navigation?.type === "reload" && sections.has(name as Section)) return name as Section;
  } catch { /* A profile without storage can still open Studio normally. */ }
}

export function Opening({ request, close, zh }: {
  request: Entrance; close: () => void; zh: boolean;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const section = simpleSection(request);
  useLayoutEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    const onHide = (event: PageTransitionEvent) => {
      if (!section || event.persisted || !dialog.open) return;
      try { sessionStorage.setItem(pending, section); } catch { /* Optional across reloads. */ }
    };
    window.addEventListener("pagehide",onHide);
    return () => {
      window.removeEventListener("pagehide",onHide);
      dialog.close();
    };
  }, [section]);
  const label = zh ? "正在打开工作室…" : "Opening Studio…";
  return <dialog ref={modal} className={styles.opening} aria-label={label}
    onCancel={event=>{ event.preventDefault(); close(); }}>
    <span role="status">{label}</span>
    <button type="button" onClick={close}>{zh ? "取消" : "Cancel"}</button>
  </dialog>;
}
