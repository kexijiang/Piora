import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const subject = await import("./command-execution.ts");

test("a short description distinguishes identical commands but never changes their status or input", () => {
  const t = key => key;
  for (const description of ["查看上传的附件", "检查打包产物"]) {
    const input = Object.freeze({ command: "ls -l", description });
    assert.equal(subject.commandTitle(input, t), description);
  }
  assert.equal(subject.commandTitle({ description: "  Check   uploads  " }, t), "Check uploads");
  for (const description of [undefined, " ", {}, "x".repeat(121), "a\nb", "a\u202eb", "secret=demo", "运行命令", "npm test"]) {
    assert.equal(subject.commandTitle({ command: "npm test", description }, t), "command.action.test");
  }
  assert.equal(subject.commandTitle({ command: 42 }, t), "command.action.run");
});

test("Bash and PowerShell fallback titles use the actual locale and only simple file names", async () => {
  const jiti = createJiti(import.meta.url);
  const { getLocalePlugin } = await jiti.import("./i18n/registry.ts");
  const { interpolateMessage } = await jiti.import("./i18n/format.ts");
  const title = (command, locale = "zh-CN") => subject.commandTitle({ command },
    (key, params) => interpolateMessage(getLocalePlugin(locale).messages[key], params));
  assert.equal(title("ls -lh ./附件"), "查看 附件");
  assert.equal(title("Get-ChildItem -LiteralPath 'D:\\工作\\附件'"), "查看 附件");
  assert.equal(title("Get-Content C:/work/README.md -TotalCount 80"), "读取 README.md");
  assert.equal(title("which unzip"), "检查解压工具");
  assert.equal(title("Get-Command -Name Expand-Archive -ErrorAction SilentlyContinue"), "检查解压工具");
  assert.equal(title("ls -l ./附件 && command -v unzip"), "查看目录并检查解压工具");
  assert.equal(title("mkdir -p ./output"), "创建目录 output");
  assert.equal(title("New-Item -Type Directory -Path 'D:\\new dir' -Force"), "创建目录 new dir");
  assert.equal(title("unzip -o 'dir/a & b.zip' -d temp"), "解压 a & b.zip");
  assert.equal(title("tar -xzf files.tar.gz"), "解压 files.tar.gz");
  assert.equal(title("Expand-Archive -LiteralPath 'C:\\work\\Reports.zip' -DestinationPath ."), "解压 Reports.zip");
  assert.equal(title("mkdir -p out && unzip 附件/素材.zip -d out"), "创建目录并解压 素材.zip");
  assert.equal(title("New-Item -ItemType Directory -Path out; Expand-Archive test.zip out", "en"), "Create directory and extract test.zip");
  assert.equal(title("cat /home/user/sk-0123456789ABC"), "读取文件内容");
  assert.equal(title("git status", "en"), "Inspect project structure and status");
});

test("the current UI locale selects the saved description or a translated action without changing the command", async () => {
  const jiti = createJiti(import.meta.url);
  const { getLocalePlugin } = await jiti.import("./i18n/registry.ts");
  const { interpolateMessage } = await jiti.import("./i18n/format.ts");
  const title = (input, locale) => subject.commandTitle(input,
    (key, params) => interpolateMessage(getLocalePlugin(locale).messages[key], params), locale);
  const shell = Object.freeze({ command: "npm test", description: "Verify the login screen" });
  assert.equal(title(shell, "zh-CN"), "运行测试");
  assert.equal(title(shell, "en"), "Verify the login screen");
  const read = { command: "Get-Content '目录/报告.md'", description: "Review 报告.md" };
  assert.equal(title(read, "en"), "Review 报告.md");
  assert.equal(title(read, "zh-CN"), "读取 报告.md");
  for (const input of [
    { command: "git diff -- 报告.md", description: "Review changes to 报告.md" },
    { command: "python 测试.py", description: "Run 测试.py" },
    { command: "rg -n 错误 logs/", description: "Search logs for 错误" },
  ]) {
    assert.equal(title(input, "en"), input.description);
    assert.match(title(input, "zh-CN"), /^\p{Script=Han}/u);
  }
  assert.equal(title({ command: "git diff -- 报告.md", description: "核对 报告.md 的修改" }, "zh-CN"), "核对 报告.md 的修改");
  assert.equal(title({ command: "cat README.md", description: "核对README.md" }, "zh-CN"), "核对README.md");
  assert.equal(title({ command: "pwsh ./build.ps1", description: "构建 Windows 安装包" }, "en"), "Run command");
  assert.equal(title({ command: "pwsh ./build.ps1", description: "Build Windows installer" }, "zh-CN"), "运行命令");
});

test("ambiguous scripts and non-extraction switches keep a neutral title", () => {
  for (const command of [
    "ls && python build.py", "unzip -t test.zip", "unzip -P secret test.zip", "unzip -l a.zip",
    "New-Item -ItemType File -Path info", "ls $(custom)", "find . -delete", "ls &&", "mkdir 'partial",
    "ls > output", "ls || custom", "cat " + "a".repeat(1024),
  ]) assert.equal(subject.commandTitle({ command }, key => key), "command.action.run", command);
});

test("command action labels recognize common inspection chains and keep unknown scripts neutral", () => {
  assert.equal(subject.commandActionKey('cd /project && ls -F && echo "---" && git log --oneline -5 && wc -l README.md'), "command.action.inspect");
  assert.equal(subject.commandActionKey('head -60 README.md'), "command.action.read");
  assert.equal(subject.commandActionKey('rg "test && ls" src'), "command.action.search");
  assert.equal(subject.commandActionKey('npm run test'), "command.action.test");
  assert.equal(subject.commandActionKey('git reset --hard'), "command.action.run");
  assert.equal(subject.commandActionKey('python script.py'), "command.action.run");
  assert.equal(subject.commandActionKey('npm test && cat output.txt'), "command.action.run");
  assert.equal(subject.commandActionKey('cd D:/work && sleep 5; rg -n "MARK|ERROR" D:/tmp/build.log | head'), "command.action.search");
  assert.equal(subject.commandActionKey('cd /project && ls -la | head -20'), "command.action.list");
  assert.equal(subject.commandActionKey('git status | grep modified'), "command.action.inspect");
  assert.equal(subject.commandActionKey('ls | python script.py'), "command.action.run");
  assert.equal(subject.commandActionKey('ls | cat > output.txt'), "command.action.run");
  assert.equal(subject.commandActionKey('sleep 5'), "command.action.run");
});

test("pipeline titles keep quoted patterns and reject incomplete or side-effecting filters", () => {
  const key = subject.commandActionKey;
  assert.equal(key('Set-Location "C:/work dir"; Start-Sleep -Seconds 1; Get-ChildItem | Select-Object -First 2'), "command.action.list");
  assert.equal(key('cat input.log | sort -rn | uniq -c | head -n 3'), "command.action.read");
  assert.equal(key('rg "A||B" src | grep "x|y"'), "command.action.search");
  for (const command of [
    "ls |", "ls | | head", "ls || head", "ls | ; head", "ls | && head", "ls && | head",
    "ls | sort -o out", "ls | sort -rofile", "ls | sort --output=out", "ls | sort /O output",
    "ls | uniq - result.txt", "ls | rg --pre formatter x", "git status | rg --hostname-bin=helper x",
    "ls | Select-Object (Get-Content file)", "ls | head | Out-File output", "ls | head > out",
  ]) assert.equal(key(command), "command.action.run", command);
});

test("recognizes built-in shell tools without classifying unrelated tools", () => {
  assert.equal(subject.isCommandToolName("bash"), true);
  assert.equal(subject.isCommandToolName("bash (local)"), true);
  assert.equal(subject.isCommandToolName("powershell"), true);
  assert.equal(subject.isCommandToolName("powershell remote"), true);
  assert.equal(subject.isCommandToolName("bashful"), false);
});

test("derives terminal states and exit codes from command results", () => {
  const result = (text, isError = false, isStreaming = false) => ({
    role: "toolResult", toolCallId: "tool", content: [{ type: "text", text }], isError, isStreaming,
  });
  assert.equal(subject.commandStatus(undefined), "running");
  assert.equal(subject.commandStatus(result("still working", false, true)), "running");
  assert.equal(subject.commandStatus(result("ok")), "success");
  assert.equal(subject.commandStatus(result("Command timed out after 10 seconds", true)), "timed_out");
  assert.equal(subject.commandStatus(result("Command aborted", true)), "cancelled");
  assert.equal(subject.commandStatus(result("bad\n\nCommand exited with code 17", true)), "failed");
  assert.equal(subject.parseCommandExitCode("bad\nCommand exited with code 17"), 17);
  assert.equal(subject.commandExitCode(result("ok")), 0);
  assert.equal(subject.commandExitCode(result("bad", true)), undefined);
  assert.equal(subject.commandExitCode(result("bad\nCommand exited with code 17", true)), 17);
});

test("structured exit codes settle conflicting flags and nonzero success output remains a warning", () => {
  const result = (text, isError = false) => ({ role: "toolResult", toolCallId: "tool", content: [{ type: "text", text }], isError });
  const zero = { ...result("BUILD SUCCESSFUL in 3 min\n0", true), details: { exitCode: 0 } };
  assert.equal(subject.commandExitCode(zero), 0);
  assert.equal(subject.commandStatus(zero), "success");
  const warning = { ...result("BUILD SUCCESSFUL in 3 min\nCommand exited with code 1", true), details: { exitCode: 1 } };
  assert.equal(subject.commandStatus(warning), "warning");
  assert.equal(subject.commandExitCode(warning), 1);
  assert.equal(subject.commandStatus({ ...warning, content: [{ type: "text", text: "BUILD FAILED\nCommand exited with code 1" }] }), "failed");
  assert.equal(subject.commandStatus({ ...warning, isError: false }), "warning", "a success flag cannot hide a known nonzero exit");
  assert.equal(subject.commandStatus({ ...warning, isStreaming: true }), "running");
  assert.equal(subject.commandStatus({ ...warning, details: { exitCode: 1, timedOut: true } }), "timed_out");
  assert.equal(subject.commandStatus({ ...warning, details: { exitCode: 1, cancelled: true } }), "cancelled");
  assert.equal(subject.commandStatus(result("BUILD SUCCESSFUL\n0", true)), "warning", "conflicting evidence remains a warning, never a guessed success");
  assert.equal(subject.commandExitCode(result("BUILD SUCCESSFUL\n0", true)), undefined);
});

test("preserves truncation metadata and extracts a concise actionable error", () => {
  const result = {
    role: "toolResult", toolCallId: "tool", isError: true,
    content: [{ type: "text", text: "checking\nsrc/app.ts(4): error TS2322: wrong type\n  detail\nCommand exited with code 2" }],
    details: { truncation: { truncated: true }, fullOutputPath: "/tmp/pi-bash-a.log" },
  };
  assert.deepEqual(subject.commandResultMetadata(result), { truncated: true, fullOutputPath: "/tmp/pi-bash-a.log" });
  assert.equal(subject.commandErrorExcerpt(subject.toolResultText(result)), "src/app.ts(4): error TS2322: wrong type\n  detail");
});

test("restores streamed shell metadata without overwriting final fields", () => {
  const streamed = { truncation: { truncated: true }, fullOutputPath: "/tmp/pi-bash-a.log", source: "stream" };
  assert.deepEqual(subject.mergeCommandOutputDetails("bash", streamed, { source: "final" }), {
    truncation: { truncated: true },
    fullOutputPath: "/tmp/pi-bash-a.log",
    source: "final",
  });
  assert.deepEqual(subject.mergeCommandOutputDetails("powershell", streamed, undefined), streamed);
  assert.equal(subject.mergeCommandOutputDetails("custom_tool", streamed, undefined), undefined);
});

test("build error lines preserve task context without highlighting zero-error summaries", () => {
  assert.equal(subject.isCommandErrorLine("\u001b[31mERROR :entry:default@CompileArkTS failed\u001b[0m"), true);
  assert.equal(subject.isCommandErrorLine("Build finished with 0 errors"), false);
  assert.equal(subject.isCommandErrorLine("No errors found"), false);
  assert.equal(subject.isCommandErrorLine("Compiling entry"), false);
});
