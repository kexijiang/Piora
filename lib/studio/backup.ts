import { existsSync } from "node:fs";
import { lstat, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { transactAt, unpack } from "./database.ts";
import { parseInsight } from "./insight-options.ts";
import { matchingAgenda, rebuildAgenda } from "./agenda.ts";
import { stopForRestore } from "./runs.ts";
import type { Rule, Source, StudioApp, AppVersion } from "./types.ts";
import { parseBinding, parseSpec, requireThat } from "./validation.ts";

const file = "piora/studio/workspace.sqlite";
export const isStudioDatabase = (name: string) => /^agent\/piora\/studio\/workspace\.sqlite(?:-.*)?$/i.test(name);

/** Avoid copying a live DB file or orphaned transaction journals while the archive streams. */
export async function studioSnapshot(agent: string, job: string) {
  const source = join(agent, file);
  if (!existsSync(source)) return;
  for (const child of ["piora", "piora/studio", file]) {
    requireThat(!(await lstat(join(agent,child))).isSymbolicLink(), "backup_path");
  }
  const target = join(job,"studio-snapshot.sqlite");
  const { DatabaseSync, backup } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  const db = new DatabaseSync(source, { readOnly: true, allowExtension: false });
  try {
    await backup(db,target);
    const { size, mtimeMs } = await stat(target);
    return { source:target, name:"agent/"+file, size, mtimeMs };
  } catch (error) {
    await unlink(target).catch(() => {});
    throw error;
  } finally { db.close(); }
}

/** Operate only on a private staging copy. Never resume work on a different host without review. */
export function restoreStudio(staged: string, mapProject: (path: string) => string) {
  const path = join(staged,file);
  for (const suffix of ["-shm","-journal","-wal"]) requireThat(!existsSync(path + suffix),"backup_format");
  if (!existsSync(path)) return;
  transactAt(path, db => {
    const result = db.prepare("PRAGMA integrity_check(1)").get();
    requireThat(result?.integrity_check === "ok","backup_format");
    db.exec("DELETE FROM agenda_due");
    for (const table of ["apps","versions"] as const) {
      const update = db.prepare("UPDATE " + table + " SET data=? WHERE rowid=?");
      for (const row of db.prepare("SELECT rowid,data FROM " + table).all()) {
        const app = unpack<StudioApp | AppVersion>(row);
        parseSpec(app.spec);
        parseBinding(app.binding,app.spec);
        if (table === "apps" && "agenda" in app && app.agenda) {
          requireThat(matchingAgenda(app.spec,app.agenda),"backup_format");
          rebuildAgenda(db,app);
        }
        if (table === "apps" && "insight" in app && app.insight) parseInsight(app.spec,app.insight,true);
        if (!app.binding.project) continue;
        app.binding.project = mapProject(app.binding.project);
        update.run(JSON.stringify(app),row.rowid);
      }
    }
    const updateSource = db.prepare("UPDATE sources SET data=? WHERE id=?");
    for (const row of db.prepare("SELECT id,data FROM sources").all()) {
      const source = unpack<Source>(row);
      if (source.project) {
        source.project = mapProject(source.project);
        updateSource.run(JSON.stringify(source),row.id);
      }
    }
    const updateRule = db.prepare("UPDATE rules SET active=0,data=? WHERE id=?");
    for (const row of db.prepare("SELECT id,data FROM rules").all()) {
      const rule = unpack<Rule>(row);
      if (rule.enabled) {
        const next = { ...rule, enabled:false, revision:rule.revision+1, next:undefined, issue:"restored" };
        updateRule.run(JSON.stringify(next),row.id);
      } else {
        db.prepare("UPDATE rules SET active=0 WHERE id=?").run(row.id);
      }
    }
    stopForRestore(db);
  },true);
}
