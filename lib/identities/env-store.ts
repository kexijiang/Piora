import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import lockfile from "proper-lockfile";
import { writePrivateFileAtomicSync } from "../atomic-file";
import { getRuntimeAgentDataDirectory } from "../runtime-home";
import { projectKey } from "./memory";
import { IdentityError } from "./store";

export type EnvScope = "identity" | "workspace";

export interface StoredEnvEntry {
  key: string;
  value: string;
  secret: boolean;
  enabled: boolean;
  description?: string;
  updatedAt: number;
}

export interface MaskedEnvEntry {
  key: string;
  value: string;
  maskedValue: string;
  hasValue: boolean;
  secret: boolean;
  enabled: boolean;
  description?: string;
  updatedAt: number;
}

export interface EnvEntryInput {
  key: string;
  value?: string;
  secret?: boolean;
  enabled?: boolean;
  description?: string;
  keepExistingSecret?: boolean;
}

export interface EffectiveEnvPreviewItem {
  key: string;
  source: EnvScope;
  secret: boolean;
  maskedValue: string;
  expanded: boolean;
}

export interface ResolvedSessionEnv {
  overrides: Record<string, string>;
  merged: NodeJS.ProcessEnv;
  secrets: string[];
  effective: EffectiveEnvPreviewItem[];
}

interface EnvStoreData {
  version: 1;
  identities: Record<string, StoredEnvEntry[]>;
  workspaces: Record<string, StoredEnvEntry[]>;
}

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const MAX_ENTRIES_PER_SCOPE = 100;
const MAX_VALUE_LENGTH = 16_384;
const MAX_DESCRIPTION_LENGTH = 160;
const REDACTED_PLACEHOLDER = "<REDACTED>";
const MASKED_DISPLAY = "••••••••";
const SENSITIVE_KEY_PATTERN = /(?:^|_)(?:key|token|secret|password|passwd|pwd|credential|auth|cookie|private|signature|cert)(?:$|_)/i;
const RESERVED_KEYS = new Set(["PIORA_DESKTOP_AUTH_TOKEN"]);

export const envStoreFile = () => join(getRuntimeAgentDataDirectory(), "piora", "identities", "env.json");

function emptyStore(): EnvStoreData {
  return { version: 1, identities: {}, workspaces: {} };
}

export function isSensitiveEnvKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key);
}

export function maskEnvValue(value: string): string {
  return value.length > 0 ? MASKED_DISPLAY : "";
}

function normalizeLookupKey(key: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? key.toUpperCase() : key;
}

function normalizeScopeTarget(scope: EnvScope, target: string): string {
  const trimmed = target.trim();
  if (!trimmed) throw new IdentityError(scope === "identity" ? "缺少智能体标识。" : "缺少工作区路径。");
  return scope === "workspace" ? projectKey(trimmed) : trimmed;
}

function validateEnvKey(raw: unknown): string {
  const key = typeof raw === "string" ? raw.trim() : "";
  if (!ENV_KEY_PATTERN.test(key)) {
    throw new IdentityError(`无效的环境变量名「${key || "(空)"}」：仅允许字母、数字和下划线，且不能以数字开头。`);
  }
  if (RESERVED_KEYS.has(key.toUpperCase())) {
    throw new IdentityError(`环境变量「${key}」为系统保留字段，不允许覆盖。`);
  }
  return key;
}

function validateEnvValue(raw: unknown): string {
  if (raw == null) return "";
  if (typeof raw !== "string") throw new IdentityError("环境变量值必须是文本。");
  if (raw.length > MAX_VALUE_LENGTH) throw new IdentityError(`环境变量值超过最大长度（${MAX_VALUE_LENGTH} 字符）。`);
  if (raw.includes("\0")) throw new IdentityError("环境变量值不能包含空字符。");
  return raw;
}

function validateDescription(raw: unknown): string | undefined {
  if (raw == null) return undefined;
  if (typeof raw !== "string") throw new IdentityError("备注必须是文本。");
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > MAX_DESCRIPTION_LENGTH || /[\r\n\0]/.test(trimmed)) {
    throw new IdentityError(`备注需为单行且不超过 ${MAX_DESCRIPTION_LENGTH} 个字符。`);
  }
  return trimmed;
}

export function readEnvStore(): EnvStoreData {
  const file = envStoreFile();
  if (!existsSync(file)) return emptyStore();
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<EnvStoreData>;
    if (
      parsed?.version === 1
      && parsed.identities && typeof parsed.identities === "object" && !Array.isArray(parsed.identities)
      && parsed.workspaces && typeof parsed.workspaces === "object" && !Array.isArray(parsed.workspaces)
    ) {
      return {
        version: 1,
        identities: parsed.identities,
        workspaces: parsed.workspaces,
      };
    }
  } catch {
    // Never leak file contents or secrets in error details.
  }
  throw new IdentityError("环境变量配置无法读取，请检查数据文件。", 500);
}

function changeEnvStore<T>(mutate: (data: EnvStoreData) => T): T {
  const file = envStoreFile();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const release = lockfile.lockSync(file, { realpath: false, stale: 30_000 });
  try {
    const data = readEnvStore();
    const result = mutate(data);
    writePrivateFileAtomicSync(file, JSON.stringify(data));
    return result;
  } finally {
    release();
  }
}

function getBucket(data: EnvStoreData, scope: EnvScope): Record<string, StoredEnvEntry[]> {
  return scope === "identity" ? data.identities : data.workspaces;
}

export function maskEntry(entry: StoredEnvEntry): MaskedEnvEntry {
  return {
    key: entry.key,
    value: entry.secret ? "" : entry.value,
    maskedValue: entry.secret ? maskEnvValue(entry.value) : entry.value,
    hasValue: entry.value.length > 0,
    secret: entry.secret,
    enabled: entry.enabled,
    ...(entry.description ? { description: entry.description } : {}),
    updatedAt: entry.updatedAt,
  };
}

export function readScopeEntries(scope: EnvScope, target: string): StoredEnvEntry[] {
  if (!existsSync(envStoreFile())) return [];
  const normalizedTarget = normalizeScopeTarget(scope, target);
  const data = readEnvStore();
  const entries = getBucket(data, scope)[normalizedTarget];
  return Array.isArray(entries) ? entries.map((entry) => ({ ...entry })) : [];
}

export function readMaskedScopeEntries(scope: EnvScope, target: string): MaskedEnvEntry[] {
  return readScopeEntries(scope, target).map(maskEntry);
}

export function saveScopeEntries(
  scope: EnvScope,
  target: string,
  inputs: unknown,
  platform: NodeJS.Platform = process.platform,
): MaskedEnvEntry[] {
  if (!Array.isArray(inputs)) throw new IdentityError("环境变量列表格式无效。");
  if (inputs.length > MAX_ENTRIES_PER_SCOPE) {
    throw new IdentityError(`单个范围最多配置 ${MAX_ENTRIES_PER_SCOPE} 项环境变量。`);
  }
  const normalizedTarget = normalizeScopeTarget(scope, target);
  return changeEnvStore((data) => {
    const bucket = getBucket(data, scope);
    const previous = bucket[normalizedTarget] ?? [];
    const previousByKey = new Map<string, StoredEnvEntry>();
    for (const entry of previous) {
      previousByKey.set(normalizeLookupKey(entry.key, platform), entry);
    }

    const seen = new Set<string>();
    const now = Date.now();
    const next: StoredEnvEntry[] = [];
    for (const rawItem of inputs) {
      if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
        throw new IdentityError("环境变量条目格式无效。");
      }
      const item = rawItem as EnvEntryInput;
      const key = validateEnvKey(item.key);
      const normKey = normalizeLookupKey(key, platform);
      if (seen.has(normKey)) {
        throw new IdentityError(`环境变量「${key}」重复定义。`);
      }
      seen.add(normKey);
      const prev = previousByKey.get(normKey);
      const secret = typeof item.secret === "boolean" ? item.secret : Boolean(prev?.secret);
      const enabled = item.enabled !== false;
      const description = validateDescription(item.description);
      const keepSecret = Boolean(item.keepExistingSecret && prev);
      const value = keepSecret ? prev!.value : validateEnvValue(item.value);
      const unchanged = prev
        && prev.key === key
        && prev.value === value
        && prev.secret === secret
        && prev.enabled === enabled
        && prev.description === description;
      next.push({
        key,
        value,
        secret,
        enabled,
        ...(description ? { description } : {}),
        updatedAt: unchanged ? prev.updatedAt : now,
      });
    }

    if (next.length === 0) delete bucket[normalizedTarget];
    else bucket[normalizedTarget] = next;
    return next.map(maskEntry);
  });
}

export function revealScopeEntry(
  scope: EnvScope,
  target: string,
  key: string,
  platform: NodeJS.Platform = process.platform,
): { key: string; value: string } {
  const validKey = validateEnvKey(key);
  const norm = normalizeLookupKey(validKey, platform);
  const found = readScopeEntries(scope, target).find(
    (entry) => normalizeLookupKey(entry.key, platform) === norm,
  );
  if (!found) throw new IdentityError("找不到该环境变量。", 404);
  return { key: found.key, value: found.value };
}

export function deleteIdentityEnv(identityId: string): boolean {
  if (!existsSync(envStoreFile())) return false;
  return changeEnvStore((data) => {
    if (!(identityId in data.identities)) return false;
    delete data.identities[identityId];
    return true;
  });
}

/**
 * Expands ${VAR}, $VAR, $ENV:VAR (and $$ -> $) using a lookup function.
 * Never executes commands or subshells.
 */
export function expandEnvTemplate(
  template: string,
  lookup: (name: string) => { value: string; secret: boolean } | undefined,
): { value: string; expanded: boolean; referencedSecret: boolean } {
  let expanded = false;
  let referencedSecret = false;
  const pattern = /\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$(?:ENV|env):([A-Za-z_][A-Za-z0-9_]*)|\$([A-Za-z_][A-Za-z0-9_]*)/g;
  const value = template.replace(pattern, (match, braced?: string, psEnv?: string, plain?: string) => {
    if (match === "$$") {
      expanded = true;
      return "$";
    }
    const name = braced ?? psEnv ?? plain;
    if (!name) return match;
    expanded = true;
    const hit = lookup(name);
    if (!hit) return "";
    if (hit.secret) referencedSecret = true;
    return hit.value;
  });
  return { value, expanded, referencedSecret };
}

interface EnvLayerSlot {
  key: string;
  value: string;
  secret: boolean;
  source: "system" | EnvScope;
  expanded: boolean;
}

function applyLayer(
  lower: Map<string, EnvLayerSlot>,
  entries: StoredEnvEntry[],
  scope: EnvScope,
  platform: NodeJS.Platform,
): Map<string, EnvLayerSlot> {
  const enabledEntries = entries.filter((entry) => entry.enabled);
  const rawByNorm = new Map<string, StoredEnvEntry>();
  for (const entry of enabledEntries) {
    rawByNorm.set(normalizeLookupKey(entry.key, platform), entry);
  }

  const resolved = new Map<string, EnvLayerSlot>();
  const visiting = new Set<string>();

  const resolveKeyInLayer = (normKey: string): EnvLayerSlot | undefined => {
    if (resolved.has(normKey)) return resolved.get(normKey);
    const entry = rawByNorm.get(normKey);
    if (!entry) return lower.get(normKey);
    if (visiting.has(normKey)) return lower.get(normKey);

    visiting.add(normKey);
    try {
      const result = expandEnvTemplate(entry.value, (refName) => {
        const refNorm = normalizeLookupKey(refName, platform);
        // Self-reference (e.g. PATH=$PATH:/custom) reads from lower layers.
        const slot = refNorm === normKey ? lower.get(refNorm) : resolveKeyInLayer(refNorm);
        return slot ? { value: slot.value, secret: slot.secret } : undefined;
      });
      const slot: EnvLayerSlot = {
        key: entry.key,
        value: result.value,
        secret: entry.secret || result.referencedSecret,
        source: scope,
        expanded: result.expanded,
      };
      resolved.set(normKey, slot);
      return slot;
    } finally {
      visiting.delete(normKey);
    }
  };

  for (const normKey of rawByNorm.keys()) {
    resolveKeyInLayer(normKey);
  }

  const next = new Map(lower);
  for (const [normKey, slot] of resolved) {
    next.set(normKey, slot);
  }
  return next;
}

export function mergeProcessEnv(
  baseEnv: NodeJS.ProcessEnv,
  overrides: Record<string, string>,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  if (platform !== "win32") {
    return { ...baseEnv, ...overrides };
  }
  const merged: NodeJS.ProcessEnv = { ...baseEnv };
  const existingByUpper = new Map<string, string>();
  for (const key of Object.keys(merged)) {
    existingByUpper.set(key.toUpperCase(), key);
  }
  for (const [key, value] of Object.entries(overrides)) {
    const existing = existingByUpper.get(key.toUpperCase());
    if (existing && existing !== key) delete merged[existing];
    merged[key] = value;
    existingByUpper.set(key.toUpperCase(), key);
  }
  return merged;
}

/**
 * Resolves effective environment variables with precedence:
 *   identity > workspace > system (baseEnv)
 */
export function resolveEffectiveEnv(options: {
  identityId?: string;
  projectRoot?: string;
  baseEnv?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}): ResolvedSessionEnv {
  const platform = options.platform ?? process.platform;
  const baseEnv = options.baseEnv ?? process.env;
  const data = existsSync(envStoreFile()) ? readEnvStore() : emptyStore();
  const workspaceKey = options.projectRoot ? projectKey(options.projectRoot) : "";
  const workspaceEntries = workspaceKey ? (data.workspaces[workspaceKey] ?? []) : [];
  const identityEntries = options.identityId ? (data.identities[options.identityId] ?? []) : [];

  if (!workspaceEntries.length && !identityEntries.length) {
    return { overrides: {}, merged: { ...baseEnv }, secrets: [], effective: [] };
  }

  const baseLayer = new Map<string, EnvLayerSlot>();
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    baseLayer.set(normalizeLookupKey(key, platform), {
      key,
      value,
      secret: false,
      source: "system",
      expanded: false,
    });
  }

  const afterWorkspace = applyLayer(baseLayer, workspaceEntries, "workspace", platform);
  const afterIdentity = applyLayer(afterWorkspace, identityEntries, "identity", platform);

  const overrides: Record<string, string> = {};
  const secretSet = new Set<string>();
  const effective: EffectiveEnvPreviewItem[] = [];

  for (const slot of afterIdentity.values()) {
    if (slot.source === "system") continue;
    overrides[slot.key] = slot.value;
    if (slot.secret && slot.value.length >= 4) secretSet.add(slot.value);
    effective.push({
      key: slot.key,
      source: slot.source,
      secret: slot.secret,
      maskedValue: slot.secret ? maskEnvValue(slot.value) : slot.value,
      expanded: slot.expanded,
    });
  }

  // Also include raw secret values from enabled entries in case a template used them partially.
  for (const entry of [...workspaceEntries, ...identityEntries]) {
    if (entry.enabled && entry.secret && entry.value.length >= 4) secretSet.add(entry.value);
  }

  effective.sort((a, b) => a.key.localeCompare(b.key));

  return {
    overrides,
    merged: mergeProcessEnv(baseEnv, overrides, platform),
    secrets: [...secretSet].sort((a, b) => b.length - a.length),
    effective,
  };
}

export function listSystemEnvKeys(baseEnv: NodeJS.ProcessEnv = process.env): Array<{ key: string; sensitive: boolean }> {
  return Object.keys(baseEnv)
    .filter((key) => ENV_KEY_PATTERN.test(key) && !RESERVED_KEYS.has(key.toUpperCase()) && baseEnv[key] !== undefined)
    .sort((a, b) => a.localeCompare(b))
    .map((key) => ({ key, sensitive: isSensitiveEnvKey(key) }));
}

export function importSystemEnvKeys(
  scope: EnvScope,
  target: string,
  keys: unknown,
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): { entries: MaskedEnvEntry[]; importedCount: number } {
  if (!Array.isArray(keys) || keys.length === 0) throw new IdentityError("请选择要导入的系统环境变量。");
  const normalizedTarget = normalizeScopeTarget(scope, target);
  const baseLookup = new Map<string, { key: string; value: string }>();
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value !== undefined) baseLookup.set(normalizeLookupKey(key, platform), { key, value });
  }

  return changeEnvStore((data) => {
    const bucket = getBucket(data, scope);
    const existing = [...(bucket[normalizedTarget] ?? [])];
    const indexByNorm = new Map<string, number>();
    existing.forEach((entry, index) => indexByNorm.set(normalizeLookupKey(entry.key, platform), index));
    let importedCount = 0;
    const now = Date.now();
    for (const rawKey of keys) {
      const validKey = validateEnvKey(rawKey);
      const norm = normalizeLookupKey(validKey, platform);
      const hit = baseLookup.get(norm);
      if (!hit) continue;
      const value = validateEnvValue(hit.value);
      const secret = isSensitiveEnvKey(validKey);
      const prevIdx = indexByNorm.get(norm);
      if (prevIdx !== undefined) {
        existing[prevIdx] = {
          ...existing[prevIdx],
          key: validKey,
          value,
          secret: existing[prevIdx].secret || secret,
          enabled: true,
          updatedAt: now,
        };
      } else {
        if (existing.length >= MAX_ENTRIES_PER_SCOPE) {
          throw new IdentityError(`单个范围最多配置 ${MAX_ENTRIES_PER_SCOPE} 项环境变量。`);
        }
        indexByNorm.set(norm, existing.length);
        existing.push({ key: validKey, value, secret, enabled: true, updatedAt: now });
      }
      importedCount += 1;
    }
    bucket[normalizedTarget] = existing;
    return { entries: existing.map(maskEntry), importedCount };
  });
}

export function exportScopeEnvRedacted(
  scope: EnvScope,
  target: string,
  format: "json" | "dotenv" = "dotenv",
): string {
  const entries = readScopeEntries(scope, target);
  if (format === "json") {
    return JSON.stringify({
      version: 1,
      redacted: true,
      entries: entries.map((entry) => ({
        key: entry.key,
        value: entry.secret ? REDACTED_PLACEHOLDER : entry.value,
        secret: entry.secret,
        enabled: entry.enabled,
        ...(entry.description ? { description: entry.description } : {}),
      })),
    }, null, 2);
  }
  const lines = [
    "# Piora environment export (secret values are redacted)",
    ...entries.map((entry) => {
      const prefix = entry.enabled ? "" : "# ";
      const rawValue = entry.secret ? REDACTED_PLACEHOLDER : entry.value;
      const serialized = /[\s#"'\r\n\\]/.test(rawValue) ? JSON.stringify(rawValue) : rawValue;
      return `${prefix}${entry.key}=${serialized}`;
    }),
  ];
  return lines.join("\n") + "\n";
}

function parseDotenvText(content: string): EnvEntryInput[] {
  const items: EnvEntryInput[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const withoutExport = trimmed.startsWith("export ") ? trimmed.slice(7).trim() : trimmed;
    const eq = withoutExport.indexOf("=");
    if (eq <= 0) continue;
    const key = withoutExport.slice(0, eq).trim();
    let value = withoutExport.slice(eq + 1).trim();
    if (value.startsWith("\"") && value.endsWith("\"") && value.length >= 2) {
      try { value = JSON.parse(value); } catch { value = value.slice(1, -1); }
    } else if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
      value = value.slice(1, -1);
    }
    items.push({ key, value, secret: isSensitiveEnvKey(key), enabled: true });
  }
  return items;
}

export function importScopeEnvText(
  scope: EnvScope,
  target: string,
  content: string,
  format: "auto" | "json" | "dotenv" = "auto",
  platform: NodeJS.Platform = process.platform,
): { entries: MaskedEnvEntry[]; importedCount: number; skippedRedactedCount: number } {
  if (typeof content !== "string" || !content.trim()) {
    throw new IdentityError("请输入要导入的环境变量内容。");
  }
  let parsed: EnvEntryInput[] = [];
  const trimmed = content.trim();
  const useJson = format === "json" || (format === "auto" && (trimmed.startsWith("{") || trimmed.startsWith("[")));
  if (useJson) {
    let raw: unknown;
    try { raw = JSON.parse(trimmed); } catch { throw new IdentityError("JSON 格式无效，请检查后重试。"); }
    const list = Array.isArray(raw)
      ? raw
      : raw && typeof raw === "object" && "entries" in raw && Array.isArray((raw as { entries: unknown }).entries)
        ? (raw as { entries: unknown[] }).entries
        : raw && typeof raw === "object"
          ? Object.entries(raw as Record<string, unknown>).map(([key, value]) => ({
            key,
            value: typeof value === "string" ? value : String(value ?? ""),
            secret: isSensitiveEnvKey(key),
            enabled: true,
          }))
          : null;
    if (!list) throw new IdentityError("JSON 格式不受支持。");
    parsed = list.map((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) throw new IdentityError("JSON 条目格式无效。");
      const record = item as EnvEntryInput;
      return {
        key: String(record.key ?? ""),
        value: typeof record.value === "string" ? record.value : "",
        secret: typeof record.secret === "boolean" ? record.secret : isSensitiveEnvKey(String(record.key ?? "")),
        enabled: record.enabled !== false,
        description: typeof record.description === "string" ? record.description : undefined,
      };
    });
  } else {
    parsed = parseDotenvText(trimmed);
  }

  if (parsed.length === 0) throw new IdentityError("未解析到任何有效环境变量条目。");

  const normalizedTarget = normalizeScopeTarget(scope, target);
  return changeEnvStore((data) => {
    const bucket = getBucket(data, scope);
    const existing = [...(bucket[normalizedTarget] ?? [])];
    const indexByNorm = new Map<string, number>();
    existing.forEach((entry, index) => indexByNorm.set(normalizeLookupKey(entry.key, platform), index));
    const now = Date.now();
    let importedCount = 0;
    let skippedRedactedCount = 0;

    for (const item of parsed) {
      const key = validateEnvKey(item.key);
      const norm = normalizeLookupKey(key, platform);
      const description = validateDescription(item.description);
      const isRedacted = item.value === REDACTED_PLACEHOLDER || item.value === MASKED_DISPLAY;
      const prevIdx = indexByNorm.get(norm);
      if (isRedacted) {
        skippedRedactedCount += 1;
        if (prevIdx === undefined) {
          if (existing.length >= MAX_ENTRIES_PER_SCOPE) {
            throw new IdentityError(`单个范围最多配置 ${MAX_ENTRIES_PER_SCOPE} 项环境变量。`);
          }
          indexByNorm.set(norm, existing.length);
          existing.push({
            key,
            value: "",
            secret: true,
            enabled: item.enabled !== false,
            ...(description ? { description } : {}),
            updatedAt: now,
          });
        }
        continue;
      }
      const value = validateEnvValue(item.value);
      const secret = Boolean(item.secret);
      if (prevIdx !== undefined) {
        existing[prevIdx] = {
          key,
          value,
          secret: existing[prevIdx].secret || secret,
          enabled: item.enabled !== false,
          ...(description ? { description } : {}),
          updatedAt: now,
        };
      } else {
        if (existing.length >= MAX_ENTRIES_PER_SCOPE) {
          throw new IdentityError(`单个范围最多配置 ${MAX_ENTRIES_PER_SCOPE} 项环境变量。`);
        }
        indexByNorm.set(norm, existing.length);
        existing.push({
          key,
          value,
          secret,
          enabled: item.enabled !== false,
          ...(description ? { description } : {}),
          updatedAt: now,
        });
      }
      importedCount += 1;
    }

    bucket[normalizedTarget] = existing;
    return { entries: existing.map(maskEntry), importedCount, skippedRedactedCount };
  });
}
