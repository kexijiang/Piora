import { execFile } from "node:child_process";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { allowFileRoot } from "./allowed-roots";

const execFileAsync = promisify(execFile);

// ============================================================================
// Project resolution: cwd → { projectRoot, branch }
//
// A worktree's `git rev-parse --git-common-dir` points at the *main* repo's
// .git directory, so its parent is the project root shared by all worktrees.
// Non-git directories resolve to themselves. Results are cached on globalThis
// (hot-reload safe); add/remove worktree invalidates eagerly.
// ============================================================================

export interface ProjectInfo {
  projectRoot: string;
  /** Current branch of the cwd, null for non-git dirs or detached HEAD */
  branch: string | null;
  /** True when cwd is a linked worktree (not the main checkout) */
  isWorktree: boolean;
  /** True when cwd is the top-level directory of a checkout (main or linked).
   *  False for repo subdirectories and non-git dirs — the worktree switcher
   *  is only meaningful at the top level. */
  isTopLevel: boolean;
}

export interface WorktreeInfo {
  path: string;
  branch: string | null;
  isMain: boolean;
}

declare global {
  var __piProjectCache: Map<string, { info: ProjectInfo; expiresAt: number }> | undefined;
}

const PROJECT_CACHE_TTL_MS = 5 * 60_000;
const GIT_QUERY_TIMEOUT_MS = 10_000;
// Checkout/removal touches every file and can be slow on Windows disks.
const GIT_WORKTREE_TIMEOUT_MS = 5 * 60_000;

function getProjectCache(): Map<string, { info: ProjectInfo; expiresAt: number }> {
  if (!globalThis.__piProjectCache) globalThis.__piProjectCache = new Map();
  return globalThis.__piProjectCache;
}

export function invalidateProjectCache(): void {
  globalThis.__piProjectCache?.clear();
}

async function git(cwd: string, args: string[], timeout = GIT_QUERY_TIMEOUT_MS): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], {
    timeout,
    windowsHide: true,
    maxBuffer: 1024 * 1024,
    // Pin the message locale so error-text matching (e.g. the dirty-worktree
    // detection in the DELETE route) works regardless of system language.
    env: { ...process.env, LC_ALL: "C" },
  });
  return stdout.trim();
}

/**
 * addWorktree() places worktrees in `<repoRoot>-worktrees/<dir>`. When such a
 * directory no longer exists (worktree removed), group its sessions back
 * under the main repo instead of letting them dangle as a phantom project.
 * The dir name is the sanitized branch name — close enough for display.
 */
function inferRemovedWorktree(cwd: string): ProjectInfo | null {
  const parent = dirname(cwd);
  if (!parent.endsWith("-worktrees")) return null;
  const repoRoot = parent.slice(0, -"-worktrees".length);
  if (!repoRoot || !existsSync(join(repoRoot, ".git"))) return null;
  return { projectRoot: checkoutPath(repoRoot), branch: basename(cwd), isWorktree: true, isTopLevel: true };
}

function checkoutPath(path: string): string {
  try { return realpathSync.native(path); }
  catch { return resolve(path); }
}

const projectGitQueue: Array<() => void> = [];
let activeProjectGitQueries = 0;

async function projectGit(cwd: string, args: string[]): Promise<string> {
  if (activeProjectGitQueries >= 4) await new Promise<void>(resolve => projectGitQueue.push(resolve));
  else activeProjectGitQueries++;
  try { return await git(cwd, args); }
  finally {
    const next = projectGitQueue.shift();
    if (next) next();
    else activeProjectGitQueries--;
  }
}

function ordinaryDirectory(cwd: string): ProjectInfo {
  return { projectRoot: cwd, branch: null, isWorktree: false, isTopLevel: false };
}

// Legacy chat headers can spell a Windows directory using a lower-case memory key.
// Align its spelling without collapsing distinct folders opened via links or changing execution cwd.
function directorySpelling(cwd: string, physical: string): string {
  return process.platform === "win32" && resolve(cwd).toLowerCase() === physical.toLowerCase() ? physical : cwd;
}

/** Return null for Git layouts that need Git itself to interpret them. */
export async function resolveProjectFast(cwd: string): Promise<ProjectInfo | null> {
  if (process.env.GIT_DIR || process.env.GIT_WORK_TREE || process.env.GIT_COMMON_DIR
    || process.env.GIT_CEILING_DIRECTORIES || process.env.GIT_DISCOVERY_ACROSS_FILESYSTEM) return null;
  let canonical: string;
  try { canonical = await realpath(cwd); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return inferRemovedWorktree(cwd) ?? ordinaryDirectory(cwd);
    return null;
  }
  for (let directory = canonical; ; directory = dirname(directory)) {
    const marker = join(directory, ".git");
    let gitDirectory: string;
    try {
      const markerStat = await stat(marker);
      if (markerStat.isDirectory()) gitDirectory = marker;
      else if (markerStat.isFile()) {
        const target = (await readFile(marker, "utf8")).trim().match(/^gitdir:\s+(.+)$/i)?.[1];
        if (!target) return null;
        gitDirectory = resolve(directory, target);
      } else return null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
      if (directory === dirname(directory)) return ordinaryDirectory(directorySpelling(cwd, canonical));
      continue;
    }
    try {
      const commonRel = await readFile(join(gitDirectory, "commondir"), "utf8").catch(error => {
        if (error.code !== "ENOENT") throw error;
        return "";
      });
      const common = resolve(gitDirectory, commonRel.trim());
      const [head, config] = await Promise.all([readFile(join(gitDirectory, "HEAD"), "utf8"), readFile(join(common, "config"), "utf8")]);
      if (/^\s*\[include(?:If)?\b|^\s*(?:worktree\s*=|worktreeConfig\s*(?:=|$)|bare\s*=\s*true\b)/im.test(config)) return null;
      const ref = head.trim();
      const branch = ref.match(/^ref: refs\/heads\/(.+)$/)?.[1] ?? null;
      if (branch === null && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(ref)) return null;
      const isTopLevel = directory === canonical;
      const isWorktree = isTopLevel && common !== gitDirectory;
      const projectRoot = isTopLevel ? isWorktree ? await realpath(dirname(common)) : directory : directorySpelling(cwd, canonical);
      return { projectRoot, branch, isWorktree, isTopLevel };
    } catch { return null; }
  }
}

export async function resolveProject(cwd: string): Promise<ProjectInfo> {
  const cache = getProjectCache();
  const cached = cache.get(cwd);
  if (cached && cached.expiresAt > Date.now()) return cached.info;

  let info: ProjectInfo;
  try {
    const fast = await resolveProjectFast(cwd);
    if (fast) {
      cache.set(cwd, { info: fast, expiresAt: Date.now() + PROJECT_CACHE_TTL_MS });
      return fast;
    }
    const out = await projectGit(cwd, [
      "rev-parse", "--path-format=absolute",
      "--git-common-dir", "--git-dir", "--show-toplevel",
      "--abbrev-ref", "HEAD",
    ]);
    const [commonDir, gitDir, toplevel, ref] = out.split("\n").map((l) => l.trim());
    // For a linked worktree, --git-dir differs from --git-common-dir.
    // Only collapse *worktree toplevels* into the main repo. A session whose
    // cwd is a subdirectory of a repo keeps its own project identity —
    // grouping subdirs under the repo root would change where new sessions
    // are created for existing users.
    const isTopLevel = worktreePathsEqual(toplevel, cwd);
    const isWorktreeTopLevel = !worktreePathsEqual(gitDir, commonDir) && isTopLevel;
    info = {
      projectRoot: isTopLevel ? checkoutPath(isWorktreeTopLevel ? dirname(commonDir) : cwd) : cwd,
      branch: ref && ref !== "HEAD" ? ref : null,
      isWorktree: isWorktreeTopLevel,
      isTopLevel,
    };
  } catch {
    info = ordinaryDirectory(cwd);
  }

  if (process.platform === "win32" && !info.isTopLevel) {
    info.projectRoot = directorySpelling(cwd, await realpath(cwd).catch(() => cwd));
  }
  cache.set(cwd, { info, expiresAt: Date.now() + PROJECT_CACHE_TTL_MS });
  return info;
}

// ============================================================================
// Worktree operations
//
// These take any directory inside the repo (a worktree, the main checkout, or
// a subdirectory) and resolve the main repo root themselves via the git
// common dir, so callers can pass session cwds directly.
// ============================================================================

/** Main repo root (parent of the shared .git dir), or throws for non-git dirs */
async function getRepoRoot(cwd: string): Promise<string> {
  const commonDir = await git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return checkoutPath(dirname(commonDir));
}

/**
 * A linked worktree needs a real commit to seed its private HEAD and index.
 * `git init` directories with an unborn HEAD otherwise fail during
 * `git worktree add` with "Could not reset index file to revision 'HEAD'".
 */
export async function canCreateDedicatedWorktree(cwd: string): Promise<boolean> {
  try {
    await git(cwd, ["rev-parse", "--verify", "HEAD"]);
    await getRepoRoot(cwd);
    return true;
  } catch {
    return false;
  }
}

export async function listWorktrees(cwd: string): Promise<WorktreeInfo[]> {
  const out = await git(cwd, ["worktree", "list", "--porcelain"]);
  const worktrees: WorktreeInfo[] = [];
  let current: (Partial<WorktreeInfo> & { prunable?: boolean }) | null = null;

  const flush = () => {
    if (current?.path) {
      // Prunable worktrees point at missing/broken gitdirs and cannot be
      // browsed or selected usefully. Also skip vanished paths even if git has
      // not marked them prunable yet.
      if (!current.prunable && existsSync(current.path)) {
        worktrees.push({
          path: checkoutPath(current.path),
          branch: current.branch ?? null,
          isMain: worktrees.length === 0,
        });
      }
    }
    current = null;
  };

  for (const line of out.split("\n")) {
    if (line.startsWith("worktree ")) {
      flush();
      current = { path: line.slice("worktree ".length).trim() };
    } else if (line.startsWith("branch ") && current) {
      current.branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "");
    } else if (line.startsWith("prunable") && current) {
      current.prunable = true;
    } else if (line.trim() === "") {
      flush();
    }
  }
  flush();
  return worktrees;
}

function sanitizeBranchForDir(branch: string): string {
  return branch.replace(/[\/\\:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "");
}

function worktreePathsEqual(left: string, right: string): boolean {
  const resolvedLeft = checkoutPath(left);
  const resolvedRight = checkoutPath(right);
  return process.platform === "win32"
    ? resolvedLeft.toLowerCase() === resolvedRight.toLowerCase()
    : resolvedLeft === resolvedRight;
}

export async function addWorktree(
  cwd: string,
  branch: string,
  source?: { branch: string | null },
): Promise<{ path: string; branch: string; projectRoot: string }> {
  const trimmed = branch.trim();
  if (!trimmed) throw new Error("Branch name is required");

  const dirName = sanitizeBranchForDir(trimmed);
  if (!dirName) throw new Error(`Invalid branch name: ${branch}`);

  const repoRoot = await getRepoRoot(cwd);
  const baseDir = `${resolve(repoRoot)}-worktrees`;
  const worktreePath = join(baseDir, dirName);
  if (existsSync(worktreePath)) {
    if (source && (await listWorktrees(repoRoot)).some((tree) =>
      tree.branch === trimmed && worktreePathsEqual(tree.path, worktreePath))) {
      allowFileRoot(worktreePath);
      return { path: worktreePath, branch: trimmed, projectRoot: repoRoot };
    }
    throw new Error(`Directory already exists: ${worktreePath}`);
  }
  mkdirSync(baseDir, { recursive: true });

  // Reuse the branch if it already exists, otherwise create it at HEAD.
  let branchExists = false;
  try {
    await git(repoRoot, ["rev-parse", "--verify", "--quiet", `refs/heads/${trimmed}`]);
    branchExists = true;
  } catch {
    branchExists = false;
  }

  try {
    if (source) {
      if (branchExists) throw new Error(`Branch already exists: ${trimmed}`);
      const ref = source.branch === null ? "HEAD" : `refs/heads/${source.branch}`;
      if (source.branch !== null) await git(cwd, ["check-ref-format", ref]);
      const start = await git(cwd, ["rev-parse", "--verify", `${ref}^{commit}`]);
      await git(repoRoot, ["-c", "core.longpaths=true", "worktree", "add", "--quiet", "-b", trimmed, "--", worktreePath, start], GIT_WORKTREE_TIMEOUT_MS);
    } else if (branchExists) {
      await git(repoRoot, ["-c", "core.longpaths=true", "worktree", "add", "--quiet", "--", worktreePath, trimmed], GIT_WORKTREE_TIMEOUT_MS);
    } else {
      await git(repoRoot, ["-c", "core.longpaths=true", "worktree", "add", "--quiet", "-b", trimmed, "--", worktreePath], GIT_WORKTREE_TIMEOUT_MS);
    }
  } catch (error) {
    invalidateProjectCache();
    throw new Error(extractGitError(error, "创建独立工作目录"));
  }

  allowFileRoot(worktreePath);
  invalidateProjectCache();
  return { path: worktreePath, branch: trimmed, projectRoot: repoRoot };
}

export async function removeWorktree(cwd: string, worktreePath: string, force = false): Promise<void> {
  const worktrees = await listWorktrees(cwd);
  const target = worktrees.find((w) => worktreePathsEqual(w.path, worktreePath));
  if (!target) throw new Error(`Not a worktree of this repository: ${worktreePath}`);
  if (target.isMain) throw new Error("Cannot remove the main worktree");

  try {
    await git(cwd, ["-c", "core.longpaths=true", "worktree", "remove", ...(force ? ["--force"] : []), target.path], GIT_WORKTREE_TIMEOUT_MS);
  } catch (error) {
    throw new Error(extractGitError(error, "移除独立工作目录"));
  }
  invalidateProjectCache();
}

function extractGitError(error: unknown, operation: string): string {
  const details = error as { stderr?: string; killed?: boolean; code?: string } | null;
  if (details?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
    return `${operation}失败：Git 输出超过限制，请检查 Git 钩子或文件过滤器。`;
  }
  if (details?.killed) {
    return `${operation}超时（5 分钟），尚未完成。请检查磁盘或 Git 钩子状态后重试。`;
  }
  const stderr = details?.stderr;
  if (typeof stderr === "string" && stderr.trim()) {
    if (/filename too long|file name too long/iu.test(stderr)) {
      return `${operation}失败：文件路径过长。群聊成员可使用共享工作区；如需独立工作树，请将项目移至更短的目录后重试。`;
    }
    // Carriage-return progress output is not a failure reason. Keep actual
    // fatal/error lines, including dirty-worktree diagnostics used by callers.
    const diagnostic = stderr.split(/[\r\n]+/u)
      .filter((line) => !/^\s*(?:Updating files:|Preparing worktree \()/u.test(line))
      .join("\n").trim();
    return diagnostic || `${operation}未完成，Git 未返回具体错误原因。`;
  }
  return error instanceof Error ? error.message : String(error);
}
