import { parseJsonWithinLimit } from "@/lib/bounded-json";
import { getComposerAssistanceReasoning } from "@/lib/composer-assistance/reasoning";
import { readDefaultModel } from "@/lib/default-model-store";
import { getAllowedFileRoots } from "@/lib/file-access";
import { commitMessagePrompt, generateCommitMessage } from "@/lib/git/commit-message";
import { GitWriteError, validateGitWritePaths } from "@/lib/git-write";
import { createTrustedModelServices } from "@/lib/model-runtime-context";
import { resolveDefaultModelPreference } from "@/lib/model-policy";
import { resolveVisibleModels, selectInitialModelScope } from "@/lib/model-scope";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { gitErrorResponse } from "../_shared";

export async function POST(request: Request) {
  if (!isApiRequestAllowed(request)) return Response.json({ error: "Access denied" }, { status: 403 });
  if (!hasJsonContentType(request)) return Response.json({ error: "JSON required" }, { status: 415 });
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(60_000)]);
  try {
    const body = await parseJsonWithinLimit(request, 16 * 1024) as Record<string, unknown>;
    const cwd = typeof body?.cwd === "string" ? body.cwd.trim() : "";
    validateGitWritePaths(cwd, ["."], await getAllowedFileRoots());
    const result = await generateCommitMessage(cwd, signal, async diff => {
      const { modelRuntime, settingsManager } = await createTrustedModelServices(cwd, "git-commit-message");
      const scope = await resolveVisibleModels(modelRuntime, settingsManager.getEnabledModels());
      const defaultModel = resolveDefaultModelPreference({
        models: scope.visible, explicitDefault: readDefaultModel(), environment: process.env,
      });
      const { model } = selectInitialModelScope(scope, { defaultModel });
      if (!model) throw new GitWriteError("Model unavailable", 422, "model_unavailable");
      signal.throwIfAborted();
      const reply = await modelRuntime.completeSimple(model, {
        systemPrompt: commitMessagePrompt,
        messages: [{ role: "user", content: diff, timestamp: Date.now() }],
      }, { reasoning: getComposerAssistanceReasoning(model), maxTokens: 1024, maxRetries: 0,
        timeoutMs: 55_000, cacheRetention: "none", signal });
      if (reply.stopReason !== "stop") throw new GitWriteError("Generation failed", 502, "generation_failed");
      return reply.content.filter(block => block.type === "text").map(block => block.text).join("\n");
    });
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    // Provider failures may include input or credential details.
    const { status, code } = gitErrorResponse(error);
    return Response.json({ code: signal.aborted ? "timeout" : code ?? "generation_failed" }, { status: signal.aborted ? 408 : status });
  }
}
