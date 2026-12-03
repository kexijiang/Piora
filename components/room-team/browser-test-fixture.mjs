import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "../..");
export const roomTeamFixtureUrl = "https://room-team.test/";

export async function createRoomTeamBrowserFixture(t, source, cssFiles = []) {
  const directory = await mkdtemp(path.join(tmpdir(), "piora-room-team-"));
  let browser;
  t.after(async () => {
    await browser?.close();
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    assert.match(path.basename(directory), /^piora-room-team-/);
    await rm(directory, { recursive: true, force: true });
  });
  const loader = path.join(directory, "typescript.cjs");
  const cssLoader = path.join(directory, "css.cjs");
  const entry = path.join(directory, "entry.tsx");
  await Promise.all([
    writeFile(loader, `const ts=require(${JSON.stringify(require.resolve("typescript"))});
module.exports=source=>ts.transpileModule(source,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;`),
    writeFile(cssLoader, `module.exports=source=>"export default "+JSON.stringify(Object.fromEntries([...source.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(match=>[match[1],match[1]])))`),
    writeFile(entry, source),
  ]);
  const compiler = webpack({
    mode: "development", target: "web", devtool: false, entry,
    output: { path: directory, filename: "bundle.js" },
    resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules"), "node_modules"], alias: { "@": repo } },
    module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: loader }, { test: /\.css$/, use: cssLoader }] },
  });
  await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => {
    if (error || stats.hasErrors()) reject(error ?? new Error(stats.toString({ all: false, errors: true })));
    else resolve();
  })));
  const styles = await Promise.all(["app/globals.css", "components/room-team/room-team.module.css", ...cssFiles].map((file) =>
    readFile(path.join(repo, file), "utf8")));
  const css = styles.join("\n").replace(/^@import.*$/gm, "");
  browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
  const page = await browser.newPage({ viewport: { width: 1100, height: 720 } });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.addInitScript(() => localStorage.setItem("pi-locale", "zh-CN"));
  await page.route(`${roomTeamFixtureUrl}**`, async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith(".js")) {
      return route.fulfill({ contentType: "text/javascript", body: await readFile(path.join(directory, path.basename(pathname))) });
    }
    return route.fulfill({ contentType: "text/html", body: `<!doctype html><html><meta charset="utf-8"><style>${css}</style><div id="root"></div><script src="/bundle.js"></script></html>` });
  });
  return { page, pageErrors };
}
