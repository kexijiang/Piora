"use client";

import { useCallback, useEffect, useId, useRef } from "react";

export function useSendModePopover() {
  const sendModeMenuId = useId();
  const sendModeMenuRef = useRef<HTMLDivElement>(null);
  const sendModeButtonRef = useRef<HTMLDivElement>(null);
  const sendModeHoverDismissedRef = useRef(false);
  const sendModeCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const keepSendModeOpen = useCallback(() => {
    if (sendModeCloseTimerRef.current) clearTimeout(sendModeCloseTimerRef.current);
    sendModeCloseTimerRef.current = null;
  }, []);

  const closeSendModeMenu = useCallback(() => {
    keepSendModeOpen();
    // The revealed trigger remains under the pointer; wait for it to leave
    // before accepting another hover, including after an Escape dismissal.
    sendModeHoverDismissedRef.current = true;
    sendModeMenuRef.current?.hidePopover();
  }, [keepSendModeOpen]);

  const scheduleSendModeClose = useCallback(() => {
    keepSendModeOpen();
    sendModeCloseTimerRef.current = setTimeout(() => {
      const menu = sendModeMenuRef.current;
      if (!menu?.matches(":hover") && !sendModeButtonRef.current?.matches(":hover") && !menu?.contains(document.activeElement)) {
        menu?.hidePopover();
      }
    }, 180);
  }, [keepSendModeOpen]);

  const placeMenu = useCallback(() => {
    const menu = sendModeMenuRef.current;
    if (!menu?.matches(":popover-open") || !sendModeButtonRef.current) return;
    const rect = sendModeButtonRef.current.getBoundingClientRect();
    const viewport = window.visualViewport;
    const left = (viewport?.offsetLeft ?? 0) + 8;
    const top = (viewport?.offsetTop ?? 0) + 8;
    const width = Math.max(0, (viewport?.width ?? window.innerWidth) - 16);
    const height = Math.max(0, (viewport?.height ?? window.innerHeight) - 16);
    const menuWidth = Math.min(rect.width, width);
    menu.style.width = `${menuWidth}px`;
    menu.style.maxHeight = `${height}px`;
    menu.style.left = `${Math.max(left, Math.min(rect.right - menuWidth, left + width - menuWidth))}px`;
    menu.style.bottom = `${window.innerHeight - Math.max(top + menu.offsetHeight, Math.min(rect.bottom, top + height))}px`;
  }, []);

  const openSendModeMenu = useCallback((focus = false) => {
    keepSendModeOpen();
    const menu = sendModeMenuRef.current;
    if (!menu) return;
    if (!menu.matches(":popover-open")) menu.showPopover();
    placeMenu();
    if (focus) menu.querySelector<HTMLButtonElement>("button[data-mode]")?.focus();
  }, [keepSendModeOpen, placeMenu]);

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    window.addEventListener("resize", placeMenu, options);
    window.visualViewport?.addEventListener("resize", placeMenu, options);
    window.visualViewport?.addEventListener("scroll", placeMenu, options);
    return () => { controller.abort(); keepSendModeOpen(); };
  }, [keepSendModeOpen, placeMenu]);

  return {
    sendModeMenuId,
    sendModeMenuRef,
    sendModeButtonRef,
    sendModeHoverDismissedRef,
    keepSendModeOpen,
    closeSendModeMenu,
    scheduleSendModeClose,
    openSendModeMenu,
  };
}
