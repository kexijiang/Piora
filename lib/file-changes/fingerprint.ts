import fs from "node:fs/promises";
import {
  computeRunFileFingerprint, decodeRunTextDetailed, MAX_RUN_TEXT_FILE_BYTES,
  MAX_RUN_TEXT_SNAPSHOT_BYTES, readVerifiedWorkspaceFile, type DecodedRunText,
} from "./run-patch";
import type { CapturedWorkspaceRoot } from "./workspace-file";

const MAX_HASH_BYTES = 128 * 1024 * 1024;
const MAX_SINGLE_FILE_BYTES = 20 * 1024 * 1024;

export interface UncheckedPath {
  path: string;
  reason: "not_a_file" | "too_large" | "budget_exhausted" | "read_failed" | "scan_limit";
}

export function markUnchecked(budget: FingerprintBudget, key: string, reason: UncheckedPath["reason"]) {
  budget.partial = true;
  budget.uncheckedReasons.set(key, reason);
  return "unchecked";
}

type NonTextReason = "binary" | "too_large";

export interface FingerprintBudget {
  uncheckedReasons: Map<string, UncheckedPath["reason"]>;
  remaining: number;
  textRemaining: number;
  nonTextReasons: Map<string, NonTextReason>;
  partial: boolean;
}

export function createFingerprintBudget(partial = false): FingerprintBudget {
  return { remaining: MAX_HASH_BYTES, textRemaining: MAX_RUN_TEXT_SNAPSHOT_BYTES, nonTextReasons: new Map(), uncheckedReasons: new Map(), partial };
}

export async function fingerprint(
  root: CapturedWorkspaceRoot,
  file: string,
  key: string,
  budget: FingerprintBudget,
  texts: Map<string, DecodedRunText>,
  gitHash?: "sha1" | "sha256",
  skipTextIfVersionEquals?: string,
): Promise<string> {
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile()) return markUnchecked(budget, key, "not_a_file");
    const maxBytes = Math.min(MAX_SINGLE_FILE_BYTES, budget.remaining);
    const verified = await readVerifiedWorkspaceFile(root, file, { maxBytes });
    if (!verified.ok) {
      if (verified.reason !== "too_large") return markUnchecked(budget, key, "read_failed");
      if (verified.size > MAX_RUN_TEXT_FILE_BYTES) budget.nonTextReasons.set(key, "too_large");
      return markUnchecked(budget, key, verified.size > MAX_SINGLE_FILE_BYTES ? "too_large" : "budget_exhausted");
    }
    const { data } = verified;
    budget.remaining -= data.length;
    const version = computeRunFileFingerprint(data, gitHash);
    if (data.length > MAX_RUN_TEXT_FILE_BYTES) {
      budget.nonTextReasons.set(key, "too_large");
    } else if (version !== skipTextIfVersionEquals && data.length <= budget.textRemaining) {
      const decoded = decodeRunTextDetailed(data);
      if (decoded.ok) {
        budget.textRemaining -= data.length;
        texts.set(key, { text: decoded.text, encoding: decoded.encoding, lineEnding: decoded.lineEnding });
      } else if (decoded.reason === "binary") {
        budget.nonTextReasons.set(key, decoded.reason);
      }
    }
    return version;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return "missing";
    return markUnchecked(budget, key, "read_failed");
  }
}
