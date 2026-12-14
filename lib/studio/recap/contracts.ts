import { civilDate,shiftDay } from "../calendar.ts";
import type { AppIcon,Origin,RunState } from "../types.ts";

export const buckets=["completed","review","active","cancelled","entries"] as const;
export type Bucket=typeof buckets[number];
export type Counts=Record<Bucket,number>;
export type Span="day"|"week";

export interface Activity {
  appId:string;
  title:string;
  icon:AppIcon;
  archived:boolean;
  counts:Counts;
}

export type Item=
  | {kind:"entry";id:string;at:number}
  | {kind:"run";id:string;at:number;origin:Origin;state:RunState;title:string};

export interface Recap {
  span:Span;
  asOf:number;
  archived:boolean;
  days:{day:string;counts:Counts}[];
  total:Counts;
  apps:Activity[];
  detail?:{
    appId:string;
    bucket:Bucket;
    page:number;
    rows:Item[];
    more:boolean;
  };
}

export function dayList(anchor:string,span:Span) {
  if (!civilDate(anchor) || anchor<"1970-01-01" || anchor>"9998-12-31") return [];
  if (span==="day") return [anchor];
  const first=(new Date(anchor).getUTCDay()+6)%7;
  return Array.from({length:7},(_,i)=>shiftDay(anchor,i-first));
}

export const emptyCounts=():Counts=>({completed:0,review:0,active:0,cancelled:0,entries:0});
export const size=(counts:Counts)=>buckets.reduce((sum,key)=>sum+counts[key],0);
