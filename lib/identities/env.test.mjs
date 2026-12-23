import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const root = mkdtempSync(join(tmpdir(), "piora-identity-env-"));
process.env.PI_CODING_AGENT_DIR = join(root, "agent");
process.env.PIORA_DESKTOP_USER_DATA = join(root, "desktop");
process.env.PIORA_ROOMS_ROOT = join(root, "rooms");

const jiti = createJiti(import.meta.url, { alias: { "@": join(import.meta.dirname, "../..") } });
const { saveIdentity, directoryFile } = await jiti.import("./store.ts");
const { allowFileRoot } = await jiti.import("../file-access.ts");
const envStore = await jiti.import("./env-store.ts");
const envRuntime = await jiti.import("./env-runtime.ts");
const envRoute = await jiti.import("../../app/api/identities/env/route.ts");
const identitiesRoute = await jiti.import("../../app/api/identities/route.ts");

test.after(() => {
  rmSync(root, { force: true, recursive: true, maxRetries: 5 });
});

test("env-store isolates secrets from directory.json, validates keys, and enforces identity > workspace > system precedence", () => {
  const person = saveIdentity({ name: "EnvTester", specialty: "testing", tone: "ocean" });
  const workspace = join(root, "workspace-a");
  mkdirSync(workspace, { recursive: true });

  assert.throws(() => envStore.saveScopeEntries("identity", person.id, [{ key: "123BAD", value: "x" }]), /无效的环境变量名/);
  assert.throws(() => envStore.saveScopeEntries("identity", person.id, [{ key: "PIORA_DESKTOP_AUTH_TOKEN", value: "x" }]), /保留字段/);
  assert.throws(() => envStore.saveScopeEntries("identity", person.id, [
    { key: "FOO", value: "1" },
    { key: "FOO", value: "2" },
  ]), /重复定义/);

  envStore.saveScopeEntries("workspace", workspace, [
    { key: "SHARED", value: "from-workspace", secret: false, enabled: true },
    { key: "ONLY_WS", value: "ws-val", secret: false, enabled: true },
    { key: "WS_SECRET", value: "ws-top-secret-999", secret: true, enabled: true },
    { key: "DISABLED_VAR", value: "should-not-apply", secret: false, enabled: false },
  ]);
  const savedIdentity = envStore.saveScopeEntries("identity", person.id, [
    { key: "SHARED", value: "from-identity", secret: false, enabled: true },
    { key: "API_TOKEN", value: "demo-secret-token-1234", secret: true, enabled: true },
    { key: "AUTH_HEADER", value: "Bearer ${API_TOKEN}", secret: false, enabled: true },
    { key: "PATH", value: "$PATH:/custom/bin", secret: false, enabled: true },
    { key: "PS_REF", value: "hello-$ENV:ONLY_WS-$$", secret: false, enabled: true },
    { key: "CYCLE_A", value: "$CYCLE_B", secret: false, enabled: true },
    { key: "CYCLE_B", value: "$CYCLE_A", secret: false, enabled: true },
  ]);

  // Masked responses never expose secret plaintext.
  const tokenRow = savedIdentity.find((row) => row.key === "API_TOKEN");
  assert.equal(tokenRow.value, "");
  assert.equal(tokenRow.hasValue, true);
  assert.equal(tokenRow.maskedValue, "••••••••");
  assert.ok(!readFileSync(directoryFile(), "utf8").includes("demo-secret-token-1234"));
  assert.equal(existsSync(envStore.envStoreFile()), true);

  // Keeping existing secret preserves plaintext when saving edits to other rows.
  envStore.saveScopeEntries("identity", person.id, [
    { key: "SHARED", value: "from-identity", secret: false, enabled: true },
    { key: "API_TOKEN", value: "", secret: true, enabled: true, keepExistingSecret: true },
    { key: "AUTH_HEADER", value: "Bearer ${API_TOKEN}", secret: false, enabled: true },
    { key: "PATH", value: "$PATH:/custom/bin", secret: false, enabled: true },
    { key: "PS_REF", value: "hello-$ENV:ONLY_WS-$$", secret: false, enabled: true },
    { key: "CYCLE_A", value: "$CYCLE_B", secret: false, enabled: true },
    { key: "CYCLE_B", value: "$CYCLE_A", secret: false, enabled: true },
  ]);
  assert.equal(envStore.revealScopeEntry("identity", person.id, "API_TOKEN").value, "demo-secret-token-1234");

  const resolved = envStore.resolveEffectiveEnv({
    identityId: person.id,
    projectRoot: workspace,
    baseEnv: { Path: "C:\\Windows\\System32", SYSTEM_ONLY: "sys-ok" },
    platform: "win32",
  });

  assert.equal(resolved.overrides.SHARED, "from-identity");
  assert.equal(resolved.overrides.ONLY_WS, "ws-val");
  assert.equal(resolved.overrides.DISABLED_VAR, undefined);
  assert.equal(resolved.overrides.PATH, "C:\\Windows\\System32:/custom/bin");
  assert.equal(resolved.overrides.PS_REF, "hello-ws-val-$");
  assert.equal(resolved.overrides.AUTH_HEADER, "Bearer demo-secret-token-1234");
  assert.equal(resolved.overrides.CYCLE_A, "");
  assert.equal(resolved.overrides.CYCLE_B, "");
  // Win32 merge replaces Path with PATH rather than keeping duplicate keys.
  assert.equal(resolved.merged.Path, undefined);
  assert.equal(resolved.merged.PATH, "C:\\Windows\\System32:/custom/bin");
  assert.equal(resolved.merged.SYSTEM_ONLY, "sys-ok");
  // Secret propagation marks AUTH_HEADER as secret and collects all secrets for redaction.
  assert.ok(resolved.secrets.includes("demo-secret-token-1234"));
  assert.ok(resolved.secrets.includes("Bearer demo-secret-token-1234"));
  assert.ok(resolved.secrets.includes("ws-top-secret-999"));
  assert.equal(resolved.effective.find((item) => item.key === "AUTH_HEADER").maskedValue, "••••••••");

  // Export is always redacted; re-importing redacted export does not clobber saved secrets.
  const dotenv = envStore.exportScopeEnvRedacted("identity", person.id, "dotenv");
  assert.ok(!dotenv.includes("demo-secret-token-1234"));
  assert.match(dotenv, /API_TOKEN=<REDACTED>/);
  const imported = envStore.importScopeEnvText("identity", person.id, dotenv + "NEW_VAR=hello\n", "dotenv");
  assert.equal(imported.skippedRedactedCount, 1);
  assert.ok(imported.importedCount >= 1);
  assert.equal(envStore.revealScopeEntry("identity", person.id, "API_TOKEN").value, "demo-secret-token-1234");
  assert.equal(envStore.readScopeEntries("identity", person.id).find((e) => e.key === "NEW_VAR")?.value, "hello");

  // System env listing never leaks values; importing copies selected values and marks sensitive keys secret.
  const sysKeys = envStore.listSystemEnvKeys({ SAFE_HOST: "example.com", MY_API_KEY: "secret-sys-val" });
  assert.deepEqual(sysKeys, [
    { key: "MY_API_KEY", sensitive: true },
    { key: "SAFE_HOST", sensitive: false },
  ]);
  envStore.importSystemEnvKeys("identity", person.id, ["SAFE_HOST", "MY_API_KEY"], {
    SAFE_HOST: "example.com",
    MY_API_KEY: "secret-sys-val",
  });
  const maskedAfterSys = envStore.readMaskedScopeEntries("identity", person.id);
  assert.equal(maskedAfterSys.find((e) => e.key === "SAFE_HOST").secret, false);
  assert.equal(maskedAfterSys.find((e) => e.key === "MY_API_KEY").secret, true);
  assert.equal(maskedAfterSys.find((e) => e.key === "MY_API_KEY").value, "");
  assert.equal(envStore.revealScopeEntry("identity", person.id, "MY_API_KEY").value, "secret-sys-val");

  assert.equal(envStore.deleteIdentityEnv(person.id), true);
  assert.deepEqual(envStore.readScopeEntries("identity", person.id), []);
});

test("streaming redactor scrubs secrets split across chunks and bash operations inject env + redact output", async () => {
  const secret = "super-secret-value-42";
  const emitted = [];
  const redactor = envRuntime.createSecretStreamRedactor([secret], (buf) => emitted.push(buf.toString("utf8")));
  // Split right in the middle of the secret across 3 chunks.
  redactor.push(Buffer.from("prefix super-sec", "utf8"));
  redactor.push(Buffer.from("ret-val", "utf8"));
  redactor.push(Buffer.from("ue-42 suffix", "utf8"));
  redactor.flush();
  assert.equal(emitted.join(""), "prefix [redacted] suffix");

  let capturedEnv;
  const fakeOps = {
    async exec(_cmd, _cwd, options) {
      capturedEnv = options.env;
      options.onData(Buffer.from("token=super-sec"));
      options.onData(Buffer.from("ret-value-42 done"));
      return { exitCode: 0 };
    },
  };
  const wrappedOps = envRuntime.createEnvAwareBashOperations(fakeOps, () => ({
    overrides: { CUSTOM_FLAG: "enabled", MY_SECRET: secret },
    merged: { ...process.env, CUSTOM_FLAG: "enabled", MY_SECRET: secret },
    secrets: [secret],
    effective: [],
  }));
  const chunks = [];
  await wrappedOps.exec("echo hi", root, {
    onData: (buf) => chunks.push(buf.toString("utf8")),
  });
  assert.equal(capturedEnv.CUSTOM_FLAG, "enabled");
  assert.equal(capturedEnv.MY_SECRET, secret);
  assert.equal(chunks.join(""), "token=[redacted] done");
});

test("installSessionEnvModelOverlay injects env into getAuth and streamSimple without clobbering caller overrides", async () => {
  const workspace = join(root, "workspace-model");
  mkdirSync(workspace, { recursive: true });
  envStore.saveScopeEntries("workspace", workspace, [
    { key: "ANTHROPIC_BASE_URL", value: "https://agent-proxy.example", secret: false, enabled: true },
    { key: "ANTHROPIC_API_KEY", value: "agent-secret-key", secret: true, enabled: true },
  ]);
  const calls = [];
  const fakeRuntime = {
    async getAuth(target, overrides) {
      calls.push({ method: "getAuth", target, env: overrides?.env });
      return undefined;
    },
    streamSimple(model, _context, options) {
      calls.push({ method: "streamSimple", model, env: options?.env });
      return null;
    },
  };
  envRuntime.installSessionEnvModelOverlay(fakeRuntime, "session-x", workspace);
  await fakeRuntime.getAuth("anthropic", { env: { EXTRA: "1" } });
  fakeRuntime.streamSimple({ provider: "anthropic", id: "claude" }, {}, { env: { ANTHROPIC_BASE_URL: "https://override.example" } });
  assert.equal(calls[0].env.ANTHROPIC_API_KEY, "agent-secret-key");
  assert.equal(calls[0].env.ANTHROPIC_BASE_URL, "https://agent-proxy.example");
  assert.equal(calls[0].env.EXTRA, "1");
  assert.equal(calls[1].env.ANTHROPIC_BASE_URL, "https://override.example");
  assert.equal(calls[1].env.ANTHROPIC_API_KEY, "agent-secret-key");
});

test("/api/identities/env enforces origin/content-type guards, no-store, and hides secrets from /api/identities", async () => {
  const person = saveIdentity({ name: "ApiEnv", specialty: "api", tone: "mint" });
  const workspace = join(root, "workspace-api");
  mkdirSync(workspace, { recursive: true });
  allowFileRoot(workspace);

  const crossOrigin = await envRoute.GET(new Request(`http://localhost/api/identities/env?identityId=${person.id}`, {
    headers: { host: "localhost", origin: "https://evil.example" },
  }));
  assert.equal(crossOrigin.status, 403);

  const badType = await envRoute.POST(new Request("http://localhost/api/identities/env", {
    method: "POST",
    headers: { host: "localhost", "Content-Type": "text/plain" },
    body: "{}",
  }));
  assert.equal(badType.status, 415);

  const postEnv = (body) => envRoute.POST(new Request("http://localhost/api/identities/env", {
    method: "POST",
    headers: { host: "localhost", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }));

  const saved = await postEnv({
    action: "save",
    identityId: person.id,
    cwd: workspace,
    scope: "identity",
    entries: [
      { key: "AGENT_SECRET", value: "very-secret-9999", secret: true, enabled: true },
      { key: "NODE_ENV", value: "staging", secret: false, enabled: true },
    ],
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.headers.get("cache-control"), "no-store");
  const savedText = await saved.text();
  assert.ok(!savedText.includes("very-secret-9999"));

  const getRes = await envRoute.GET(new Request(
    `http://localhost/api/identities/env?identityId=${encodeURIComponent(person.id)}&cwd=${encodeURIComponent(workspace)}`,
    { headers: { host: "localhost" } },
  ));
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get("cache-control"), "no-store");
  const getJson = await getRes.json();
  assert.equal(getJson.identityEntries.find((e) => e.key === "AGENT_SECRET").value, "");
  assert.equal(getJson.identityEntries.find((e) => e.key === "NODE_ENV").value, "staging");

  // /api/identities never leaks env values.
  const dirText = await (await identitiesRoute.GET()).text();
  assert.ok(!dirText.includes("very-secret-9999"));

  // Explicit reveal returns secret plaintext.
  const revealed = await postEnv({
    action: "reveal",
    identityId: person.id,
    scope: "identity",
    key: "AGENT_SECRET",
  });
  assert.equal(revealed.status, 200);
  assert.equal((await revealed.json()).value, "very-secret-9999");

  const applied = await postEnv({ action: "apply", identityId: person.id, scope: "identity" });
  assert.equal(applied.status, 200);
  assert.equal((await applied.json()).restartedCount, 0);
});
