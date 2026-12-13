import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import WebSocket from "ws";

export async function until(read, message, timeout = 20_000) {
  const end = Date.now() + timeout;
  do {
    const result = await read();
    if (result) return result;
    await wait(220);
  } while (Date.now() < end);
  throw new Error("Timeout: " + message);
}

/** Operate the newly opened phone page only. Never take a device-wide screenshot or end the browser. */
export async function withAndroidPage(url, directory, job) {
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  const executable = process.env.PIORA_STUDIO_ADB;
  const device = process.env.PIORA_STUDIO_DEVICE;
  assert.ok(executable && device, "Set PIORA_STUDIO_ADB and PIORA_STUDIO_DEVICE");
  const adb = async (...args) => (await promisify(execFile)(executable, ["-s", device, ...args], {
    windowsHide: true, timeout: 12_000, encoding: "utf8", maxBuffer: 128 * 1024,
  })).stdout.trim();
  const port = await adb("forward", "tcp:0", "localabstract:chrome_devtools_remote");
  assert.match(port, /^\d+$/);
  let socket, target;
  const endpoint = "http://127.0.0.1:" + port;
  const targets = async () => {
    const response = await fetch(endpoint + "/json/list", { signal: AbortSignal.timeout(2000) });
    const tabs = await response.json();
    return tabs.filter(t => t.type === "page" && t.url === url);
  };
  try {
    target = await until(async () => (await targets().catch(() => []))[0], "local Piora page on Android");
    assert.ok(target.webSocketDebuggerUrl);
    const path = new URL(target.webSocketDebuggerUrl).pathname;
    assert.match(path, /^\/devtools\/page\/[\w-]+$/);
    socket = new WebSocket("ws://127.0.0.1:" + port + path);
    await new Promise((ok, fail) => { socket.once("open", ok); socket.once("error", fail); });
    let next = 0;
    const call = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++next;
      const listener = raw => {
        const result = JSON.parse(raw.toString());
        if (result.id !== id) return;
        socket.off("message", listener);
        clearTimeout(timer);
        if (result.error) reject(new Error(result.error.message));
        else resolve(result.result);
      };
      const timer = setTimeout(() => { socket.off("message", listener); reject(new Error(method + " timed out")); }, 6000);
      socket.on("message", listener);
      socket.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async expression => {
      const result = await call("Runtime.evaluate", { expression: "location.href === " + JSON.stringify(url) + " ? (" + expression + ") : null", returnByValue: true });
      if (result.exceptionDetails) throw new Error("Mobile test operation failed");
      return result.result.value;
    };
    const locator = selector => selector.startsWith("text=") ?
      '[...document.querySelectorAll("button")].find(el => el.offsetWidth && el.innerText.trim()===' + JSON.stringify(selector.slice(5)) + ')' :
      "document.querySelector(" + JSON.stringify(selector) + ")";
    const tap = async selector => {
      const find = locator(selector);
      await until(() => evaluate('(() => {const el=' + find + '; if(!el?.offsetWidth || el.disabled)return false; el.scrollIntoView({block:"center"}); return true;})()'), "visible " + selector);
      await wait(360);
      const rect = await until(() => evaluate('(() => {const el=' + find +
        ';if(!el||!el.offsetWidth||el.disabled)return;el.scrollIntoView({block:"center"});const r=el.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()'), "tap " + selector);
      console.log("Tap", selector, JSON.stringify(rect),await evaluate('[visualViewport.height, visualViewport.offsetTop, document.elementFromPoint(' + rect.x + ',' + rect.y + ')?.tagName]'));
      await call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [rect] });
      await wait(65);
      await call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await wait(300);
    };
    const fill = async (selector, value) => {
      await tap(selector);
      assert.ok(await evaluate("document.activeElement===" + locator(selector)), "focus " + selector);
      await call("Input.insertText", { text: value });
    };
    const shot = async name => {
      assert.ok(await evaluate('document.querySelector(".brand")?.innerText === "Piora"'));
      const data = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
      await writeFile(join(directory, name + ".png"), Buffer.from(data.data, "base64"));
      assert.ok(await evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), "no horizontal overflow at " + name);
    };
    const has = text => until(() => evaluate("document.body.innerText.includes(" + JSON.stringify(text) + ")"), text);
    await until(() => evaluate('document.readyState === "complete" && document.querySelector(".pair input")'), "phone document ready");
    const dimensions = await evaluate("[innerWidth,innerHeight,devicePixelRatio]");
    await job({ tap, fill, shot, has, dimensions, evaluate });
  } finally {
    socket?.close();
    if (target && (await targets().catch(() => [])).some(t => t.id === target.id)) {
      await fetch(endpoint + "/json/close/" + encodeURIComponent(target.id), { signal: AbortSignal.timeout(2000) }).catch(() => {});
    }
    await adb("forward", "--remove", "tcp:" + port);
  }
}
