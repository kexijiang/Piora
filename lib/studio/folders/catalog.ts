import type { StudioDb } from "../database.ts";
import { digest } from "../files.ts";
import { putSource, sources, type SourceDraft } from "../library.ts";
import type { Source } from "../types.ts";
import { requireThat } from "../validation.ts";
import type { FolderScope, LinkedDocument, ReviewedFile } from "./contracts.ts";
import { documentKey } from "./selection.ts";

export interface Prepared {
  path: string;
  stamp: string;
  name: string;
  fileDigest: string;
  text: string;
}

export function knownDocuments(db: StudioDb) {
  const map = new Map<string, Source | null>();
  for (const item of sources(db)) {
    if (item.kind !== "file" || !item.project || !item.path) continue;
    const key = documentKey(item.project, item.path);
    map.set(key, map.has(key) ? null : item);
  }
  return map;
}

// A refresh is observable by an existing app and may fire a source rule.
// Bind every approval to that set of consumers without exposing their inputs.
function dependents(db: StudioDb, source: string) {
  const apps = db.prepare(`SELECT a.id,json_extract(a.data,'$.spec.title') AS title,json_extract(a.data,'$.revision') AS revision
    FROM apps a WHERE EXISTS (SELECT 1 FROM json_each(a.data,'$.binding.sources') WHERE value=?) ORDER BY id`).all(source);
  const rules = db.prepare(`SELECT r.id,json_extract(r.data,'$.name') AS name,json_extract(r.data,'$.revision') AS revision
    FROM rules r JOIN apps a ON a.id=r.app WHERE r.active=1
    AND EXISTS (SELECT 1 FROM json_each(a.data,'$.binding.sources') WHERE value=?) ORDER BY r.id`).all(source);
  const pending = db.prepare(`SELECT r.id FROM runs r WHERE r.state NOT IN ('completed','cancelled')
    AND EXISTS (SELECT 1 FROM json_each(r.data,'$.app.binding.sources') WHERE value=?) ORDER BY r.id`).all(source);
  return { apps, rules, pending };
}

export function describe(db: StudioDb, scope: FolderScope, item: Prepared, prior?: Source): ReviewedFile {
  const textHash = digest(item.text);
  const status = !prior ? "new" : prior.fileDigest === item.fileDigest && prior.digest === textHash ? "same" : "updated";
  const { apps, rules, pending } = prior && status === "updated" ? dependents(db, prior.id) : {apps:[],rules:[],pending:[]};
  const version = digest(JSON.stringify([scope.project,scope.folder,scope.nested,item.path,item.stamp,item.fileDigest,textHash]));
  const token = version + digest(JSON.stringify([version,prior?.id,prior?.revision,apps,rules,pending]));
  return {
    path:item.path, stamp:item.stamp, status, token, title:prior?.title ?? item.name,
    length:item.text.length, excerpt:item.text.slice(0,360),
    ...(prior && {prior:{revision:prior.revision,size:prior.size}}),
    apps:apps.map(a=>String(a.title)), rules:rules.map(r=>String(r.name)), pending:pending.length,
  };
}

/** Re-evaluate all dependencies under the write lock before changing a row.
 * No caller-provided text, source id, path binding or revision gets written. */
export function linkDocuments(db: StudioDb, scope: FolderScope, items: (Prepared & {token:string})[], acknowledge: boolean) {
  const known = knownDocuments(db);
  const plans = items.map(item=>{
    const prior = known.get(documentKey(scope.project,item.path));
    requireThat(prior !== null, "folderChanged",409);
    const plan = describe(db,scope,item,prior);
    const acknowledged = plan.token === item.token;
    // Retrying after a lost receipt may find every document already present.
    // Compare the exact original content independently of database revisions.
    requireThat(plan.token.slice(0,64) === item.token.slice(0,64), "folderChanged",409);
    requireThat(!(plan.rules.length || plan.pending) || acknowledge, "folderConsent",409);
    const input: SourceDraft = prior ? {...prior,body:item.text,fileDigest:item.fileDigest} : {
      title:plan.title, kind:"file", body:item.text, fileDigest:item.fileDigest, path:item.path, project:scope.project,
    };
    return { input, plan, acknowledged };
  });
  requireThat(plans.every(p=>p.acknowledged) || plans.every(p=>p.plan.status==="same"),"folderChanged",409);
  return plans.map(({input,plan}): LinkedDocument=>{
    const {id,revision,title} = putSource(db,input);
    return {id, revision, title, path:plan.path, status:plan.status};
  });
}
