import { computerDescription, computerGuidance, computerHelp, computerParameters } from "../lib/computer/tool.ts";
import type { RequestConsent } from "../lib/computer/contracts.ts";
import { defineTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getComputerControl } from "../lib/computer-control.ts";
import { getActivePromptLocale, registerPromptRunCleanup, requirePromptToolIdentity } from "../lib/prompt-run-registry.ts";
import { modelSupportsImages, readVisionAgentConfig } from "../lib/vision-agent.ts";
import { applyExtensionPromptGuidance } from "../lib/prompt-runtime/capabilities.ts";
import { readRuntimePromptSettings } from "../lib/prompt-runtime/settings.ts";

export default function pioraComputer(api: ExtensionAPI) {
  api.on?.("before_agent_start", (event, ctx) => {
    const selected = event.systemPromptOptions?.selectedTools ?? [];
    const hidden = new Set(event.systemPromptOptions?.hiddenTools ?? []);
    const settings = readRuntimePromptSettings();
    const visible = (name: string) => selected.includes(name) && !hidden.has(name);
    const active = visible("computer_control") && settings.extensions.computer;
    const guidance = active ? computerGuidance(
      getComputerControl().state().selected,
      modelSupportsImages(ctx?.model),
      visible("browser") && settings.extensions.browser,
      "prompt" in event && typeof event.prompt === "string" ? event.prompt : "",
    ) : undefined;
    applyExtensionPromptGuidance(event, {
      key: "computer",
      toolNames: ["computer_control"],
      active, settings,
      compactText: guidance,
      expandedBlock: guidance && `<piora_capability name="computer_control">\n${guidance}\n</piora_capability>`,
    });
  });
  api.registerTool(defineTool({
    name: "computer_control", label: "Windows Computer",
    description: computerDescription,
    executionMode: "sequential",
    parameters: computerParameters,
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      const identity = requirePromptToolIdentity(ctx.sessionManager.getSessionId(), toolCallId);
      const runtime = getComputerControl();
      const text = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], details: { modelBound: false } });
      if (params.operation === "status") return text(runtime.state());
      if (params.operation === "stop") { await runtime.stop(); return text(runtime.state()); }
      if (params.operation === "release") { await runtime.release(identity.runId); return text(runtime.state()); }
      // Static window help and invalid requests must not occupy the desktop
      // or consume the last good frame. Legacy help opens its live MCP client.
      const backend = runtime.state().selected;
      if (backend !== "legacy") {
        if (params.operation === "help") return text(computerHelp(backend));
        if (params.operation === "handoff" && !ctx.hasUI) throw new Error("Handoff requires an interactive desktop.");
        if (!modelSupportsImages(ctx.model)) throw new Error("Window control requires a vision-capable current model. Test image and tool support in Models.");
        if (backend === "dsh" && params.operation === "invoke") {
          throw new Error("DSH does not support invoke. Observe the intended window and use image coordinates.");
        }
      }
      registerPromptRunCleanup(identity, () => runtime.release(identity.runId));
      const model = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "–";
      runtime.claim(identity.runId, identity.sessionId, model);
      const consent: RequestConsent = async (app, reason, requestSignal = signal, kind) => {
        if (!ctx.hasUI || requestSignal?.aborted) return false;
        const zh = getActivePromptLocale(identity.sessionId) !== "en";
        if (kind === "save-all") {
          return ctx.ui.confirm(zh ? "确认发送 IDE 保存快捷键？" : "Send the IDE save shortcut?",
            zh ? "此操作可能一并保存其他标签页的未保存内容。请确认当前文件和其他标签页都可以保存。"
              : "This may also save unsaved changes in other tabs. Check the active file and allow only if saving all tabs is safe.",
            { signal: requestSignal, timeout: 60_000 });
        }
        return ctx.ui.confirm(zh ? `允许操作 ${app}？` : `Allow control of ${app}?`,
          (zh ? `本次任务可操作应用、使用键鼠并将截图发送至 ${model}。\n` :
            `Allow this task to operate the application, use input devices and send screenshots to ${model}.\n`) + reason,
          { signal: signal && requestSignal ? AbortSignal.any([requestSignal, signal]) : requestSignal, timeout: 120_000 });
      };
      if (backend !== "legacy") {
        return runtime.windowCall(identity.runId, params.operation, params.input ?? {}, consent, signal);
      }
      if (params.operation === "help") return text(await runtime.help(params.topic, signal));
      await runtime.authorizeLegacy(identity.runId, consent);
      if (params.operation === "Screenshot" || (params.operation === "Snapshot" && params.input?.use_vision === true)) {
        if (!modelSupportsImages(ctx.model) && !readVisionAgentConfig().enabled) {
          throw new Error("Screenshot fallback needs an image-capable current model or an enabled visual agent.");
        }
      }
      const result = await runtime.call(identity.runId, params.operation, params.input ?? {}, signal);
      return { content: result.content, details: { backend: result.backend, operation: params.operation, isError: result.isError }, ...(result.isError ? { isError: true } : {}) };
    },
  }));
}
