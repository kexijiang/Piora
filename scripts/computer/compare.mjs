// Opt-in, non-production test. Only a fresh, purpose-built WinForms app is
// eligible for consent. Native SendInput requires the foreground window.
import { createJiti } from "jiti";
import { spawn, execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdtempSync, mkdirSync, unlinkSync, rmdirSync, lstatSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { createHash, randomInt } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { computerModelProfile } from "./profile.mjs";
import { validateLabAction } from "./lab-scope.mjs";

const args = process.argv.slice(2);
const mode = args[0];
if (!["--real", "--scripted", "--probe"].includes(mode)) throw new Error("Specify --real, --probe or --scripted");
const selected = args[1] || "both";
if (!["both", "native", "dsh"].includes(selected)) throw new Error("Specify native, dsh or both");
const dir = dirname(fileURLToPath(import.meta.url));
const jiti = createJiti(import.meta.url, { fsCache: false });
const load = name => jiti.import(resolve(dir, "../../lib", name + ".ts"));
const { computerDescription, computerParameters } = await load("computer/tool");
const { computerVisionPayload } = await load("computer/vision-transport");
const { probeComputerVision } = await load("computer/vision-probe");
const { prepareModelImageContext } = await load("model-image-context");
const { omitHistoricalImages } = await load("image-context");
const dest = resolve(process.env.PIORA_CUA_REPORT || ".verification/cua-comparison");
mkdirSync(dest, { recursive: true });
const stamp = Date.now();
const report = { mode, when: new Date().toISOString(), runs: [] };
const file = join(dest, stamp + mode + ".json");
const save = () => writeFileSync(file, JSON.stringify(report, null, 2) + "\n");
let runtime, model;
if (mode !== "--scripted") {
  const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
  const profile = await computerModelProfile();
  report.profileSource = profile.source;
  runtime = await ModelRuntime.create(profile.options);
  model = runtime.getModel("deepseek", "deepseek-flash");
  if (model?.id !== "deepseek-flash" || model.api !== "openai-completions" ||
      new URL(model.baseUrl).origin !== "https://api.deepseek.com") throw new Error("Official DeepSeek endpoint required");
  report.model = model.id;
  report.probe = await probeComputerVision(runtime, model);
  save();
  console.log("Official DeepSeek probe:", report.probe);
  if (!report.probe.ok) process.exitCode = 1;
}
const scripted = [
  ["click", { x:500, y:543 }], ["click", { x:330, y:419 }], ["type", { text:"星河2026" }],
  ["click", { x:750, y:775 }], ["click", { x:250, y:775 }], ["click", { x:750, y:775 }],
];
const goal = "Use only the PioraCuaLab test window. Begin with observe and input.app=PioraCuaLab. Click the blue tile, enter exactly 星河2026 in the text field, choose Check, then Review, then Finish. Verify Complete on screen and reply only with the six digits shown on that final screen. One computer_control call at a time, pass arguments in input (including latest frameId). Only act inside the client area. Do not submit any other text, run code, switch apps or interact with the system.";
const expected = ["tile", "text", "review", "finished"];
const tool = { name: "computer_control", description: computerDescription, parameters: computerParameters };

async function compare(name) {
  const { openWindowSession } = await load("computer/backends");
  const started = Date.now();
  const record = { name, passed: false, steps: [], usage: { input:0, output:0, cacheRead:0, cacheWrite:0 }, requests:0, grants:0, misses:0 };
  report.runs.push(record);
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "piora-cua-lab-")));
  const exe = join(folder, "PioraCuaLab.exe");
  const journal = join(folder, "events.log");
  const events = () => existsSync(journal) ? readFileSync(journal, "utf8").trim().split(/\s+/) : [];
  let child, session;
  const signal = AbortSignal.timeout(300000);
  try {
    execFileSync(join(process.env.SystemRoot, "Microsoft.NET/Framework64/v4.0.30319/csc.exe"),
      ["/nologo","/target:winexe","/codepage:65001","/out:"+exe, join(dir, "CuaLab.cs")], { windowsHide:true });
    const receipt = String(randomInt(100000, 1000000));
    child = spawn(exe, [journal, receipt], { stdio:"ignore" });
    for (let i=0; i<300 && child.exitCode===null && !events().includes("ready"); i++) await delay(100);
    if (!events().includes("ready")) throw new Error("Lab did not start");
    const nativeId = "win:"+createHash("sha256").update(exe.toUpperCase()).digest("hex").toUpperCase();
    session = openWindowSession(name, async (app, reason) => {
      if (child.exitCode !== null || child.signalCode !== null) return false;
      // WindowSession asks for (name, id), DSH also asks for (id, description).
      // Neither form may grant access to another process with the same name.
      const lab = /^PioraCuaLab(?:\.exe)?$/i.test(app);
      if (name === "native" ? !lab || reason !== nativeId
        : (lab ? reason : app).toLowerCase() !== exe.toLowerCase()) return false;
      record.grants++;
      return true;
    });
    await session.connect(signal);
    record.setupMs = Date.now()-started;
    const taskStart = Date.now();
    const messages = [{ role:"user", content:goal, timestamp:Date.now() }];
    let action;
    let frameId;
    let windowId;
    let ref;
    for (let i=0; i<15; i++) {
      signal.throwIfAborted();
      if (child.exitCode !== null) throw new Error("Test app closed");
      let call;
      if (mode === "--scripted") {
        const [operation, input] = i===0 ? ["observe",{app:"PioraCuaLab"}] : scripted[i-1] ?? [];
        if (!operation) break;
        action = { operation, input:{ ...input, frameId } };
        if (args.includes("--uia") && i>=4) {
          if (!ref) throw new Error("No UI Automation invoke reference available");
          action = { operation:"invoke", input:{ ref, frameId } };
        }
      } else {
        const context = { tools:[tool], messages:await prepareModelImageContext(omitHistoricalImages(messages), signal) };
        record.requests++;
        let status;
        const response = await runtime.completeSimple(model, context, {
          signal, reasoning:"low", timeoutMs:50000, maxRetries:0, maxTokens:1800, disableContinuation:true, cacheRetention:"none",
          onResponse: response => { status = response.status; },
          onPayload(payload, target) {
            const next = computerVisionPayload(payload, target, context.messages);
            if (next !== payload) record.nativeToolImages = true;
            return next;
          },
        });
        for (const field of Object.keys(record.usage)) record.usage[field] += response.usage?.[field] || 0;
        if (response.stopReason === "error" || response.stopReason === "aborted") throw new Error("Model request failed: "+response.stopReason+" (HTTP "+(status ?? "unknown")+")");
        messages.push(response);
        const calls = response.content.filter(c=>c.type==="toolCall");
        if (!calls.length) {
          record.modelFinished = response.stopReason === "stop";
          const answer = response.content.filter(block=>block.type==="text").map(block=>block.text).join("").trim();
          record.receiptMatched = answer === receipt;
          break;
        }
        if (calls.length !== 1 || calls[0].name !== tool.name) throw new Error("Expected one sequential window tool");
        call = calls[0];
        action = call.arguments;
      }
      const { operation, input = {} } = action;
      // This fixture exposes no system shortcuts, clipboard, other apps or arbitrary typing.
      validateLabAction(operation, input, windowId);
      const began = Date.now();
      const result = await session.run(operation, input, signal);
      const data = JSON.parse(result.content[0].text);
      const image = result.content.find(c=>c.type === "image");
      if (!image || data.app?.toLowerCase().replace(/\.exe$/,"") !== "pioracualab") {
        throw new Error(data.error || (data.apps ? "Fixture application not found" : "Expected a single lab window"));
      }
      windowId ??= data.windowId;
      if (!windowId || data.windowId !== windowId) throw new Error("Lab window changed");
      ref = /\[ref=(u\d+)\]\s+Button (?:Check|Review|Finish)/.exec(data.controls ?? "")?.[1];
      if (name==="native") record.uia = record.uia || Boolean(ref);
      frameId = data.frameId;
      const step = { operation, ms:Date.now()-began, changed:data.changed, events:events() };
      if (input.windowId != null) step.repeatedWindowId = true;
      record.steps.push(step);
      console.log(name, step);
      if (i===0 || step.events.includes("finished")) {
        writeFileSync(join(dest, stamp+mode+"-"+name+(i===0?"-initial":"-final")+".png"),Buffer.from(image.data,"base64"));
      }
      if (mode === "--scripted") {
        if (step.events.includes("finished")) break;
        continue;
      }
      messages.push({role:"toolResult",toolCallId:call.id,toolName:tool.name,content:result.content,
        details:result.details,timestamp:Date.now(),isError:false});
    }
    record.taskMs = Date.now()-taskStart;
    record.passed = expected.every((event,i)=>events().filter(e=>expected.includes(e))[i]===event) &&
      (mode==="--scripted" || (record.modelFinished === true && record.receiptMatched === true));
    if (!record.passed) process.exitCode=1;
  } catch (error) {
    process.exitCode=1;
    record.error = String(error.message).replace(/sk-[a-zA-Z0-9]+/g,"[redacted]").slice(0,450);
    console.log(name, record.error);
  } finally {
    record.completed = expected.filter(event=>events().includes(event));
    record.misses = events().filter(e=>e==="miss").length;
    record.totalMs = Date.now()-started;
    try { await session?.close(); } finally {
      if (child && child.exitCode === null && child.signalCode===null) {
        const exited = once(child,"exit");
        child.kill();
        await exited;
      }
      for (const path of [journal,exe]) {
        if (existsSync(path) && lstatSync(path).isFile() && dirname(realpathSync(path))===folder) unlinkSync(path);
      }
      rmdirSync(folder);
    }
    save();
  }
}

if (mode === "--scripted" || (mode === "--real" && report.probe.ok)) {
  const backends = selected === "both" ? ["native", "dsh"] : [selected];
  if (args.includes("--dsh-first")) backends.reverse();
  for (const backend of backends) await compare(backend);
}
console.log(file);
