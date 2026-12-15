import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync, writeFileSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { compileUpdateObserver } from "../scripts/compile-update-observer.mjs";
import { createJiti } from "jiti";
const { prepareScheduledInstaller, readScheduledFailure } = await createJiti(import.meta.url).import("../desktop/src/scheduled-installer.ts");

test("a completed attempt must actually boot the requested version, and failure is surfaced once", () => {
  const dir = mkdtempSync(join(tmpdir(), "piora-install-"));
  try {
    const receipt = join(dir, "scheduled-install.json");
    const finished = JSON.stringify({ target: "1.4.1", stage: "finished", exitCode: 0 });
    writeFileSync(receipt, finished);
    assert.match(readScheduledFailure(dir, "1.4.0", true), /1\.4\.0 → 1\.4\.1/);
    assert.equal(readScheduledFailure(dir, "1.4.0", true), undefined);
    writeFileSync(receipt, finished);
    assert.equal(readScheduledFailure(dir, "1.4.1", true), undefined);
    writeFileSync(receipt, "broken");
    assert.match(readScheduledFailure(dir, "1.4.1", false), /did not complete/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("Windows observer refuses a changed binary, records exit code and restarts after both outcomes", {
  skip: process.platform !== "win32", timeout: 100_000,
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), "piora observer & path-"));
  const file = join(dir, "observer-fixture.exe");
  // This inert fixture only writes argument receipts under the temp directory.
  try {
    execFileSync(join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-Command",
        "Add-Type -OutputType ConsoleApplication -OutputAssembly $env:FIXTURE -TypeDefinition 'public class Probe { public static int Main(string[] args) { " +
        'if(args.Length == 2 && args[0] == "--updated" && args[1] == "/S") { System.IO.File.WriteAllText("invoked.txt", "ok"); return System.IO.File.Exists("fail.txt") ? 47 : 0; } ' +
        'if(args.Length == 1 && args[0] == "--updated") { System.IO.File.WriteAllText("restarted.txt", "ok"); } return 0; } }' + "'"],
      { windowsHide: true, env: { ...process.env, FIXTURE: file } });
    const sha512 = createHash("sha512").update(readFileSync(file)).digest("base64");
    const pkg = { file, version: "1.4.1", sha512 };
    const helper = join(dir, "compiled-observer.exe");
    compileUpdateObserver(join(import.meta.dirname, ".."), helper);
    const options = { helper, executable: file, parentPid: process.pid, userData: dir, chinese: true };
    await assert.rejects(prepareScheduledInstaller({ ...pkg, sha512: "A".repeat(86) + "==" }, options), /SHA-512/);
    const cancelled = await prepareScheduledInstaller(pkg, options);
    cancelled.cancel();
    await delay(400);
    for (const fail of [true, false]) {
      const marker = join(dir, "fail.txt");
      const ready = join(dir, "restarted.txt");
      if (fail) writeFileSync(marker, "1");
      else unlinkSync(marker);
      const owner = spawn(process.execPath, ["-e", "process.stdin.resume()"], { windowsHide: true });
      try {
        const handoff = await prepareScheduledInstaller(pkg, { ...options, parentPid: owner.pid });
        await handoff.install();
        assert.ok(!existsSync(join(dir, "invoked.txt")), "must wait for owner to exit");
      } finally { owner.stdin.end(); }
      for (let i = 0; i < 200 && !existsSync(ready); i++) await delay(50);
      assert.ok(existsSync(ready), "did not reopen the fixture");
      const receipt = JSON.parse(readFileSync(join(dir, "scheduled-install.json"), "utf8"));
      assert.equal(receipt.exitCode, fail ? 47 : 0);
      assert.equal(receipt.stage, fail ? "failed" : "finished");
      const warning = readScheduledFailure(dir, fail ? "1.4.0" : "1.4.1", true);
      if (fail) assert.match(warning, /code 47/);
      else assert.equal(warning, undefined);
      await delay(400);
      unlinkSync(ready);
      unlinkSync(join(dir, "invoked.txt"));
    }
    assert.match(readFileSync(join(dir, "scheduled-install.log"), "utf8"), /code 47/);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});
