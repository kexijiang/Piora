import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getActivePromptLocale, getActivePromptRun, getThemeReceiver, registerPromptRunCleanup } from "../lib/prompt-run-registry.ts";
import { generateThreeTheme } from "../lib/three-wallpaper/generated/generate.ts";

/** Only explicit slash commands can generate a theme. No model-callable install tool. */
export default function themeExtension(pi: ExtensionAPI) {
  pi.registerCommand("Theme", {
    description: "生成 Three.js 动态主题，自动看图优化，支持一键安装 · Generate and visually refine a Three.js wallpaper",
    async handler(args, ctx) {
      const sessionId = ctx.sessionManager.getSessionId();
      const run = getActivePromptRun(sessionId);
      const receive = getThemeReceiver(sessionId);
      if (!run || !receive) {
        ctx.ui.notify("Run /Theme from the Piora chat composer.", "error");
        return;
      }
      const controller = new AbortController();
      const cleanup = registerPromptRunCleanup(run, () => controller.abort());
      const signal = ctx.signal ? AbortSignal.any([controller.signal, ctx.signal]) : controller.signal;
      try {
        const result = await generateThreeTheme(args, ctx, signal, getActivePromptLocale(sessionId) !== "en", receive);
        signal.throwIfAborted();
        receive.accept(result);
      } catch (error) {
        if (!signal.aborted) ctx.ui.notify(error instanceof Error ? error.message : "Theme generation failed", "error");
      } finally {
        cleanup();
      }
    },
  });
}
