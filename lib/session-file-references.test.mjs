import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  return import("./session-file-references-core.ts");
}

test("detects exact external file paths referenced in session entries", async () => {
  const { isFilePathReferencedByEntries } = await loadSubject();
  const entries = [
    {
      type: "message",
      id: "entry-1",
      parentId: null,
      timestamp: "2026-01-01T00:00:00.000Z",
      message: {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "See [/home/me/.codex/config.toml:12](/home/me/.codex/config.toml:12)",
          },
        ],
      },
    },
  ];

  assert.equal(isFilePathReferencedByEntries("/home/me/.codex/config.toml", entries), true);
});

test("exact Windows file URLs and slash-prefixed drive links grant only the referenced preview", async () => {
  const { isFilePathReferencedByEntries } = await loadSubject();
  for (const url of ["file:///D:/Generated%20Files/清单.pdf", "/D:/Generated%20Files/清单.pdf"]) {
    const entries = [{ message: { role: "assistant", content: "[清单](" + url + ")" } }];
    assert.equal(isFilePathReferencedByEntries("D:/Generated Files/清单.pdf", entries), true);
    assert.equal(isFilePathReferencedByEntries("D:/Generated Files/其他.pdf", entries), false);
    assert.equal(isFilePathReferencedByEntries("D:/Generated Files/清单.pdf", [{ text: url + ".bak" }]), false);
  }
  assert.equal(isFilePathReferencedByEntries("//server/share/data.pdf", [{ text: "file://server/share/data.pdf" }]), true);
});

test("does not authorize sibling files by prefix match", async () => {
  const { isFilePathReferencedByEntries } = await loadSubject();
  const entries = [
    {
      type: "message",
      id: "entry-1",
      parentId: null,
      timestamp: "2026-01-01T00:00:00.000Z",
      message: {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "See /home/me/.codex/config.toml.bak",
          },
        ],
      },
    },
  ];

  assert.equal(isFilePathReferencedByEntries("/home/me/.codex/config.toml", entries), false);
});

test("escaped Windows tool paths match the exact file only, including at a drive root (#799)", async () => {
  const { isFilePathReferencedByEntries } = await loadSubject();
  const entries = [{ message: { arguments: { command: 'write "T:\\\\polaris_logo\\\\Preview-Icon.png"' } } }];
  assert.equal(isFilePathReferencedByEntries("t:/polaris_logo/preview-icon.png", entries), true);
  assert.equal(isFilePathReferencedByEntries("T:/other/preview-icon.png", entries), false);
  assert.equal(isFilePathReferencedByEntries("T:/polaris_logo/preview-icon.png", [{ text: "T://polaris_logo//preview-icon.png.bak" }]), false);
  assert.equal(isFilePathReferencedByEntries("/tmp/Logo.png", [{ text: "/tmp/logo.png" }]), false);
});

test("authorizes full output from a recorded manual or agent shell result", async () => {
  const { isBashOutputPathReferencedByEntries } = await loadSubject();
  const outputPath = "/tmp/pi-bash-ab12.log";
  const bashEntry = {
    type: "message",
    id: "entry-1",
    parentId: null,
    timestamp: "2026-01-01T00:00:00.000Z",
    message: {
      role: "bashExecution",
      command: "printf test",
      output: "test",
      fullOutputPath: outputPath,
    },
  };
  const assistantEntry = {
    type: "message",
    id: "entry-2",
    parentId: "entry-1",
    timestamp: "2026-01-01T00:00:01.000Z",
    message: {
      role: "assistant",
      content: [{ type: "text", text: `mentioned ${outputPath}` }],
    },
  };
  const toolResultEntry = {
    type: "message",
    id: "entry-3",
    parentId: "entry-2",
    timestamp: "2026-01-01T00:00:02.000Z",
    message: {
      role: "toolResult",
      toolCallId: "bash-call",
      toolName: "bash",
      content: [{ type: "text", text: "partial" }],
      details: { truncation: { truncated: true }, fullOutputPath: outputPath },
    },
  };

  assert.equal(isBashOutputPathReferencedByEntries(outputPath, [bashEntry]), true);
  assert.equal(isBashOutputPathReferencedByEntries(outputPath, [toolResultEntry]), true);
  assert.equal(isBashOutputPathReferencedByEntries(outputPath, [{ ...toolResultEntry, message: { ...toolResultEntry.message, toolName: "custom_tool" } }]), false);
  assert.equal(isBashOutputPathReferencedByEntries(outputPath, [assistantEntry]), false);
  assert.equal(isBashOutputPathReferencedByEntries("/tmp/pi-bash-other.log", [bashEntry]), false);
});

test("validates session ids before resolving session paths", async () => {
  const { isValidSessionId } = await loadSubject();

  assert.equal(isValidSessionId("not-a-session-id"), false);
  assert.equal(isValidSessionId("../../sessions/foo"), false);
  assert.equal(isValidSessionId("550e8400-e29b-41d4-a716-446655440000"), true);
});
