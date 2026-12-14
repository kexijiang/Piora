import { transact } from "./database.ts";
import { recentRows } from "./recent/read.ts";
import { allowedProject, readChild } from "./files.ts";
import { requireSources, search } from "./library.ts";
import { modelCitations, numberedPassages, trackInputs } from "./citations.ts";
import { calculate, render } from "./template.ts";
import { resolveRole } from "./roles.ts";
import type { Execution } from "./runner.ts";
import type { StepResult } from "./runs.ts";
import type { Proof } from "./types.ts";
import { requireThat } from "./validation.ts";
import { loadModel, loadScenarios } from "./lazy.ts";
import { shareImport } from "./share-import.ts";

const loadAgent = shareImport(async () => {
  // Agent steps also have a static dependency on the prompt module.
  await loadModel();
  return import("./agent");
});

export async function performStep(ctx: Execution): Promise<StepResult> {
  const { run, signal } = ctx;
  const step = run.app.spec.steps[run.cursor], binding = resolveRole(run.app.binding,step);
  // Text and a file check's expected value share one step snapshot.
  let selected:ReturnType<typeof recentRows>|undefined;
  const rows=()=> selected ??= binding.recent ? transact(db=>recentRows(db,run.app)) : [];
  signal.throwIfAborted();
  const references = trackInputs(run.attempts);
  const input = render(step.text, run, rows, step.kind === "calculate", references.collect);
  const local = (label: string): Proof[] => [{ kind: "local", label, at: Date.now() }];
  switch (step.kind) {
    case "text":
    case "report":
      return { output: input, proofs: local(step.kind), citations: references.result() };
    case "calculate":
      return { output: calculate(input), proofs: local("calculation") };
    case "confirm":
      requireThat(input.trim(), "The confirmation question cannot be empty");
      return { output: input, proofs: [], wait: true };
    case "record":
      return { output: input, proofs: [], citations: references.result() };
    case "search": {
      const hits = transact(db => {
        requireSources(db, binding.sources);
        return search(db, input, binding.sources, 6);
      });
      if (hits.length) return numberedPassages(run.attempts, hits, Date.now());
      return {
        output: binding.language === "zh-CN" ? "所选资料中未找到相关内容。" : "No matches in the selected sources.",
        proofs: local("noMatches"), citations: { spans: [] },
      };
    }
    case "check": {
      const base = await allowedProject(binding.project);
      const file = await readChild(base, input);
      const expected = step.contains ? render(step.contains, run, rows) : "";
      const output = input + " · " + file.body.byteLength + " B · SHA-256 " + file.digest;
      const match = !step.contains || (expected.trim() && file.body.includes(Buffer.from(expected, "utf8")));
      return {
        output, proofs: [{ kind: "local", label: match ? "fileChecked" : "fileMismatch", detail: input, digest: file.digest, at: Date.now() }],
        ...(!match ? { error: "fileMismatch" } : {}),
      };
    }
    case "harmony": {
      const { verifyHarmony } = await loadScenarios();
      return verifyHarmony(input);
    }
    case "prompt": {
      const { completePrompt, assistantContext } = await loadModel();
      const result = await completePrompt(binding, assistantContext(binding, input,step.role), input, signal, {kind:"prompt",run});
      return result.error ? result : { ...result, citations: modelCitations(result.output, references.result()) };
    }
    case "agent": {
      const { performAgent } = await loadAgent();
      const result = await performAgent(ctx, input);
      return { ...result, citations: modelCitations(result.output, references.result()) };
    }
  }
}
