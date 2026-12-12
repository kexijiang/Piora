import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readLaboratorySettings } from "../lib/laboratory-settings.ts";

export default function registerIntelligentUi(api: ExtensionAPI): void {
  api.on("before_agent_start", async event => {
    let enabled = false;
    try { enabled = readLaboratorySettings().intelligentUiEnabled; } catch { /* Ordinary chats remain available. */ }
    if (!enabled) return;
    try {
      const { intelligentUiGuidance } = await import("../lib/intelligent-ui/guidance.ts");
      const current = event.systemPromptOptions.appendSystemPrompt ?? "";
      event.systemPromptOptions.appendSystemPrompt = [current, intelligentUiGuidance].filter(Boolean).join("\n\n");
    } catch { /* Missing optional guidance must not block sending a normal prompt. */ }
  });
}
