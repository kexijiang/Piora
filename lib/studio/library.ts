import { randomUUID } from "node:crypto";
import { all, read, unpack, type StudioDb } from "./database.ts";
import { digest } from "./files.ts";
import type { Rule, Source, SourceType, StudioApp } from "./types.ts";
import { indexRanges, terms } from "./research/passages.ts";
import { id, requireThat, stamp, str } from "./validation.ts";
export { search, terms } from "./research/passages.ts";

export const MAX_TEXT = 500_000;

export interface SourceDraft {
  title: string;
  body: string;
  kind: SourceType;
  fileDigest?: string;
  project?: string;
  path?: string;
  sessionId?: string;
  id?: string;
  revision?: number;
}
function removeIndex(db:StudioDb, material:string) {
  db.prepare("DELETE FROM passages WHERE rowid IN (SELECT chunk FROM passage_owners WHERE material=?)").run(material);
  db.prepare("DELETE FROM passage_owners WHERE material=?").run(material);
}

export function putSource(db: StudioDb, input: SourceDraft): Source {
  const title = str(input.title, 160).trim(), body = str(input.body, MAX_TEXT).replace(/\r\n/g, "\n");
  const prior = input.id ? read<Source>(db, "sources", id(input.id)) : undefined;
  if (prior) {
    stamp(input.revision, prior.revision);
    requireThat(input.kind === prior.kind, "Cannot change the source type");
    requireThat(input.project === prior.project && input.path === prior.path && input.sessionId === prior.sessionId, "Source binding changed");
  }
  const hash = digest(body);
  if (prior?.digest === hash && prior.title === title && prior.fileDigest === input.fileDigest) return prior;
  const source: Source = {
    id: prior?.id ?? randomUUID(), kind: input.kind, title, size: body.length,
    revision: (prior?.revision ?? 0) + 1, updated: Date.now(), digest: hash,
    ...(input.project && input.path ? { project: input.project, path: input.path, fileDigest: input.fileDigest } : {}),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
  };
  db.prepare("INSERT INTO sources (id,updated,data,body) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated,data=excluded.data,body=excluded.body")
    .run(source.id, source.updated, JSON.stringify(source), body);
  if (prior) removeIndex(db, source.id);
  const insert = db.prepare("INSERT INTO passages (source,position,body,tokens) VALUES (?,?,?,?)");
  const own = db.prepare("INSERT INTO passage_owners(chunk,material) VALUES (?,?)");
  for (const {start, text} of indexRanges(body)) {
    const row = insert.run(source.id, start, text, terms(title + "\n" + text, true).join(" "));
    own.run(row.lastInsertRowid,source.id);
  }
  return source;
}
export function sources(db: StudioDb) {
  return all<Source>(db, "SELECT data FROM sources ORDER BY updated DESC,id ASC");
}
export function sourceText(db: StudioDb, key: string) {
  const row = db.prepare("SELECT data,body FROM sources WHERE id=?").get(id(key));
  return { ...unpack<Source>(row), body: String(row?.body) };
}
/** Require an explicit and still-valid grant, including after asynchronous query expansion. */
export function requireSources(db: StudioDb, ids?: string[]): asserts ids is string[] {
  requireThat(ids?.length, "Select reference materials for this app first");
  const find = db.prepare("SELECT 1 FROM sources WHERE id=?");
  for (const key of ids) requireThat(find.get(id(key)), "sourceDeleted", 409);
}
export function deleteSource(db: StudioDb, key: string, revision: number) {
  const source = read<Source>(db, "sources", id(key));
  stamp(revision, source.revision);
  removeIndex(db,key);
  db.prepare("DELETE FROM sources WHERE id=?").run(key);
  for (const rule of all<Rule>(db, "SELECT data FROM rules WHERE active=1")) {
    if (read<StudioApp>(db, "apps", rule.appId).binding.sources.includes(source.id)) {
      const next = { ...rule, revision: rule.revision + 1, enabled: false, issue: "sourceDeleted" };
      db.prepare("UPDATE rules SET active=0, data=? WHERE id=?").run(JSON.stringify(next), rule.id);
    }
  }
}
