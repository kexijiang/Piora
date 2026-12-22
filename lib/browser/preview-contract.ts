/** A short-lived, read-only projection. Never put a frame or a control lease in history. */
export interface BrowserPreviewState {
  runId: string;
  previewId: string;
  callIds: string[];
  toolCallId: string;
  backend: "desktop" | "playwright";
  phase: "starting" | "active" | "idle" | "private" | "closed" | "draining" | "human" | "rechecking" | "stopped";
  host?: string;
  action: string;
  showing: boolean;
  canTakeOver: boolean;
  canPreview: boolean;
  frameRemainingMs?: number;
  steps: number;
  pageToken?: string;
}

export type PreviewSize = "card" | "expanded";
export interface BrowserPreviewTarget {
  runId: string;
  previewId: string;
  toolCallId: string;
  pageToken: string;
}
export const PREVIEW_CHANGED = "piora:browser-preview-changed";
