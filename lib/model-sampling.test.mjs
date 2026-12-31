import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import ts from "typescript";
import { createJiti } from "jiti";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import * as models from "@earendil-works/pi-ai/models";
import * as options from "@earendil-works/pi-ai/api/simple-options";

const sampling = await createJiti(import.meta.url).import("./model-sampling.ts");
const thinkingCompat = await createJiti(import.meta.url).import("./model-thinking-compat.ts");
const googleVertexAuth = await createJiti(import.meta.url).import("./models/google-vertex-auth.ts");
const limitProbe = await createJiti(import.meta.url).import("./models/model-limit-probe.ts");
const visionProbe = await createJiti(import.meta.url).import("./computer/vision-probe.ts");

test("sampling validation allows free-form keys but rejects invalid objects, known values and provider level names", () => {
  for (const value of [undefined, {}, { temperature: 0, top_p: 1, seed: -12, top_k: -1, vendor: { nested: [true, null] } }]) {
    assert.equal(sampling.samplingParamsError(value), null);
  }
  for (const value of [null, [], "{bad", { temperature: NaN }, { top_p: 1.1 }, { top_k: 1.5 }, { seed: Infinity }, JSON.parse('{"vendor":{"number":1e999}}')]) {
    assert.ok(sampling.samplingParamsError(value));
  }
  assert.match(sampling.modelSamplingError({ samplingParamsByThinkingLevel: { provider_high: {} } }), /Pi thinking level/);
  assert.match(sampling.modelSamplingError({ samplingParamsByThinkingLevel: { high: [] } }), /JSON object/);
  assert.throws(() => sampling.validateModelSamplingConfig({ providers: { p: { modelOverrides: { builtin: { samplingParams: [] } } } } }));
});

function loadTestRoute(directory) {
  const source = fs.readFileSync("app/api/models-config/test/route.ts", "utf8");
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const dependencies = {
    "next/server": { NextResponse: Response }, fs, os, path,
    "@earendil-works/pi-coding-agent": { ModelRuntime: { create: args => ModelRuntime.create({
      ...args, authPath: path.join(directory, "auth.json"), modelsStorePath: path.join(directory, "catalog.json"), refreshOnCreate: false,
    }) } },
    "@earendil-works/pi-ai/models": models,
    "@earendil-works/pi-ai/api/simple-options": options,
    "@/lib/model-sampling": sampling,
    "@/lib/model-thinking-compat": thinkingCompat,
    "@/lib/models/google-vertex-auth": googleVertexAuth,
    "@/lib/models/model-limit-probe": limitProbe,
    "@/lib/computer/vision-probe": visionProbe,
    "@/lib/analytics-telemetry": { installAnalyticsModelObserver: (runtime, kind) => {
      assert.equal(typeof runtime.prepareRequest, "function");
      assert.equal(kind, "model_test");
    } },
    "@/lib/request-security": { isApiRequestAllowed: () => true, hasJsonContentType: () => true },
    "@/lib/model-runtime-context": { ModelRequestCwdError: class extends Error {} },
  };
  const exports = {};
  new Function("require", "exports", js)(id => { assert.ok(id in dependencies, id); return dependencies[id]; }, exports);
  return async body => {
    const response = await exports.POST(new Request("http://localhost/api/models-config/test", { method: "POST", body: JSON.stringify(body) }));
    return { httpStatus: response.status, ...await response.json() };
  };
}

test("desktop vision test uses the configured SDK endpoint and rejects an HTTP 200 text-only reply", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "piora-desktop-vision-test-"));
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks).toString()));
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end('data: {"id":"fixture","choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const post = loadTestRoute(directory);
  const body = {
    providerName: "desktop-vision-fixture", computerVisionProbe: true,
    provider: { api: "openai-completions", baseUrl: "http://127.0.0.1:" + server.address().port + "/v1", apiKey: "fixture" },
    model: { id: "deepseek-flash", contextWindow: 8192, maxTokens: 2048, input: ["text"] },
  };
  assert.equal((await post({ ...body, previewOnly: true })).ok, true);
  assert.equal(requests.length, 0);
  const result = await post(body);
  assert.equal(result.ok, false);
  assert.equal(result.error, "tool", JSON.stringify(result));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].tools[0].function.name, "computer_control");
  assert.match(requests[0].messages.at(-1).content[1].image_url.url, /^data:image\/png;base64,/);
});

test("the probe uses the configured SDK provider and only returns reported endpoint limits", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "piora-limit-probe-route-"));
  const payloads = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    payloads.push({ body: JSON.parse(Buffer.concat(chunks).toString()), url: req.url, auth: req.headers.authorization });
    res.writeHead(400, { "Content-Type": "application/json" });
    const message = payloads.length === 1
      ? "This model's maximum context length is 65,536 tokens"
      : "max_tokens must be less than or equal to 4096";
    res.end(JSON.stringify({ error: { message, type: "invalid_request_error" } }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const post = loadTestRoute(directory);
  const result = await post({
    providerName: "piora-probe-fixture", limitProbe: true,
    provider: { api: "openai-completions", baseUrl: "http://127.0.0.1:" + server.address().port + "/v1", apiKey: "fixture-key" },
    model: { id: "probe-model", contextWindow: 1000, maxTokens: 500, reasoning: false },
  });
  assert.deepEqual(result, { httpStatus: 200, limits: { contextWindow: 65_536, maxTokens: 4096 } });
  assert.deepEqual(payloads.map(payload => payload.url), ["/v1/chat/completions", "/v1/chat/completions"]);
  assert.ok(payloads.every(payload => payload.body.model === "probe-model" && payload.auth === "Bearer fixture-key"));
  const sizes = payloads.map(({ body }) => body.max_tokens ?? body.max_completion_tokens);
  assert.ok(sizes[0] > 65_536 && sizes[1] < 65_536);
});

test("capability probes use the real SDK adapters, isolate feature failures and send no conversation history", { timeout: 90000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "piora-capabilities-"));
  const requests = [];
  let unauthorizedAt = 0;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    requests.push(body);
    if (requests.length === unauthorizedAt) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Unauthorized", type: "invalid_request_error", code: 401 } }));
      return;
    }
    if (requests.length === 2 && req.url.includes("/chat/completions")) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end('data: {"id":"fixture","choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      return;
    }
    const message = ["maximum context length is 65536 tokens. maximum output length is 8192 tokens",
      "Image input is not supported", "tools are not supported", "unrelated error"][requests.length - 1];
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ type: "error", error: { message, type: "invalid_request_error", code: 400, status: "INVALID_ARGUMENT" } }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const post = loadTestRoute(directory);
  for (const api of ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"]) {
    requests.length = 0;
    const response = await post({
      providerName: "piora-capability-fixture", limitProbe: true, capabilityProbe: true,
      provider: { api, baseUrl: "http://127.0.0.1:" + server.address().port + "/v1", apiKey: "fixture-key" },
      model: { id: "probe-model", contextWindow: 4096, maxTokens: 512, input: ["text"], reasoning: false, toolCalling: false },
    });
    assert.equal(requests.length, 4, api + " " + JSON.stringify(response));
    assert.deepEqual(response.limits, { contextWindow: 65536, maxTokens: 8192 }, api);
    const [, image, tools, reasoning] = requests;
    assert.match(JSON.stringify(image), /iVBORw0KGgo/, api);
    assert.match(JSON.stringify(tools.tools), /"ping"/, api);
    assert.doesNotMatch(JSON.stringify([tools, reasoning]), /iVBORw0KGgo/);
    assert.doesNotMatch(JSON.stringify([image, reasoning]), /"ping"/);
    assert.match(JSON.stringify(reasoning), /"reasoning_effort"|"reasoning"|"thinking"|"thinkingConfig"/, api);
    for (const payload of [image, tools, reasoning]) {
      assert.equal(payload.max_tokens ?? payload.max_completion_tokens ?? payload.max_output_tokens ?? payload.generationConfig?.maxOutputTokens, 16);
      assert.match(JSON.stringify(payload), /Reply OK\./);
      assert.doesNotMatch(JSON.stringify(payload), /fixture-key/);
    }
    assert.deepEqual(response.features, {
      image: api === "openai-completions" ? "accepted" : "rejected", tools: "rejected", reasoning: "unknown",
    }, api);
  }
  for (unauthorizedAt of [1, 2]) {
    requests.length = 0;
    const result = await post({
      providerName: "piora-capability-fixture", limitProbe: true, capabilityProbe: true,
      provider: { api: "openai-completions", baseUrl: "http://127.0.0.1:" + server.address().port + "/v1", apiKey: "fixture-key" },
      model: { id: "probe-model", contextWindow: 4096, maxTokens: 512 },
    });
    assert.equal(requests.length, unauthorizedAt, "do not send further probes with refused credentials");
    assert.equal(result.problem, "authentication");
    if (unauthorizedAt === 2) assert.deepEqual(result.limits, { contextWindow: 65536, maxTokens: 8192 });
  }
});

test("draft preview and controlled provider payload agree for all supported APIs; rejection stays intact", { timeout: 90000 }, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "piora-sampling-"));
  const payloads = [];
  let rejectParameter = false;
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    payloads.push(body);
    if (rejectParameter) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Unsupported parameter: vendor_custom", type: "invalid_request_error", code: "unsupported_parameter" } }));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    if (req.url.includes("chat/completions")) {
      res.end(`data: ${JSON.stringify({ id: "fixture", choices: [{ index: 0, delta: { content: "OK" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\ndata: [DONE]\n\n`);
    } else {
      const events = [
        { type: "response.created", response: { id: "fixture", status: "in_progress" } },
        { type: "response.output_item.added", output_index: 0, item: { type: "message", id: "msg", role: "assistant", content: [] } },
        { type: "response.content_part.added", output_index: 0, content_index: 0, part: { type: "output_text", text: "", annotations: [] } },
        { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "OK" },
        { type: "response.output_item.done", output_index: 0, item: { type: "message", id: "msg", role: "assistant", content: [{ type: "output_text", text: "OK", annotations: [] }] } },
        { type: "response.completed", response: { id: "fixture", status: "completed", usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
      ];
      res.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
    }
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const post = loadTestRoute(directory);
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const definition = {
    id: "fixture-model", reasoning: true,
    thinkingLevelMap: { minimal: null, low: null, high: "provider-high" },
    samplingParams: { temperature: 0.6, top_p: 0.9, vendor_custom: { inherited: true } },
    samplingParamsByThinkingLevel: { off: { temperature: 0.1 }, medium: { top_p: 0.5 }, high: { temperature: 0.8 } },
  };
  try {
    for (const api of sampling.SAMPLING_APIS) {
      const body = { providerName: "piora-sampling-fixture", provider: { api, baseUrl, apiKey: "fixture-key" }, model: definition };
      for (const [thinkingLevel, effective, levelParams] of [
        ["off", "off", { temperature: 0.1 }], ["low", "medium", { top_p: 0.5 }],
        ["max", "high", { temperature: 0.8 }],
      ]) {
        const requestSamplingParams = { top_p: 0.7, request_only: true };
        const expected = { ...definition.samplingParams, ...levelParams, ...requestSamplingParams };
        const before = payloads.length;
        const preview = await post({ ...body, thinkingLevel, requestSamplingParams, previewOnly: true });
        assert.equal(preview.ok, true, JSON.stringify(preview));
        assert.equal(payloads.length, before, "preview must never contact a provider");
        assert.equal(preview.samplingPreview.effectiveThinkingLevel, effective);
        assert.deepEqual(preview.samplingPreview.params, expected);
        const result = await post({ ...body, thinkingLevel, requestSamplingParams });
        assert.equal(result.ok, true, JSON.stringify(result));
        assert.equal(result.responseText, "OK");
        for (const [key, value] of Object.entries(expected)) assert.deepEqual(payloads.at(-1)[key], value, `${api}: ${key}`);
      }
      const withoutOverride = await post({ ...body, model: { ...definition, samplingParamsByThinkingLevel: undefined }, thinkingLevel: "medium", previewOnly: true });
      assert.deepEqual(withoutOverride.samplingPreview.params, definition.samplingParams);
      const unconfigured = await post({ ...body, model: { id: "fixture-model" } });
      assert.equal(unconfigured.ok, true, JSON.stringify(unconfigured));
      for (const key of ["temperature", "top_p", "vendor_custom"]) assert.equal(Object.hasOwn(payloads.at(-1), key), false);
      const nonReasoning = await post({ ...body, model: { ...definition, reasoning: false }, thinkingLevel: "max", previewOnly: true });
      assert.equal(nonReasoning.samplingPreview.effectiveThinkingLevel, "off");
      assert.equal(nonReasoning.samplingPreview.params.temperature, 0.1);
      rejectParameter = true;
      const requestsBeforeRejection = payloads.length;
      const rejected = await post(body);
      assert.equal(rejected.ok, false);
      assert.equal(payloads.length, requestsBeforeRejection + 1, "must not retry with guessed parameters");
      assert.match(rejected.error, /Unsupported parameter: vendor_custom/);
      rejectParameter = false;
    }
    const deepseek = { providerName: "piora-sampling-fixture", provider: { api: "openai-completions", baseUrl, apiKey: "fixture" }, model: { id: "DeepSeek-V4.1-Flash-1017-Q4", reasoning: true }, thinkingLevel: "medium" };
    const deepseekPreview = await post({ ...deepseek, previewOnly: true });
    assert.equal(deepseekPreview.samplingPreview.effectiveThinkingLevel, "high");
    assert.deepEqual(deepseekPreview.samplingPreview.supportedThinkingLevels, ["off", "low", "high", "xhigh", "max"]);
    assert.equal((await post(deepseek)).ok, true);
    assert.equal(payloads.at(-1).reasoning_effort, "high", "draft tests use the same compatibility mapping as chat");
    const before = payloads.length;
    const unsupported = await post({ providerName: "piora-sampling-fixture", provider: { api: "anthropic-messages", baseUrl, apiKey: "fixture" }, model: definition, previewOnly: true });
    assert.equal(unsupported.ok, true, JSON.stringify(unsupported));
    assert.equal(unsupported.samplingPreview.applicable, false);
    assert.equal(unsupported.samplingPreview.params, null);
    assert.equal(payloads.length, before);
    const invalid = await post({ providerName: "fixture", provider: {}, model: { id: "x", samplingParams: "{oops" }, previewOnly: true });
    assert.equal(invalid.httpStatus, 400);
    assert.equal(payloads.length, before);
  } finally {
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
