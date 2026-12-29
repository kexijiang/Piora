import { randomInt } from "node:crypto";
import sharp from "sharp";
import type { Api, AssistantMessage, Context, Model } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { completeVisionRequest } from "../vision-request";
import { computerVisionPayload } from "./vision-transport";

export interface ComputerVisionResult {
  ok: boolean;
  latencyMs: number;
  stage: "input" | "tool" | "readback" | "complete";
  transport: "native" | "compat";
  error?: "timeout" | "cancelled" | "authentication" | "request" | "tool" | "target" | "readback";
  status?: number;
}

const WIDTH = 800;
const HEIGHT = 600;
const RADIUS = 42;
const TIMEOUT = 55_000;

async function challenge(color: string, oppositeTo?: number) {
  // Random targets are never included in the text, payload metadata or schema.
  // Put the second in the other half so repeating the first cannot pass.
  const right = oppositeTo === undefined ? randomInt(2) === 1 : oppositeTo < WIDTH / 2;
  const x = randomInt(70, WIDTH / 2 - 70) + (right ? WIDTH / 2 : 0);
  const y = randomInt(100, HEIGHT - 70);
  const image = await sharp(Buffer.from(`<svg width="${WIDTH}" height="${HEIGHT}" xmlns="http://www.w3.org/2000/svg">
    <rect width="100%" height="100%" fill="#f6f8fb"/><rect width="100%" height="36" fill="#dbe0ea"/>
    <circle cx="${x}" cy="${y}" r="${RADIUS}" fill="${color}"/></svg>`)).png().toBuffer();
  return {
    x,
    image: { type: "image" as const, mimeType: "image/png", data: image.toString("base64") },
    hit(px: unknown, py: unknown) {
      return typeof px === "number" && typeof py === "number" && Number.isInteger(px) && Number.isInteger(py)
        && Math.hypot(px * WIDTH / 1000 - x, py * HEIGHT / 1000 - y) <= RADIUS;
    },
  };
}

const tool = {
  name: "computer_control",
  description: "Click the blue button on the synthetic canvas once. Returns an updated canvas.",
  parameters: {
    type: "object", additionalProperties: false, required: ["x", "y"],
    properties: {
      x: { type: "integer", minimum: 0, maximum: 1000, description: "Horizontal fraction of full image width × 1000, left to right." },
      y: { type: "integer", minimum: 0, maximum: 1000, description: "Vertical fraction of full image height × 1000, top to bottom." },
    },
  },
};

/** Two independent vision decisions using the configured Pi provider. This
 * never resolves or dispatches a real desktop tool and makes no settings edits. */
export async function probeComputerVision(
  runtime: Pick<ModelRuntime, "completeSimple">,
  model: Model<Api>,
  clientSignal?: AbortSignal,
): Promise<ComputerVisionResult> {
  const started = Date.now();
  const deadline = AbortSignal.timeout(TIMEOUT);
  const signal = clientSignal ? AbortSignal.any([deadline, clientSignal]) : deadline;
  const context: Context = { tools: [tool], messages: [] };
  let stage: ComputerVisionResult["stage"] = "input";
  let transport: ComputerVisionResult["transport"] = "compat";
  let status: number | undefined;
  const result = (error?: ComputerVisionResult["error"]): ComputerVisionResult =>
    ({ ok: !error, latencyMs: Date.now() - started, stage, transport, error, status });
  async function complete(): Promise<AssistantMessage> {
    signal.throwIfAborted();
    status = undefined;
    return completeVisionRequest(requestSignal => runtime.completeSimple({ ...model, input: ["text", "image"] }, context, {
      maxTokens: 1024, maxRetries: 0, timeoutMs: 27_000, cacheRetention: "none", disableContinuation: true,
      signal: requestSignal, reasoning: model.reasoning ? "low" : undefined,
      onResponse: response => { status = response.status; },
      onPayload: (payload, target) => {
        const next = computerVisionPayload(payload, target, context.messages);
        if (next !== payload) transport = "native";
        return next;
      },
    }), signal);
  }
  try {
    signal.throwIfAborted();
    const first = await challenge("#1762ff");
    context.messages.push({ role: "user", timestamp: Date.now(), content: [
      { type: "text", text: "On this simulated screen, call computer_control once at the blue circle's center. Then inspect the new image from the tool and reply only with the green circle's center as x,y. For BOTH images use normalized integers from (0,0) at the top left through (500,500) at the center to (1000,1000) at the bottom right. Convert each axis independently from pixels." },
      first.image,
    ] });
    const assistant = await complete();
    stage = "tool";
    const calls = assistant.content.filter(block => block.type === "toolCall");
    const call = calls[0];
    if (calls.length !== 1 || call.name !== tool.name || !call.id || call.argumentsError) return result("tool");
    if (!first.hit(call.arguments.x, call.arguments.y)) return result("target");
    stage = "readback";
    const next = await challenge("#058842", first.x);
    context.messages.push(assistant, {
      role: "toolResult", toolCallId: call.id, toolName: tool.name, timestamp: Date.now(),
      details: { frameId: "synthetic" }, isError: false, content: [
        { type: "text", text: "Here is the updated canvas. Report the green center as x,y without calling tools." },
        next.image,
      ],
    });
    const answer = await complete();
    const text = answer.content.filter(block => block.type === "text").map(block => block.text).join("");
    const point = /^\s*[(\[]?\s*(\d{1,4})\s*[,，]\s*(\d{1,4})\s*[)\]]?\s*$/.exec(text);
    if (answer.stopReason !== "stop" || !point || !next.hit(Number(point[1]), Number(point[2]))) return result("readback");
    stage = "complete";
    return result();
  } catch (error) {
    if (clientSignal?.aborted) return result("cancelled");
    const message = error instanceof Error ? error.message : "";
    if (deadline.aborted || /timed?\s*out/i.test(message)) return result("timeout");
    if (status === 401 || status === 403 || /(?:missing|invalid|no) (?:api key|credential)/i.test(message)) return result("authentication");
    return result("request");
  }
}
