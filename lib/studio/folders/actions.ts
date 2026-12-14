import { transact, write } from "../database.ts";
import { allowedProject, readChild } from "../files.ts";
import { loadDocuments } from "../lazy.ts";
import { requireThat, StudioError } from "../validation.ts";
import { describe, knownDocuments, linkDocuments, type Prepared } from "./catalog.ts";
import { folderLimits, type ReviewItem, type UnavailableFile } from "./contracts.ts";
import { metadata, scanFolder } from "./scan.ts";
import { documentKey, scopeFrom, selectionOf } from "./selection.ts";

async function root(project: string) {
  try { return await allowedProject(project,true); }
  catch (error) {
    if (error instanceof StudioError) throw error;
    throw new StudioError("folderUnavailable",409);
  }
}

export async function folderAction(action: string, data: Record<string, unknown>, signal: AbortSignal) {
  const scope = scopeFrom(data);
  signal.throwIfAborted();
  const base = await root(scope.project);
  const initial = transact(knownDocuments);
  if (action === "source.folder.scan") {
    const result = await scanFolder(base,scope,initial,signal);
    requireThat(await root(scope.project) === base, "folderChanged",409);
    signal.throwIfAborted();
    return result;
  }
  const apply = action === "source.folder.link";
  requireThat(apply || action === "source.folder.review","Unknown source action");
  const selected = selectionOf(scope,data.files,apply);
  const prepared = new Map<string,Prepared>();
  const excluded = new Map<string,UnavailableFile["status"]>();
  const { extractDocument } = await loadDocuments();
  let bytes = 0, length = 0;
  // Only one parser runs at a time. Earlier candidates never trigger work
  // for an unchecked file or broaden the explicit project and directory.
  for (const {path,stamp} of selected) {
    signal.throwIfAborted();
    if (initial.get(documentKey(scope.project,path)) === null) {
      excluded.set(path,"ambiguous");
      continue;
    }
    const info = await metadata(base,path).catch(()=>null);
    if (!info || stamp !== info.stamp) { excluded.set(path,"changed"); continue; }
    bytes += info.size;
    requireThat(bytes<=folderLimits.bytes,"folderBytes",413);
    try {
      const file = await readChild(base,path);
      signal.throwIfAborted();
      const text = (await extractDocument(file.name,file.body)).replace(/\r\n/g,"\n");
      length += text.length;
      prepared.set(path,{path,stamp,name:file.name,text,fileDigest:file.digest});
    } catch (error) {
      signal.throwIfAborted();
      excluded.set(path, error instanceof StudioError && /max 500000|exceeds the text limit/i.test(error.message) ? "tooLarge" : "unreadable");
    }
    requireThat(length<=folderLimits.text,"folderLength",413);
  }
  // Check access again after the asynchronous reads, including a change in
  // project target or a file replaced while a later document was extracted.
  requireThat(await root(scope.project)===base,"folderChanged",409);
  for (const item of prepared.values()) {
    signal.throwIfAborted();
    const current = await metadata(base,item.path).catch(()=>null);
    if (current?.stamp !== item.stamp) excluded.set(item.path,"changed");
  }
  signal.throwIfAborted();
  if (!apply) return transact(db=>{
    const links = knownDocuments(db);
    return selected.map(({path,stamp}): ReviewItem=>{
      const source = links.get(documentKey(scope.project,path));
      const failed = source === null ? "ambiguous" : excluded.get(path);
      if (source === null || failed) return {path,stamp,status:failed ?? "ambiguous"};
      return describe(db,scope,prepared.get(path)!,source);
    });
  });
  requireThat(!excluded.size,"folderChanged",409);
  const items = selected.map(({path,token})=>({...prepared.get(path)!,token:token!}));
  return write(db=>linkDocuments(db,scope,items,data.acknowledge===true));
}
