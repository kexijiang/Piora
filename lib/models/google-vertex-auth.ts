import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { getAgentDir, type ModelRuntime } from "@earendil-works/pi-coding-agent";

export const GOOGLE_VERTEX_PROVIDER_ID = "google-vertex";
export const GCP_VERTEX_CREDENTIALS_MARKER = "gcp-vertex-credentials";
export const DEFAULT_GOOGLE_VERTEX_LOCATION = "global";
export const DEFAULT_VERTEX_ADC_PATH = "~/.config/gcloud/application_default_credentials.json";
export const GOOGLE_VERTEX_LOCATION_PRESETS = [
  "global",
  "us-central1",
  "us-east5",
  "europe-west4",
  "asia-northeast1",
] as const;

export type GoogleVertexAuthMethod = "api-key" | "adc" | "service-account";

export interface StoredGoogleVertexCredential {
  key?: string;
  env?: Record<string, string>;
}

export interface GoogleVertexConfigSummary {
  method: GoogleVertexAuthMethod;
  project: string;
  location: string;
  credentialsPath: string;
  inferredProject?: string;
  envProject?: string;
  envLocation?: string;
  envCredentialsPath?: string;
  hasStoredKey: boolean;
  hasLegacyMarkerKey: boolean;
  defaultAdcExists: boolean;
}

export interface GoogleVertexAuthInput {
  method?: unknown;
  apiKey?: unknown;
  project?: unknown;
  location?: unknown;
  credentialsPath?: unknown;
}

export type NormalizedGoogleVertexSubmission =
  | { method: "api-key"; apiKey: string }
  | { method: "adc"; project: string; location: string }
  | { method: "service-account"; project: string; location: string; credentialsPath: string };

const MAX_CREDENTIALS_JSON_BYTES = 1024 * 1024;
const VERTEX_COMPAT_INSTALLED = Symbol.for("piora.models.google-vertex-compat");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function trimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function isPlaceholderApiKey(value: string): boolean {
  return value === GCP_VERTEX_CREDENTIALS_MARKER || /^<[^>]+>$/.test(value);
}

export function expandVertexPath(
  filePath: string,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const trimmed = filePath.trim();
  if (!trimmed) return "";
  const home = environment.HOME?.trim() || environment.USERPROFILE?.trim() || homedir();
  if (trimmed === "~") return home;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return join(home, trimmed.slice(2));
  }
  return trimmed;
}

function resolveReadableFile(
  filePath: string,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  const expanded = expandVertexPath(filePath, environment);
  if (!expanded) return undefined;
  const candidate = isAbsolute(expanded) ? expanded : resolve(expanded);
  try {
    const stats = statSync(candidate);
    if (!stats.isFile() || stats.size > MAX_CREDENTIALS_JSON_BYTES) return undefined;
    return candidate;
  } catch {
    return undefined;
  }
}

/**
 * Safely extracts `project_id` or `quota_project_id` from a Google service
 * account or Application Default Credentials JSON file without exposing secrets.
 */
export function inferVertexProjectFromCredentialsFile(
  filePath: string,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  const resolvedPath = resolveReadableFile(filePath, environment);
  if (!resolvedPath) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(resolvedPath, "utf8").replace(/^\uFEFF/, ""));
    if (!isRecord(parsed)) return undefined;
    const projectId = trimmedString(parsed.project_id) || trimmedString(parsed.quota_project_id);
    return projectId || undefined;
  } catch {
    return undefined;
  }
}

export function readStoredGoogleVertexCredential(
  authPath = join(getAgentDir(), "auth.json"),
): StoredGoogleVertexCredential | undefined {
  if (!existsSync(authPath)) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(authPath, "utf8").replace(/^\uFEFF/, ""));
    if (!isRecord(parsed)) return undefined;
    const entry = parsed[GOOGLE_VERTEX_PROVIDER_ID];
    if (!isRecord(entry) || entry.type !== "api_key") return undefined;

    const key = trimmedString(entry.key) || undefined;
    let env: Record<string, string> | undefined;
    if (isRecord(entry.env)) {
      const normalizedEnv: Record<string, string> = {};
      for (const [name, value] of Object.entries(entry.env)) {
        const trimmed = trimmedString(value);
        if (trimmed) normalizedEnv[name] = trimmed;
      }
      if (Object.keys(normalizedEnv).length > 0) env = normalizedEnv;
    }
    return { ...(key ? { key } : {}), ...(env ? { env } : {}) };
  } catch {
    return undefined;
  }
}

export function readGoogleVertexConfigSummary(options?: {
  authPath?: string;
  environment?: Readonly<Record<string, string | undefined>>;
}): GoogleVertexConfigSummary {
  const environment = options?.environment ?? process.env;
  const stored = readStoredGoogleVertexCredential(options?.authPath);
  const storedEnv = stored?.env ?? {};

  const envProject = trimmedString(environment.GOOGLE_CLOUD_PROJECT) || trimmedString(environment.GCLOUD_PROJECT) || undefined;
  const envLocation = trimmedString(environment.GOOGLE_CLOUD_LOCATION) || undefined;
  const envCredentialsPath = trimmedString(environment.GOOGLE_APPLICATION_CREDENTIALS) || undefined;

  const storedProject = trimmedString(storedEnv.GOOGLE_CLOUD_PROJECT) || trimmedString(storedEnv.GCLOUD_PROJECT);
  const storedLocation = trimmedString(storedEnv.GOOGLE_CLOUD_LOCATION);
  const storedCredentialsPath = trimmedString(storedEnv.GOOGLE_APPLICATION_CREDENTIALS);

  const hasLegacyMarkerKey = Boolean(stored?.key && isPlaceholderApiKey(stored.key));
  const hasStoredKey = Boolean(stored?.key && !hasLegacyMarkerKey);
  const defaultAdcExists = Boolean(resolveReadableFile(DEFAULT_VERTEX_ADC_PATH, environment));

  const effectiveCredentialsPath = storedCredentialsPath || envCredentialsPath || "";
  const inferredProject = effectiveCredentialsPath
    ? inferVertexProjectFromCredentialsFile(effectiveCredentialsPath, environment)
    : inferVertexProjectFromCredentialsFile(DEFAULT_VERTEX_ADC_PATH, environment);

  let method: GoogleVertexAuthMethod;
  if (storedCredentialsPath) {
    method = "service-account";
  } else if (storedProject || storedLocation || hasLegacyMarkerKey) {
    method = "adc";
  } else if (hasStoredKey) {
    method = "api-key";
  } else if (envCredentialsPath) {
    method = "service-account";
  } else if (envProject || envLocation || defaultAdcExists) {
    method = "adc";
  } else {
    method = "api-key";
  }

  return {
    method,
    project: storedProject || envProject || "",
    location: storedLocation || envLocation || DEFAULT_GOOGLE_VERTEX_LOCATION,
    credentialsPath: effectiveCredentialsPath,
    ...(inferredProject ? { inferredProject } : {}),
    ...(envProject ? { envProject } : {}),
    ...(envLocation ? { envLocation } : {}),
    ...(envCredentialsPath ? { envCredentialsPath } : {}),
    hasStoredKey,
    hasLegacyMarkerKey,
    defaultAdcExists,
  };
}

/**
 * Computes the supplemental Vertex env overlay from stored `auth.json`
 * credential `env` and service-account/ADC JSON `project_id` inference.
 *
 * Pi's built-in `google-vertex` auth resolver drops `credential.env` whenever
 * `credential.key` is populated (for example the legacy `gcp-vertex-credentials`
 * marker), and `@earendil-works/pi-ai`'s `resolveProject` does not fall back to
 * `project_id` inside the service account JSON. Overlaying these values keeps
 * credential-level `env` and ADC project inference working across both chat and
 * connection tests without mutating `process.env`.
 */
export function resolveGoogleVertexEnvOverlay(options?: {
  authPath?: string;
  requestEnv?: Readonly<Record<string, string | undefined>>;
  environment?: Readonly<Record<string, string | undefined>>;
}): Record<string, string> | undefined {
  const environment = options?.environment ?? process.env;
  const requestEnv = options?.requestEnv ?? {};
  const stored = readStoredGoogleVertexCredential(options?.authPath);
  const storedEnv = stored?.env;
  if (stored?.key && !isPlaceholderApiKey(stored.key) && !storedEnv) {
    return undefined;
  }

  const overlay: Record<string, string> = {};
  if (storedEnv) {
    for (const [key, value] of Object.entries(storedEnv)) {
      if (value) overlay[key] = value;
    }
  }

  const hasExplicitProject = Boolean(
    trimmedString(requestEnv.GOOGLE_CLOUD_PROJECT)
    || trimmedString(requestEnv.GCLOUD_PROJECT)
    || trimmedString(overlay.GOOGLE_CLOUD_PROJECT)
    || trimmedString(overlay.GCLOUD_PROJECT)
    || trimmedString(environment.GOOGLE_CLOUD_PROJECT)
    || trimmedString(environment.GCLOUD_PROJECT),
  );

  if (!hasExplicitProject) {
    const credentialsPath = trimmedString(requestEnv.GOOGLE_APPLICATION_CREDENTIALS)
      || trimmedString(overlay.GOOGLE_APPLICATION_CREDENTIALS)
      || trimmedString(environment.GOOGLE_APPLICATION_CREDENTIALS)
      || DEFAULT_VERTEX_ADC_PATH;
    const inferredProject = inferVertexProjectFromCredentialsFile(credentialsPath, environment);
    if (inferredProject) {
      overlay.GOOGLE_CLOUD_PROJECT = inferredProject;
    }
  }

  return Object.keys(overlay).length > 0 ? overlay : undefined;
}

function isGoogleVertexTarget(target: unknown): boolean {
  if (typeof target === "string") return target === GOOGLE_VERTEX_PROVIDER_ID;
  if (!isRecord(target)) return false;
  return target.provider === GOOGLE_VERTEX_PROVIDER_ID || target.api === GOOGLE_VERTEX_PROVIDER_ID;
}

/**
 * Ensures `google-vertex` requests receive credential-level `env` from
 * `auth.json` and inferred `project_id` from ADC / service-account JSON.
 */
export function installGoogleVertexCompat(
  modelRuntime: ModelRuntime,
  config?: {
    authPath?: string;
    environment?: Readonly<Record<string, string | undefined>>;
  },
): void {
  const target = modelRuntime as ModelRuntime & { [VERTEX_COMPAT_INSTALLED]?: boolean };
  if (target[VERTEX_COMPAT_INSTALLED]) return;
  target[VERTEX_COMPAT_INSTALLED] = true;

  const mergeVertexEnv = <T extends { env?: Record<string, string> } | undefined>(
    subject: unknown,
    options: T,
  ): T => {
    if (!isGoogleVertexTarget(subject)) return options;
    const overlay = resolveGoogleVertexEnvOverlay({
      authPath: config?.authPath,
      requestEnv: options?.env,
      environment: config?.environment,
    });
    if (!overlay) return options;
    return {
      ...(options ?? {}),
      env: { ...overlay, ...(options?.env ?? {}) },
    } as T;
  };

  const originalGetAuth = modelRuntime.getAuth?.bind(modelRuntime) as (
    providerOrModel: unknown,
    overrides?: { env?: Record<string, string> },
  ) => Promise<{ auth: Record<string, unknown>; env?: Record<string, string>; source?: string } | undefined>;

  if (typeof originalGetAuth === "function") {
    (modelRuntime as unknown as Record<string, unknown>).getAuth = async (
      providerOrModel: unknown,
      overrides?: { env?: Record<string, string> },
    ) => {
      const nextOverrides = mergeVertexEnv(providerOrModel, overrides);
      const resolution = await originalGetAuth(providerOrModel, nextOverrides);
      if (!resolution || !isGoogleVertexTarget(providerOrModel)) return resolution;
      const overlay = resolveGoogleVertexEnvOverlay({
        authPath: config?.authPath,
        requestEnv: { ...(resolution.env ?? {}), ...(nextOverrides?.env ?? {}) },
        environment: config?.environment,
      });
      if (!overlay) return resolution;
      return {
        ...resolution,
        env: { ...overlay, ...(resolution.env ?? {}) },
      };
    };
  }

  for (const method of ["streamSimple", "stream", "completeSimple", "complete"] as const) {
    const original = modelRuntime[method]?.bind(modelRuntime);
    if (typeof original !== "function") continue;
    (modelRuntime as unknown as Record<string, unknown>)[method] = (
      model: unknown,
      context: unknown,
      options?: { env?: Record<string, string> },
    ) => (original as (m: unknown, c: unknown, o?: unknown) => unknown)(
      model,
      context,
      mergeVertexEnv(model, options),
    );
  }
}

export class GoogleVertexValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GoogleVertexValidationError";
  }
}

export function validateAndNormalizeGoogleVertexSubmission(
  input: GoogleVertexAuthInput,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): NormalizedGoogleVertexSubmission {
  const apiKey = trimmedString(input.apiKey);
  const projectInput = trimmedString(input.project);
  const locationInput = trimmedString(input.location);
  const credentialsPathInput = trimmedString(input.credentialsPath);

  const rawMethod = trimmedString(input.method);
  let method: GoogleVertexAuthMethod;
  if (rawMethod === "api-key" || rawMethod === "adc" || rawMethod === "service-account") {
    method = rawMethod;
  } else if (rawMethod) {
    throw new GoogleVertexValidationError(`Unsupported Google Vertex AI auth method: ${rawMethod}`);
  } else if (credentialsPathInput) {
    method = "service-account";
  } else if (projectInput || locationInput) {
    method = "adc";
  } else {
    method = "api-key";
  }

  if (method === "api-key") {
    if (!apiKey) {
      throw new GoogleVertexValidationError("请输入 Google Cloud API Key。");
    }
    if (isPlaceholderApiKey(apiKey)) {
      throw new GoogleVertexValidationError(
        "使用 ADC / 服务账号认证时，请在「认证方式」中选择「服务账号 JSON」或「应用默认凭据（gcloud ADC）」，并填写 Project ID 与 Location，而不要把 gcp-vertex-credentials 当作 API Key 填写。",
      );
    }
    return { method: "api-key", apiKey };
  }

  const location = locationInput || trimmedString(environment.GOOGLE_CLOUD_LOCATION) || DEFAULT_GOOGLE_VERTEX_LOCATION;

  if (method === "service-account") {
    const credentialsPath = credentialsPathInput || trimmedString(environment.GOOGLE_APPLICATION_CREDENTIALS);
    if (!credentialsPath) {
      throw new GoogleVertexValidationError("请填写服务账号 JSON 文件路径（GOOGLE_APPLICATION_CREDENTIALS）。");
    }
    const readablePath = resolveReadableFile(credentialsPath, environment);
    if (!readablePath) {
      throw new GoogleVertexValidationError(`找不到可读的服务账号 JSON 文件：${credentialsPath}`);
    }
    try {
      const parsed: unknown = JSON.parse(readFileSync(readablePath, "utf8").replace(/^\uFEFF/, ""));
      if (!isRecord(parsed)) {
        throw new Error("not an object");
      }
    } catch {
      throw new GoogleVertexValidationError(`服务账号凭据文件不是有效的 JSON：${credentialsPath}`);
    }
    const inferredProject = inferVertexProjectFromCredentialsFile(credentialsPath, environment);
    const project = projectInput
      || inferredProject
      || trimmedString(environment.GOOGLE_CLOUD_PROJECT)
      || trimmedString(environment.GCLOUD_PROJECT);
    if (!project) {
      throw new GoogleVertexValidationError(
        "未能从服务账号 JSON 中读取到 project_id，请手动填写 GCP Project ID。",
      );
    }
    return {
      method: "service-account",
      project,
      location,
      credentialsPath: expandVertexPath(credentialsPath, environment),
    };
  }

  // method === "adc"
  const inferredProject = inferVertexProjectFromCredentialsFile(
    trimmedString(environment.GOOGLE_APPLICATION_CREDENTIALS) || DEFAULT_VERTEX_ADC_PATH,
    environment,
  );
  const project = projectInput
    || inferredProject
    || trimmedString(environment.GOOGLE_CLOUD_PROJECT)
    || trimmedString(environment.GCLOUD_PROJECT);
  if (!project) {
    throw new GoogleVertexValidationError(
      "请填写 GCP Project ID（或在运行 gcloud auth application-default login 后重试）。",
    );
  }
  return {
    method: "adc",
    project,
    location,
  };
}

export async function saveGoogleVertexCredential(
  modelRuntime: ModelRuntime,
  submission: NormalizedGoogleVertexSubmission,
): Promise<void> {
  const answers = submission.method === "api-key"
    ? [submission.apiKey]
    : submission.method === "adc"
      ? [submission.project, submission.location]
      : [submission.project, submission.location, submission.credentialsPath];
  let answerIndex = 0;

  await modelRuntime.login(GOOGLE_VERTEX_PROVIDER_ID, "api_key", {
    notify: () => {},
    prompt: async (prompt) => {
      if (prompt.type === "select") {
        const option = prompt.options.find((entry) => entry.id === submission.method);
        if (!option) {
          throw new Error(`google-vertex does not support authentication method "${submission.method}"`);
        }
        return option.id;
      }
      if (answerIndex < answers.length) {
        return answers[answerIndex++];
      }
      throw new Error("google-vertex requested unexpected authentication prompts");
    },
  });
}
