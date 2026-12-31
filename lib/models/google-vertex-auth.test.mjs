import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": resolve(import.meta.dirname, "../..") },
});

test("Google Vertex helpers infer project_id, validate methods, and detect legacy marker", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "piora-vertex-auth-"));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const saPath = join(root, "vertex-sa.json");
  await writeFile(saPath, JSON.stringify({
    type: "service_account",
    project_id: "demo-gcp-project",
    client_email: "bot@demo-gcp-project.iam.gserviceaccount.com",
  }), "utf8");

  const adcDir = join(root, ".config", "gcloud");
  await mkdir(adcDir, { recursive: true });
  const adcPath = join(adcDir, "application_default_credentials.json");
  await writeFile(adcPath, JSON.stringify({
    type: "authorized_user",
    quota_project_id: "quota-adc-project",
  }), "utf8");

  const vertexMod = await jiti.import("./google-vertex-auth.ts");
  const env = { HOME: root, USERPROFILE: root };

  assert.equal(vertexMod.inferVertexProjectFromCredentialsFile(saPath, env), "demo-gcp-project");
  assert.equal(vertexMod.inferVertexProjectFromCredentialsFile(adcPath, env), "quota-adc-project");
  assert.equal(vertexMod.inferVertexProjectFromCredentialsFile(join(root, "missing.json"), env), undefined);

  // Legacy placeholder key in api-key mode produces clear guidance.
  assert.throws(
    () => vertexMod.validateAndNormalizeGoogleVertexSubmission({ method: "api-key", apiKey: "gcp-vertex-credentials" }, env),
    /gcp-vertex-credentials/,
  );

  // Service-account mode auto-infers project_id and defaults location to global.
  const saSubmission = vertexMod.validateAndNormalizeGoogleVertexSubmission({
    method: "service-account",
    credentialsPath: saPath,
  }, env);
  assert.deepEqual(saSubmission, {
    method: "service-account",
    project: "demo-gcp-project",
    location: "global",
    credentialsPath: saPath,
  });

  // Missing service-account file fails with a clear message.
  assert.throws(
    () => vertexMod.validateAndNormalizeGoogleVertexSubmission({
      method: "service-account",
      credentialsPath: join(root, "does-not-exist.json"),
    }, env),
    /找不到可读的服务账号 JSON 文件/,
  );

  // ADC mode infers quota_project_id from ~/.config/gcloud/application_default_credentials.json.
  const adcSubmission = vertexMod.validateAndNormalizeGoogleVertexSubmission({
    method: "adc",
    location: "us-central1",
  }, env);
  assert.deepEqual(adcSubmission, {
    method: "adc",
    project: "quota-adc-project",
    location: "us-central1",
  });

  // Summary detects legacy marker + stored env.
  const authPath = join(root, "auth.json");
  await writeFile(authPath, JSON.stringify({
    "google-vertex": {
      type: "api_key",
      key: "gcp-vertex-credentials",
      env: {
        GOOGLE_CLOUD_PROJECT: "stored-proj",
        GOOGLE_CLOUD_LOCATION: "europe-west4",
      },
    },
  }), "utf8");
  const summary = vertexMod.readGoogleVertexConfigSummary({ authPath, environment: env });
  assert.equal(summary.method, "adc");
  assert.equal(summary.project, "stored-proj");
  assert.equal(summary.location, "europe-west4");
  assert.equal(summary.hasLegacyMarkerKey, true);
  assert.equal(summary.hasStoredKey, false);
  assert.equal(summary.defaultAdcExists, true);
});

test("ModelRuntime saves Vertex service-account credentials and preserves credential env and inferred project", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "piora-vertex-runtime-"));
  const savedEnv = new Map(
    ["GOOGLE_CLOUD_PROJECT", "GCLOUD_PROJECT", "GOOGLE_CLOUD_LOCATION", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_API_KEY"]
      .map((key) => [key, process.env[key]]),
  );
  for (const key of savedEnv.keys()) delete process.env[key];

  t.after(async () => {
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  });

  const authPath = join(root, "auth.json");
  const modelsPath = join(root, "models.json");
  const saPath = join(root, "sa.json");
  await writeFile(saPath, JSON.stringify({
    type: "service_account",
    project_id: "inferred-sa-project",
  }), "utf8");

  const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
  const vertexMod = await jiti.import("./google-vertex-auth.ts");

  // 1. Save via saveGoogleVertexCredential (service-account mode) and verify auth.json + status.
  const runtime1 = await ModelRuntime.create({ authPath, modelsPath });
  const normalized = vertexMod.validateAndNormalizeGoogleVertexSubmission({
    method: "service-account",
    credentialsPath: saPath,
  }, { HOME: root, USERPROFILE: root });
  await vertexMod.saveGoogleVertexCredential(runtime1, normalized);

  const stored = JSON.parse(await readFile(authPath, "utf8"));
  assert.deepEqual(stored["google-vertex"], {
    type: "api_key",
    env: {
      GOOGLE_CLOUD_PROJECT: "inferred-sa-project",
      GOOGLE_CLOUD_LOCATION: "global",
      GOOGLE_APPLICATION_CREDENTIALS: saPath,
    },
  });
  assert.equal(runtime1.getProviderAuthStatus("google-vertex").configured, true);

  // 2. Legacy auth.json containing BOTH key:"gcp-vertex-credentials" AND env still delivers env via installGoogleVertexCompat.
  await writeFile(authPath, JSON.stringify({
    "google-vertex": {
      type: "api_key",
      key: "gcp-vertex-credentials",
      env: {
        GOOGLE_CLOUD_PROJECT: "legacy-env-project",
        GOOGLE_CLOUD_LOCATION: "global",
        GOOGLE_APPLICATION_CREDENTIALS: saPath,
      },
    },
  }), "utf8");
  const runtime2 = await ModelRuntime.create({ authPath, modelsPath });
  vertexMod.installGoogleVertexCompat(runtime2, { authPath, environment: { HOME: root, USERPROFILE: root } });
  const model = runtime2.getModels("google-vertex")[0];
  assert.ok(model, "expected built-in google-vertex models");
  const auth2 = await runtime2.getAuth(model);
  assert.ok(auth2);
  assert.equal(auth2.env?.GOOGLE_CLOUD_PROJECT, "legacy-env-project");
  assert.equal(auth2.env?.GOOGLE_CLOUD_LOCATION, "global");
  assert.equal(auth2.env?.GOOGLE_APPLICATION_CREDENTIALS, saPath);

  // 3. auth.json omitting GOOGLE_CLOUD_PROJECT infers project_id from GOOGLE_APPLICATION_CREDENTIALS JSON.
  await writeFile(authPath, JSON.stringify({
    "google-vertex": {
      type: "api_key",
      env: {
        GOOGLE_CLOUD_LOCATION: "us-central1",
        GOOGLE_APPLICATION_CREDENTIALS: saPath,
      },
    },
  }), "utf8");
  const runtime3 = await ModelRuntime.create({ authPath, modelsPath });
  vertexMod.installGoogleVertexCompat(runtime3, { authPath, environment: { HOME: root, USERPROFILE: root } });
  const auth3 = await runtime3.getAuth(model);
  assert.ok(auth3, "expected google-vertex auth to resolve with inferred project_id");
  assert.equal(auth3.env?.GOOGLE_CLOUD_PROJECT, "inferred-sa-project");
  assert.equal(auth3.env?.GOOGLE_CLOUD_LOCATION, "us-central1");
});

test("modelErrorMessage returns actionable guidance for Vertex project, location, ADC, and OAuth proxy errors", async () => {
  const { modelErrorMessage } = await jiti.import("../model-error-message.ts");

  const missingProjectZh = modelErrorMessage(
    "Vertex AI requires a project ID. Set GOOGLE_CLOUD_PROJECT/GCLOUD_PROJECT or pass project in options.",
    "zh-CN",
  );
  assert.match(missingProjectZh.summary, /Google Vertex AI/);
  assert.match(missingProjectZh.summary, /Project ID/);
  assert.match(missingProjectZh.summary, /设置 → 模型设置 → Google Vertex AI/);

  const missingLocationZh = modelErrorMessage(
    "Vertex AI requires a location. Set GOOGLE_CLOUD_LOCATION or pass location in options.",
    "zh-CN",
  );
  assert.match(missingLocationZh.summary, /Location/);
  assert.match(missingLocationZh.summary, /global/);

  const missingLocationEn = modelErrorMessage(
    "Vertex AI requires a location. Set GOOGLE_CLOUD_LOCATION or pass location in options.",
    "en",
  );
  assert.match(missingLocationEn.summary, /Settings → Models → Google Vertex AI/);

  const oauthTimeoutZh = modelErrorMessage(
    "request to https://oauth2.googleapis.com/token failed, reason: connect ETIMEDOUT 142.250.1.95:443",
    "zh-CN",
  );
  assert.match(oauthTimeoutZh.summary, /网络代理/);
});

test("gaxios OAuth token requests honor Piora's desktop system proxy and manual proxy without external HTTPS_PROXY", async (t) => {
  const keys = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy", "PIORA_DESKTOP_NETWORK_IPC"];
  const saved = keys.map((key) => [key, process.env[key]]);
  const sendDesc = Object.getOwnPropertyDescriptor(process, "send");
  const connectedDesc = Object.getOwnPropertyDescriptor(process, "connected");
  const existingListeners = process.listeners("message");

  let proxiedUrls = [];
  const proxy = createServer((req, res) => {
    proxiedUrls.push(req.url);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ access_token: "proxied-token" }));
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const proxyPort = proxy.address().port;

  t.after(async () => {
    const { getGlobalDispatcher } = await import("undici");
    await getGlobalDispatcher().close().catch(() => {});
    proxy.closeAllConnections();
    await new Promise((resolveClose) => proxy.close(resolveClose));
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (sendDesc) Object.defineProperty(process, "send", sendDesc);
    else delete process.send;
    if (connectedDesc) Object.defineProperty(process, "connected", connectedDesc);
    else delete process.connected;
    for (const listener of process.listeners("message")) {
      if (!existingListeners.includes(listener)) process.removeListener("message", listener);
    }
  });

  for (const key of keys) delete process.env[key];
  process.env.PIORA_DESKTOP_NETWORK_IPC = "1";
  Object.defineProperty(process, "connected", { configurable: true, value: true });
  Object.defineProperty(process, "send", {
    configurable: true,
    value: (message, callback) => {
      const value = message.action === "resolve" ? `PROXY 127.0.0.1:${proxyPort}` : true;
      queueMicrotask(() => process.emit("message", {
        type: "pi-desktop:network-response",
        requestId: message.requestId,
        ok: true,
        value,
      }));
      callback?.(null);
      return true;
    },
  });

  const { applyNetworkProxySettings } = await jiti.import("../http-dispatcher.ts");
  applyNetworkProxySettings({ mode: "system", proxyUrl: "", bypass: "" }, 2_000);

  const require = createRequire(import.meta.url);
  const { Gaxios } = require("gaxios");
  const client = new Gaxios();
  const response = await client.request({
    url: "http://oauth2.googleapis.test/token",
    method: "POST",
    data: { grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer" },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(response.data, { access_token: "proxied-token" });
  assert.deepEqual(proxiedUrls, ["http://oauth2.googleapis.test/token"]);

  // Manual mode also routes gaxios through the configured manual proxy cleanly.
  proxiedUrls = [];
  applyNetworkProxySettings({ mode: "manual", proxyUrl: `http://127.0.0.1:${proxyPort}`, bypass: "" }, 2_000);
  const manualRes = await client.request({
    url: "http://oauth2.googleapis.test/token-manual",
    method: "POST",
    data: { grant_type: "test" },
  });
  assert.equal(manualRes.status, 200);
  assert.deepEqual(proxiedUrls, ["http://oauth2.googleapis.test/token-manual"]);
});

test("API route GET/POST /api/auth/api-key/google-vertex exposes vertexConfig, saves service-account credentials, and rejects placeholder marker", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "piora-vertex-route-"));
  const agentDir = join(root, "agent");
  await mkdir(agentDir, { recursive: true });
  const envKeys = ["PI_CODING_AGENT_DIR", "HOME", "USERPROFILE", "GOOGLE_CLOUD_PROJECT", "GCLOUD_PROJECT", "GOOGLE_CLOUD_LOCATION", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_API_KEY"];
  const saved = new Map(envKeys.map((key) => [key, process.env[key]]));
  t.after(async () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  });
  for (const key of envKeys) delete process.env[key];
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.env.HOME = root;
  process.env.USERPROFILE = root;

  const saPath = join(root, "service-account.json");
  await writeFile(saPath, JSON.stringify({
    type: "service_account",
    project_id: "route-sa-project",
  }), "utf8");

  const route = await jiti.import("../../app/api/auth/api-key/[provider]/route.ts");
  const params = Promise.resolve({ provider: "google-vertex" });

  // Reject legacy gcp-vertex-credentials placeholder in api-key mode with HTTP 400.
  const badRes = await route.POST(new Request("http://localhost/api/auth/api-key/google-vertex", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ method: "api-key", apiKey: "gcp-vertex-credentials" }),
  }), { params });
  assert.equal(badRes.status, 400);
  const badBody = await badRes.json();
  assert.match(badBody.error, /gcp-vertex-credentials/);

  // Save service-account credentials without explicit project/location -> infers project_id and defaults location to global.
  const postRes = await route.POST(new Request("http://localhost/api/auth/api-key/google-vertex", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ method: "service-account", credentialsPath: saPath }),
  }), { params });
  assert.equal(postRes.status, 200);
  const postBody = await postRes.json();
  assert.equal(postBody.success, true);
  assert.equal(postBody.vertexConfig.method, "service-account");
  assert.equal(postBody.vertexConfig.project, "route-sa-project");
  assert.equal(postBody.vertexConfig.location, "global");

  // GET returns configured=true, non-secret vertexConfig, and sampleModelId.
  const getRes = await route.GET(new Request("http://localhost/api/auth/api-key/google-vertex"), { params });
  assert.equal(getRes.status, 200);
  const getBody = await getRes.json();
  assert.equal(getBody.configured, true);
  assert.equal(getBody.vertexConfig.project, "route-sa-project");
  assert.equal(getBody.vertexConfig.location, "global");
  assert.equal(getBody.vertexConfig.credentialsPath, saPath);
  assert.ok(typeof getBody.sampleModelId === "string" && getBody.sampleModelId.length > 0);
});
