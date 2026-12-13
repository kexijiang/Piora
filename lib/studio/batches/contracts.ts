import type { AppIcon, AppVersion, Entry, RunState, RunSummary, Values } from "../types.ts";

/** Each number in this range has its own independently recoverable Run. */
export const batchLimit = 20;
/** A completed run can have no effect when every condition failed to match. */
export function skippedRow(run:RunSummary) {
  return run.state==="completed" && run.total>0 && run.total===run.skipped?.length;
}
export type BatchTag = { id:string; position:number; total:number };
export type BatchInput = Pick<Entry,"id"|"revision"> & { values:Values };
export interface BatchRequest {
  source:string; sourceRevision:number;
  target:string; targetRevision:number;
  rows:BatchInput[];
}
export interface BatchPreview {
  token:string;
  rows:Values[];
  automations:string[];
  modelSteps:number;
  maximumSteps:number;
  agents:boolean;
}
export interface BatchHeader {
  id:string;
  app:string;
  title:string;
  icon:AppIcon;
  version:number;
  created:number;
  size:number;
  revision:number;
  /** Highest ordinal the user has released, inclusive. */
  through:number;
  completed:number;
  cancelled:number;
  removed:number;
  next?: { id:string; position:number; state:RunState };
  held:boolean;
  canPause:boolean;
  archived:boolean;
  changed:boolean;
}
export interface BatchPage extends BatchHeader {
  sourceTitle?:string;
  sourceRevision:number;
  runs:RunSummary[];
  appVersion:AppVersion;
  /** For traceability. Live record values and notes stay in their own application. */
  origins:{ position:number; changed:boolean; unavailable:boolean }[];
  inputs:Values[];
  automations:string[];
  sample?:{ position:number; output:string; proofs:number };
}
export type BatchAction = "next"|"all"|"hold"|"cancel";
