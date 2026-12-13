"use client";

import { useLayoutEffect, useSyncExternalStore } from "react";
import type { SessionProjectGroup } from "@/lib/session-project-groups";

// Project metadata can arrive after the user opens Studio, including while
// the dialog code is loading. Keep only visible sidebar choices in this
// renderer. File access is still checked by the server for each operation.
const listeners = new Set<() => void>();
let choices: readonly string[] | undefined;

function snapshot() { return choices; }
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

export function useSidebarProjects(groups: readonly SessionProjectGroup[]) {
  useLayoutEffect(() => {
    const current = groups.map(group => group.preferredCwd);
    choices = current;
    listeners.forEach(notify => notify());
    return () => {
      if (choices !== current) return;
      choices = undefined;
      listeners.forEach(notify => notify());
    };
  }, [groups]);
}

export function useVisibleProjects() {
  return useSyncExternalStore(subscribe, snapshot, () => undefined);
}
