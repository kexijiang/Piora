"use client";

import { useLayoutEffect, useState, type ComponentProps, type KeyboardEvent, type RefObject } from "react";
import { AliIcon, type AliIconName } from "../AliIcon";
import styles from "./SidebarMenu.module.css";

export const MENU_VIEWPORT_INSET = 8;
const enabledItems = '[role^="menuitem"]:not(:disabled)';

export function useSidebarMenuPosition(menu: RefObject<HTMLDivElement | null>, { x, y }: { x: number; y: number }) {
  const [position, setPosition] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const element = menu.current;
    if (!element) return;
    const place = () => {
      const left = Math.max(MENU_VIEWPORT_INSET, Math.min(x, window.innerWidth - element.offsetWidth - MENU_VIEWPORT_INSET));
      const top = Math.max(MENU_VIEWPORT_INSET, Math.min(y, window.innerHeight - element.offsetHeight - MENU_VIEWPORT_INSET));
      setPosition((previous) => previous.left === left && previous.top === top ? previous : { left, top });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [menu, x, y]);
  return position;
}

export function focusFirstSidebarMenuItem(menu: HTMLDivElement | null) {
  menu?.querySelector<HTMLButtonElement>(enabledItems)?.focus({ preventScroll: true });
}

export function navigateSidebarMenu(event: KeyboardEvent<HTMLDivElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || event.target instanceof HTMLInputElement) return;
  const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(enabledItems)];
  if (items.length === 0) return;
  const active = items.findIndex((item) => item === event.target);
  let next = 0;
  if (event.key === "End") next = items.length - 1;
  if (event.key === "ArrowDown") next = (active + 1) % items.length;
  if (event.key === "ArrowUp") next = active <= 0 ? items.length - 1 : active - 1;
  event.preventDefault();
  items[next].focus();
}

export function SidebarMenuItem({ icon, label, danger, ...button }: ComponentProps<"button"> & {
  icon: AliIconName;
  label: string;
  danger?: boolean;
}) {
  return (
    <button type="button" role="menuitem" className={styles.item} data-danger={danger || undefined} {...button}>
      <AliIcon name={icon} size={17} strokeWidth={1.9} className={icon === "pushpin" ? styles.tiltedPin : undefined} />
      <span>{label}</span>
      {button["aria-haspopup"] === "menu" && <AliIcon name="chevron-right" size={13} className={styles.chevron} />}
    </button>
  );
}
