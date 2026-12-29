import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";
import { createJiti } from "jiti";
import sharp from "sharp";

const jiti = createJiti(import.meta.url, { alias: { "@": resolve(import.meta.dirname, "../../..") } });
const { generateThreeTheme } = await jiti.import("./generate.ts");
const { captureTheme } = await jiti.import("./capture.ts");

// A predictable red or blue right half makes the transport of actual pixels observable.
function source(color) {
  return `// @title Horizon
export default function createEffect(ctx) {
  const { THREE, canvas } = ctx;
  const renderer = new THREE.WebGLRenderer({canvas});
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 10);
  camera.position.z = 1;
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(1, 2), new THREE.MeshBasicMaterial({color: ${color}}));
  plane.position.x = 0.5;
  scene.add(plane);
  renderer.setSize(ctx.width, ctx.height, false);
  return {
    resize(w, h) { renderer.setSize(w, h, false); },
    update() { renderer.render(scene, camera); }
  };
}`;
}

test("the model receives real isolated 960x540 canvas captures, rewrites from feedback, and compares the rendered revision", { timeout: 120_000 }, async () => {
  const initial = source("0xff0000"), revision = source("0x0000ff");
  const feedback = "Replace the red cliff with blue.";
  const answers = [initial, JSON.stringify({ winner: "candidate", satisfied: false, feedback }), revision,
    JSON.stringify({ winner: "candidate", satisfied: true, feedback: "" })];
  const calls = [], phases = [];
  const model = { provider: "wallpaper-test", id: "vision", input: ["text", "image"], maxTokens: 4096 };
  const modelRegistry = {
    streamSimple(selected, context, options) {
      const text = answers[calls.length];
      calls.push({ selected, context, options });
      return { result: async () => ({ stopReason: "stop", content: [{ type: "text", text }] }) };
    },
  };
  const theme = await generateThreeTheme("Blue cliff", { model, modelRegistry }, new AbortController().signal, false,
    { phase: p => phases.push(p), visionAgentLoaded: false });
  assert.deepEqual(theme.review, { status: "approved", reviewed: 2, selected: 1, attempts: 1, viaAgent: false });
  assert.equal(theme.source, revision);
  assert.deepEqual(phases, ["theme_render", "theme_review", "theme_refine", "theme_render", "theme_review"]);
  assert.equal(calls.length, 4);
  assert.ok(calls.every(c => c.selected === model && c.context.messages.length === 1 && !c.context.tools));
  const revisionInput = calls[2].context.messages[0].content;
  assert.deepEqual(JSON.parse(revisionInput[0].text), { brief: "Blue cliff", feedback, source: initial });
  assert.deepEqual(revisionInput[1], calls[1].context.messages[0].content.at(-1));
  const images = index => calls[index].context.messages[0].content.filter(item => item.type === "image");
  assert.equal(images(1).length, 1);
  assert.equal(images(3).length, 2);
  assert.deepEqual(images(3)[0], images(1)[0]);
  for (const [index, shot] of images(3).entries()) {
    assert.equal(shot.mimeType, "image/jpeg");
    assert.ok(!JSON.stringify(theme).includes(shot.data));
    const { data, info } = await sharp(Buffer.from(shot.data, "base64")).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height, info.channels], [960, 540, 3]);
    const pixel = x => data.subarray((270 * 960 + x) * 3, (270 * 960 + x) * 3 + 3);
    assert.ok(pixel(100).every(c => c < 10));
    assert.ok(pixel(750)[index === 0 ? 0 : 2] > 245 && pixel(750)[index === 0 ? 2 : 0] < 10);
  }
});

test("a real blank WebGL frame is blocked before visual review", { timeout: 60_000 }, async () => {
  const shot = await captureTheme({
    source: source("0x000000"), mode: "dark", accent: "#3489ef", title: "Blank",
  }, new AbortController().signal);
  assert.deepEqual(shot, { kind: "invalid", reason: "blank" });
});

test("a real GLSL compilation failure gives a bounded fix instead of an unexplained blank screenshot", { timeout: 60_000 }, async () => {
  const broken = source("0xff0000").replace(
    "new THREE.MeshBasicMaterial({color: 0xff0000})",
    'new THREE.ShaderMaterial({ fragmentShader: "void main(){ float patch = 0.5; gl_FragColor = vec4(patch); }" })',
  );
  const shot = await captureTheme({ source: broken, mode: "dark", accent: "#3489ef", title: "GLSL" }, new AbortController().signal);
  assert.equal(shot.kind, "invalid");
  assert.equal(shot.reason, "shader");
  assert.match(shot.diagnostic, /"patch" is a reserved GLSL word/);
  assert.doesNotMatch(shot.diagnostic, /gl_FragColor|void main|Program Info Log/);
});
