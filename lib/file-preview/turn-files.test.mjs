import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { indexTurnFiles, matchTurnFiles } = await jiti.import("./turn-files.ts");
const { resolveReplyFileTarget } = await jiti.import("./reply-file-target.ts");
const cwd = "C:/project";
const assistant = (...content) => ({ role: "assistant", content });
const call = (toolName, path, toolCallId = toolName) => ({ type: "toolCall", toolName, toolCallId, input: { path } });
const result = (toolCallId, extra = {}) => ({ role: "toolResult", toolCallId, ...extra });
const text = text => ({ type: "text", text });

test("only successful file tools bind names, and only to replies from the same turn", () => {
  const messages = [
    { role: "user" },
    assistant(call("read", "ignored.txt"), call("write", "report.md"), call("edit", "failed.md")),
    result("read", { content: [text("C:/suggested.pdf")] }),
    result("write", { details: { absolutePath: "D:\\真实 位置\\Report.md" } }),
    result("edit", { isError: true }),
    assistant(text("report.md")),
    assistant(call("edit", "d:/真实 位置/report.MD"), call("find", "deep")),
    result("edit"), result("find", { content: [text("a/b/report.md\nx/demo.txt")] }),
    assistant(text("report.md")),
    { role: "user", content: "new" }, assistant(text("report.md")),
  ];
  const replies = indexTurnFiles(messages, cwd);
  const files = replies.get(5);
  assert.deepEqual(matchTurnFiles(files, "report.md", cwd), ["D:/真实 位置/Report.md"]);
  assert.deepEqual(matchTurnFiles(files, "ignored.txt", cwd), ["C:/project/ignored.txt"]);
  for (const name of ["failed.md", "suggested.pdf", "./report.md", "dir/report.md", "C:/report.md"]) {
    assert.equal(matchTurnFiles(files, name, cwd), undefined);
  }
  assert.deepEqual(matchTurnFiles(replies.get(9), "REPORT.md", cwd), ["D:/真实 位置/Report.md", "C:/project/deep/a/b/report.md"]);
  assert.deepEqual(matchTurnFiles(replies.get(9), "demo.txt", cwd), ["C:/project/deep/x/demo.txt"]);
  assert.deepEqual(matchTurnFiles(indexTurnFiles(messages.slice(0, 5), cwd).get(5), "report.md", cwd),
    ["D:/真实 位置/Report.md"], "a streaming reply sees the saved tools before its own entry is written");
  assert.equal(replies.has(11), false);
  assert.equal(replies.has(messages.length), false);
});

test("incomplete, failed and unmatched tool results never invent files", () => {
  const messages = [
    assistant(call("read", "sample.md"), call("bash", "test.md"), call("write", "missing.md")),
    result("read", { isStreaming: true }), result("bash"), result("unknown"), result("write", { isError: true }),
    assistant(text("mention")),
  ];
  assert.equal(indexTurnFiles(messages, cwd).size, 0);
});

test("a name at cwd cannot hide another candidate, but a tool target cannot be substituted on failure", async t => {
  const path = "C:/project/output.md";
  const requests = [];
  let status = 200;
  let code;
  t.mock.method(globalThis, "fetch", async url => {
    requests.push(url);
    return url.startsWith("/api/file-index")
      ? Response.json({ matches: [{ path: "output.md" }], references: ["D:/other/output.md", "D:/fake.md"] })
      : Response.json({ code }, { status });
  });
  const resolve = paths => resolveReplyFileTarget(path, cwd, "session", new AbortController().signal, { bare: true, paths });
  assert.deepEqual((await resolve()).choices.matches, ["D:/other/output.md", path]);
  assert.match(requests[1], /scope=reply.*sessionId=session/);
  for (const [http, failure, message] of [[404, "FILE_NOT_FOUND", "missing"], [403, "FILE_ACCESS_DENIED", "osDenied"],
    [403, "FILE_OUTSIDE_WORKSPACE", "outsideWorkspace"], [503, "FILE_DRIVE_UNAVAILABLE", "driveUnavailable"]]) {
    status = http;
    code = failure;
    assert.equal((await resolve([path])).error, "fileReference." + message);
  }
  assert.equal(requests.filter(url => url.startsWith("/api/file-index")).length, 1);
});

test("a truncated lookup with no candidates is not an artifact or a missing file verdict", async t => {
  t.mock.method(globalThis, "fetch", async url => url.startsWith("/api/file-index")
    ? Response.json({ matches: [], truncated: true }) : Response.json({}, { status: 404 }));
  const target = await resolveReplyFileTarget("C:/project/empty.md", cwd, "session", new AbortController().signal, { bare: true });
  assert.equal(target.error, "fileReference.incomplete");
  assert.equal(target.choices, undefined);
});
