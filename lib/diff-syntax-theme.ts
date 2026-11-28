import type { CSSProperties } from "react";

type PrismTheme = Record<string, CSSProperties>;

/**
 * Clean typography base: never override fontSize, fontFamily, lineHeight,
 * padding, margin, or background on pre/code so DiffView inherits the exact
 * user-configured --font-code-family and --code-font-size tokens.
 */
const baseTokenReset: CSSProperties = {
  background: "transparent",
  margin: 0,
  padding: 0,
  textShadow: "none",
  direction: "ltr",
  textAlign: "left",
  whiteSpace: "inherit",
  overflowWrap: "inherit",
  wordSpacing: "normal",
  wordBreak: "normal",
  tabSize: 4,
  hyphens: "none",
};

const fileComment = { color: "var(--file-code-comment)", fontStyle: "italic" } as const;
const fileKeyword = { color: "var(--file-code-keyword)" };
const fileString = { color: "var(--file-code-string)" };
const fileNumber = { color: "var(--file-code-number)" };
const fileType = { color: "var(--file-code-type)" };
const fileFunction = { color: "var(--file-code-function)" };
const fileProperty = { color: "var(--file-code-property)" };
const fileTag = { color: "var(--file-code-tag)" };

// Prism and CodeMirror use the same palette on file surfaces.
export const fileCodeSyntaxTheme: PrismTheme = {
  'pre[class*="language-"]': { ...baseTokenReset, color: "var(--text)" },
  'code[class*="language-"]': { ...baseTokenReset, color: "var(--text)" },
  comment: fileComment,
  prolog: fileComment,
  doctype: fileComment,
  cdata: fileComment,
  keyword: fileKeyword,
  atrule: fileKeyword,
  string: fileString,
  char: fileString,
  regex: fileString,
  "attr-value": fileString,
  number: fileNumber,
  boolean: fileNumber,
  unit: fileNumber,
  namespace: fileType,
  "class-name": fileType,
  "maybe-class-name": fileType,
  function: fileFunction,
  builtin: fileFunction,
  property: fileProperty,
  "attr-name": fileProperty,
  constant: fileProperty,
  tag: fileTag,
  title: fileTag,
  entity: fileString,
  url: { color: "var(--file-code-link)", textDecoration: "underline" },
  bold: { fontWeight: 700 },
  italic: { fontStyle: "italic" },
};

/** JetBrains IntelliJ Light inspired palette for calm, crisp daytime reading. */
export const intellijLightDiffTheme: PrismTheme = {
  'pre[class*="language-"]': { ...baseTokenReset, color: "#1e222a" },
  'code[class*="language-"]': { ...baseTokenReset, color: "#1e222a" },
  comment: { color: "#59636e", fontStyle: "italic" },
  prolog: { color: "#59636e", fontStyle: "italic" },
  doctype: { color: "#59636e", fontStyle: "italic" },
  cdata: { color: "#59636e", fontStyle: "italic" },
  punctuation: { color: "#4b5563" },
  operator: { color: "#4b5563" },
  keyword: { color: "#a22a3e", fontWeight: 500 },
  "keyword.control-flow": { color: "#a22a3e", fontWeight: 500 },
  "keyword.module": { color: "#a22a3e", fontWeight: 500 },
  boolean: { color: "#0033b3", fontWeight: 500 },
  important: { color: "#0033b3", fontWeight: 600 },
  atrule: { color: "#0033b3" },
  "atrule.rule": { color: "#0033b3" },
  string: { color: "#146454" },
  char: { color: "#146454" },
  "attr-value": { color: "#146454" },
  inserted: { color: "#067d17" },
  number: { color: "#1a57aa" },
  unit: { color: "#1a57aa" },
  symbol: { color: "#1a57aa" },
  function: { color: "#6540a1" },
  "function.maybe-class-name": { color: "#6540a1" },
  builtin: { color: "#6540a1" },
  "class-name": { color: "#1d5fa7" },
  "maybe-class-name": { color: "#1d5fa7" },
  namespace: { color: "#1d5fa7" },
  property: { color: "#871094" },
  "attr-name": { color: "#871094" },
  constant: { color: "#871094" },
  variable: { color: "#1e222a" },
  parameter: { color: "#1e222a" },
  tag: { color: "#0033b3" },
  selector: { color: "#0033b3" },
  regex: { color: "#9e4c00" },
  escape: { color: "#9e4c00" },
  entity: { color: "#9e4c00" },
  deleted: { color: "#b42318" },
  bold: { fontWeight: 700 },
  italic: { fontStyle: "italic" },
};

/** JetBrains New UI Dark / Darcula inspired palette for low-glare dark reading. */
export const intellijDarkDiffTheme: PrismTheme = {
  'pre[class*="language-"]': { ...baseTokenReset, color: "#bcbec4" },
  'code[class*="language-"]': { ...baseTokenReset, color: "#bcbec4" },
  comment: { color: "#8b949e", fontStyle: "italic" },
  prolog: { color: "#8b949e", fontStyle: "italic" },
  doctype: { color: "#8b949e", fontStyle: "italic" },
  cdata: { color: "#8b949e", fontStyle: "italic" },
  punctuation: { color: "#9da0a8" },
  operator: { color: "#9da0a8" },
  keyword: { color: "#cf8e6d", fontWeight: 500 },
  "keyword.control-flow": { color: "#cf8e6d", fontWeight: 500 },
  "keyword.module": { color: "#cf8e6d", fontWeight: 500 },
  boolean: { color: "#cf8e6d", fontWeight: 500 },
  important: { color: "#cf8e6d", fontWeight: 600 },
  atrule: { color: "#cf8e6d" },
  "atrule.rule": { color: "#cf8e6d" },
  string: { color: "#7ee787" },
  char: { color: "#7ee787" },
  "attr-value": { color: "#7ee787" },
  inserted: { color: "#7ee787" },
  number: { color: "#2aacb8" },
  unit: { color: "#2aacb8" },
  symbol: { color: "#2aacb8" },
  function: { color: "#56a8f5" },
  "function.maybe-class-name": { color: "#56a8f5" },
  builtin: { color: "#56a8f5" },
  "class-name": { color: "#6fafbd" },
  "maybe-class-name": { color: "#6fafbd" },
  namespace: { color: "#6fafbd" },
  property: { color: "#c77dbb" },
  "attr-name": { color: "#c77dbb" },
  constant: { color: "#c77dbb" },
  variable: { color: "#bcbec4" },
  parameter: { color: "#bcbec4" },
  tag: { color: "#d5b778" },
  selector: { color: "#d5b778" },
  regex: { color: "#e0bb65" },
  escape: { color: "#e0bb65" },
  entity: { color: "#e0bb65" },
  deleted: { color: "#f75464" },
  bold: { fontWeight: 700 },
  italic: { fontStyle: "italic" },
};
