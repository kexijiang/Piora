import type { ToolApprovalLayout } from "@/lib/tool-review-types";

type Fields = Record<string, unknown>;
type ApprovedSource = {
  args: Fields;
  browser?: unknown;
  cwd: string;
  description: string;
  evidence: Fields[];
  source: string;
  tool: string;
};
const knownKeys = new Set(["tool", "source", "description", "args", "cwd", "evidence", "browser"]);
const fields = (value: unknown): value is Fields => !!value && typeof value === "object" && !Array.isArray(value);

/** Only a host-marked confirm can be formatted. Always fall back to the full
 * message on shape/version mismatches. Never parse delimiters out of model prose. */
export function approvalContent(message: string, layout?: ToolApprovalLayout) {
  if (layout?.version !== 1 || !Number.isSafeInteger(layout.contextOffset)) return;
  const index = layout.contextOffset;
  if (index < 2 || index >= message.length || message.slice(index - 2, index) !== "\n\n") return;
  if (layout.reviewer && (typeof layout.reviewer.model !== "string" ||
    !["low", "medium", "high", "critical"].includes(layout.reviewer.risk))) return;
  try {
    const raw: unknown = JSON.parse(message.slice(index));
    if (!fields(raw) || typeof raw.tool !== "string" || raw.tool !== layout.tool ||
      !fields(raw.args) || typeof raw.cwd !== "string" || typeof raw.source !== "string" ||
      typeof raw.description !== "string" || !Array.isArray(raw.evidence) ||
      !raw.evidence.every(file => fields(file) && typeof file.path === "string") ||
      Object.keys(raw).some(key => !knownKeys.has(key))) return;
    // Require the exact serialization emitted by the gate. This also detects
    // duplicate argument names that JSON.parse would otherwise discard.
    if (JSON.stringify(raw, null, 2) !== message.slice(index)) return;
    return {
      data: raw as ApprovedSource, reason: message.slice(0, index - 2),
      reviewer: layout.reviewer,
    };
  } catch { return; }
}

const invisible = /[\p{Bidi_Control}\p{Cf}\p{Cc}\u2028\u2029]/gu;
export function readable(value: unknown) {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? "";
  return text.replace(invisible, char => char === "\n" || char === "\t" ? char :
    "⟨U+" + char.codePointAt(0)!.toString(16).toUpperCase().padStart(4,"0") + "⟩");
}
export function hasHiddenText(value: string) {
  return readable(value) !== value;
}

const reasons = new Map([
  ["Confirm the operation, its target and effects.", "confirm"],
  ["This input has no direct, host-verified user authorization. Confirm the operation manually.", "indirect"],
  ["Authorization contains sensitive values; confirm locally.", "sensitive"],
  ["The complete operation and authorization exceed the review budget. Confirm manually.", "tooLong"],
  ["No review model is selected. Confirm manually.", "noModel"],
  ["Automatic review failed or timed out. The operation has not run; confirm manually.", "timedOut"],
  ["Evidence budget exceeded; confirm the operation manually.", "tooMany"],
  ["Evidence contains credentials; confirm locally without sending those values to the reviewer.", "credentials"],
  ["Required evidence is missing, sensitive, or exceeds the read budget.", "missing"],
  ["Recursive content search may include sensitive files. Confirm the search scope manually.", "recursive"],
  ["The command changes package scope; verify the actual scripts and targets manually.", "scope"],
  ["Deletion requires confirmation of the exact target and recoverability.", "removal"],
  ["The operation target or required evidence could not be verified.", "unverified"],
  ["Arguments contain sensitive data; local confirmation is required.", "redacted"],
  ["The browser target could not be bound to a current page; confirm locally.", "browser"],
]);
export const approvalReason = (value: string) => reasons.get(value);
