import { getBuiltinModels, getBuiltinProviders } from "@earendil-works/pi-ai/providers/all";
import { recommendModelCatalogPreset, type ModelCatalogEntry } from "../model-catalog";
import type { DiscoveredModel } from "../model-discovery";

type Index = Map<string, ModelCatalogEntry[]>;
function indexInputs(entries: ModelCatalogEntry[]) {
  const index: Index = new Map();
  for (const entry of entries) {
    if (!entry.input?.length) continue;
    for (const id of [entry.id, entry.providerId + "/" + entry.id]) {
      const key = id.toLowerCase();
      const matches = index.get(key) ?? [];
      matches.push(entry);
      index.set(key, matches);
    }
  }
  return index;
}

let bundled: Index | undefined;
function bundledInputs() {
  return bundled ??= indexInputs(getBuiltinProviders().flatMap(providerId =>
    getBuiltinModels(providerId).map(model => ({
      key: providerId + "/" + model.id, providerId, providerName: providerId,
      providerBaseUrl: model.baseUrl, id: model.id, name: model.name, input: model.input, cost: {},
    }))));
}

// Discovery never contacts the public catalog. Prefer the endpoint's explicit
// modalities, then locally available models.dev metadata, then the shipped SDK.
export function withDiscoveryInput(models: DiscoveredModel[], provider: string, baseUrl: string) {
  const cache = globalThis.__piModelsDevCatalogCache;
  const cached = cache && cache.expiresAt > Date.now() ? indexInputs(cache.entries) : undefined;
  function lookup(index: Index | undefined, id: string) {
    const entries = index?.get(id.toLowerCase());
    return entries && recommendModelCatalogPreset(entries, id, provider, baseUrl).preset.input;
  }
  return models.map(model => {
    if (model.input?.length) return model;
    const input = lookup(cached, model.id) ?? lookup(bundledInputs(), model.id);
    return input?.length ? { ...model, input: input.includes("image") ? ["text", "image"] : ["text"] } : model;
  });
}
