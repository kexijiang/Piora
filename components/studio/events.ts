import type { ContextSeed } from "@/lib/studio/types";
import type { Section } from "./state";

export interface Entrance {
  seed?: ContextSeed;
  projects?: string[];
  section?: Section;
  appId?: string;
  runId?: string;
}

export const OPEN = "piora:open-studio";
export const BADGE = "piora:studio-changed";
export function openStudio(request: Entrance = {}) {
  window.dispatchEvent(new CustomEvent(OPEN, { detail: request }));
}
