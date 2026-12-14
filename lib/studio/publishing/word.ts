import { citedPassages, runPassages } from "../citations.ts";
import { layoutReport, type ReportBlock, type RunText } from "../report.ts";
import type { Run } from "../types.ts";
import { requireThat } from "../validation.ts";
import { packageOffice, xml } from "./package.ts";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const teal = "087462", ink = "19242E", secondary = "536574";
const width = 9360;
type Style = {color?:string; bold?:boolean; size?:number; mono?:boolean};

function runText(span: RunText, style: Style, anchors: Set<number>) {
  const mono = span.mono || style.mono;
  const font = mono ? "Consolas" : "Calibri";
  const ref = span.reference && anchors.has(span.reference) ? span.reference : undefined;
  const text = xml(span.text).replace(/\r\n?|\n/g,'</w:t><w:br/><w:t xml:space="preserve">')
    .replaceAll("\t",'</w:t><w:tab/><w:t xml:space="preserve">');
  const value = '<w:r><w:rPr><w:rFonts w:ascii="'+font+'" w:hAnsi="'+font+'" w:eastAsia="Microsoft YaHei"/>' +
    (span.bold || style.bold || ref ? '<w:b/>' : '') + (span.italic ? '<w:i/>' : '') + (span.strike ? '<w:strike/>' : '') +
    '<w:color w:val="'+(ref ? teal : style.color ?? ink)+'"/><w:sz w:val="'+(style.size ?? (mono ? 19 : 22))+'"/>' +
    (ref ? '<w:u w:val="single"/>' : '') + '</w:rPr><w:t xml:space="preserve">'+text+'</w:t></w:r>';
  return ref ? '<w:hyperlink w:anchor="piora_ref_'+ref+'">'+value+'</w:hyperlink>' : value;
}

interface Options extends Style {
  before?: number; after?: number; left?: number; keep?: boolean;
  bg?: string; heading?: number; bookmark?: number; border?: "left" | "bottom";
}
function paragraph(spans: string | RunText[], options: Options = {}, anchors = new Set<number>()) {
  const {border,bookmark} = options;
  const props = (options.keep ? "<w:keepNext/>" : "") + '<w:widowControl/>' +
    (border ? '<w:pBdr><w:'+border+' w:val="single" w:sz="12" w:space="6" w:color="9BCDC2"/></w:pBdr>' : '') +
    (options.bg ? '<w:shd w:val="clear" w:fill="'+options.bg+'"/>' : '') +
    '<w:spacing w:before="'+(options.before ?? 0)+'" w:after="'+(options.after ?? 140)+'" w:line="340" w:lineRule="auto"/>' +
    (options.left ? '<w:ind w:left="'+options.left+'"/>' : '') +
    (options.heading ? '<w:outlineLvl w:val="'+(Math.min(options.heading,9)-1)+'"/>' : '');
  const content = (typeof spans === "string" ? [{text:spans}] : spans).map(s=>runText(s,options,anchors)).join("");
  return '<w:p><w:pPr>'+props+'</w:pPr>'+(bookmark ? '<w:bookmarkStart w:id="'+bookmark+'" w:name="piora_ref_'+bookmark+'"/>' : '') +
    content+(bookmark ? '<w:bookmarkEnd w:id="'+bookmark+'"/>' : '')+'</w:p>';
}

function table(rows: RunText[][][], anchors: Set<number>) {
  const columns = Math.max(...rows.map(row=>row.length));
  if (columns > 12) return rows.map(row=>paragraph(row.flatMap((cell,i)=>
    [...i ? [{text:"   ·   "}] : [], ...cell]),{size:18},anchors)).join("");
  const col = Math.floor(width / Math.max(1,columns));
  const border = ["top","left","bottom","right","insideH","insideV"]
    .map(edge=>'<w:'+edge+' w:val="single" w:sz="4" w:color="DFE8E7"/>').join("");
  const grid = ('<w:gridCol w:w="'+col+'"/>').repeat(columns);
  const content = rows.map((row,i)=>{
    const cells = Array.from({length:columns},(_,j)=>{
      const bg = i===0 ? "D4ECE7" : i%2===1 ? "FFFFFF" : "F4F8F7";
      return '<w:tc><w:tcPr><w:tcW w:w="'+col+'" w:type="dxa"/><w:shd w:val="clear" w:fill="'+bg+'"/><w:vAlign w:val="center"/></w:tcPr>' +
        paragraph(row[j] ?? [],{bold:i===0,size:20,before:60,after:60},anchors)+'</w:tc>';
    }).join("");
    return '<w:tr><w:trPr><w:cantSplit/>'+(i===0 ? '<w:tblHeader/>' : '')+'</w:trPr>'+cells+'</w:tr>';
  }).join("");
  return '<w:tbl><w:tblPr><w:tblW w:w="'+width+'" w:type="dxa"/><w:tblBorders>'+border+
    '</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar>'+
    '<w:top w:w="40" w:type="dxa"/><w:left w:w="130" w:type="dxa"/>'+
    '<w:bottom w:w="40" w:type="dxa"/><w:right w:w="130" w:type="dxa"/>'+
    '</w:tblCellMar></w:tblPr><w:tblGrid>'+grid+'</w:tblGrid>'+content+'</w:tbl>' + paragraph("",{after:20});
}
function body(block: ReportBlock, anchors: Set<number>) {
  if (block.type === "table") return table(block.rows,anchors);
  if (block.type === "rule") return paragraph("",{border:"bottom",after:100});
  const spans: RunText[] = block.marker ? [{ text:block.marker+"   ",bold:true },...block.spans] : block.spans;
  const options: Options = {left:Math.min(block.indent ?? 0,6)*290};
  if (block.type === "code") Object.assign(options,{bg:"F1F5F6",mono:true,left:220});
  if (block.type === "quote") Object.assign(options,{border:"left",color:secondary,left:380});
  if (block.type === "heading") Object.assign(options,{heading:block.level ?? 1,
    size:block.level === 1 ? 32 : block.level === 2 ? 28 : 24,bold:true,before:200,keep:true});
  return paragraph(spans,options,anchors);
}

export function wordFile(run: Run, includeSources: boolean, zh: boolean, signal?: AbortSignal) {
  const last = run.attempts.findLast(a=>a.state==="done");
  requireThat(run.state==="completed" && last?.output,"resultUnavailable",409);
  const layout = layoutReport(last.output,last.citations);
  const citations = last.citations;
  const hits = citedPassages(last,runPassages(run.attempts));
  const anchors = new Set(includeSources ? hits.keys() : []);
  const c = (cn:string,en:string) => zh ? cn : en;
  const content = [
    paragraph("P I O R A    /    "+c("工作室","STUDIO")+"       ·       v"+run.app.revision+"       ·       "+
      new Date(run.updated).toLocaleDateString(zh ? "zh-CN" : "en-US",{year:"numeric",month:"long",day:"numeric"}),
      {color:teal,size:18,bold:true,keep:true}),
    paragraph(run.app.spec.title,{bold:true,size:40,after:320,keep:true,border:"bottom"}),
    ...layout.blocks.map(block=>body(block,anchors)),
  ];
  if (citations?.unnumbered || citations?.unmatched?.length || citations?.overflow) {
    const warnings = [
      citations.unnumbered && c("回答没有标注出处。","The answer did not cite a source."),
      citations.unmatched?.length && c("以下编号没有对应的资料摘录 · ","No supporting excerpt for ")+
        citations.unmatched.map(n=>"["+n+"]").join(" "),
      citations.overflow && c("另有部分引用需在原任务中核对。","Review additional references in the original task."),
    ].filter(Boolean).join(" ");
    content.push(paragraph(warnings,{size:19,color:"80420E",left:240,before:180,bg:"FFF5E8"}));
  }
  if (anchors.size) {
    content.push(paragraph(c("引用原文","Source excerpts"),{heading:1,size:27,bold:true,keep:true,before:280,color:teal}));
    for (const [n,item] of hits) {
      content.push(paragraph("["+n+"]  "+item.title,{bold:true,keep:true,bookmark:n,before:140}));
      content.push(paragraph(item.text,{border:"left",left:320,color:secondary}));
      content.push(paragraph("SHA-256  "+item.digest+"   ·   "+c("起始位置 ","Offset ")+item.offset,{size:16,mono:true,color:secondary}));
    }
  }
  const document = '<w:document xmlns:w="'+namespace+'"><w:body>'+content.join("")+
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1210" w:right="1273" w:bottom="1210" w:left="1273" w:header="650" w:footer="650" w:gutter="0"/></w:sectPr></w:body></w:document>';
  return packageOffice("word/document.xml",{"word/document.xml":["wordprocessingml.document.main",document]},undefined,signal);
}
