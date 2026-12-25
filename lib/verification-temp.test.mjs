import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, parse } from "node:path";
import test from "node:test";
import { assertVerificationDirectory, removeVerificationDirectory, verificationTempRoot } from "../scripts/verification-temp.mjs";

test("CI verification uses the runner scratch disk while local runs keep the OS temporary root", () => {
  const base = resolve(tmpdir());
  const runner = join(base, "runner-scratch"), repo = join(base, "checkout");
  assert.equal(verificationTempRoot({ CI: "true", RUNNER_TEMP: runner }, base, repo), runner);
  assert.equal(verificationTempRoot({ RUNNER_TEMP: runner }, base, repo), base);
  assert.equal(verificationTempRoot({ CI: "true" }, base, repo), base);
  assert.throws(() => verificationTempRoot({ CI: "true", RUNNER_TEMP: "relative" }, base, repo), /absolute/);
  for (const invalid of [repo, join(repo, "temporary"), base, parse(base).root]) {
    assert.throws(() => verificationTempRoot({ CI: "true", RUNNER_TEMP: invalid }, base, repo), /isolated/);
  }
  assert.equal(assertVerificationDirectory(join(runner, "piora-fixture"), [runner]), join(runner, "piora-fixture"));
  for (const invalid of [runner, repo, join(runner, "..", "outside")]) {
    assert.throws(() => assertVerificationDirectory(invalid, [runner]), /Unsafe/);
  }
});

test("verification cleanup bounds retries, preserves the root and propagates persistent locks", async t => {
  const root = verificationTempRoot();
  const directory = join(root, "piora-runtime-inspection-fixture");
  const remove = t.mock.method(fs, "rm", async () => { throw Object.assign(new Error("still locked"), { code: "EBUSY" }); });
  await assert.rejects(removeVerificationDirectory(root), /Unsafe/);
  assert.equal(remove.mock.callCount(), 0);
  await assert.rejects(removeVerificationDirectory(directory), { code: "EBUSY" });
  assert.equal(remove.mock.callCount(), 1);
  assert.deepEqual(remove.mock.calls[0].arguments, [directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }]);
});
