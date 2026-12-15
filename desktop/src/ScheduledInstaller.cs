// .NET Framework Windows helper. It runs outside the application directory
// because the installer must be able to replace the entire Electron tree.
using System;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal static class ScheduledInstaller {
    static readonly Encoding Utf8 = new UTF8Encoding(false);
    static readonly string Log = "scheduled-install.log";
    static readonly string Receipt = "scheduled-install.json";
    static int? code;
    static string target;
    static string ready;

    static void Record(string stage, string reason) {
        string json = new JavaScriptSerializer().Serialize(new {
            timestamp = DateTime.UtcNow.ToString("o"), target, stage, exitCode = code, reason
        });
        File.WriteAllText(Receipt, json, Utf8);
        File.AppendAllText(Log, json + Environment.NewLine, Utf8);
    }

    static void Failure(string stage, Exception error) {
        try { Record(stage, error.Message); } catch (IOException) {} catch (UnauthorizedAccessException) {}
    }

    // Only a parent that has finished saving drafts and stopping the service
    // can arm the observer by renaming the ready file. Crashing never arms it.
    static bool Armed(Process owner) {
        File.WriteAllText(ready, "ready", Utf8);
        var limit = Stopwatch.StartNew();
        while (File.Exists(ready)) {
            if (owner.HasExited || limit.Elapsed.TotalMinutes > 3) {
                File.Delete(ready);
                return false;
            }
            Thread.Sleep(100);
        }
        if (!File.Exists(ready + ".install")) return false;
        File.Delete(ready + ".install");
        return true;
    }

    static int Main(string[] args) {
        if (args.Length != 7) return 2;
        string installer = args[0], sha512 = args[1], app = args[2];
        target = args[3];
        ready = args[4];
        bool restart = false;
        try {
            using (var owner = Process.GetProcessById(Int32.Parse(args[5])))
            using (var stream = File.Open(installer, FileMode.Open, FileAccess.Read, FileShare.Read)) {
                using (var hash = SHA512.Create()) {
                    if (Convert.ToBase64String(hash.ComputeHash(stream)) != sha512)
                        throw new InvalidDataException("Installer SHA-512 mismatch");
                }
                File.AppendAllText(Log, DateTime.UtcNow.ToString("o") + " verified " + target + Environment.NewLine, Utf8);
                if (!Armed(owner)) return 0;
                if (!owner.WaitForExit(90000)) throw new TimeoutException("Application did not exit. Installation cancelled.");
                restart = true;
                Record("installing", "");
                // Omit --force-run. This helper owns the one restart on both paths.
                var start = new ProcessStartInfo(installer, "--updated /S") { UseShellExecute = false };
                using (var process = Process.Start(start)) {
                    process.WaitForExit();
                    code = process.ExitCode;
                }
                if (code != 0) throw new InvalidOperationException("NSIS exited with code " + code);
                Record("finished", "");
            }
        } catch (Exception error) {
            if (!restart) {
                try { File.WriteAllText(ready + ".error", error.Message, Utf8); } catch (Exception) {}
                return 1;
            }
            Failure("failed", error);
        }
        try {
            var start = new ProcessStartInfo(app, "--updated") {
                UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(app)
            };
            using (var process = Process.Start(start)) {
                if (process.WaitForExit(5000) && process.ExitCode != 0)
                    throw new InvalidOperationException("Application exited with code " + process.ExitCode);
            }
        } catch (Exception error) {
            Failure("restart-failed", error);
            MessageBox.Show(error.Message + Environment.NewLine + Path.GetFullPath(Log),
                args[6] == "zh" ? "更新后无法重新打开应用" : "Could not reopen the app after updating",
                MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
        return 0;
    }
}
