/** This source is compiled once in the isolated helper. Only JSON crosses its command pipe. */
export const nativeWindowSource = String.raw`
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;

public class DesktopTarget {
    public string appId, appName, windowId, title;
    public int pid;
}
public class DesktopRequest {
    public string op, geometry, appId;
    public DesktopTarget target;
    public DesktopInput action;
}
public static partial class PioraDesktop {
    [StructLayout(LayoutKind.Sequential)]
    struct Rect { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential)]
    struct GuiInfo {
        public int size, flags;
        public IntPtr active, focus, capture, menu, move, caret;
        public Rect caretRect;
    }
    delegate bool VisitWindow(IntPtr hwnd, IntPtr arg);
    [DllImport("user32.dll")] static extern bool EnumWindows(VisitWindow visit, IntPtr arg);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(int id, ref GuiInfo info);
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr hwnd, out int pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int size);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int key, out int value, int size);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)]
    static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder path, ref int size);

    static DesktopTarget Identify(IntPtr hwnd) {
        int pid, cloaked;
        if (hwnd == IntPtr.Zero || !IsWindowVisible(hwnd) ||
            GetWindowThreadProcessId(hwnd, out pid) == 0 ||
            (DwmGetWindowAttribute(hwnd, 14, out cloaked, 4) == 0 && cloaked != 0)) return null;
        var title = new StringBuilder(256);
        if (GetWindowText(hwnd, title, title.Capacity) == 0) return null;
        IntPtr process = OpenProcess(0x1000, false, pid);
        if (process == IntPtr.Zero) return null;
        try {
            int size = 32768;
            var path = new StringBuilder(size);
            if (!QueryFullProcessImageName(process, 0, path, ref size)) return null;
            string file = path.ToString();
            using (var hash = SHA256.Create()) {
                var id = hash.ComputeHash(Encoding.UTF8.GetBytes(file.ToUpperInvariant()));
                return new DesktopTarget {
                    appId = "win:" + BitConverter.ToString(id).Replace("-", ""),
                    appName = Path.GetFileNameWithoutExtension(file), windowId = hwnd.ToString(),
                    pid = pid, title = title.ToString()
                };
            }
        } finally { CloseHandle(process); }
    }
    static List<DesktopTarget> ListWindows(string appId) {
        var windows = new List<DesktopTarget>();
        EnumWindows(delegate(IntPtr hwnd, IntPtr arg) {
            var target = Identify(hwnd);
            if (target != null && (appId == null || target.appId == appId)) {
                // Window titles can include document names. Only report them
                // for the app the user has already selected and authorized.
                if (appId == null) target.title = "";
                windows.Add(target);
            }
            return windows.Count < 256;
        }, IntPtr.Zero);
        return windows;
    }
    static void RequireTarget(DesktopTarget target, IntPtr hwnd) {
        var current = Identify(hwnd);
        if (current == null || current.pid != target.pid || current.appId != target.appId)
            throw new InvalidOperationException("Window identity changed. Select the intended window again.");
        if (IsIconic(hwnd) || !IsWindowEnabled(hwnd))
            throw new InvalidOperationException("Restore the window or select its active dialog first.");
    }
    static string Geometry(DesktopTarget target, IntPtr hwnd, out Rect rect) {
        RequireTarget(target, hwnd);
        var info = new GuiInfo { size = Marshal.SizeOf(typeof(GuiInfo)) };
        if (GetForegroundWindow() != hwnd || !GetGUIThreadInfo(0, ref info) || info.active != hwnd ||
            !GetWindowRect(hwnd, out rect))
            throw new InvalidOperationException("Window is not in front. Bring it to the foreground and observe again.");
        int w = rect.right - rect.left, h = rect.bottom - rect.top;
        if (w <= 0 || h <= 0 || w > 16384 || h > 16384 || (long)w * h > 16000000)
            throw new InvalidOperationException("Invalid or oversized window. Resize it and observe again.");
        // Menus can own input while the editor remains the active HWND.
        if (info.menu != IntPtr.Zero || (info.flags & 30) != 0)
            throw new InvalidOperationException("A menu or popup has input. Resolve it and observe again.");
        var caption = new StringBuilder(2048);
        int length = GetWindowText(hwnd, caption, caption.Capacity);
        if (length == 0 || length == caption.Capacity - 1)
            throw new InvalidOperationException("Cannot identify the current document. Observe again.");
        return String.Join(":", hwnd, target.pid, rect.left, rect.top, w, h, GetDpiForWindow(hwnd), info.focus, caption);
    }

    static IntPtr lastWindow;
    static int lastPid;
    static string capturedGeometry, keyboardTarget;
    static void WaitForForeground(IntPtr hwnd) {
        // Manual per-tool approval can temporarily focus Piora. Never inject
        // into another window or take the focus back on the user's behalf.
        for (int i=0; i<60 && GetForegroundWindow()!=hwnd; i++) Thread.Sleep(100);
    }
    static object Capture(DesktopTarget target, IntPtr hwnd) {
        capturedGeometry = null;
        keyboardTarget = null;
        references.Clear();
        RequireTarget(target, hwnd);
        // Try activation only on initial selection. Never fight a user's
        // change of foreground during a task, even while waiting for a frame.
        if ((lastWindow != hwnd || lastPid != target.pid) && GetForegroundWindow() != hwnd) {
            SetForegroundWindow(hwnd);
            for (int attempt=0; attempt<15 && GetForegroundWindow()!=hwnd; attempt++) Thread.Sleep(20);
        }
        Rect rect;
        WaitForForeground(hwnd);
        string geometry = Geometry(target, hwnd, out rect);
        lastWindow = hwnd;
        lastPid = target.pid;
        int width = rect.right - rect.left, height = rect.bottom - rect.top;
        using (var bitmap = new Bitmap(width, height, PixelFormat.Format24bppRgb))
        using (var stream = new MemoryStream()) {
            string controls;
            using (var g = Graphics.FromImage(bitmap)) {
                // PW_RENDERFULLCONTENT renders only this HWND, including its non-client area.
                // Never fall back to CopyFromScreen, even when the window is obscured.
                IntPtr dc = g.GetHdc();
                try {
                    if (!PrintWindow(hwnd, dc, 2))
                        throw new InvalidOperationException("The target did not provide a window image.");
                } finally { g.ReleaseHdc(dc); }
                controls = Controls(target, hwnd, g, rect, geometry);
            }
            keyboardTarget = FocusedControl();
            string selection = SelectionState(target.pid);
            string title = Identify(hwnd).title;
            bitmap.Save(stream, ImageFormat.Png);
            if (Geometry(target, hwnd, out rect) != geometry)
                throw new InvalidOperationException("Window changed during capture. Observe again.");
            capturedGeometry = geometry;
            var controlIds = new Dictionary<string,string>();
            var buttons = new List<object>();
            foreach (var item in references) {
                controlIds.Add(item.Key, item.Value.id);
                var box = item.Value.box;
                if (item.Value.role == ControlType.Button && box.Left >= rect.left && box.Top >= rect.top &&
                    box.Right <= rect.right && box.Bottom <= rect.bottom)
                    buttons.Add(new { @ref=item.Key, left=box.Left-rect.left, top=box.Top-rect.top, width=box.Width, height=box.Height });
            }
            return new { width, height, geometry, title, selection, controls, buttons, controlIds, image = Convert.ToBase64String(stream.ToArray()) };
        }
    }
    static object Dispatch(DesktopRequest request) {
        if (request.op == "connect") return true;
        if (request.op == "list") return ListWindows(null);
        if (request.op == "windows") return ListWindows(request.appId ?? "");
        var hwnd = new IntPtr(Int64.Parse(request.target.windowId));
        if (request.op == "capture") return Capture(request.target, hwnd);
        if (request.op == "act") {
            try {
                RequireTarget(request.target, hwnd);
                if (capturedGeometry == null || request.geometry != capturedGeometry)
                    throw new InvalidOperationException("Missing or stale window frame. Observe again.");
                WaitForForeground(hwnd);
                Act(request, hwnd);
                return true;
            } finally {
                capturedGeometry = null;
                keyboardTarget = null;
                references.Clear();
            }
        }
        throw new InvalidOperationException("Unsupported desktop operation.");
    }
    public static void Run() {
        if (SetThreadDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero)
            throw new InvalidOperationException("Per-monitor DPI awareness unavailable.");
        var json = new JavaScriptSerializer { MaxJsonLength = 70000000 };
        string line;
        while ((line = Console.ReadLine()) != null) {
            try {
                var value = Dispatch(json.Deserialize<DesktopRequest>(line));
                Console.WriteLine(json.Serialize(new { value }));
            } catch (InvalidOperationException error) {
                Console.WriteLine(json.Serialize(new { error = error.Message }));
            } catch (Exception) {
                Console.WriteLine(json.Serialize(new { error = "Windows operation failed. Check the target before continuing." }));
            }
        }
    }
}
`;
