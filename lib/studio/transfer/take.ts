import { unpack, type StudioDb } from "../database.ts";
import { readsRows } from "../recent/policy.ts";
import { sourceText } from "../library.ts";
import type { AppVersion, Entry, StudioApp } from "../types.ts";
import { array, id, object, requireThat, str } from "../validation.ts";
import { copyLimits, maxTransferBytes, type DefinitionCopy, type NoteCopy, type RowCopy, type StudioCopy } from "./contracts.ts";
import { inventory } from "./inventory.ts";
import { parseCopy } from "./parse.ts";

/** Call inside a single read transaction. Only include selected definitions
 * and rows. Never place a binding object, session or grant in the file. */
export function takeCopy(db:StudioDb,input:Record<string,unknown>,saved=Date.now()):StudioCopy {
  const selected=array(input.apps,copyLimits.applications,raw=>{
    const item=object(raw);
    return {id:id(item.id),tag:str(item.tag,64)};
  });
  requireThat(selected.length && selected.length===new Set(selected.map(a=>a.id)).size,"copySelect");
  const choices=new Map(inventory(db).map(item=>[item.id,item]));
  const notes:NoteCopy[]=[];
  const refs=new Map<string,number>();
  let bytes=0,rows=0,characters=0;
  function bounded<T>(value:T) {
    bytes+=Buffer.byteLength(JSON.stringify(value));
    requireThat(bytes<=maxTransferBytes,"copySize");
    return value;
  }
  const apps=selected.map(({id,tag})=>{
    const item=choices.get(id);
    requireThat(item && item.tag===tag,"copyChanged",409);
    rows+=item.rows;
    requireThat(item.revision<=copyLimits.versions && rows<=copyLimits.rows,"copySize");
    const current=unpack<StudioApp>(db.prepare("SELECT data FROM apps WHERE id=?").get(id));
    const links=new Map<string,number>();
    if(input.notes===true) {
      for(const material of item.materials) {
        if(!refs.has(material.id)) {
          const {title,body}=sourceText(db,material.id);
          characters+=body.length;
          requireThat(notes.length<copyLimits.notes && characters<=copyLimits.noteCharacters,"copySize");
          refs.set(material.id,notes.length);
          notes.push(bounded({title,body}));
        }
        links.set(material.id,refs.get(material.id)!);
      }
    }
    const versions:DefinitionCopy[]=[];
    for(const row of db.prepare("SELECT data FROM versions WHERE app=? ORDER BY version").iterate(id)) {
      const version=unpack<AppVersion>(row);
      requireThat(version.revision===versions.length+1 && version.revision<=item.revision,"copyFile");
      const materials=version.binding.sources.filter(key=>links.has(key)).map(key=>links.get(key)!);
      versions.push(bounded({spec:version.spec,saved:version.updated,budget:version.binding.budget,
        language:version.binding.language,materials}));
    }
    requireThat(versions.length===item.revision,"copyFile");
    const records:RowCopy[]=[];
    for(const row of db.prepare("SELECT data FROM entries WHERE app=? ORDER BY rowid").iterate(id)) {
      const {values,note,created,updated}=unpack<Entry>(row);
      records.push(bounded({values,note,created,updated}));
    }
    return {versions,rows:records,agenda:current.agenda,insight:current.insight};
  });
  // A reader predating the local record scope must reject these copies.
  const scoped=apps.some(app=>app.versions.some(v=>readsRows(v.spec)));
  return parseCopy({format:"piora.studio.copy",version:scoped ? 2 : 1,saved,apps,notes});
}
