import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { parseLongMarkdown } = await jiti.import("./long-markdown.ts");

test("numeric ranges across inline bold do not create a strikethrough in chat", () => {
  const source = "- `2026-12\\`：12-1~12，另发现 **12-4、12-7~12-12 已存在**（可能是预建模板），~~已删除~~";
  for (const fileReferences of [false, true]) {
    const [section] = parseLongMarkdown(source, fileReferences);
    const [list] = JSON.parse(section.tree);
    const inline = list.children.find(node => node.tagName === "li").children;
    const strong = inline.find(node => node.tagName === "strong");
    assert.equal(strong?.children[0].value, "12-4、12-7~12-12 已存在");
    assert.equal(strong.properties.dataEmphasisColor, 0);
    assert.ok(inline.some(node => node.value?.includes("12-1~12")));
    assert.deepEqual(inline.filter(node => node.tagName === "del").map(node => node.children[0].value), ["已删除"]);
  }
});

test("long assistant Markdown preserves code block offsets across worker chunks", () => {
  const filler = Array.from({ length: 34 }, (_, index) => `Paragraph ${index}\n\nText ${index}`).join("\n\n");
  const source = `${filler}\n\n\`\`\`html\n<!doctype html><h1>First</h1>\n\`\`\`\n\n${filler}\n\n\`\`\`htm\n<!doctype html><h1>Second</h1>\n\`\`\``;
  const chunks = parseLongMarkdown(source, false);
  const codeBlocks = [];
  const visit = (node, chunkIndex) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach((child) => visit(child, chunkIndex));
      return;
    }
    if (node.tagName === "code") codeBlocks.push({ node, chunkIndex });
    if (Array.isArray(node.children)) node.children.forEach((child) => visit(child, chunkIndex));
  };
  chunks.forEach(({ tree }, chunkIndex) => visit(JSON.parse(tree), chunkIndex));

  assert.ok(chunks.length > 1);
  assert.equal(codeBlocks.length, 2);
  assert.ok(codeBlocks.every(({ node }) => typeof node.position?.start?.offset === "number"));
  assert.notEqual(codeBlocks[0].node.position.start.offset, codeBlocks[1].node.position.start.offset);
  assert.notEqual(codeBlocks[0].chunkIndex, codeBlocks[1].chunkIndex);
});
