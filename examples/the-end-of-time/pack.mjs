import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const local = name => new URL(name, import.meta.url);
const three = new URL("../../node_modules/three/", import.meta.url);
const [layout, gallery, effect, core, module, license] = await Promise.all([
  readFile(local("exhibit.html"),"utf8"),
  readFile(local("gallery.js"),"utf8"),
  readFile(local("sculpture.js"),"utf8"),
  readFile(new URL("build/three.core.js",three),"utf8"),
  readFile(new URL("build/three.module.js",three),"utf8"),
  readFile(new URL("LICENSE",three),"utf8"),
]);
if (!module.includes("'./three.core.js'")) throw new Error("Three.js module layout changed");
const packed = [core,module,effect].map(source => gzipSync(source,{level:9}).toString("base64"));
const runtime = `
<!-- Three.js license
${license}
-->
<script type="module">
${gallery}
const compressed = ${JSON.stringify(packed)};
const moduleUrls = [];
async function unpack(encoded) {
  const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
  const result = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(result).text();
}
function moduleUrl(code) {
  const url = URL.createObjectURL(new Blob([code],{type:"text/javascript"}));
  moduleUrls.push(url);
  return url;
}
try {
  const [core,module,scene] = await Promise.all(compressed.map(unpack));
  const url = moduleUrl(core);
  const [THREE, effect] = await Promise.all([
    import(moduleUrl(module.replaceAll("'./three.core.js'", JSON.stringify(url)))),
    import(moduleUrl(scene)),
  ]);
  startObservatory(THREE,effect.default);
} catch (error) {
  const notice = document.getElementById("notice");
  notice.hidden = false;
  document.getElementById("notice-text").textContent = "无法打开三维画面。请使用支持 WebGL 2 的浏览器，并启用图形加速。";
  const retry = document.getElementById("retry");
  retry.hidden = false;
  retry.onclick = () => location.reload();
  for (const button of document.querySelectorAll("main button")) button.disabled = true;
  console.error(error);
} finally {
  moduleUrls.forEach(url => URL.revokeObjectURL(url));
}
</script>`;
const output = local("index.html");
await writeFile(output,layout.replace("<!--EXHIBIT_RUNTIME-->",()=>runtime));
console.log(fileURLToPath(output));
