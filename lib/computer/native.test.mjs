import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readdirSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { NativeDesktopBackend } = await jiti.import("./native.ts");
const { nativeCompiler, nativeCompileFlags } = await jiti.import("./native-helper.ts");
const windows = { skip: process.platform !== "win32" };
const invalidTarget = { appId: "fake", appName: "test", pid: 0, windowId: "0", title: "" };

test("native computer control refuses disconnected and pre-cancelled operations", async () => {
  const desktop = new NativeDesktopBackend();
  await assert.rejects(desktop.list(), /not connected/);
  await assert.rejects(desktop.connect(AbortSignal.abort()), { name: "AbortError" });
  await assert.rejects(desktop.capture(invalidTarget, AbortSignal.abort()), { name: "AbortError" });
  if (process.platform !== "win32") await assert.rejects(desktop.connect(), /requires Windows/);
  await desktop.close();
});

test("native Windows helper validates identity before any capture, focus or input", windows, async () => {
  const desktop = new NativeDesktopBackend();
  let directory;
  try {
    await desktop.connect();
    directory = dirname(desktop.child.spawnfile);
    assert.equal(dirname(directory), realpathSync.native(tmpdir()));
    assert.deepEqual(readdirSync(directory), ["PioraDesktop.exe"]);
    await assert.rejects(desktop.capture(invalidTarget), /identity changed/);
    for (const action of [
      { kind: "click", x: 0, y: 0, button: "left", count: 1 },
      { kind: "type", text: "测试\n'\"$([Console]::WriteLine(42))" },
      { kind: "invoke", ref: "u1" },
    ]) {
      await assert.rejects(desktop.act(invalidTarget, "", action), /identity changed/);
    }
    await assert.rejects(desktop.capture(invalidTarget), /identity changed/);
  } finally { await desktop.close(); }
  assert.equal(existsSync(directory), false);
  await assert.rejects(desktop.list(), /not connected/);
});

test("closing during compilation cancels startup, and abnormal exits clean up the owned executable", windows, async () => {
  const desktop = new NativeDesktopBackend();
  const opening = assert.rejects(desktop.connect(), /cancelled/);
  await desktop.close();
  await opening;
  assert.equal(desktop.connected(), false);
  try {
    await desktop.connect();
    const directory = dirname(desktop.child.spawnfile);
    desktop.child.kill();
    await desktop.exited;
    assert.equal(desktop.connected(), false);
    assert.equal(existsSync(directory), false);
  } finally { await desktop.close(); }
});

test("native helper aborts an in-flight startup and leaves no command channel", windows, async () => {
  const desktop = new NativeDesktopBackend();
  const stop = new AbortController();
  const opening = desktop.connect(stop.signal);
  stop.abort();
  await assert.rejects(opening, /cancelled/);
  await desktop.close();
  await assert.rejects(desktop.list(), /not connected/);
});

test("native Win32 encoding covers secondary screens, Unicode and shortcut guards without dispatch", windows, async () => {
  const { nativeWindowSource } = await jiti.import("./native-window.ts");
  const { nativeInputSource } = await jiti.import("./native-input.ts");
  const { nativeUiaSource } = await jiti.import("./native-uia.ts");
  // Extend the helper only in this test process. No captured user data and no
  // call to SendInput, SetForegroundWindow, EnumWindows or PrintWindow.
  const probe = String.raw`
public static partial class PioraDesktop {
    static List<int[]> TextEvents(string value, IntPtr layout, bool caps) {
        var events = new List<Input>();
        BuildKeys(events, new DesktopInput { kind="type", text=value }, layout, caps);
        return events.ConvertAll(e => new int[]{e.data.key.vk, e.data.key.scan, (int)e.data.key.flags});
    }
    public static void Main() {
        var text = new List<Input>();
        BuildKeys(text, new DesktopInput { kind="type", text="中文🌍" });
        var shortcut = new List<Input>();
        BuildKeys(shortcut, new DesktopInput { kind="key", keys=new[]{"Ctrl","A"} });
        bool blocked = false;
        try { BuildKeys(new List<Input>(), new DesktopInput { kind="key", keys=new[]{"Alt","Tab"} }); }
        catch (InvalidOperationException) { blocked=true; }
        var coordinates = Array.ConvertAll(new int[]{-1920,-1,0,243,3839}, x => Absolute(x, -1920, 5760));
        var layout = GetKeyboardLayout(0);
        Console.WriteLine(new JavaScriptSerializer().Serialize(new {
            size=Marshal.SizeOf(typeof(Input)), coordinates, blocked,
            java=new bool[]{JavaEditor("SunAwtFrame", "java"), JavaEditor("other", "DevEcoStudio64"), JavaEditor("other","wps")},
            rejected=Array.ConvertAll(new int[]{-1, 0x241, 0x441, 0x641, 0x120, 0x09, 0x5B, 0x70}, m => !TextKey(m)),
            ready=TextEvents("READY", layout, false),
            caps=TextEvents("READY", layout, true),
            mixed=TextEvents("Ab中C", layout, true),
            ordinary=TextEvents("R", IntPtr.Zero, false),
            text=text.ConvertAll(e => new int[]{e.data.key.scan,(int)e.data.key.flags}),
            shortcut=shortcut.ConvertAll(e => new int[]{e.data.key.vk,(int)e.data.key.flags})
        }));
    }
}
`;
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "piora-probe-")));
  const exe = join(directory, "Probe.exe");
  const file = join(directory, "Probe.cs");
  const source = nativeWindowSource + nativeInputSource + nativeUiaSource + probe;
  const options = { cwd: directory, encoding: "utf8", windowsHide: true, timeout: 30_000 };
  let report;
  try {
    writeFileSync(file, source, { encoding: "utf8", flag: "wx" });
    const compile = spawnSync(nativeCompiler, [...nativeCompileFlags, "/out:Probe.exe", "Probe.cs"], options);
    assert.equal(compile.status, 0, compile.stderr || compile.stdout);
    const result = spawnSync(exe, [], options);
    assert.equal(result.status, 0, result.stderr);
    report = JSON.parse(result.stdout);
  } finally {
    for (const path of [file, exe]) {
      if (existsSync(path) && lstatSync(path).isFile() && dirname(realpathSync(path)) === directory) unlinkSync(path);
    }
    rmdirSync(directory);
  }
  assert.equal(report.size, 40, "Framework64 x64 INPUT layout");
  assert.deepEqual(report.coordinates.map(unit => Math.floor(unit * 5760 / 65536) - 1920), [-1920, -1, 0, 243, 3839]);
  assert.equal(report.blocked, true);
  assert.deepEqual(report.java, [true, true, false]);
  assert.deepEqual(report.rejected, Array(8).fill(true));
  const keys = events => events.map(([vk, scan, flags]) => {
    if (vk > 16) assert.ok(scan > 0, "printable keys have a target-layout scan code");
    return [vk, flags];
  });
  const word = Array.from("READY", ch => ch.charCodeAt(0)).flatMap(vk => [[vk, 0], [vk, 2]]);
  assert.deepEqual(keys(report.ready), [[16, 0], ...word, [16, 2]]);
  assert.deepEqual(keys(report.caps), word);
  assert.deepEqual(keys(report.mixed), [[65, 0], [65, 2], [16, 0], [66, 0], [66, 2], [16, 2], [0, 4], [0, 6], [67, 0], [67, 2]]);
  assert.deepEqual(report.mixed.slice(6, 8), [[0, 0x4e2d, 4], [0, 0x4e2d, 6]]);
  assert.deepEqual(report.ordinary, [[0, 82, 4], [0, 82, 6]]);
  assert.deepEqual(report.text, "中文🌍".split("").flatMap(c => [[c.charCodeAt(0), 4], [c.charCodeAt(0), 6]]));
  assert.deepEqual(report.shortcut, [[17, 0], [65, 0], [65, 2], [17, 2]]);
});
