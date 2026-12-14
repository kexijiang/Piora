import { draftExcerpt } from "@/lib/studio/draft-excerpt";
import type { ContextSeed } from "@/lib/studio/types";
import type { Section } from "./state";

export interface Entrance {
  seed?: ContextSeed;
  draft?: ReturnType<typeof draftExcerpt>;
  projects?: string[];
  section?: Section;
  appId?: string;
  runId?: string;
}

/** Capture only plain visible text, not attachment or reply metadata. */
export function sendDraftToStudio(input:HTMLTextAreaElement | null) {
  if (!input) return;
  const draft=draftExcerpt(input.value,input.selectionStart,input.selectionEnd);
  if (!draft.text.trim()) openStudio({section:"apps"});
  else openStudio({draft});
}

export const OPEN = "piora:open-studio";
export const BADGE = "piora:studio-changed";
export function openStudio(request: Entrance = {}) {
  window.dispatchEvent(new CustomEvent(OPEN, { detail: request }));
}
