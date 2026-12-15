import { execFileSync } from "node:child_process";
import { join } from "node:path";

export function compileUpdateObserver(projectRoot, destination) {
  const compiler = join(process.env.SystemRoot || "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  execFileSync(compiler, [
    "/nologo", "/target:winexe", "/optimize+", "/codepage:65001", "/reference:System.Web.Extensions.dll",
    "/reference:System.Windows.Forms.dll", "/out:" + destination, join(projectRoot, "desktop", "src", "ScheduledInstaller.cs"),
  ], { windowsHide: true, stdio: "inherit" });
}
