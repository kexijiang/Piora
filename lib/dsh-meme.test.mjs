import { listenForBrowser } from "./http/browser-listener.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const { memeNetwork, prepareMemeRuntime, DSH_MEME_VERSION, DSH_MEME_INTEGRITY } = await jiti.import("../desktop/src/dsh-meme-install.ts");
const { petEnvironment, verifyDownload } = await jiti.import("../desktop/src/dsh-pet-install.ts");
const { DshMemeManager } = await jiti.import("../desktop/src/dsh-meme-manager.ts");
test("pinned meme installation shares proxy and CA policy while isolating registry overrides and credentials", () => {
  assert.equal(DSH_MEME_VERSION, "0.1.76"); assert.throws(() => verifyDownload(Buffer.from("tampered"), DSH_MEME_INTEGRITY));
  const source = { PIORA_DSH_MEME_REGISTRY: "https://meme.invalid/npm/", PIORA_DSH_PET_REGISTRY: "https://pet.invalid/", NPM_CONFIG_REGISTRY: "https://npm.invalid/", HTTPS_PROXY: "http://user:pass@proxy.invalid:8080", NODE_EXTRA_CA_CERTS: "extra.pem", npm_config_cafile: "npm.pem", OPENAI_API_KEY: "secret", NODE_OPTIONS: "--require unwanted.js" };
  const network = memeNetwork(source);
  assert.equal(network.registry, "https://meme.invalid/npm/");
  assert.equal(network.environment.HTTPS_PROXY, source.HTTPS_PROXY);
  assert.equal(network.environment.NPM_CONFIG_CAFILE, "npm.pem"); assert.equal(network.environment.NODE_EXTRA_CA_CERTS, "extra.pem");
  const child = petEnvironment("fixture", source, network);
  assert.equal(child.OPENAI_API_KEY, undefined); assert.equal(child.NODE_OPTIONS, undefined); assert.equal(child.NODE_TLS_REJECT_UNAUTHORIZED, undefined);
  assert.equal(memeNetwork({ PIORA_DSH_PET_REGISTRY: "https://pet.invalid/", NPM_CONFIG_REGISTRY: "https://npm.invalid/" }).registry, "https://npm.invalid/");
  assert.equal(memeNetwork(source, { mode: "direct", proxyUrl: "", bypass: "" }).environment.HTTPS_PROXY, "");
  assert.equal(memeNetwork(source, { mode: "manual", proxyUrl: "http://manual.invalid:123", bypass: "internal" }).environment.HTTPS_PROXY, "http://manual.invalid:123");
  assert.throws(() => memeNetwork({ PIORA_DSH_MEME_REGISTRY: "https://token@mirror.invalid/" }));
});
test("bundled index adaptation is pinned, idempotent, and preserves edits across program reinstall", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "piora-meme-adapter-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pkg = path.join(root, "installed", "node_modules", "dsh-meme");
  fs.mkdirSync(path.join(pkg, "memes"), { recursive: true }); fs.writeFileSync(path.join(pkg, "memes", "index.db"), "original");
  const source = "export function bundledPacksDir() { return fileURLToPath(new URL('./memes', import.meta.url)) }";
  fs.writeFileSync(path.join(pkg, "memes.js"), source);
  await prepareMemeRuntime(root);
  const adapted = fs.readFileSync(path.join(pkg, "memes.js"), "utf8"); assert.match(adapted, /persistent bundled library/);
  const data = path.join(root, "home", "bundled-memes", "index.db"); fs.writeFileSync(data, "edited");
  await prepareMemeRuntime(root); assert.equal(fs.readFileSync(data, "utf8"), "edited");
  fs.writeFileSync(path.join(pkg, "memes.js"), source); await prepareMemeRuntime(root); assert.equal(fs.readFileSync(data, "utf8"), "edited");
  fs.writeFileSync(path.join(pkg, "memes.js"), "changed upstream layout"); await assert.rejects(prepareMemeRuntime(root), /Unsupported/);
});

test("cancelling a live Meme installation clears staging and retains library data", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "piora-meme-cancel-"));
  const home = path.join(root, "home");
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, "keep.txt"), "retained");
  let requested = false;
  const stalled = createServer((_request, response) => {
    requested = true;
    response.writeHead(200);
    response.write("unfinished");
  });
  await listenForBrowser(stalled,"127.0.0.1");
  const manager = new DshMemeManager({
    root, host: path.join(root, "never-launched.js"),
    model: async () => null, openPanel: async () => {}, closePanel: () => {},
    network: () => ({ registry: `http://127.0.0.1:${stalled.address().port}/`, environment: { NO_PROXY: "*" } }),
  });
  t.after(async () => {
    stalled.closeAllConnections();
    stalled.close();
    await manager.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  });
  assert.equal(manager.action("install").phase, "installing");
  for (let i = 0; !requested && i < 200; i++) await delay(25);
  assert.equal(requested, true, "wait until the registry request actually starts");
  manager.action("cancel");
  for (let i = 0; manager.status().phase === "installing" && i < 200; i++) await delay(25);
  assert.equal(manager.status().installed, false);
  assert.equal(manager.status().error, "Cancelled");
  assert.equal(manager.status().progress, null);
  assert.equal(fs.existsSync(path.join(root, "staging")), false);
  assert.equal(fs.readFileSync(path.join(home, "keep.txt"), "utf8"), "retained");
});

test("Meme host advertises its bound local endpoint and closes it on parent disconnect", {timeout:30000}, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"piora-meme-local-"));
  const pkg = path.join(root,"installed","node_modules","dsh-meme");
  fs.mkdirSync(pkg,{recursive:true});
  fs.writeFileSync(path.join(pkg,"index.js"), `
    exports.apply = ctx => {
      for (const name of ["send_meme","learn_meme","meme_list","meme_update"]) ctx.tools.register({name});
    };
  `);
  const child = spawn(process.execPath,["-e",`
    require("jiti").createJiti(process.cwd()+"/fixture-host.cjs").import("./desktop/src/dsh-meme-host.ts").then(()=>process.send("loaded"));
  `],{cwd:path.resolve(import.meta.dirname,".."),stdio:["ignore","ignore","pipe","ipc"],windowsHide:true});
  let errors = "";
  child.stderr.on("data",data=>{ errors += String(data); });
  const ended = once(child,"exit");
  t.after(async()=>{
    if (child.exitCode === null && !child.signalCode) child.kill();
    await ended;
    fs.rmSync(root,{recursive:true,force:true,maxRetries:4});
  });
  const token = "test-only-token";
  const receive = () => Promise.race([once(child,"message"),ended.then(()=>{throw new Error(errors || "Host exited before ready");})]);
  assert.equal((await receive())[0],"loaded");
  const message = receive();
  child.send({type:"init",token,root});
  const [ready] = await message;
  assert.equal(ready.type,"ready",JSON.stringify(ready));
  assert.ok(ready.port>=20000 && ready.port<=65535);
  const url = "http://127.0.0.1:"+ready.port+"/__piora";
  assert.equal((await fetch(url)).status,403);
  const response = await fetch(url,{
    method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},
    body:JSON.stringify({action:"schemas"}),signal:AbortSignal.timeout(5000),
  });
  assert.equal(response.status,200);
  assert.deepEqual((await response.json()).map(row=>row.name),["send_meme","learn_meme","meme_list","meme_update"]);
  child.disconnect();
  assert.equal((await ended)[0],0,errors);
});

test("meme extension hides dead meme tools from active prompt tools when DSH Meme is not running", async (t) => {
  const previousIpc = process.env.PIORA_DESKTOP_NETWORK_IPC;
  delete process.env.PIORA_DESKTOP_NETWORK_IPC;
  t.after(() => {
    if (previousIpc === undefined) delete process.env.PIORA_DESKTOP_NETWORK_IPC;
    else process.env.PIORA_DESKTOP_NETWORK_IPC = previousIpc;
  });

  const { default: registerMeme } = await jiti.import("../extensions/piora-meme.ts");
  let beforeStart;
  const tools = [];
  registerMeme({
    registerTool(tool) { tools.push(tool.name); },
    on(event, handler) { if (event === "before_agent_start") beforeStart = handler; },
  });
  assert.deepEqual(tools.sort(), ["learn_meme", "meme_list", "meme_update", "send_meme"]);
  assert.ok(beforeStart);

  const event = {
    type: "before_agent_start",
    systemPrompt: "BASE",
    systemPromptOptions: {
      selectedTools: ["read", "bash", "edit", "write", "send_meme", "meme_list", "learn_meme", "meme_update"],
    },
  };
  const result = await beforeStart(event);
  assert.equal(result, undefined);
  assert.deepEqual(event.systemPromptOptions.selectedTools, ["read", "bash", "edit", "write"]);
});
