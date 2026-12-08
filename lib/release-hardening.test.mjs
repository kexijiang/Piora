import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { allShards } from "../scripts/reuse-main-ci-tests.mjs";
import {
  createIsolatedProcessEnvironment,
  getIsolatedEnvironmentPaths,
} from "../scripts/isolated-process-env.mjs";
import { verifyReleaseMetadata } from "../scripts/verify-release-metadata.mjs";
import {
  DEFAULT_PORTABLE_SMOKE_TIMEOUT_MS,
  LINUX_PACKAGED_RUNTIME_STARTUP_MS,
  MAX_PORTABLE_STARTUP_MS,
  PACKAGED_RUNTIME_STARTUP_MS,
  findPortableExecutable,
  getPackagedRuntimeStartupBudget,
  getPortableDisplayEnvironment,
  normalizeExpectedVersion,
  validatePortableSmokeMarker,
  validateStartupMarker,
} from "../scripts/smoke-test-portable.mjs";
import { findSymbolicLinks } from "../scripts/stage-standalone.mjs";

const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

test("release metadata requires an exact tag, matching package versions, and changelog heading", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "piora-release-metadata-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "desktop"), { recursive: true });
  await Promise.all([
    writeFile(join(root, "package.json"), '{"version":"1.2.3"}\n', "utf8"),
    writeFile(join(root, "desktop", "package.json"), '{"version":"1.2.3"}\n', "utf8"),
    writeFile(
      join(root, "package-lock.json"),
      '{"version":"1.2.3","packages":{"":{"version":"1.2.3"},"desktop":{"version":"1.2.3"}}}\n',
      "utf8",
    ),
    writeFile(join(root, "CHANGELOG.md"), "# Changelog\n\n## [1.2.3] - 2026-08-01\n", "utf8"),
  ]);

  assert.deepEqual(
    await verifyReleaseMetadata({ projectRoot: root, tagName: "v1.2.3" }),
    {
      tagName: "v1.2.3",
      version: "1.2.3",
      rootVersion: "1.2.3",
      desktopVersion: "1.2.3",
      commit: null,
    },
  );
  await assert.rejects(
    verifyReleaseMetadata({ projectRoot: root, tagName: "v1.2.3-beta.1" }),
    /exactly match vX\.Y\.Z/,
  );
  await writeFile(join(root, "desktop", "package.json"), '{"version":"1.2.4"}\n', "utf8");
  await assert.rejects(
    verifyReleaseMetadata({ projectRoot: root, tagName: "v1.2.3" }),
    /must match both package versions/,
  );
  await writeFile(join(root, "desktop", "package.json"), '{"version":"1.2.3"}\n', "utf8");
  await writeFile(
    join(root, "package-lock.json"),
    '{"version":"1.2.3","packages":{"":{"version":"1.2.3"},"desktop":{"version":"1.2.4"}}}\n',
    "utf8",
  );
  await assert.rejects(
    verifyReleaseMetadata({ projectRoot: root, tagName: "v1.2.3" }),
    /must match package-lock versions/,
  );
});

test("preview release metadata accepts beta and rejects alpha tags", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "piora-preview-metadata-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "desktop"), { recursive: true });
  await Promise.all([
    writeFile(join(root, "package.json"), '{"version":"1.3.0-beta.2"}\n', "utf8"),
    writeFile(join(root, "desktop", "package.json"), '{"version":"1.3.0-beta.2"}\n', "utf8"),
    writeFile(
      join(root, "package-lock.json"),
      '{"version":"1.3.0-beta.2","packages":{"":{"version":"1.3.0-beta.2"},"desktop":{"version":"1.3.0-beta.2"}}}\n',
      "utf8",
    ),
    writeFile(join(root, "CHANGELOG.md"), "# Changelog\n\n## [1.3.0-beta.2] - 2026-09-01\n", "utf8"),
  ]);

  assert.equal((await verifyReleaseMetadata({
    projectRoot: root,
    tagName: "v1.3.0-beta.2",
    prerelease: true,
  })).version, "1.3.0-beta.2");
  await assert.rejects(
    verifyReleaseMetadata({ projectRoot: root, tagName: "v1.3.0-alpha.2", prerelease: true }),
    /Preview tag must exactly match/,
  );
});

test("alpha metadata is rejected even with synchronized package and changelog versions", async t => {
  const root = await mkdtemp(join(tmpdir(), "piora-alpha-metadata-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "desktop"));
  const version = "1.3.0-alpha.2";
  await Promise.all([
    writeFile(join(root, "package.json"), JSON.stringify({ version })),
    writeFile(join(root, "desktop/package.json"), JSON.stringify({ version })),
    writeFile(join(root, "package-lock.json"), JSON.stringify({ version, packages: { "": { version }, desktop: { version } } })),
    writeFile(join(root, "CHANGELOG.md"), `## [${version}] - 2026-11-04\n`),
  ]);
  await assert.rejects(verifyReleaseMetadata({ projectRoot: root, tagName: `v${version}`, prerelease: true }), /Preview tag must exactly match/);
});

test("release metadata requires the checked-out tag commit to belong to origin/main", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "piora-release-git-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "desktop"), { recursive: true });
  await Promise.all([
    writeFile(join(root, "package.json"), '{"version":"2.0.0"}\n', "utf8"),
    writeFile(join(root, "desktop", "package.json"), '{"version":"2.0.0"}\n', "utf8"),
    writeFile(
      join(root, "package-lock.json"),
      '{"version":"2.0.0","packages":{"":{"version":"2.0.0"},"desktop":{"version":"2.0.0"}}}\n',
      "utf8",
    ),
    writeFile(join(root, "CHANGELOG.md"), "# Changelog\n\n## [2.0.0]\n", "utf8"),
  ]);
  const git = (...arguments_) => {
    const result = spawnSync("git", arguments_, { cwd: root, encoding: "utf8", shell: false });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  };
  git("init", "--initial-branch=main");
  git("-c", "user.name=Piora tests", "-c", "user.email=tests@example.invalid", "add", ".");
  git(
    "-c",
    "user.name=Piora tests",
    "-c",
    "user.email=tests@example.invalid",
    "commit",
    "-m",
    "release",
  );
  git("tag", "v2.0.0");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  await verifyReleaseMetadata({ projectRoot: root, tagName: "v2.0.0", requireOriginMain: true });

  await writeFile(join(root, "after-main.txt"), "not on origin/main\n", "utf8");
  git("add", "after-main.txt");
  git(
    "-c",
    "user.name=Piora tests",
    "-c",
    "user.email=tests@example.invalid",
    "commit",
    "-m",
    "not on main",
  );
  git("tag", "--force", "v2.0.0");
  await assert.rejects(
    verifyReleaseMetadata({ projectRoot: root, tagName: "v2.0.0", requireOriginMain: true }),
    /does not point to a commit contained in origin\/main/,
  );
});

test("isolated verification environment does not inherit credentials, proxies, Codex, or npm state", () => {
  const root = join(tmpdir(), "piora-isolated-env-test");
  const environment = createIsolatedProcessEnvironment(
    root,
    { NODE_ENV: "production" },
    {
      Path: "C:\\Windows\\System32",
      SystemRoot: "C:\\Windows",
      SECRET_TOKEN: "do-not-copy",
      GH_TOKEN: "do-not-copy",
      HTTPS_PROXY: "http://secret-proxy.invalid",
      CODEX_HOME: "C:\\private-codex",
      NODE_OPTIONS: "--require C:\\private.js",
      NPM_CONFIG_USERCONFIG: "C:\\private.npmrc",
    },
  );
  const paths = getIsolatedEnvironmentPaths(root);

  assert.equal(environment.PATH, "C:\\Windows\\System32");
  assert.equal(environment.SystemRoot, "C:\\Windows");
  assert.equal(environment.NODE_ENV, "production");
  assert.equal(environment.HOME, paths.home);
  assert.equal(environment.APPDATA, paths.appData);
  assert.equal(environment.NPM_CONFIG_USERCONFIG, paths.npmUserConfig);
  for (const forbidden of [
    "SECRET_TOKEN",
    "GH_TOKEN",
    "HTTPS_PROXY",
    "CODEX_HOME",
    "NODE_OPTIONS",
  ]) {
    assert.equal(environment[forbidden], undefined, `${forbidden} must not be inherited`);
  }
});

test("Linux portable smoke tests forward only the Xvfb display contract", () => {
  const hostEnvironment = {
    DISPLAY: ":99",
    XAUTHORITY: "/tmp/xvfb.auth",
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/private/dbus",
    SECRET_TOKEN: "do-not-copy",
  };
  assert.deepEqual(getPortableDisplayEnvironment(hostEnvironment, "linux"), {
    DISPLAY: ":99",
    XAUTHORITY: "/tmp/xvfb.auth",
  });
  assert.deepEqual(getPortableDisplayEnvironment(hostEnvironment, "win32"), {});
});

test("packaged Linux runtime allows CI startup after its service cold start", () => {
  assert.equal(getPackagedRuntimeStartupBudget("linux"), LINUX_PACKAGED_RUNTIME_STARTUP_MS);
  assert.equal(getPackagedRuntimeStartupBudget("win32"), PACKAGED_RUNTIME_STARTUP_MS);
  assert.ok(LINUX_PACKAGED_RUNTIME_STARTUP_MS > PACKAGED_RUNTIME_STARTUP_MS);
  assert.ok(LINUX_PACKAGED_RUNTIME_STARTUP_MS <= 30_000);
});

test("standalone staging detects symbolic links in public assets", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "piora-public-symlink-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = join(root, "target.txt");
  const linked = join(root, "linked.txt");
  await writeFile(target, "safe target\n", "utf8");
  try {
    await symlink(target, linked, "file");
  } catch (error) {
    if (error?.code === "EPERM" || error?.code === "EACCES") {
      t.skip("Creating symbolic links is not permitted for this Windows account");
      return;
    }
    throw error;
  }
  assert.deepEqual(await findSymbolicLinks(root), [linked]);
});

test("portable smoke-test selector accepts exactly one named portable executable", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "piora-portable-selector-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const executable = join(root, "Piora-0.1.0-win-x64-portable.exe");
  await writeFile(executable, "fixture", "utf8");
  assert.equal(await findPortableExecutable(root), executable);
  await writeFile(join(root, "Piora-0.1.1-win-x64-portable.exe"), "fixture", "utf8");
  await assert.rejects(findPortableExecutable(root), /Expected exactly one portable EXE/);
});

test("portable smoke timeout allows first-run extraction and cleanup on Windows", () => {
  assert.equal(DEFAULT_PORTABLE_SMOKE_TIMEOUT_MS, 900_000);
});

test("portable smoke marker requires the expected version and a ready renderer shell", () => {
  assert.equal(MAX_PORTABLE_STARTUP_MS, 3_000);
  assert.equal(validateStartupMarker('{"schema":"piora-startup-v1","ready":true,"surface":"electron-shell"}').ready, true);
  assert.equal(validateStartupMarker('{\u0000"\u0000s\u0000c\u0000h\u0000e\u0000m\u0000a\u0000"\u0000:\u0000"\u0000p\u0000i\u0000o\u0000r\u0000a\u0000-\u0000s\u0000t\u0000a\u0000r\u0000t\u0000u\u0000p\u0000-\u0000v\u00001\u0000"\u0000,\u0000"\u0000r\u0000e\u0000a\u0000d\u0000y\u0000"\u0000:\u0000t\u0000r\u0000u\u0000e\u0000,\u0000"\u0000s\u0000u\u0000r\u0000f\u0000a\u0000c\u0000e\u0000"\u0000:\u0000"\u0000p\u0000o\u0000r\u0000t\u0000a\u0000b\u0000l\u0000e\u0000-\u0000s\u0000p\u0000l\u0000a\u0000s\u0000h\u0000"\u0000}\u0000').surface, "portable-splash");
  assert.throws(() => validateStartupMarker('{"schema":"piora-startup-v1","ready":false,"surface":"electron-shell"}'), /invalid startup marker/);
  assert.throws(() => validateStartupMarker('{"schema":"piora-startup-v1","ready":true,"surface":"unknown"}'), /invalid startup marker/);
  const validMarker = JSON.stringify({
    schema: "piora-portable-smoke-v1",
    ok: true,
    appVersion: "0.1.0",
    rendererLoaded: true,
    preloadBridgeReady: true,
    appShellReady: true,
  });
  assert.equal(normalizeExpectedVersion("v0.1.0"), "0.1.0");
  assert.equal(validatePortableSmokeMarker(validMarker, "v0.1.0").appVersion, "0.1.0");
  assert.throws(
    () => validatePortableSmokeMarker(validMarker, "0.1.1"),
    /does not match expected version/,
  );
  assert.throws(
    () => validatePortableSmokeMarker(JSON.stringify({
      ...JSON.parse(validMarker),
      preloadBridgeReady: false,
    }), "0.1.0"),
    /invalid smoke-test marker/,
  );
  assert.throws(() => normalizeExpectedVersion("0.1"), /must match X\.Y\.Z/);
  assert.equal(normalizeExpectedVersion("v0.2.0-beta.3"), "0.2.0-beta.3");
});

test("portable packaging provides a pre-extraction startup surface", async () => {
  const config = await readFile(join(repositoryRoot, "desktop", "electron-builder.yml"), "utf8");
  const portableTemplate = await readFile(join(repositoryRoot, "desktop", "build", "portable-cache.nsi"), "utf8");
  const splash = await stat(join(repositoryRoot, "desktop", "build", "portable-splash.bmp"));
  assert.doesNotMatch(config, /portable:|linux:/);
  assert.match(config, /- target: nsis/);
  assert.match(config, /^compression:\s*normal$/m);
  assert.match(config, /electronLanguages:\s*\n\s+- en-US\s*\n\s+- zh-CN/);
  assert.match(portableTemplate, /CreateMutexW/);
  assert.match(portableTemplate, /IfFileExists "\$INSTDIR\\\.piora-runtime-ready"/);
  assert.match(portableTemplate, /portable-payload\.cjs" prepare/);
  assert.match(portableTemplate, /MoveFileExW/);
  assert.doesNotMatch(portableTemplate, /MessageBox|!insertmacro extractEmbeddedAppPackage|CopyFiles \/SILENT/);
  assert.ok(splash.isFile() && splash.size > 1_000, "portable splash must be a non-empty BMP asset");
});

test("release workflows use immutable actions and gate the packaged runtime before publication", async () => {
  const [
    releaseWorkflow,
    harmonyWorkflow,
    publishPreviewWorkflow,
    ciWorkflow,
    testWorkflow,
    rootPackage,
    desktopPackage,
    desktopMain,
    packagedVerifier,
    serviceWorker,
    pwaRegistration,
    appErrorBoundary,
    globalErrorBoundary,
  ] = await Promise.all([
    readFile(join(repositoryRoot, ".github", "workflows", "release.yml"), "utf8"),
    readFile(join(repositoryRoot, ".github", "workflows", "harmony-preview.yml"), "utf8"),
    readFile(join(repositoryRoot, ".github", "workflows", "publish-preview.yml"), "utf8"),
    readFile(join(repositoryRoot, ".github", "workflows", "ci.yml"), "utf8"),
    readFile(join(repositoryRoot, ".github", "workflows", "test-suite.yml"), "utf8"),
    readFile(join(repositoryRoot, "package.json"), "utf8").then(JSON.parse),
    readFile(join(repositoryRoot, "desktop", "package.json"), "utf8").then(JSON.parse),
    readFile(join(repositoryRoot, "desktop", "src", "main.ts"), "utf8"),
    readFile(join(repositoryRoot, "scripts", "verify-packaged-web.mjs"), "utf8"),
    readFile(join(repositoryRoot, "public", "sw.js"), "utf8"),
    readFile(join(repositoryRoot, "components", "PwaRegistration.tsx"), "utf8"),
    readFile(join(repositoryRoot, "app", "error.tsx"), "utf8"),
    readFile(join(repositoryRoot, "app", "global-error.tsx"), "utf8"),
  ]);

  for (const workflow of [releaseWorkflow, harmonyWorkflow, publishPreviewWorkflow, ciWorkflow, testWorkflow]) {
    const actionReferences = [...workflow.matchAll(/^\s*uses:\s*[^\s@]+@([^\s#]+)/gm)];
    assert.ok(actionReferences.length > 0);
    for (const reference of actionReferences) assert.match(reference[1], /^[0-9a-f]{40}$/);
  }
  for (const actionFile of [
    ".github/actions/cache-static-analysis/action.yml",
    ".github/actions/cache-electron-tooling/action.yml",
  ]) {
    const actionText = await readFile(join(repositoryRoot, actionFile), "utf8");
    const actionReferences = [...actionText.matchAll(/^\s*uses:\s*[^\s@]+@([^\s#]+)/gm)];
    assert.ok(actionReferences.length > 0, `${actionFile} must pin external actions`);
    for (const reference of actionReferences) assert.match(reference[1], /^[0-9a-f]{40}$/);
  }

  const release = yaml.load(releaseWorkflow);
  const preview = yaml.load(harmonyWorkflow);
  const publishPreview = yaml.load(publishPreviewWorkflow);
  const ci = yaml.load(ciWorkflow);
  const suite = yaml.load(testWorkflow);
  for (const workflow of [release, preview, ci]) {
    assert.equal(workflow.jobs.tests.uses, "./.github/workflows/test-suite.yml");
  }
  assert.equal(preview.permissions.actions, "read");
  assert.deepEqual(preview.jobs.tests.needs, ["main-tests"]);
  assert.equal(preview.jobs.tests.if, "${{ !cancelled() && needs.main-tests.outputs.reuse != 'true' }}");
  assert.ok(preview.jobs["main-tests"].steps.some(step => step.run === "node scripts/reuse-main-ci-tests.mjs"));
  const previewTestGate = preview.jobs["test-gate"];
  assert.deepEqual(previewTestGate.needs, ["main-tests", "tests"]);
  assert.equal(previewTestGate.if, "${{ always() }}");
  const previewGateScript = /^node --input-type=module -e "([\s\S]+)"$/.exec(previewTestGate.steps.find(step => step.run).run)?.[1];
  assert.ok(previewGateScript, "exercise the actual preview test gate");
  for (const lookup of ["success", "failure", "cancelled", "skipped"]) {
    for (const plan of [{ reused: allShards, pending: [] }, { reused: allShards.slice(1), pending: allShards.slice(0, 1) }, { reused: [], pending: allShards }, { reused: [], pending: [] }]) {
      for (const tests of ["success", "failure", "cancelled", "skipped"]) {
        const result = spawnSync(process.execPath, ["--input-type=module", "-e", previewGateScript], {
          env: { ...process.env, LOOKUP_RESULT: lookup, TEST_PLAN: JSON.stringify(plan), TEST_RESULT: tests },
          encoding: "utf8", windowsHide: true, timeout: 10000,
        });
        const accepted = lookup === "success" && plan.pending.length + plan.reused.length === allShards.length && tests === (plan.pending.length ? "success" : "skipped");
        assert.equal(result.status, accepted ? 0 : 1, `lookup=${lookup}, plan=${JSON.stringify(plan)}, tests=${tests}: ${result.stderr}`);
      }
    }
  }
  assert.deepEqual(JSON.parse(suite.on.workflow_call.inputs.matrix.default), { os: ["windows-latest"], shard: allShards.map(({ shard }) => shard) });
  assert.equal(preview.jobs.tests.with.matrix, "${{ needs.main-tests.outputs.matrix }}");
  assert.equal(release.on.workflow_dispatch.inputs.tag.required, true);
  assert.equal(release.jobs["release-ref"].if, "${{ github.event_name == 'workflow_dispatch' || !contains(github.ref_name, '-') }}");
  assert.match(release.jobs["release-ref"].steps[0].run, /\$env:GITHUB_REF -ne 'refs\/heads\/main'/);
  assert.match(release.jobs["release-ref"].steps[0].run, /ref=refs\/tags\/\$env:REQUESTED_TAG/);
  const releaseRef = "${{ needs.release-ref.outputs.ref }}";
  assert.deepEqual(release.jobs.tests.needs, ["release-ref", "main-tests"]);
  assert.equal(release.jobs.tests.if, "${{ !cancelled() && needs.main-tests.outputs.reuse != 'true' }}");
  assert.equal(release.jobs.tests.with.source_ref, releaseRef);
  assert.equal(release.jobs.tests.with.matrix, "${{ needs.main-tests.outputs.matrix }}");
  assert.equal(release.jobs["main-tests"].permissions.actions, "read");
  assert.ok(release.jobs["main-tests"].steps.some(step => step.run === "node scripts/reuse-main-ci-tests.mjs"));
  assert.deepEqual(release.jobs["test-gate"].needs, ["main-tests", "tests"]);
  assert.equal(release.jobs["test-gate"].if, "${{ always() }}");
  assert.equal(suite.jobs.tests.steps[0].with.ref, "${{ inputs.source_ref }}");
  assert.equal(suite.jobs.tests.strategy.matrix, "${{ fromJSON(inputs.matrix) }}");
  assert.equal(suite.jobs.tests.strategy["fail-fast"], false);
  assert.equal(suite.jobs.tests.steps.find(step => step.name === "Build desktop test fixtures").run, "npm run build:desktop");
  const cacheAction = yaml.load(await readFile(join(repositoryRoot, ".github", "actions", "restore-npm-cache", "action.yml"), "utf8"));
  const cacheRestore = cacheAction.runs.steps.find(step => step.uses?.startsWith("actions/cache/restore@"));
  assert.match(cacheRestore.uses, /@[0-9a-f]{40}$/);
  assert.match(cacheRestore.with.key, /hashFiles\('package-lock\.json'\)/);
  assert.match(cacheRestore.with["restore-keys"], /node-cache-\$\{\{ runner\.os \}\}-\$\{\{ steps\.location\.outputs\.arch \}\}-npm-/);
  assert.match(cacheAction.runs.steps.find(step => step.id === "location").run, /ToLowerInvariant\(\)/);
  for (const job of [preview.jobs["windows-preview"], preview.jobs["preview-quality"], release.jobs["windows-build"], release.jobs["source-gate"], ci.jobs["quality-validation"], ci.jobs["windows-package-validation"]]) {
    const setup = job.steps.findIndex(step => step.id === "node-setup");
    const install = job.steps.findIndex(step => step.uses === "./.github/actions/install-ci-dependencies");
    assert.ok(setup >= 0 && install > setup, "release builders must use the checked exact install cache with a locked clean-install fallback");
    assert.equal(job.steps[setup].with["package-manager-cache"], false);
    assert.equal(job.steps[install].if, undefined, "release installation/validation cannot be skipped");
    assert.notEqual(job.steps[install]["continue-on-error"], true);
  }
  for (const steps of [suite.jobs.tests.steps]) {
    const setup = steps.findIndex(step => step.id === "node-setup");
    const exact = steps.findIndex(step => step.uses === "./.github/actions/install-ci-dependencies");
    assert.ok(setup >= 0 && exact > setup, "test shards must use the checked exact install cache with clean fallback");
    assert.equal(steps[setup].with["package-manager-cache"], false);
    assert.equal(steps[exact].if, undefined, "dependency installation/validation cannot be skipped");
    assert.notEqual(steps[exact]["continue-on-error"], true);
  }
  const installedCache = yaml.load(await readFile(join(repositoryRoot, ".github/actions/install-ci-dependencies/action.yml"), "utf8"));
  const moduleRestore = installedCache.runs.steps.find(step => step.id === "modules");
  assert.equal(moduleRestore.with["restore-keys"], undefined, "installed trees never use a fuzzy fallback");
  assert.ok(installedCache.runs.steps.some(step => step.run?.includes("npm ci --prefer-offline --no-audit --no-fund") && step.if === "steps.modules.outputs.cache-hit != 'true'"));
  assert.ok(installedCache.runs.steps.some(step => step.run?.includes("npm run postinstall") && step.run.includes("ci-dependency-cache.mjs verify") && step.if === "steps.modules.outputs.cache-hit == 'true'"));
  const shardStep = suite.jobs.tests.steps.find(step => step.name === "Run test shard");
  assert.equal(suite.jobs.tests.name, "Tests (${{ matrix.os }}, shard ${{ matrix.shard }}/" + allShards.length + ")");
  assert.ok(shardStep.run.split("\n").includes("node scripts/run-tests.mjs --test-shard=${{ matrix.shard }}/" + allShards.length));
  assert.equal(shardStep.env.TEST_SOURCE_REF, "${{ inputs.source_ref }}");
  assert.match(shardStep.run, /git rev-parse --verify "\$env:TEST_SOURCE_REF\^\{commit\}"[\s\S]*?\$checkout -ne \$tagCommit[\s\S]*?\$env:GITHUB_SHA = \$checkout/);
  assert.equal(shardStep.env.PIORA_SKIP_RESOURCE_TESTS, "1");
  const resourceSteps = suite.jobs.tests.steps.filter(step => step.run === "npm run test:shell-resource");
  assert.equal(resourceSteps.length, 1);
  assert.equal(resourceSteps[0].if, "matrix.shard == 1");
  assert.equal(resourceSteps[0].env?.PIORA_SKIP_RESOURCE_TESTS, undefined);
  for (const [workflow, jobName, dependencies] of [
    [release, "publish-release", ["release-ref", "test-gate", "source-gate", "windows-build"]],
  ]) {
    const job = workflow.jobs[jobName];
    assert.deepEqual(job.needs, dependencies);
    assert.equal(job.if, undefined, "publication must require every dependency to succeed");
    assert.equal(job.permissions.contents, "write");
    assert.ok(job.steps.some(step => step.uses?.startsWith("actions/download-artifact@")));
    assert.ok(job.steps.every(step => !step.uses?.startsWith("actions/checkout@") && !/npm (ci|install|run)/.test(step.run ?? "")));
  }
  assert.equal(preview.permissions.contents, "read");
  assert.equal(preview.jobs["publish-preview"], undefined, "a beta tag must only build and upload acceptance candidates");
  assert.equal(preview.jobs["harmony-mirror"], undefined, "preview packaging must not schedule a device acceptance job");
  assert.equal(preview.jobs["windows-preview"].needs, undefined, "preview packaging runs on hosted runners with the bundled mirror HAP");
  const previewQuality = preview.jobs["preview-quality"];
  assert.equal(previewQuality.needs, undefined, "source checks must run alongside packaging");
  assert.equal(previewQuality["runs-on"], "windows-latest");
  for (const command of ["npm run audit:runtime", "npm run harmony:docs:check", "npm run verify:hygiene", "npm run licenses:check", "npm run lint", "npm run typecheck", "npm run verify:backgrounds", "npm run perf:check"]) {
    assert.ok(previewQuality.steps.some(step => step.run === command && step.if === undefined), `parallel preview quality must retain ${command}`);
  }
  const previewBuild = preview.jobs["windows-preview"].steps.find(step => step.run === "npm run dist:win:preview");
  assert.equal(previewBuild.env.PIORA_PREVIEW_PARALLEL_TYPECHECK, "1");
  assert.equal(previewBuild.env.ELECTRON_BUILDER_COMPRESSION_LEVEL, "3");
  const stableBuild = release.jobs["windows-build"].steps.find(step => step.run === "npm run dist:win");
  assert.equal(stableBuild.env.PIORA_PREVIEW_PARALLEL_TYPECHECK, "1");
  const tsc6Command = "node node_modules/typescript/bin/tsc6 --noEmit --tsBuildInfoFile .tsc6.tsbuildinfo";
  const routeTypes = previewQuality.steps.findIndex(step => step.run === "npx --no-install next typegen");
  const nextTypecheck = previewQuality.steps.findIndex(step => step.run === tsc6Command);
  assert.ok(routeTypes >= 0 && nextTypecheck > routeTypes && previewQuality.steps[nextTypecheck].if === undefined);
  const stableRouteTypes = release.jobs["source-gate"].steps.findIndex(step => step.run === "npx --no-install next typegen");
  const stableNextTypecheck = release.jobs["source-gate"].steps.findIndex(step => step.run === tsc6Command);
  assert.ok(stableRouteTypes >= 0 && stableNextTypecheck > stableRouteTypes && release.jobs["source-gate"].steps[stableNextTypecheck].if === undefined);
  const nextConfig = await readFile(join(repositoryRoot, "next.config.ts"), "utf8");
  assert.match(nextConfig, /ignoreBuildErrors:\s*process\.env\.PIORA_PREVIEW_PARALLEL_TYPECHECK === "1"/);
  assert.ok(preview.jobs["windows-preview"].steps.some(step => step.run === "node scripts/verify-preview-artifacts.mjs"));
  const parallelVerifier = await readFile(join(repositoryRoot, "scripts", "verify-preview-artifacts.mjs"), "utf8");
  assert.match(parallelVerifier, /scripts\/verify-packaged-web\.mjs/);
  assert.match(parallelVerifier, /lib\/portable-payload\.test\.mjs/);
  assert.match(parallelVerifier, /scripts\/smoke-test-portable\.mjs/);
  assert.match(parallelVerifier, /scripts\/verify-portable-runtime\.mjs/);
  assert.doesNotMatch(parallelVerifier, /scripts\/verify-portable-artifact\.mjs/);
  assert.doesNotMatch(parallelVerifier, /run\("7z", \["t"/);
  assert.ok(!preview.jobs["windows-preview"].steps.some(step => step.run === "npm run licenses:package:check"), "packaged verifier already performs the license audit");
  assert.match(packagedVerifier, /generatePackageLicenseBundle\(\{[\s\S]*?check:\s*true/);
  assert.match(packagedVerifier, /verifyStagedPortableExtractor\(/);
  assert.doesNotMatch(harmonyWorkflow, /gh release create/);
  assert.ok(publishPreview.on.workflow_dispatch);
  assert.equal(publishPreview.jobs["publish-preview"].environment, undefined);
  assert.deepEqual(publishPreview.on.workflow_run.workflows, [preview.name]);
  assert.equal(publishPreview.jobs["publish-preview"].permissions.actions, "read");
  assert.equal(publishPreview.jobs["publish-preview"].permissions.contents, "write");
  assert.match(publishPreviewWorkflow, /run-id: \$\{\{ env\.BUILD_RUN_ID \}\}/);
  assert.match(publishPreviewWorkflow, /run\.status -ne 'completed' -or \$run\.conclusion -ne 'success'/, "publishing requires the entire preview workflow, including parallel source checks, to succeed");
  assert.match(publishPreviewWorkflow, /run\.path -ne '\.github\/workflows\/harmony-preview\.yml'/);
  assert.match(publishPreviewWorkflow, /run\.head_branch -ne \$env:PREVIEW_TAG/);
  assert.match(publishPreviewWorkflow, /create-release-notes\.mjs \$env:PREVIEW_TAG accepted-release-notes\.md/);
  assert.match(publishPreviewWorkflow, /gh release create/);
  const validation = ci.jobs["quality-validation"];
  const packageValidation = ci.jobs["windows-package-validation"];
  for (const job of [validation, packageValidation]) {
    assert.equal(job.needs, undefined, "static checks and packaging must run alongside the test shards");
    assert.equal(job.if, undefined, "both checks are required");
    assert.equal(job["runs-on"], "windows-latest", "validation runs on a real Windows runner");
  }
  const requiredCommands = ["npm run audit:runtime", "npm run harmony:docs:check", "npm run verify:hygiene", "npm run licenses:check", "npm run lint", "npx --no-install next typegen", tsc6Command, "npm run typecheck", "npm run perf:check", "npm run verify:backgrounds"];
  for (const command of requiredCommands) {
    assert.ok(validation.steps.some(step => step.run === command && step.if === undefined), `Windows quality validation must retain ${command}`);
  }
  const ciRouteTypes = validation.steps.findIndex(step => step.run === "npx --no-install next typegen");
  const ciNextTypes = validation.steps.findIndex(step => step.run === tsc6Command);
  assert.ok(ciRouteTypes >= 0 && ciNextTypes > ciRouteTypes);
  for (const command of ["npm run pack:win", "npm run verify:package"]) {
    assert.ok(packageValidation.steps.some(step => step.run === command && step.if === undefined), `Windows must still run ${command}`);
  }
  assert.equal(packageValidation.steps.find(step => step.run === "npm run pack:win").env.PIORA_PREVIEW_PARALLEL_TYPECHECK, "1");
  assert.equal(ci.jobs.quality.name, "Quality checks (${{ matrix.os }})", "keep existing required check names");
  assert.deepEqual(ci.jobs.quality.strategy.matrix.os, ["windows-latest"]);
  assert.deepEqual(ci.jobs.quality.needs, ["tests", "quality-validation", "windows-package-validation", "changelog"]);
  assert.equal(ci.jobs.quality.if, "${{ always() }}", "skipped/cancelled dependencies must reach the failure gate");
  assert.equal(ci.jobs.quality.steps.length, 1, "the final gate must not reinstall or rerun quality work");
  const gate = ci.jobs.quality.steps[0];
  assert.equal(gate.if, undefined);
  assert.equal(gate["continue-on-error"], undefined);
  assert.deepEqual(gate.env, {
    TEST_RESULT: "${{ needs.tests.result }}",
    QUALITY_RESULT: "${{ needs.quality-validation.result }}",
    PACKAGE_RESULT: "${{ needs.windows-package-validation.result }}",
    CHANGELOG_RESULT: "${{ needs.changelog.result }}",
  });
  const gateScript = /^node -e "([\s\S]+)"$/.exec(gate.run)?.[1];
  assert.ok(gateScript, "exercise the actual inline gate script");
  for (const tests of ["success", "failure", "cancelled", "skipped"]) {
    for (const quality of ["success", "failure", "cancelled", "skipped"]) {
      for (const changelog of ["success", "failure", "cancelled", "skipped"]) {
        const result = spawnSync(process.execPath, ["-e", gateScript], {
          env: { ...process.env, TEST_RESULT: tests, QUALITY_RESULT: quality, PACKAGE_RESULT: "success", CHANGELOG_RESULT: changelog },
          encoding: "utf8", windowsHide: true, timeout: 10000,
        });
        assert.equal(result.status, tests === "success" && quality === "success" && changelog === "success" ? 0 : 1, `tests=${tests}, quality=${quality}, changelog=${changelog}: ${result.stderr}`);
      }
    }
  }
  for (const packageResult of ["failure", "cancelled", "skipped"]) {
    const result = spawnSync(process.execPath, ["-e", gateScript], {
      env: { ...process.env, TEST_RESULT: "success", QUALITY_RESULT: "success", PACKAGE_RESULT: packageResult, CHANGELOG_RESULT: "success" },
      encoding: "utf8", windowsHide: true, timeout: 10000,
    });
    assert.equal(result.status, 1, `package=${packageResult}: ${result.stderr}`);
  }

  assert.match(releaseWorkflow, /windows-build:[\s\S]*?permissions:\s*\n\s+contents: read/);
  assert.equal(release.jobs["source-gate"]["runs-on"], "windows-latest");
  const windowsOnlyJobs = new Set(["tests", "quality-validation", "windows-package-validation", "installer-benchmark", "preview-quality", "windows-preview", "source-gate", "windows-build"]);
  for (const workflow of [ci, suite, preview, release, publishPreview]) {
    for (const [jobId, job] of Object.entries(workflow.jobs)) {
      if (job["runs-on"] === "${{ matrix.os }}") {
        if (job.strategy.matrix.os) assert.deepEqual(job.strategy.matrix.os, ["windows-latest"]);
      } else if (windowsOnlyJobs.has(jobId) && job["runs-on"]) {
        assert.equal(job["runs-on"], "windows-latest", `${jobId} must run on Windows`);
      } else if (job["runs-on"]) {
        assert.ok(
          job["runs-on"] === "windows-latest"
            || job["runs-on"] === "ubuntu-latest"
            || (Array.isArray(job["runs-on"]) && job["runs-on"].includes("Windows")),
          `unexpected runner for ${jobId}: ${JSON.stringify(job["runs-on"])}`,
        );
      }
      for (const step of job.steps ?? []) {
        assert.doesNotMatch(step.uses ?? "", /setup-linux-native-image-tools/);
        assert.doesNotMatch(step.if ?? "", /Linux|ubuntu/);
      }
    }
  }
  for (const jobName of ["source-gate", "windows-build"]) {
    const job = release.jobs[jobName];
    assert.equal(job.needs, "release-ref", "stable compilation runs alongside the full source gate");
    assert.equal(job.steps[0].with.ref, releaseRef, "source gates and packaging use the selected tag");
  }
  assert.equal(release.jobs["linux-build"], undefined);
  assert.doesNotMatch(releaseWorkflow, /dist:linux|AppImage|Compress-Archive|\*-portable\.exe|\*-win-x64\.zip/);
  assert.match(releaseWorkflow, /fetch-depth: 0/);
  assert.match(releaseWorkflow, /persist-credentials: false/);
  assert.match(releaseWorkflow, /--require-origin-main/);
  const stableSteps = release.jobs["windows-build"].steps;
  const stableAcceptance = stableSteps.find(step => /^node scripts\/verify-preview-artifacts\.mjs$/m.test(step.run ?? ""));
  assert.ok(stableAcceptance, "stable must execute the same complete physical-payload, unpacked and installed-runtime acceptance as beta");
  assert.equal(stableAcceptance.if, undefined);
  assert.notEqual(stableAcceptance["continue-on-error"], true);
  const retryRunner = stableSteps.find(step => step.run?.includes("git restore --source="));
  assert.equal(retryRunner.if, "github.event_name == 'workflow_dispatch'");
  assert.match(retryRunner.run, /git restore --source=\$env:GITHUB_SHA --worktree -- scripts\/desktop-e2e\/harness\.mjs$/m);
  assert.ok(stableSteps.findIndex(step => step.run === "npm run dist:win") < stableSteps.indexOf(retryRunner));
  assert.ok(stableSteps.indexOf(retryRunner) < stableSteps.indexOf(stableAcceptance));
  assert.match(parallelVerifier, /script\("scripts\/smoke-test-portable\.mjs", unpacked, "--expected-version", tag, "--packaged-runtime", "--expected-brand", brand\)/);
  assert.match(parallelVerifier, /script\("scripts\/smoke-test-portable\.mjs", installed, "--expected-version", tag, "--packaged-runtime", "--expected-brand", brand\)/);
  assert.match(parallelVerifier, /run\(installer, \["\/S", `\/D=\$\{installDirectory\}`\]/);
  assert.match(harmonyWorkflow, /Install and smoke-test preview installer/);
  assert.equal(preview.jobs["windows-preview"].strategy.matrix.include[0].channel, "beta");
  assert.match(harmonyWorkflow, /desktop\/release\/\$\{\{ matrix\.channel \}\}\.yml/);
  assert.match(publishPreviewWorkflow, /beta\.yml/);
  for (const command of [
    "npm run audit:runtime",
    "npm run verify:hygiene",
    "npm run licenses:check",
    "npm run lint",
    "npm run typecheck",
    "npm run verify:backgrounds",
  ]) {
    assert.equal(release.jobs["source-gate"].steps.filter(step => step.run === command).length, 1,
      `${command} must run once in the shared source gate`);
    assert.ok(release.jobs["windows-build"].steps.every(step => step.run !== command),
      `${command} must not repeat after the source gate`);
  }
  const releaseAudit = release.jobs["source-gate"].steps.find(step => step.run === "npm run audit:runtime");
  assert.equal(releaseAudit.if, undefined, "stable dependency audit must run unconditionally");
  assert.notEqual(releaseAudit["continue-on-error"], true, "audit failure must block stable publication");
  assert.match(releaseWorkflow, /publish-release:[\s\S]*?permissions:\s*\n\s+contents: write/);
  const publishJob = releaseWorkflow.slice(releaseWorkflow.indexOf("  publish-release:"));
  assert.doesNotMatch(publishJob, /actions\/checkout|npm (?:ci|install|run)/);
  assert.match(publishJob, /--latest/);
  assert.match(publishJob, /Stable desktop release/);
  assert.doesNotMatch(publishJob, /--prerelease/);
  assert.doesNotMatch(publishJob, /--draft/);
  assert.match(ciWorkflow, /persist-credentials: false/);

  assert.equal(rootPackage.author.name, "Piora contributors");
  assert.equal(desktopPackage.author.name, "Piora contributors");
  assert.equal(rootPackage.publisher, "Piora");
  assert.equal(desktopPackage.publisher, "Piora");
  assert.equal(desktopPackage.productName, "Piora");
  assert.equal(rootPackage.version, desktopPackage.version);
  assert.match(desktopPackage.scripts.pack, /run-electron-builder\.mjs --dir --win --x64$/);
  assert.match(desktopPackage.scripts.dist, /run-electron-builder\.mjs --win --x64$/);
  assert.equal(desktopPackage.scripts["dist:linux"], undefined);
  assert.equal(rootPackage.scripts["dist:linux"], undefined);
  const builderRunner = await readFile(join(repositoryRoot, "scripts", "run-electron-builder.mjs"), "utf8");
  assert.match(builderRunner, /"--publish", "never"/);
  assert.match(builderRunner, /await verifyBrandBuilds\(projectRoot\)/);
  assert.match(desktopMain, /setAppUserModelId\(desktopDevelopmentRuntime \? "io\.github\.kexijiang\.piora\.dev" : "io\.github\.kexijiang\.piora"\)/);
  assert.match(desktopMain, /setPath\("userData", join\(app\.getPath\("appData"\), "Piora"\)\)/);
  assert.match(
    desktopMain,
    /if \(PORTABLE_SMOKE_TEST && requestedSmokeUserData\) \{[\s\S]*?setPath\("userData", resolve\(requestedSmokeUserData\)\);[\s\S]*?\} else \{[\s\S]*?app\.getPath\("appData"\)/,
  );
  assert.match(desktopMain, /piora-portable-smoke-v1/);
  assert.match(desktopMain, /\(PORTABLE_SMOKE_TEST && !VERIFY_SMOKE_SINGLE_INSTANCE\) \|\| app\.requestSingleInstanceLock\(\)/);
  assert.match(
    desktopMain,
    /clearStorageData\(\{[\s\S]*?storages: \["serviceworkers", "cachestorage"\][\s\S]*?\}\)/,
  );
  assert.match(desktopMain, /await clearObsoleteDesktopWebCaches\(logger\)/);
  assert.match(desktopMain, /installRendererDiagnostics\(window, "Main", log\)/);
  assert.match(desktopMain, /installRendererDiagnostics\(window, "Companion", log\)/);
  assert.match(packagedVerifier, /electronShell\.executablePath \?\? process\.execPath/);
  assert.match(packagedVerifier, /ELECTRON_RUN_AS_NODE: "1"/);
  assert.match(serviceWorker, /CACHE_PREFIX = "piora"/);
  assert.match(pwaRegistration, /if \(window\.piDesktop\)/);
  assert.match(pwaRegistration, /getRegistrations\(\)/);
  assert.match(pwaRegistration, /registration\.unregister\(\)/);
  assert.match(appErrorBoundary, /RuntimeErrorScreen/);
  assert.match(globalErrorBoundary, /<html lang="zh-CN">/);
  assert.match(
    await readFile(join(repositoryRoot, "desktop", "electron-builder.yml"), "utf8"),
    /beforeBuild:\s*\.\.\/scripts\/electron-before-build\.cjs/,
  );
  assert.match(packagedVerifier, /"electron"/);
  assert.match(packagedVerifier, /"@electron\/get"/);
});

test("tag packaging includes only the native mirror libraries without a phone capture HAP", async () => {
  const [previewText, releaseText, releaseModule, deviceVerifier, builderConfig] = await Promise.all([
    readFile(join(repositoryRoot, ".github", "workflows", "harmony-preview.yml"), "utf8"),
    readFile(join(repositoryRoot, ".github", "workflows", "release.yml"), "utf8"),
    readFile(join(repositoryRoot, "scripts", "harmony-mirror-release.mjs"), "utf8"),
    readFile(join(repositoryRoot, "scripts", "verify-harmony-mirror-device.mjs"), "utf8"),
    readFile(join(repositoryRoot, "desktop", "electron-builder.yml"), "utf8"),
  ]);

  for (const workflowText of [previewText, releaseText]) {
    const workflow = yaml.load(workflowText);
    assert.equal(workflow.jobs["harmony-mirror"], undefined, "packaging must not schedule a self-hosted signing job");
    assert.doesNotMatch(
      workflowText,
      /self-hosted|harmony-device|harmony-api26|build-harmony-mirror-release|verify-harmony-mirror-device|stage-harmony-mirror-artifact|verify-harmony-mirror-artifact|harmony-mirror-resource-|PIORA_REQUIRE_HARMONY_RELEASE_RESOURCE/,
    );
    for (const job of Object.values(workflow.jobs)) {
      const needs = job.needs == null ? [] : Array.isArray(job.needs) ? job.needs : [job.needs];
      assert.ok(!needs.includes("harmony-mirror"), "hosted packaging must not depend on a device acceptance job");
      assert.ok((job.steps ?? []).every(step => !/harmony-mirror-artifact\.mjs/.test(String(step.run ?? ""))));
    }
  }

  const previewWorkflow = yaml.load(previewText);
  const previewAudit = previewWorkflow.jobs["preview-quality"].steps.find(step => step.name === "Audit production dependencies");
  assert.equal(previewAudit?.run, "npm run audit:runtime");
  assert.doesNotMatch(builderConfig, /OHScrcpyServer\.hap|harmony-mirror-signature-verification\.json/);

  assert.match(releaseModule, /entry-default-unsigned\.hap/);
  assert.match(releaseModule, /\.private-acceptance[\s\S]*?OHScrcpyServer\.acceptance\.hap/);
  assert.match(releaseModule, /copyFile\(frozenUnsignedHap, publicHapPath, 1\)/);
  assert.match(releaseModule, /if \(!retainPrivateAcceptance\) await rm\(privateDirectory, \{ recursive: true, force: true \}\)/);
  assert.match(releaseModule, /distribution: 'public artifact remains unsigned'/);
  assert.match(releaseModule, /stable releases require an AGC release certificate and profile/);
  assert.match(releaseModule, /const publicFiles = \[MIRROR_HAP_FILE, ARTIFACT_FILE, MIRROR_SIGNATURE_FILE, MIRROR_SOURCE_FILE\]/);
  assert.doesNotMatch(releaseModule.match(/const publicFiles = \[[^\]]+\]/)?.[0] ?? "", /acceptance/i);
  assert.match(deviceVerifier, /\['install', frozenAcceptedHap\]/);
  assert.ok((deviceVerifier.match(/verifyFrozenRegularFile\(frozenAcceptedHap, frozenAccepted\)/g) ?? []).length >= 2);
  assert.doesNotMatch(builderConfig, /PioraHapSigner\.java|signing-project/);
});

test("standalone staging includes every Next.js server chunk", async () => {
  const source = await readFile(resolve("scripts/stage-standalone.mjs"), "utf8");
  assert.match(source, /name: "Next\.js server chunks"/);
  assert.match(source, /source: join\(nextDirectory, "server", "chunks"\)/);
  assert.match(source, /destination: join\(standaloneDirectory, "\.next", "server", "chunks"\)/);
});

test("release lockfile uses the official npm registry with integrity-pinned artifacts", async () => {
  const npmConfig = await readFile(join(repositoryRoot, ".npmrc"), "utf8");
  assert.match(npmConfig, /^registry=https:\/\/registry\.npmjs\.org\/$/m,
    "dependency updates must default to the same official registry as the release lockfile");
  const lock = JSON.parse(await readFile(join(repositoryRoot, "package-lock.json"), "utf8"));
  const packages = Object.entries(lock.packages ?? {});
  assert.ok(packages.length > 1_000, "the release lockfile must contain the complete dependency graph");

  const integrityProtectedByShrinkwrapParent = (installPath) => {
    const segments = installPath.split("/node_modules/");
    for (let index = segments.length - 1; index > 0; index -= 1) {
      const parentPath = segments.slice(0, index).join("/node_modules/");
      const parent = lock.packages[parentPath];
      if (parent?.hasShrinkwrap === true) {
        return /^https:\/\/registry\.npmjs\.org\//.test(parent.resolved ?? "")
          && /^sha512-/.test(parent.integrity ?? "");
      }
    }
    return false;
  };

  for (const [installPath, metadata] of packages) {
    if (typeof metadata.resolved !== "string" || !metadata.resolved.startsWith("https://")) continue;
    assert.match(
      metadata.resolved,
      /^https:\/\/registry\.npmjs\.org\//,
      `${installPath} must not depend on an alternate registry`,
    );
    assert.ok(
      /^sha512-/.test(metadata.integrity ?? "") || integrityProtectedByShrinkwrapParent(installPath),
      `${installPath} must be integrity-pinned directly or by its shrinkwrapped parent artifact`,
    );
  }

  assert.equal(lock.packages["node_modules/postcss"]?.version, "8.5.34");
  assert.equal(lock.packages["node_modules/source-map-js"]?.version, "1.2.4");
  assert.equal(lock.packages["node_modules/mermaid"]?.version, "12.4.1");
  assert.equal(lock.packages["node_modules/dompurify"]?.version, "3.5.1");
  assert.equal(lock.packages["node_modules/nanoid"]?.version, "3.3.20");
  assert.equal(lock.packages["node_modules/undici"]?.version, "8.14.1");
  assert.equal(lock.packages["node_modules/axios"]?.version, "1.20.0");
  assert.equal(lock.packages["node_modules/follow-redirects"]?.version, "1.16.2");
  assert.equal(lock.packages["node_modules/@deveco/deveco-cli"], undefined);
  assert.equal(lock.packages["node_modules/@deveco/deveco-cli-common"], undefined);
  assert.equal(lock.packages["node_modules/@deveco/deveco-cli-knowledgebase"], undefined);
  assert.equal(lock.packages["node_modules/vscode-jsonrpc"], undefined);
  assert.equal(lock.packages["node_modules/node-forge"]?.dev, true, "the unrelated TLS test fixture is development-only");
  const manifest = JSON.parse(await readFile(join(repositoryRoot, "package.json"), "utf8"));
  assert.equal(manifest.overrides.axios, "1.20.0");
  assert.notEqual(lock.packages["node_modules/mermaid"]?.dev, true);
});
