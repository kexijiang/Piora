import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "../..");

export async function bundleLayout(root, entryText, aliases = {}) {
  await writeFile(path.join(root, "ts.cjs"), `
    const ts = require(${JSON.stringify(require.resolve("typescript"))});
    module.exports = source => ts.transpileModule(source, { compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022,
    } }).outputText;`);
  await writeFile(path.join(root, "css.cjs"), `
    const { transform } = require(${JSON.stringify(require.resolve("lightningcss"))});
    module.exports = function(source) {
      const result = transform({ filename: this.resourcePath, code: Buffer.from(source), cssModules: true });
      const names = Object.fromEntries(Object.entries(result.exports).map(([key, value]) => [key, value.name]));
      return 'const s=document.createElement("style");s.textContent=' + JSON.stringify(result.code.toString())
        + ';document.head.appendChild(s);export default ' + JSON.stringify(names);
    };`);
  await writeFile(path.join(root, "entry.tsx"), entryText);
  const compiler = webpack({
    mode: "development", target: "web", devtool: false, entry: path.join(root, "entry.tsx"),
    output: { path: root, filename: "bundle.js", publicPath: "/" },
    resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules"), "node_modules"], alias: { "@": repo, ...aliases } },
    module: { rules: [
      { test: /\.tsx?$/, exclude: /node_modules/, use: path.join(root, "ts.cjs") },
      { test: /\.css$/, use: path.join(root, "css.cjs") },
    ] },
  });
  await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() =>
    error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve()
  )));
}
