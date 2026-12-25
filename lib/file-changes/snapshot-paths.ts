import type { GitPorcelainEntry } from "../git-status";

// Spend the bounded worktree scan on tracked edits first. Take turns across
// directories so a single untracked output tree cannot consume the whole scan.
export function selectSnapshotPaths(entries: GitPorcelainEntry[], limit: number, generated: ReadonlySet<string>) {
  const tracked = new Set<string>();
  const regular = new Map<string, string[]>();
  const lowPriority = new Map<string, string[]>();
  for (const entry of entries) {
    if (entry.worktreeStatus === " ") continue;
    if (entry.worktreeStatus !== "?") {
      tracked.add(entry.path);
      if (entry.worktreeStatus === "R" && entry.originalPath) tracked.add(entry.originalPath);
      continue;
    }
    const segments = entry.path.split("/");
    const directory = segments.length > 1 ? segments[0] : "";
    const groups = segments.some(segment => generated.has(segment)) ? lowPriority : regular;
    const group = groups.get(directory);
    if (group) group.push(entry.path);
    else groups.set(directory, [entry.path]);
  }
  const paths = [...tracked].slice(0, limit);
  if (tracked.size > limit) return { paths, partial: true };
  for (const groups of [regular, lowPriority]) {
    for (let index = 0; groups.size; index++) {
      for (const [directory, files] of groups) {
        if (paths.length === limit) return { paths, partial: true };
        paths.push(files[index]);
        if (files.length === index + 1) groups.delete(directory);
      }
    }
  }
  return { paths, partial: false };
}
