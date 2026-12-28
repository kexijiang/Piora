import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  return import("./file-links.ts");
}

test("Windows workspaces leave SSH POSIX paths out of local file resolution", async () => {
  const { resolveWorkspaceFilePath, resolveLocalFileHref } = await loadSubject();
  for (const root of ["C:\\project", "\\\\server\\share", "//server/share"]) {
    assert.equal(resolveWorkspaceFilePath("/usr1/project/a.ts", root), null);
    assert.equal(resolveLocalFileHref("/home/demo/project/config.txt:7", root), null);
    assert.equal(resolveLocalFileHref("file:///home/demo/a.png", root), null);
    assert.equal(resolveLocalFileHref("/C:/docs/a.md", root), "C:/docs/a.md");
    assert.equal(resolveLocalFileHref("file://server/share/a.md", root), "//server/share/a.md");
    assert.equal(resolveWorkspaceFilePath("\\\\server\\share\\a.md", root), "//server/share/a.md");
  }
  assert.equal(resolveWorkspaceFilePath("/home/demo/a.ts", "/home/demo"), "/home/demo/a.ts");
});

test("resolves absolute markdown file links and strips line suffixes", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  assert.equal(
    resolveLocalFileHref(
      "/home/me/project/components/MarkdownBody.tsx:36",
      "/home/me/project",
    ),
    "/home/me/project/components/MarkdownBody.tsx",
  );
});

test("resolves absolute file links outside cwd", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  assert.equal(
    resolveLocalFileHref(
      "/home/me/.codex/config.toml:12",
      "/home/me/project",
    ),
    "/home/me/.codex/config.toml",
  );
});

test("resolves relative markdown file links against cwd", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  assert.equal(
    resolveLocalFileHref("components/AppShell.tsx#L42", "/home/me/project"),
    "/home/me/project/components/AppShell.tsx",
  );
});

test("does not let relative links escape cwd", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  assert.equal(
    resolveLocalFileHref("../outside.md", "/home/me/project"),
    null,
  );
});

test("resolves preview links from the file directory within the project root", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  assert.equal(
    resolveLocalFileHref("../file.js", "/home/me/project/docs/nested", "/home/me/project"),
    "/home/me/project/docs/file.js",
  );
  assert.equal(
    resolveLocalFileHref("../../../outside.js", "/home/me/project/docs/nested", "/home/me/project"),
    null,
  );
});

test("does not treat app or external URLs as file links", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  assert.equal(resolveLocalFileHref("/api/files/home/me/project/a.ts", "/home/me/project"), null);
  assert.equal(resolveLocalFileHref("https://example.com/a.ts", "/home/me/project"), null);
  assert.equal(resolveLocalFileHref("ftp://example.com/a.ts", "/home/me/project"), null);
  assert.equal(resolveLocalFileHref("//example.com/a.ts", "/home/me/project"), null);
});

test("resolves Windows file URLs without a synthetic leading slash", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  assert.equal(
    resolveLocalFileHref("file:///C:/Users/me/project/file.txt:10", "C:/Users/me/project"),
    "C:/Users/me/project/file.txt",
  );
  assert.equal(resolveLocalFileHref("/D:/输出%20目录/报告.xlsx", "C:/repo"), "D:/输出 目录/报告.xlsx");
  assert.equal(resolveLocalFileHref("file:///D:/输出%20目录/报告%231%2520.xlsx"), "D:/输出 目录/报告#1%20.xlsx");
  assert.equal(resolveLocalFileHref(".\\交付 文件\\旧版\\..\\报告.pdf", "D:\\工作区"), "D:/工作区/交付 文件/报告.pdf");
  assert.equal(resolveLocalFileHref("..\\outside.pdf", "D:\\工作区"), null);
});

test("resolves UNC file URLs and backslash UNC paths", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  assert.equal(
    resolveLocalFileHref("file://server/share/project/file.txt", "/home/me/project"),
    "//server/share/project/file.txt",
  );
  assert.equal(
    resolveLocalFileHref("\\\\server\\share\\project\\file.txt", "/home/me/project"),
    "//server/share/project/file.txt",
  );
});

test("drive-root cards normalize duplicate separators and case without merging distinct files (#799)", async () => {
  const { fileReferenceKey, resolveLocalFileHref, resolveWorkspaceFilePath } = await loadSubject();
  const expected = "T:/polaris_logo/preview-icon.png";
  for (const path of ["T://polaris_logo//preview-icon.png", "T:\\\\polaris_logo\\\\preview-icon.png",
    "polaris_logo\\preview-icon.png", "./polaris_logo/preview-icon.png", "/T:/polaris_logo/preview-icon.png"]) {
    assert.equal(resolveWorkspaceFilePath(path, "T:/"), expected);
    assert.equal(resolveLocalFileHref(path, "T:\\"), expected);
    assert.equal(fileReferenceKey(resolveLocalFileHref(path, "t:/")), expected.toLowerCase());
  }
  assert.equal(fileReferenceKey("t://POLARIS_LOGO//PREVIEW-ICON.PNG"), fileReferenceKey(expected));
  assert.notEqual(fileReferenceKey("T:/other/preview-icon.png"), fileReferenceKey(expected));
  assert.notEqual(fileReferenceKey("/tmp/A.png"), fileReferenceKey("/tmp/a.png"));
  assert.equal(resolveWorkspaceFilePath("T:/folder/.."), "T:/");
  assert.equal(resolveWorkspaceFilePath("T:/../preview-icon.png"), "T:/preview-icon.png");
  assert.equal(resolveWorkspaceFilePath("../preview-icon.png", "T:/folder"), null);
  assert.equal(resolveWorkspaceFilePath("//server/share/../logo.svg"), "//server/share/logo.svg");
});

test("resolves tool file paths against the session workspace", async () => {
  const { resolveWorkspaceFilePath } = await loadSubject();

  assert.equal(
    resolveWorkspaceFilePath("components/AppShell.tsx", "X:/workspace/repository"),
    "X:/workspace/repository/components/AppShell.tsx",
  );
  assert.equal(
    resolveWorkspaceFilePath("components\\AppShell.tsx", "X:\\workspace\\repository"),
    "X:/workspace/repository/components/AppShell.tsx",
  );
  assert.equal(
    resolveWorkspaceFilePath("README", "/home/me/project"),
    "/home/me/project/README",
  );
  assert.equal(
    resolveWorkspaceFilePath("../outside.txt", "/home/me/project"),
    null,
  );
  assert.equal(
    resolveWorkspaceFilePath("C:\\repo\\file.ts", "D:/other"),
    "C:/repo/file.ts",
  );
});
