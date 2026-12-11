import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { createJiti } from "jiti";

const fixtures = new Map();

async function digestFile(file, algorithm, encoding) {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest(encoding);
}

async function dropFiles(page, zone, files) {
  await zone.evaluate(element => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.hidden = true;
    input.setAttribute("data-speech-fixture-input", "");
    element.append(input);
  });
  // The isolated Electron and test run on the same host. Give Chromium local
  // paths so the automation connection need not transport the model bytes.
  const cdp = await page.context().newCDPSession(page);
  try {
    const { root } = await cdp.send("DOM.getDocument");
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: "[data-speech-fixture-input]" });
    assert.ok(nodeId, "The fixture input is attached");
    await cdp.send("DOM.setFileInputFiles", { nodeId, files });
  } finally {
    await cdp.detach();
  }
  return zone.evaluate(element => {
    const input = element.querySelector("[data-speech-fixture-input]");
    const transfer = new DataTransfer();
    for (const file of input.files) transfer.items.add(file);
    const dropped = Array.from(transfer.files, file => ({ name: file.name, bytes: file.size }));
    input.remove();
    element.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
    return dropped;
  });
}

export const speechManualImport = {
  id: "speech-manual-import",
  mode: "speech-pack-fixture",
  scope: "Windows Electron, production speech settings and the local Next.js upload route with pinned speech-pack files",
  coverage: ["drop the complete SenseVoice ONNX model", "verify all four files and install the speech pack", "compare the installed model SHA-256"],
  limits: ["microphone capture and inference", "installed packages", "non-Windows platforms"],
  async prepare({ directory, env, report }) {
    const inputDirectory = process.env.PIORA_E2E_SPEECH_FIXTURE_DIR;
    assert.ok(inputDirectory && isAbsolute(inputDirectory), "Set PIORA_E2E_SPEECH_FIXTURE_DIR to the absolute directory containing the four manual speech-pack files");
    const jiti = createJiti(import.meta.url);
    const catalog = await jiti.import("../../../lib/speech-pack-catalog.ts");
    const { LOCAL_SPEECH_PACK_ID } = await jiti.import("../../../lib/speech-types.ts");
    const nativeRuntime = catalog.getSpeechRuntimeSource();
    assert.ok(nativeRuntime, "This platform has a pinned speech runtime");
    const model = catalog.SENSEVOICE_MODEL_SOURCE;
    const resources = [model, catalog.SENSEVOICE_TOKENS_SOURCE, catalog.SHERPA_NODE_SOURCE, nativeRuntime];
    const sources = await Promise.all(resources.map(async source => {
      const file = join(inputDirectory, source.name);
      const { size } = await stat(file);
      if (source.bytes) assert.equal(size, source.bytes, source.name);
      assert.equal(await digestFile(file, source.algorithm, source.encoding), source.digest, source.name);
      return { ...source, file, size };
    }));
    const packRoot = join(directory, "speech-packs");
    const packPath = join(packRoot, LOCAL_SPEECH_PACK_ID + "-" + catalog.SPEECH_PACK_VERSION);
    env.PIORA_SPEECH_PACKS_DIR = packRoot;
    fixtures.set(directory, { sources, packPath });
    report.fixture = { model: model.name, modelBytes: model.bytes, modelSha256: model.digest, sourceCount: sources.length };
  },
  async run({ page, directory, step, waitUntil, screenshot }) {
    const fixture = fixtures.get(directory);
    fixtures.delete(directory);
    assert.ok(fixture);
    const manual = page.locator('[data-settings-id="speech.manual"]');
    const zone = manual.locator('input[type="file"]').locator("..");
    const [model, ...remaining] = fixture.sources;
    const evidence = { source: { bytes: model.size, sha256: model.digest }, uploads: [] };
    const saveEvidence = () => writeFile(join(directory, "speech-import-evidence.json"), JSON.stringify(evidence, null, 2));
    const importFiles = async sources => {
      const responses = sources.map(source => page.waitForResponse(response => {
        const url = new URL(response.url());
        return response.request().method() === "PUT" && url.pathname === "/api/speech/manual" && url.searchParams.get("name") === source.name;
      }));
      const [received, dropped] = await Promise.all([Promise.all(responses), dropFiles(page, zone, sources.map(source => source.file))]);
      assert.deepEqual(dropped, sources.map(source => ({ name: source.name, bytes: source.size })));
      for (const [index, response] of received.entries()) {
        const { name } = sources[index];
        evidence.uploads.push({ name, fileBytes: dropped[index].bytes, status: response.status() });
        await saveEvidence();
        assert.equal(response.status(), 202, name + " manual upload status");
      }
    };

    await step("open-manual-speech-settings", async () => {
      await page.getByRole("button", { name: /^(设置|Settings)$/ }).click();
      await page.getByRole("button", { name: /^(本地语音识别|Local speech recognition)$/ }).click();
      await manual.locator("summary").click();
      await manual.getByText(model.name, { exact: true }).waitFor();
    });
    await step("drop-complete-speech-model", async () => {
      await importFiles([model]);
      await manual.getByRole("link").filter({ hasText: model.name }).getByText(/^(已加入|Added)$/).waitFor();
    });
    await step("install-verified-pack", async () => {
      await importFiles(remaining);
      const installed = manual.getByText(/^(语音包已经安装|The speech pack is installed)$/);
      await waitUntil(() => installed.isVisible(), "the manual speech pack to finish installing");
      const installedModel = join(fixture.packPath, "model", model.name);
      const { size } = await stat(installedModel);
      const sha256 = await digestFile(installedModel, model.algorithm, model.encoding);
      assert.equal(size, model.bytes);
      assert.equal(sha256, model.digest);
      const manifest = JSON.parse(await readFile(join(fixture.packPath, "manifest.json"), "utf8"));
      for (const source of fixture.sources) {
        assert.equal(manifest.sources.find(entry => entry.name === source.name)?.digest, source.digest, source.name);
      }
      evidence.installed = { bytes: size, sha256 };
      await saveEvidence();
      await screenshot("verified-speech-pack.png");
    });
  },
};
