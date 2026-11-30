"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import type { SessionInfo } from "@/lib/types";
import { focusFirstSidebarMenuItem, MENU_VIEWPORT_INSET, navigateSidebarMenu, SidebarMenuItem, useSidebarMenuPosition } from "./SidebarMenu";
import styles from "./SidebarMenu.module.css";

export interface SessionMoveTarget {
  cwd: string;
  projectRoot: string;
  label: string;
}

interface Props {
  anchor: { x: number; y: number };
  session: SessionInfo;
  pinned: boolean;
  archived: boolean;
  unread: boolean;
  running: boolean;
  moveTargets: SessionMoveTarget[];
  onPin: () => void;
  onMarkUnread: () => void;
  onMove: (target: SessionMoveTarget) => Promise<void>;
  onRename: () => void;
  onArchive: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onClose: () => void;
}

export function TaskContextMenu(props: Props) {
  const { t } = useI18n();
  const projectMenuId = useId();
  const menuRef = useRef<HTMLDivElement>(null);
  const projectMenuRef = useRef<HTMLDivElement>(null);
  const projectButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const movePending = useRef(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [moving, setMoving] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  const canMove = !props.running && props.moveTargets.length > 0;
  const showProjects = moveOpen && canMove;

  const menuPosition = useSidebarMenuPosition(menuRef, props.anchor);
  useEffect(() => {
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    focusFirstSidebarMenuItem(menuRef.current);
  }, []);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    const trigger = projectButton.current;
    const submenu = projectMenuRef.current;
    if (!showProjects || !menu || !trigger || !submenu) return;
    const place = () => {
      const bounds = menu.getBoundingClientRect();
      const right = bounds.right + 4;
      const left = bounds.left - submenu.offsetWidth - 4;
      const maxLeft = window.innerWidth - submenu.offsetWidth - MENU_VIEWPORT_INSET;
      const x = right <= maxLeft ? right : left >= MENU_VIEWPORT_INSET ? left : maxLeft;
      const y = Math.min(trigger.getBoundingClientRect().top - 4, window.innerHeight - submenu.offsetHeight - MENU_VIEWPORT_INSET);
      submenu.style.left = `${Math.max(MENU_VIEWPORT_INSET, x)}px`;
      submenu.style.top = `${Math.max(MENU_VIEWPORT_INSET, y)}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(submenu);
    observer.observe(menu);
    window.addEventListener("resize", place);
    menu.addEventListener("scroll", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      menu.removeEventListener("scroll", place);
    };
  }, [showProjects, menuPosition]);

  const closeMenu = props.onClose;
  useEffect(() => {
    const dismissOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!movePending.current && !menuRef.current?.contains(target) && !projectMenuRef.current?.contains(target)) closeMenu();
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (movePending.current) return;
      if (showProjects) {
        setMoveOpen(false);
        projectButton.current?.focus();
      } else {
        closeMenu();
        returnFocus.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [closeMenu, showProjects]);

  const openProjects = (focus = false) => {
    if (!canMove || movePending.current) return;
    setMoveOpen(true);
    if (focus) requestAnimationFrame(() => focusFirstSidebarMenuItem(projectMenuRef.current));
  };

  const closeProjects = () => {
    if (!movePending.current) setMoveOpen(false);
  };

  const handleMenuNavigation = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowRight" && event.target === projectButton.current && canMove) {
      event.preventDefault();
      openProjects(true);
    } else {
      navigateSidebarMenu(event);
    }
  };

  const run = (action: () => unknown | Promise<unknown>) => {
    if (movePending.current) return;
    closeMenu();
    void action();
  };

  const moveSession = async (target: SessionMoveTarget) => {
    if (!canMove || movePending.current) return;
    movePending.current = true;
    setMoving(true);
    setMoveError(null);
    try {
      await props.onMove(target);
      closeMenu();
    } catch (reason) {
      setMoveError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      movePending.current = false;
      setMoving(false);
    }
  };

  return createPortal(
    <>
      <div ref={menuRef} className={styles.menu} style={menuPosition} role="menu" aria-label={t("sidebar.taskMenu")} onKeyDown={handleMenuNavigation}>
        <SidebarMenuItem icon="pencil" label={t("sidebar.rename")} disabled={moving} onPointerEnter={closeProjects} onClick={() => run(props.onRename)} />
        <SidebarMenuItem icon="pushpin" label={t(props.pinned ? "sidebar.unpinTask" : "sidebar.pinTask")} disabled={moving} onPointerEnter={closeProjects} onClick={() => run(props.onPin)} />
        <SidebarMenuItem icon="eye" label={t("sidebar.markUnread")} disabled={moving || props.unread} onPointerEnter={closeProjects} onClick={() => run(props.onMarkUnread)} />
        <SidebarMenuItem
          ref={projectButton}
          icon="folder-output"
          label={t("sidebar.moveTask")}
          disabled={!canMove || moving}
          aria-haspopup="menu"
          aria-controls={showProjects ? projectMenuId : undefined}
          aria-expanded={showProjects}
          onPointerEnter={(event) => { if (event.pointerType === "mouse") openProjects(); }}
          onClick={() => openProjects(true)}
        />
        <div role="separator" className={styles.separator} />
        <SidebarMenuItem icon="copy" label={t("sidebar.duplicateTask")} disabled={moving} onPointerEnter={closeProjects} onClick={() => run(props.onDuplicate)} />
        <SidebarMenuItem icon="link" label={t("sidebar.copySessionPath")} disabled={moving} onPointerEnter={closeProjects} onClick={() => run(() => navigator.clipboard.writeText(props.session.path))} />
        <SidebarMenuItem
          icon="folder-open"
          label={t("sidebar.revealSession")}
          disabled={moving || !window.piDesktop?.revealPath}
          onPointerEnter={closeProjects}
          onClick={() => run(() => window.piDesktop?.revealPath?.(props.session.path))}
        />
        <div role="separator" className={styles.separator} />
        <SidebarMenuItem icon="archive" label={t(props.archived ? "sidebar.unarchiveTask" : "sidebar.archiveTask")} disabled={moving} onPointerEnter={closeProjects} onClick={() => run(props.onArchive)} />
        <SidebarMenuItem icon="delete" label={t("sidebar.delete")} disabled={moving} danger onPointerEnter={closeProjects} onClick={() => run(props.onDelete)} />
      </div>
      {showProjects && (
        <div
          ref={projectMenuRef}
          id={projectMenuId}
          className={`${styles.menu} ${styles.submenu}`}
          role="menu"
          aria-label={t("sidebar.moveTaskTo")}
          aria-busy={moving}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft" && !movePending.current) {
              event.preventDefault();
              closeProjects();
              projectButton.current?.focus();
            } else navigateSidebarMenu(event);
          }}
        >
          {props.moveTargets.map((target) => (
            <SidebarMenuItem key={target.projectRoot} icon="folder" label={target.label} title={target.cwd} disabled={moving} onClick={() => { void moveSession(target); }} />
          ))}
          {moveError && <p role="alert" className={styles.error}>{moveError}</p>}
        </div>
      )}
    </>,
    document.body,
  );
}
