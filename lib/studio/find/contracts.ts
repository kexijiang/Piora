import type { Entry } from "../types.ts";

export const kinds = ["app", "entry", "run", "source"] as const;
export type Kind = typeof kinds[number];
export type Area = Kind | "all";
export type Position =
  | { via:"title" | "description" | "body" | "note" }
  | { via:"column" | "value" | "input"; field:string }
  | { via:"output" | "error"; attempt:number; step:number };

export interface Pointer {
  revision:number;
  position:Position;
  offset:number;
  term:string;
}
export interface Preview extends Pointer {
  before:string;
  after:string;
}
export interface Cursor {
  updated:number;
  id:string;
}
export interface Hit extends Cursor {
  kind:Kind;
  title:string;
  match:Preview;
  appId?:string;
  archived?:true;
  digest?:string;
}

export interface FindRequest {
  text:string;
  area:Area;
  app?:string;
  archived:boolean;
  before?:Cursor;
}
export interface Group {
  kind:Kind;
  hits:Hit[];
  count:number;
}
export interface FindPage {
  groups:Group[];
  changed:boolean;
}

export interface EntryDetail {
  row:Entry;
  version:number;
  missingRun?:true;
}
