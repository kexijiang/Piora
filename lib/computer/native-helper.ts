import { spawn } from "node:child_process";
import { lstat, mkdtemp, realpath, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { nativeWindowSource } from "./native-window";
import { nativeInputSource } from "./native-input";
import { nativeUiaSource } from "./native-uia";

const framework = join(process.env.SystemRoot || "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319");
export const nativeCompiler = join(framework, "csc.exe");
export const nativeCompileFlags = [
  "/noconfig", "/nologo", "/target:exe", "/platform:x64", "/codepage:65001", "/optimize+", "/debug-",
  ...["System", "System.Core", "System.Drawing", "System.Web.Extensions", "WPF/UIAutomationClient",
    "WPF/UIAutomationTypes", "WPF/WindowsBase"].map(name => "/reference:" + join(framework, name + ".dll")),
] as const;

// Never compile content received from a request, a window or a model. The
// helper reads only the restricted JSON protocol on redirected standard I/O.
const source = nativeWindowSource + nativeInputSource + nativeUiaSource + String.raw`
public static partial class PioraDesktop {
    [MTAThread]
    static int Main() {
        try {
            var utf8 = new UTF8Encoding(false);
            Console.SetIn(new StreamReader(Console.OpenStandardInput(), utf8));
            Console.SetOut(new StreamWriter(Console.OpenStandardOutput(), utf8) { AutoFlush = true });
            Run();
            return 0;
        } catch (Exception) { return 1; }
    }
}
`;

function code(error: unknown): string {
  return (error as NodeJS.ErrnoException)?.code ?? "unknown";
}

async function compile(directory: string, signal: AbortSignal) {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const compiler = spawn(nativeCompiler, [...nativeCompileFlags, "/out:PioraDesktop.exe", "PioraDesktop.cs"], {
      cwd: directory, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    });
    let failure: Error | undefined;
    let diagnostic = "";
    const collect = (chunk: Buffer) => { if (diagnostic.length < 2048) diagnostic += chunk.toString().slice(0, 2048); };
    compiler.stderr.on("data", collect);
    compiler.stdout.on("data", collect);
    const cancel = () => {
      failure = new Error("Native desktop helper compilation cancelled.");
      compiler.kill();
    };
    const timer = setTimeout(() => {
      failure = new Error("Native desktop helper compilation timed out.");
      compiler.kill();
    }, 30_000);
    compiler.once("error", error => { failure = error; });
    // Wait for process exit before touching any output, including on abort.
    compiler.once("close", status => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      if (failure) reject(failure);
      else if (status !== 0) reject(new Error("Windows .NET Framework desktop helper compilation failed (" +
        (diagnostic.match(/\bCS\d{4}\b/)?.[0] ?? status) + ")."));
      else resolve();
    });
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
  });
}

/** Only remove the two known files from the exact directory we just created.
 * Never walk the temp tree or follow a replacement link. */
async function cleanupDirectory(directory: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      if ((await lstat(directory)).isSymbolicLink() || await realpath(directory) !== directory) {
        throw new Error("Desktop helper staging directory changed.");
      }
      for (const name of ["PioraDesktop.cs", "PioraDesktop.exe"]) {
        const file = join(directory, name);
        const stat = await lstat(file).catch(error => { if (code(error) !== "ENOENT") throw error; });
        if (!stat) continue;
        if (!stat.isFile() || dirname(await realpath(file)) !== directory) throw new Error("Desktop helper file changed.");
        await unlink(file);
      }
      await rmdir(directory);
      return;
    } catch (error) {
      if (code(error) === "ENOENT") return;
      if (attempt >= 6 || !["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"].includes(code(error))) throw error;
      await delay(50 * (attempt + 1));
    }
  }
}

export async function prepareNativeHelper(signal: AbortSignal) {
  signal.throwIfAborted();
  const root = await realpath(tmpdir());
  const directory = await mkdtemp(join(root, "piora-native-"));
  const executable = join(directory, "PioraDesktop.exe");
  const cleanup = () => cleanupDirectory(directory);
  try {
    signal.throwIfAborted();
    const file = join(directory, "PioraDesktop.cs");
    await writeFile(file, source, { encoding: "utf8", flag: "wx", mode: 0o600, signal });
    await compile(directory, signal);
    signal.throwIfAborted();
    if (!(await lstat(executable)).isFile() || dirname(await realpath(executable)) !== directory) {
      throw new Error("Missing or invalid desktop helper.");
    }
    await unlink(file);
    return { executable, cleanup };
  } catch (error) {
    await cleanup();
    if (signal.aborted) throw new Error("Native desktop helper compilation cancelled.");
    if (["EPERM", "EACCES", "ENOENT"].includes(code(error))) {
      throw new Error("Windows .NET Framework compiler unavailable or blocked (" + code(error) + ").", { cause: error });
    }
    throw error;
  }
}
