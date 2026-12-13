import { randomUUID } from "node:crypto";
import { all, read, unpack, type StudioDb } from "./database.ts";
import { digest } from "./files.ts";
import type { Passage, Rule, Source, SourceType, StudioApp } from "./types.ts";
import { array, id, integer, requireThat, stamp, str } from "./validation.ts";

export const MAX_TEXT = 500_000;
const passageSize = 850;
const overlap = 110;

/** FTS5's unicode tokenizer leaves a CJK sentence as one word. Index overlapping pairs and single glyphs. */
export function terms(value: string, index = false) {
  const words: string[] = [];
  // Split script runs before matching letters so "RFC规范" indexes both words.
  const parts = value.normalize("NFKC").toLowerCase()
    .replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu, " $& ")
    .match(/[\p{Letter}\p{Number}]+/gu) ?? [];
  for (const part of parts) {
    if (/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(part)) {
      const glyphs = Array.from(part);
      if (index || glyphs.length === 1) words.push(...glyphs);
      for (let i = 1; i < glyphs.length; i++) words.push(glyphs[i - 1] + glyphs[i]);
    } else {
      words.push(part.slice(0, 80));
    }
  }
  return words;
}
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
  if (prior) db.prepare("DELETE FROM passages WHERE source=?").run(source.id);
  const insert = db.prepare("INSERT INTO passages (source,position,body,tokens) VALUES (?,?,?,?)");
  for (let i = 0; i < body.length; i += passageSize - overlap) {
    const part = body.slice(i, i + passageSize);
    insert.run(source.id, i, part, terms(title + "\n" + part, true).join(" "));
    if (i + passageSize >= body.length) break;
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
  db.prepare("DELETE FROM passages WHERE source=?").run(key);
  db.prepare("DELETE FROM sources WHERE id=?").run(key);
  for (const rule of all<Rule>(db, "SELECT data FROM rules WHERE active=1")) {
    if (read<StudioApp>(db, "apps", rule.appId).binding.sources.includes(source.id)) {
      const next = { ...rule, revision: rule.revision + 1, enabled: false, issue: "sourceDeleted" };
      db.prepare("UPDATE rules SET active=0, data=? WHERE id=?").run(JSON.stringify(next), rule.id);
    }
  }
}
/** Undefined means an explicit search of the library. An empty grant never expands to all sources. */
export function search(db: StudioDb, value: string, allowed?: string[], limit = 8): Passage[] {
  const query = str(value, 600).trim();
  const ids = allowed ? [...new Set(array(allowed, 32, id))] : undefined;
  if (ids && !ids.length) return [];
  const words = [...new Set(terms(query))].slice(0, 40);
  if (!words.length) return [];
  const match = words.map(word => '"' + word + '"').join(" OR ");
  const scope = ids ? " AND source IN (" + ids.map(() => "?").join(",") + ")" : "";
  const rows = db.prepare("SELECT source,position,passages.body AS excerpt,sources.data AS data FROM passages JOIN sources ON sources.id=passages.source WHERE passages MATCH ?" +
    scope + " ORDER BY rank ASC, position ASC LIMIT ?").all(match, ...ids ?? [], integer(limit, 1, 32) * 3);
  const hits = rows.map(row => {
    const s = unpack<Source>(row);
    return { sourceId: s.id, title: s.title, digest: s.digest, offset: Number(row.position), text: String(row.excerpt) };
  });
  const exact = (p: Passage) => Number(p.text.toLowerCase().includes(query.toLowerCase()));
  return hits.sort((a,b) => exact(b) - exact(a)).slice(0, limit);
}
