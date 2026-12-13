import type { Source } from "@/lib/studio/types";

/** Labels distinguish files with the same basename. Keep paths out of model prompts. */
export function locationOf(source: Source) {
  if (!source.project || !source.path) return "";
  const project = source.project.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
  return [project,source.path.replaceAll("\\","/")].filter(Boolean).join("/");
}
/** Desktop-only. Relative paths are for reviewing scope, never for prompts. */
export function sourceCaption(source: Source) {
  const location=locationOf(source);
  return location ? source.title + " · " + location : source.title;
}
export function filterSources(sources: Source[], value:string) {
  const q = value.trim().toLocaleLowerCase().replaceAll("\\","/");
  return q ? sources.filter(item => item.title.toLocaleLowerCase().includes(q)
    || locationOf(item).toLocaleLowerCase().includes(q)) : sources;
}
