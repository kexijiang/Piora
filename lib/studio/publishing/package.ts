import JSZip from "jszip";
import { requireThat } from "../validation.ts";

export type Format = "docx" | "xlsx";
export const contentTypes = {
  docx:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};
const preamble = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const relations = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const maxUncompressed = 22 * 1024 * 1024;

/** Text nodes only. Reject invalid XML instead of silently dropping content. */
export function xml(value: string) {
  requireThat(!/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10FFFF}]/u.test(value),"officeInvalidText");
  return value.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&apos;");
}
export function relationships(links: [string,string][]) {
  return '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    links.map(([type,target],i)=>'<Relationship Id="rId'+(i+1)+'" Type="'+relations+type+'" Target="'+target+'"/>').join("") +
    '</Relationships>';
}

/** No custom XML, binaries, remote relationships, macros or embedded objects.
 * All part names, MIME types and relationships come from the two fixed writers. */
export async function packageOffice(main: string, documents: Record<string, [string,string]>, rels?: string, signal?: AbortSignal) {
  const zip = new JSZip();
  let bytes = 0;
  function add(name: string,body: string) {
    signal?.throwIfAborted();
    bytes += Buffer.byteLength(body);
    requireThat(bytes <= maxUncompressed,"officeTooLarge",413);
    zip.file(name,preamble+body,{createFolders:false});
  }
  const types: string[] = [];
  for (const [name,[type,body]] of Object.entries(documents)) {
    types.push('<Override PartName="/'+name+'" ContentType="application/vnd.openxmlformats-officedocument.'+type+'+xml"/>');
    add(name,body);
  }
  add("[Content_Types].xml",'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' + types.join("") + '</Types>');
  add("_rels/.rels",relationships([["officeDocument",main]]));
  if (rels) add(main.replace("/","/_rels/")+".rels",rels);
  const result = await zip.generateAsync({type:"nodebuffer",compression:"DEFLATE",compressionOptions:{level:6}});
  signal?.throwIfAborted();
  return result;
}
