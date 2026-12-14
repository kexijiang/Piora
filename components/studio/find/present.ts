import type { Area, Hit, Pointer, Position } from "@/lib/studio/find/contracts";
import type { Copy, Page } from "../state";

export function areaName(area:Area,c:Copy) {
  return {
    all:c("全部","All"),
    app:c("应用","Apps"),
    entry:c("记录","Entries"),
    run:c("任务","Tasks"),
    source:c("资料","Sources"),
  }[area];
}

export function positionName(pos:Position,c:Copy) {
  switch (pos.via) {
    case "input": return c("输入","Input")+" · "+pos.field;
    case "output":
    case "error": return c("第 ","Step ")+(pos.step+1)+c(" 步","")+" · "+
      (pos.via==="output" ? c("结果","Result") : c("错误","Error"));
    case "value": return pos.field;
    case "column": return c("参数","Input");
    case "title": return c("名称","Title");
    case "description": return c("简介","Description");
    case "note": return c("备注","Note");
    case "body": return c("正文","Text");
  }
}

export function targetOf(hit:Hit):Page {
  const {id,kind,match}=hit;
  const {revision,term,offset,position}=match;
  const pointer:Pointer={revision,term,offset,position};
  switch (kind) {
    case "app": return {view:"app",id};
    case "source": return {view:"source",id,digest:hit.digest,
      ...(position.via==="body" ? {offset,length:term.length} : {})};
    case "run": return {view:"run",id,found:pointer};
    case "entry": return {view:"entry",id,appId:hit.appId!,found:pointer};
  }
}
