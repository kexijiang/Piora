export interface PredictionSettings {
  enabled: boolean;
  model: { provider: string; modelId: string } | null;
  timeoutMs: number;
  maxCharacters: number;
  prompt: string;
}

export const MAX_PREDICTION_CHARACTERS = 50;
export const MAX_PREDICTION_PROMPT_LENGTH = 1_000;
export const defaultPredictionSettings = (): PredictionSettings => ({
  enabled: true,
  model: null,
  timeoutMs: 30_000,
  maxCharacters: MAX_PREDICTION_CHARACTERS,
  prompt: "",
});
const SETTINGS_KEY = "piora-input-prediction-v2";
const LEGACY_SETTINGS_KEY = "piora-input-prediction-v1";
const SETTINGS_EVENT = "piora:input-prediction";
const AVAILABILITY_EVENT = "piora:input-prediction-availability";
const characterSegmenter = new Intl.Segmenter();
export type PredictionUnavailableReason = "model_unavailable" | "timeout";
const availability = new Map<string, PredictionUnavailableReason>();

export function readPredictionUnavailableReason(cwd?: string | null) {
  return availability.get(cwd ?? "") ?? null;
}

export function reportPredictionUnavailable(cwd: string | null | undefined, reason: PredictionUnavailableReason | null) {
  const scope = cwd ?? "";
  if (readPredictionUnavailableReason(cwd) === reason) return;
  availability.delete(scope);
  if (reason) availability.set(scope, reason);
  while (availability.size > 32) availability.delete(availability.keys().next().value!);
  window.dispatchEvent(new Event(AVAILABILITY_EVENT));
}

export function subscribePredictionAvailability(refresh: () => void) {
  window.addEventListener(AVAILABILITY_EVENT, refresh);
  return () => window.removeEventListener(AVAILABILITY_EVENT, refresh);
}

export function validatePredictionSettings(value: unknown): PredictionSettings {
  const input = value as Partial<PredictionSettings> | null;
  if (!input || typeof input.enabled !== "boolean" || !Number.isInteger(input.timeoutMs)
    || input.timeoutMs! < 5_000 || input.timeoutMs! > 120_000) {
    throw new Error("Invalid prediction settings");
  }
  const model = input.model;
  if (model !== null && (!model || typeof model.provider !== "string" || !model.provider.trim() || model.provider.length > 256
    || typeof model.modelId !== "string" || !model.modelId.trim() || model.modelId.length > 256)) {
    throw new Error("Invalid prediction model");
  }
  const { maxCharacters = MAX_PREDICTION_CHARACTERS, prompt = "" } = input;
  if (!Number.isInteger(maxCharacters) || maxCharacters < 1 || maxCharacters > MAX_PREDICTION_CHARACTERS) {
    throw new Error("Invalid prediction length");
  }
  if (typeof prompt !== "string" || prompt.length > MAX_PREDICTION_PROMPT_LENGTH) {
    throw new Error("Invalid prediction prompt");
  }
  return { enabled: input.enabled, model: model ?? null, timeoutMs: input.timeoutMs!, maxCharacters, prompt: prompt.trim() };
}

const predictionSettingsKey = (cwd?: string | null) => cwd ? `${SETTINGS_KEY}:${cwd}` : SETTINGS_KEY;

export function readPredictionSettings(cwd?: string | null): PredictionSettings {
  try {
    const raw = (cwd && localStorage.getItem(predictionSettingsKey(cwd))) || localStorage.getItem(SETTINGS_KEY);
    if (!raw) {
      const defaults = defaultPredictionSettings();
      // An expired v1 opt-in must not silently resume sending requests.
      return localStorage.getItem(LEGACY_SETTINGS_KEY) ? { ...defaults, enabled: false } : defaults;
    }
    const saved = JSON.parse(raw);
    if (Number.isInteger(saved?.maxCharacters) && saved.maxCharacters > MAX_PREDICTION_CHARACTERS) {
      saved.maxCharacters = MAX_PREDICTION_CHARACTERS;
    }
    return validatePredictionSettings(saved);
  } catch {
    return defaultPredictionSettings();
  }
}

export function savePredictionSettings(value: PredictionSettings | null, cwd?: string | null) {
  if (value) localStorage.setItem(predictionSettingsKey(cwd), JSON.stringify(validatePredictionSettings(value)));
  else localStorage.removeItem(predictionSettingsKey(cwd));
  reportPredictionUnavailable(cwd, null);
  window.dispatchEvent(new Event(SETTINGS_EVENT));
}

export function subscribePredictionSettings(refresh: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (!event.key || event.key === SETTINGS_KEY || event.key.startsWith(`${SETTINGS_KEY}:`)) refresh();
  };
  window.addEventListener(SETTINGS_EVENT, refresh);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(SETTINGS_EVENT, refresh);
    window.removeEventListener("storage", onStorage);
  };
}

const CONTEXT_LIMIT = 160_000;

/** Reserve the latest exchange first. Fill the rest with a suffix of whole
 * messages, counting JSON punctuation and escapes but not media or reasoning. */
export function predictionContext(messages: readonly { role: string }[], limit = CONTEXT_LIMIT): string | null {
  const answer = messages.findLastIndex(message => message.role === "assistant");
  const question = messages.findLastIndex((message, index) => message.role === "user" && (answer < 0 || index < answer));
  const selected = new Map<number, string>();
  let remaining = Math.min(CONTEXT_LIMIT, limit) - 2;
  function include(index: number) {
    const json = JSON.stringify(messages[index], (key, value) =>
      key === "data" || key === "usage" || key === "thinking" ? undefined : value);
    const cost = json.length + (selected.size ? 1 : 0);
    if (cost > remaining) return false;
    remaining -= cost;
    selected.set(index, json);
    return true;
  }
  if (answer >= 0 && !include(answer)) return null;
  if (question >= 0 && !include(question)) return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (!selected.has(i) && !include(i)) break;
  }
  return "[" + [...selected.keys()].sort((a, b) => a - b).map(i => selected.get(i)).join(",") + "]";
}

export function normalizePredictionText(value: string, maxCharacters = MAX_PREDICTION_CHARACTERS): string {
  const text = value.trim();
  const limit = Math.min(maxCharacters, MAX_PREDICTION_CHARACTERS);
  // The composer interprets leading slash and bang as command entry points.
  if (/^[\/!]/.test(text) || !Number.isInteger(limit) || limit < 1) return "";
  let count = 0;
  for (const { index } of characterSegmenter.segment(text)) {
    if (count === limit) return text.slice(0, index).trimEnd();
    count++;
  }
  return text;
}
