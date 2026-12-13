import type { Blueprint } from "./types.ts";
import { civilDate, shiftDay, shiftMonth } from "./calendar.ts";
import { object, option, requireThat, str } from "./validation.ts";

export const periods = ["month","7","30","year","all","custom"] as const;
export type Period = typeof periods[number];
export interface InsightSettings {
  period: Period;
  start?: string;
  end?: string;
  /** An empty field means creation date, row count or no breakdown respectively. */
  axis: string;
  measure: string;
  dimension: string;
  goal?: string;
  onHome?: boolean;
}
export interface EntryScope {
  axis: string;
  start: string;
  end: string;
  dimension?: string;
  member?: string;
}
export interface Figure {
  rows: number;
  included: number;
  amount: string;
}
export interface Bar extends Figure { start: string; end: string }
export interface GroupFigure extends Figure { member: string }
export interface InsightResult extends Figure {
  snapshot: number;
  start: string;
  end: string;
  activeDays: number;
  undated: number;
  average: string;
  groups: GroupFigure[];
  other?: Figure;
  series: Bar[];
  interval: "day" | "month" | "year";
}
export function measuresOf(spec: Blueprint) {
  return [...spec.fields.filter(f => f.kind === "number" && f.total !== false).map(f => f.name),
    ...spec.steps.flatMap(step=>step.column ? [step.column] : [])];
}
export const dimensionsOf = (spec: Blueprint) => spec.fields.filter(f=>f.kind==="choice" || f.kind==="text");
const supportsAxis = (spec: Blueprint, name: string) => !name || spec.fields.some(f=>f.name===name && f.kind==="date");
export function supportsInsight(spec: Blueprint, options: InsightSettings) {
  return supportsAxis(spec,options.axis) &&
    (!options.measure || measuresOf(spec).includes(options.measure)) &&
    (!options.dimension || dimensionsOf(spec).some(f=>f.name===options.dimension));
}

export function periodBounds(period: Period, today: string, start?: string, end?: string) {
  const min = "0001-01-01", max = "9999-12-31";
  if (period === "custom") {
    requireThat(start && end && civilDate(start) && civilDate(end) && start<=end,"insightRange");
    return { start,end };
  }
  if (period === "all") return { start:min,end:max };
  if (period === "year") return { start:today.slice(0,4)+"-01-01", end:today.slice(0,4)+"-12-31" };
  if (period === "month") {
    const month = today.slice(0,7);
    const next = shiftMonth(month,1);
    return { start:month+"-01", end:next ? shiftDay(next+"-01",-1) : max };
  }
  return { start:shiftDay(today,1-Number(period)) || min, end:today };
}

export function validGoal(value: string, measure: string) {
  return value.length<=22 && (measure ? /^\d+(?:\.\d{1,6})?$/.test(value) :
    /^\d+$/.test(value)) && Number(value)>0 && Number(value)<=Number.MAX_SAFE_INTEGER;
}
export function parseInsight(spec: Blueprint, raw: unknown, saving = false): InsightSettings {
  const data = object(raw);
  const result: InsightSettings = {
    period: option(data.period,periods),
    axis: str(data.axis,40,false), measure: str(data.measure,40,false), dimension:str(data.dimension,40,false),
  };
  requireThat(supportsInsight(spec,result),"insightFields");
  if (result.period==="custom") {
    result.start = str(data.start,10);
    result.end = str(data.end,10);
    periodBounds("custom","",result.start,result.end);
  }
  if (saving && data.goal) {
    const goal = str(data.goal,22);
    requireThat(validGoal(goal,result.measure),"insightGoal");
    result.goal = goal;
    if (data.onHome===true) result.onHome = true;
  }
  return result;
}

export function scopeParams(scope?: EntryScope) {
  if (!scope) return {};
  return {
    windowAxis:scope.axis,windowStart:scope.start,windowEnd:scope.end,
    ...(scope.dimension !== undefined ? {windowBy:scope.dimension} : {}),
    ...(scope.member !== undefined ? {windowValue:scope.member} : {}),
  };
}
export function readScope(params: URLSearchParams): EntryScope | undefined {
  if (!["windowAxis","windowStart","windowEnd","windowBy","windowValue"].some(key=>params.has(key))) return;
  const axis=str(params.get("windowAxis"),40,false);
  const start=str(params.get("windowStart"),10), end=str(params.get("windowEnd"),10);
  periodBounds("custom","",start,end);
  if (params.has("windowBy") || params.has("windowValue")) {
    const dimension=str(params.get("windowBy"),40);
    requireThat(params.has("windowValue"),"insightFields");
    const member=str(params.get("windowValue"),500,false);
    return {axis,start,end,dimension,member};
  }
  return {axis,start,end};
}
