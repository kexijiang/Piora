import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": resolve(import.meta.dirname, "../../..") } });
const { refineTheme } = await jiti.import("./visual-review.ts");
const { generateThreeTheme } = await jiti.import("./generate.ts");
const { isGeneratedTheme } = await jiti.import("./contract.ts");
const { SAMPLE_CUSTOM_THREE_SCRIPT_SOURCE: sample } = await jiti.import("../custom-script/sample-template.ts");
const model = { provider: "theme-test", id: "artist", input: ["text", "image"], maxTokens: 8192 };
const textOnly = { ...model, input: ["text"] };
const verdict = (winner = "candidate", satisfied = false, feedback = "Define the near ridge.") =>
  JSON.stringify({ winner, satisfied, feedback });
const stop = text => ({ stopReason: "stop", content: [{ type: "text", text }] });
const original = { source: "initial", title: "Aurora", mode: "dark", accent: "#abcdef" };

function fixture(answers, overrides = {}) {
  const phases = [], calls = [], drafts = [], captures = [];
  const controller = new AbortController();
  const registry = {
    streamSimple(target, context, options) {
      const result = answers[calls.length];
      calls.push({ target, context, options });
      return { result: async () => typeof result === "string" ? stop(result) : result };
    },
  };
  const options = {
    initial: original, prompt: "green aurora", model, registry, signal: controller.signal, zh: true, rounds: 2,
    host: { phase: phase => phases.push(phase), visionAgentLoaded: false },
    async capture(theme) {
      captures.push(theme);
      return { kind: "frame", jpeg: "image-" + theme.source };
    },
    async revise(theme, feedback, reference) {
      drafts.push({ theme, feedback, reference });
      return { ...original, source: "v" + drafts.length };
    },
    ...overrides,
  };
  return { run: () => refineTheme(options), calls, options, phases, captures, drafts, controller };
}

test("the reviewer sees the brief and frame only, accepts early and leaves no image or critique in the result", async () => {
  const f = fixture(["```json\n" + verdict("candidate", true, "") + "\n```"]);
  const result = await f.run();
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.phases, ["theme_render", "theme_review"]);
  const { target, context, options } = f.calls[0];
  assert.equal(target, model);
  assert.equal(context.tools, undefined);
  assert.equal(context.messages.length, 1);
  assert.deepEqual(context.messages[0].content, [
    { type: "text", text: 'Visual brief: "green aurora"' }, { type: "text", text: "Candidate" },
    { type: "image", data: "image-initial", mimeType: "image/jpeg" },
  ]);
  assert.equal(options.maxTokens, 2048);
  assert.equal(options.timeoutMs, 60000);
  assert.equal(options.cacheRetention, "none");
  assert.equal(options.maxRetries, 0);
  assert.deepEqual(result, { ...original, review: { status: "approved", reviewed: 1, attempts: 0, selected: 0, viaAgent: false } });
  assert.equal(isGeneratedTheme(result), true);
  assert.equal(isGeneratedTheme({ ...result, review: { ...result.review, selected: 1 } }), false);
});

test("a regression is discarded, and the next rewrite starts from the visually selected source", async () => {
  const f = fixture([verdict(), verdict("previous", false, "Keep the silhouette. Light the water."), verdict("candidate", true)]);
  const result = await f.run();
  assert.deepEqual(f.drafts.map(d => d.theme.source), ["initial", "initial"]);
  assert.equal(f.drafts[1].feedback, "Keep the silhouette. Light the water.");
  assert.deepEqual(f.drafts.map(d => d.reference), [
    { model, jpeg: "image-initial" }, { model, jpeg: "image-initial" },
  ]);
  assert.deepEqual(f.captures.map(t => t.source), ["initial", "v1", "v2"]);
  assert.deepEqual(f.calls.map(({ context }) => context.messages[0].content.filter(p => p.type === "image").map(p => p.data)),
    [["image-initial"], ["image-initial", "image-v1"], ["image-initial", "image-v2"]]);
  assert.deepEqual(f.phases, ["theme_render", "theme_review", "theme_refine", "theme_render", "theme_review", "theme_refine", "theme_render", "theme_review"]);
  assert.equal(result.source, "v2");
  assert.equal(result.review.selected, 2);
  assert.equal(result.review.status, "approved");
});

test("last candidate must win an actual comparison, including at the round limit", async () => {
  const f = fixture([verdict(), verdict(), verdict("previous")]);
  const result = await f.run();
  assert.equal(result.source, "v1");
  assert.deepEqual(result.review, { status: "limit", attempts: 2, reviewed: 3, selected: 1, viaAgent: false });
  assert.equal(f.calls.length + f.drafts.length, 5);
  assert.doesNotMatch(JSON.stringify(result), /image-initial|near ridge|image-v1/);
  for (const value of ["not a verdict", '{"winner":"candidate","feedback":"","satisfied":"yes"}', { stopReason: "error" }]) {
    const bad = await fixture([verdict(), verdict(), value]).run();
    assert.equal(bad.source, "v1");
    assert.equal(bad.review.status, "failed");
  }
});

test("a renderer failure can be repaired without pretending to have seen an image", async () => {
  const f = fixture([verdict("candidate", true)], {
    async capture(theme) {
      return theme === original ? { kind: "invalid", reason: "blank" } : { kind: "frame", jpeg: "fixed" };
    },
  });
  const repaired = await f.run();
  assert.match(f.drafts[0].feedback, /blank/);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(repaired.review, { status: "approved", attempts: 1, reviewed: 1, selected: 1, viaAgent: false });
  const failed = fixture([verdict()], {
    rounds: 1, async capture(theme) { return theme === original ? { kind: "frame", jpeg: "ok" } : { kind: "invalid", reason: "runtime" }; },
  });
  assert.deepEqual(await failed.run(), { ...original, review: { status: "noFrame", reviewed: 1, attempts: 1, selected: 0, viaAgent: false } });
  const unavailable = fixture([], { capture: async () => ({ kind: "unavailable" }) });
  assert.equal((await unavailable.run()).review.status, "noBrowser");
  assert.equal(unavailable.calls.length, 0);
});

test("a failed shader revision is repaired in place with the winning visual critique and rechecked against the winner", async () => {
  const f = fixture([verdict("candidate", false, "Draw a curved aurora."), verdict("previous", true)], {
    async capture(theme) {
      return theme.source === "v1"
        ? { kind: "invalid", reason: "shader", diagnostic: '"patch" is a reserved GLSL word.' }
        : { kind: "frame", jpeg: theme.source };
    },
  });
  const result = await f.run();
  assert.equal(f.drafts[1].theme.source, "v1");
  assert.equal(f.drafts[1].reference, undefined, "a failed script has no frame of its own");
  assert.match(f.drafts[1].feedback, /"patch" is a reserved GLSL word/);
  assert.match(f.drafts[1].feedback, /Draw a curved aurora/);
  assert.deepEqual(f.calls[1].context.messages[0].content.filter(p => p.type === "image").map(p => p.data), ["initial", "v2"]);
  assert.equal(result.source, "initial");
  assert.equal(result.review.reviewed, 2);
  assert.equal(result.review.attempts, 2);
});

test("after a blank initial frame a failed review preserves the repair that actually rendered", async () => {
  const f = fixture(["malformed verdict"], {
    async capture(theme) {
      return theme === original ? { kind: "invalid", reason: "blank" } : { kind: "frame", jpeg: "visible" };
    },
  });
  const result = await f.run();
  assert.equal(result.source, "v1");
  assert.deepEqual(result.review, { status: "failed", reviewed: 0, attempts: 1, selected: 1, viaAgent: false });
});

test("unavailable vision, unchanged work and failed rewrites do not spin or lose the best draft", async () => {
  const f = fixture([], { model: textOnly });
  assert.equal((await f.run()).review.status, "noVision");
  assert.equal(f.calls.length + f.captures.length, 0);
  for (const tweak of [{ revise: async () => original }, { capture: async () => ({ kind: "frame", jpeg: "same" }) }]) {
    const same = fixture([verdict()], tweak);
    assert.equal((await same.run()).review.status, "unchanged");
    assert.equal(same.calls.length, 1);
  }
  const bad = fixture([verdict()], { revise: async () => { throw Error("bad script"); } });
  const safe = await bad.run();
  assert.equal(safe.source, "initial");
  assert.equal(safe.review.status, "failed");
});

test("cancelling a stuck screenshot, visual review or rewrite never returns a late result", async () => {
  for (const stage of ["capture", "review", "revise"]) {
    const started = Promise.withResolvers();
    let active;
    function hang(signal) { active = signal; started.resolve(); return new Promise(() => {}); }
    const f = fixture([verdict()]);
    if (stage === "review") f.options.registry.streamSimple = (_m, _c, options) => ({ result: () => hang(options.signal) });
    else f.options[stage] = (...args) => hang(args.at(-1));
    const pending = f.run();
    await started.promise;
    f.controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(active.aborted, true);
  }
});

test("manual image capability overrides apply to both visual review and revision without mutating the selected model", async () => {
  const agent = await mkdtemp(join(tmpdir(), "piora-theme-capability-"));
  const prev = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agent;
  try {
    await mkdir(join(agent, "piora"));
    const setImages = value => writeFile(join(agent, "piora", "model-capabilities.json"),
      JSON.stringify({ imageInput: { [model.provider + "/" + model.id]: value } }));
    await setImages(true);
    const enabled = fixture([verdict(), verdict("candidate", true)], { model: textOnly });
    assert.equal((await enabled.run()).review.status, "approved");
    assert.deepEqual(enabled.calls[0].target.input, ["text", "image"]);
    assert.equal(enabled.drafts[0].reference.model, enabled.calls[0].target);
    assert.equal(enabled.drafts[0].reference.jpeg, "image-initial");
    assert.deepEqual(textOnly.input, ["text"]);
    await setImages(false);
    const disabled = fixture([]);
    assert.equal((await disabled.run()).review.status, "noVision");
    assert.equal(disabled.captures.length + disabled.calls.length + disabled.drafts.length, 0);
    assert.deepEqual(model.input, ["text", "image"]);
  } finally {
    if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prev;
    await rm(agent, { recursive: true, force: true });
  }
});

test("each rendered frame needs the same visual agent to remain authorized", async t => {
  const agent = await mkdtemp(join(tmpdir(), "piora-theme-revoke-"));
  const prev = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agent;
  t.after(async () => {
    if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prev;
    await rm(agent, { recursive: true, force: true });
  });
  await mkdir(join(agent, "piora"));
  const save = (name, value) => writeFile(join(agent, "piora", name + ".json"), JSON.stringify(value));
  const config = { enabled: true, provider: "review-channel", modelId: "critic" };
  for (const [change, round] of [["disabled", 0], ["removed", 1], ["changed", 2], ["noAuth", 1]]) {
    await save("vision-agent", config);
    await save("removed-providers", { providers: [] });
    let auth = true;
    const f = fixture([verdict(), verdict(), verdict("candidate", true)], { model: textOnly });
    f.options.host.visionAgentLoaded = true;
    Object.assign(f.options.registry, {
      getError: () => undefined, hasConfiguredAuth: () => auth,
      find: (provider, id) => ({ ...model, provider, id }),
    });
    const capture = f.options.capture;
    f.options.capture = async theme => {
      const frame = await capture(theme);
      if (f.drafts.length === round) {
        if (change === "disabled") await save("vision-agent", { ...config, enabled: false });
        if (change === "removed") await save("removed-providers", { providers: [config.provider] });
        if (change === "changed") await save("vision-agent", { ...config, modelId: "replacement" });
        if (change === "noAuth") auth = false;
      }
      return frame;
    };
    const result = await f.run();
    assert.equal(f.calls.length, round, change);
    assert.equal(result.review.status, "agentUnavailable", change);
    assert.equal(result.review.reviewed, round, change);
    assert.equal(result.source, round === 2 ? "v1" : "initial", change);
  }
});

test("only the enabled, loaded visual agent can take over for text or explicit image rejection", async () => {
  const agent = await mkdtemp(join(tmpdir(), "piora-theme-visual-"));
  const prev = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agent;
  try {
    const reviewer = { ...model, provider: "review-channel", id: "critic" };
    await mkdir(join(agent, "piora"));
    await writeFile(join(agent, "piora", "vision-agent.json"), JSON.stringify({ enabled: true, provider: reviewer.provider, modelId: reviewer.id }));
    const withAgent = (answers, input = model) => {
      const f = fixture(answers, { model: input });
      f.options.host.visionAgentLoaded = true;
      Object.assign(f.options.registry, {
        getError: () => undefined, hasConfiguredAuth: () => true,
        find: (p, id) => p === reviewer.provider && id === reviewer.id ? reviewer : undefined,
      });
      return f;
    };
    const rejection = { stopReason: "error", errorMessage: "400 image_url is not supported" };
    for (const input of [textOnly, model]) {
      const f = withAgent([...(input === model ? [rejection] : []), verdict(), verdict(), verdict()], input);
      const result = await f.run();
      assert.equal(result.review.viaAgent, true);
      assert.equal(result.review.attempts, input === model ? 1 : 2);
      assert.ok(f.calls.slice(input === model ? 1 : 0).every(call => call.target.id === "critic"));
      assert.ok(f.calls.length + f.drafts.length <= 5);
      assert.ok(f.drafts.every(draft => draft.reference === undefined), "a text-only author never receives images");
    }
    for (const errorMessage of [
      "429 image rate limit", "400 unsupported image format", "401 unauthorized", "503 images not supported",
      "400 unsupported image MIME type: image/jpeg", "400 unsupported image dimensions; width must be a multiple of 16",
      "400 unsupported image encoding", "400 model does not support images larger than 4 MB",
      "400 image_url is not supported for base64 data", "400 不支持图片输入格式", "408 timeout: images not supported",
      "400 image_url is not supported. Invalid image format", "400 invalid MIME type: images not supported",
    ]) {
      const noRetry = withAgent([{ stopReason: "error", errorMessage }]);
      assert.equal((await noRetry.run()).review.status, "failed", errorMessage);
      assert.equal(noRetry.calls.length, 1, errorMessage);
    }
    for (const status of [401, 413, 429, 503]) {
      const noRetry = withAgent([rejection, verdict("candidate", true)]);
      const send = noRetry.options.registry.streamSimple;
      noRetry.options.registry.streamSimple = (target, context, options) => {
        options.onResponse?.({ status });
        return send(target, context, options);
      };
      assert.equal((await noRetry.run()).review.status, "failed", String(status));
      assert.equal(noRetry.calls.length, 1);
    }
    for (const errorMessage of ["Model does not support image input.", "当前模型不支持图像输入。", "400 unknown variant 'input_image', expected 'text'"]) {
      const retry = withAgent([{ stopReason: "error", errorMessage }, verdict("candidate", true)]);
      assert.equal((await retry.run()).review.status, "approved", errorMessage);
      assert.deepEqual(retry.calls.map(call => call.target.provider), [model.provider, reviewer.provider]);
    }
    assert.equal((await fixture([], { model: textOnly }).run()).review.status, "noVision");
    await writeFile(join(agent, "piora", "removed-providers.json"), JSON.stringify({ providers: [reviewer.provider] }));
    const removed = withAgent([], textOnly);
    assert.equal((await removed.run()).review.status, "agentUnavailable");
    assert.equal(removed.calls.length + removed.captures.length, 0);
  } finally {
    if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prev;
    await rm(agent, { recursive: true, force: true });
  }
});

test("round flags are stripped before generation, opt-out uses a single call and invalid budgets spend nothing", async () => {
  const calls = [];
  const ctx = { model, modelRegistry: { streamSimple(_selected, context) {
    calls.push(context.messages[0].content);
    return { result: async () => stop(sample) };
  } } };
  const signal = new AbortController().signal;
  const result = await generateThreeTheme("--rounds 0 snow", ctx, signal, true);
  assert.equal(result.review, undefined);
  assert.deepEqual(calls, ["snow"]);
  for (const prompt of ["--rounds 4 snow", "--rounds -1 sky", "--rounds", "--rounds=2", "--rounds 2.5 sky"]) {
    await assert.rejects(generateThreeTheme(prompt, ctx, signal, true), /轮数|画面描述/);
  }
  assert.equal(calls.length, 1);
});
