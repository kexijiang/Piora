import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";
import { execFileSync } from "node:child_process";
import { directoryForReaddir } from "./read-runtime/directory-path.mjs";
const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { GET } = await jiti.import("../app/api/file-index/route.ts");

test("directory enumeration preserves a Windows drive root without trailing separators (#799)", () => {
  for (const root of ["T:/", "t:\\", "T://", "T:\\\\"]) {
    const directory = directoryForReaddir(root);
    assert.ok(directory.endsWith("."));
    assert.equal(path.win32.resolve(directory), path.win32.resolve(root));
  }
  for (const other of ["T:", "T:/polaris_logo/", "//server/share/", "/", "/tmp/"]) {
    assert.equal(directoryForReaddir(other), other);
  }
});

test("filename recovery refreshes stale listings and returns exact, authorized candidates", async () => {
  const root = await fs.promises.mkdtemp(path.join(tmpdir(), "piora-file-recovery-"));
  const previousRoots = globalThis.__piAllowedRootsCache;
  try {
    execFileSync("git", ["init", "--quiet", root], { windowsHide: true });
    await fs.promises.writeFile(path.join(root, ".gitignore"), "openspec/\n");
    await fs.promises.mkdir(path.join(root, "openspec/change-a"), { recursive: true });
    await fs.promises.mkdir(path.join(root, "openspec/change-b"), { recursive: true });
    await fs.promises.writeFile(path.join(root, "openspec/change-a/proposal.md"), "proposal a");
    await fs.promises.writeFile(path.join(root, "openspec/change-b/proposal-extra.md"), "different filename");
    globalThis.__piAllowedRootsCache = { roots: new Set([root]), expiresAt: Date.now() + 60000 };
    const request = name => new NextRequest(`http://localhost/api/file-index?${new URLSearchParams({ cwd: root, name })}`);
    let response = await GET(request("proposal.md"));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { matches: [{ path: "openspec/change-a/proposal.md", isDir: false }], truncated: false });
    await fs.promises.writeFile(path.join(root, "openspec/change-b/proposal.md"), "proposal b");
    response = await GET(request("proposal.md"));
    assert.deepEqual((await response.json()).matches.map(item => item.path).sort(), ["openspec/change-a/proposal.md", "openspec/change-b/proposal.md"], "new files invalidate a formerly unique match");
    assert.equal((await GET(request("../proposal.md"))).status, 400);
    assert.deepEqual((await (await GET(request("not-present.md"))).json()).matches, []);
    globalThis.__piAllowedRootsCache = { roots: new Set(), expiresAt: Date.now() + 60000 };
    assert.equal((await GET(request("proposal.md"))).status, 403, "filename lookup never widens the file allow-list");
  } finally {
    globalThis.__piAllowedRootsCache = previousRoots;
    globalThis.__piFileIndexCache?.delete(root);
    assert.equal(path.dirname(root), path.resolve(tmpdir()));
    await fs.promises.rm(root, { recursive: true, force: true });
  }
});

test("reply recovery combines deep files, other authorized workspaces and the selected session branch only", async t => {
  const base = await fs.promises.mkdtemp(path.join(tmpdir(), "piora-reply-resolution-"));
  const workspace = path.join(base, "workspace");
  const other = path.join(base, "second");
  const deep = path.join(workspace, ...Array(12).fill("sub"));
  const outside = path.join(base, "外部 路径");
  const previousRoots = globalThis.__piAllowedRootsCache;
  const previousSessions = globalThis.__piSessionPathCache;
  t.after(async () => {
    globalThis.__piAllowedRootsCache = previousRoots;
    globalThis.__piSessionPathCache = previousSessions;
    assert.equal(path.dirname(base), path.resolve(tmpdir()));
    await fs.promises.rm(base, { recursive: true, force: true });
  });
  const name = "报告.md";
  const dirs = [deep, path.join(other, "docs"), outside, path.join(base, "sibling")];
  for (const dir of dirs) {
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(path.join(dir, name), dir);
  }
  await fs.promises.writeFile(path.join(outside, "private.md"), "private");
  const sessionId = "12345678-45ab-4812-8899-012345678901";
  const session = path.join(base, "session.jsonl");
  const timestamp = new Date().toISOString();
  const message = (id, parentId, message) => ({ type: "message", timestamp, id, parentId, message });
  await fs.promises.writeFile(session, [
    { type: "session", version: 3, id: sessionId, timestamp, cwd: workspace },
    message("11000001", null, { role: "user", content: "create file" }),
    message("11000002", "11000001", { role: "assistant", content: [{ type: "toolCall", id: "call", name: "write", arguments: { path: path.join(outside, name) } }] }),
    message("11000003", "11000002", { role: "toolResult", toolCallId: "call", toolName: "write", content: [{ type: "text", text: "done" }] }),
    message("11000004", "11000003", { role: "assistant", content: [{ type: "text", text: name }] }),
    message("11000005", "11000001", { role: "user", content: path.join(dirs[3], name) }),
  ].map(item => JSON.stringify(item)).join("\n") + "\n");
  globalThis.__piSessionPathCache = new Map([[sessionId, session]]);
  globalThis.__piAllowedRootsCache = { roots: new Set([workspace, other]), expiresAt: Date.now() + 60000 };
  const request = async (filename, options = {}) => {
    const query = new URLSearchParams({ cwd: workspace, name: filename, ...options });
    const response = await GET(new NextRequest("http://localhost/api/file-index?" + query));
    assert.equal(response.status, 200);
    return response.json();
  };
  const scoped = { sessionId, entryId: "11000004", scope: "reply" };
  const found = await request(name, scoped);
  assert.equal(found.truncated, false);
  assert.deepEqual(found.matches, [{ path: "sub/".repeat(12) + name, isDir: false }]);
  const expected = index => path.join(dirs[index], name).replaceAll("\\", "/");
  assert.deepEqual(found.references.sort(), [expected(1), expected(2)].sort());
  assert.deepEqual((await request(name, { ...scoped, entryId: "11000005" })).references.sort(), [expected(1), expected(3)].sort());
  assert.deepEqual((await request("private.md", scoped)).references, []);
  assert.equal((await request(name)).references, undefined);
});

test("concurrent cold searches use a versioned worker index that refreshes without bypassing authorization", async () => {
  const root = await fs.promises.mkdtemp(path.join(tmpdir(), "piora-file-index-"));
  const previousRoots = globalThis.__piAllowedRootsCache;
  try {
    await fs.promises.mkdir(path.join(root, "src"));
    await fs.promises.mkdir(path.join(root, "node_modules"));
    await fs.promises.writeFile(path.join(root, "src", "app.ts"), "");
    await fs.promises.writeFile(path.join(root, "node_modules", "ignored.js"), "");
    globalThis.__piAllowedRootsCache = { roots: new Set([root]), expiresAt: Date.now() + 60_000 };
    const request = query => new NextRequest(`http://localhost/api/file-index?cwd=${encodeURIComponent(root)}${query ? `&q=${query}` : ""}`);
    const [a, b] = await Promise.all([GET(request("")), GET(request("app"))]);
    assert.equal(a.status, 200);
    assert.deepEqual((await a.json()).files, ["src/app.ts"]);
    assert.deepEqual((await b.json()).matches, [{ path: "src/app.ts", isDir: false }]);
    assert.equal(globalThis.__piFileIndexPending?.size, 0);
    const original = globalThis.__piFileIndexCache?.get(root);
    assert.ok(original?.version, "the worker returned a versioned listing");
    await fs.promises.writeFile(path.join(root, "src", "new-feature.ts"), "");
    assert.deepEqual((await (await GET(request("new-feature"))).json()).matches, []);
    original.expiresAt = Date.now() - 1;
    await GET(request(""));
    await Promise.all(globalThis.__piFileIndexPending.values());
    assert.notEqual(globalThis.__piFileIndexCache.get(root).version, original.version);
    assert.deepEqual((await (await GET(request("new-feature"))).json()).matches, [{ path: "src/new-feature.ts", isDir: false }]);
    globalThis.__piAllowedRootsCache = { roots: new Set(), expiresAt: Date.now() + 60_000 };
    assert.equal((await GET(request(""))).status, 403, "cached paths do not bypass authorization");
  } finally {
    globalThis.__piAllowedRootsCache = previousRoots;
    globalThis.__piFileIndexCache?.delete(root);
    assert.equal(path.dirname(root), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith("piora-file-index-"));
    await fs.promises.rm(root, { recursive: true, force: true });
  }
});
