import type { Agenda, Blueprint, Entry, StudioApp } from "../types.ts";

export const maxTransferBytes=24*1024*1024;
export const copyLimits = {
  applications:64, versions:256, rows:50_000, notes:128, noteCharacters:2_000_000,
} as const;

export interface CopyItem {
  id:string;
  title:string;
  archived:boolean;
  revision:number;
  rows:number;
  tag:string;
  materials:{id:string;title:string}[];
  missing:number;
}
export type NoteCopy={title:string;body:string};
export type DefinitionCopy={
  spec: Blueprint;
  saved:number;
  budget:number;
  language:"zh-CN"|"en";
  materials:number[];
};
export type RowCopy=Pick<Entry,"values"|"note"|"created"|"updated">;
export interface AppCopy {
  versions: DefinitionCopy[];
  rows: RowCopy[];
  agenda?:Agenda;
  insight?:StudioApp["insight"];
}
export interface StudioCopy {
  format:"piora.studio.copy";
  version:1|2;
  saved:number;
  apps:AppCopy[];
  notes:NoteCopy[];
}
export interface CopyPreview {
  token:string;
  saved:number;
  apps:{
    title:string;
    versions:number;
    fields:string[];
    steps:string[];
    rows:number;
    hidden:number;
    models:boolean;
    tools:boolean;
    agenda:boolean;
    goal:boolean;
    materials:number[];
  }[];
  notes:{title:string;characters:number}[];
}
export interface RestoreReport {
  ids:string[];
  rows:number;
  notes:number;
  recovered?:true;
}
