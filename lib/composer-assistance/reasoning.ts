import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";

export function getComposerAssistanceReasoning(model: Parameters<typeof getSupportedThinkingLevels>[0]) {
  const levels = getSupportedThinkingLevels(model);
  // These adapters turn thinking off when reasoning is omitted.
  const supportsImplicitOff = levels.includes("off") && (
    model.api === "anthropic-messages" || model.api === "google-generative-ai" || model.api === "google-vertex"
    || (model.api === "openai-responses" && model.provider !== "github-copilot")
    || (model.api === "openai-completions" && typeof model.thinkingLevelMap?.off === "string")
  );
  return supportsImplicitOff ? undefined : levels.find(level => level !== "off");
}
