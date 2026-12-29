/** Combined with nativeWindowSource. INPUT's union must retain OS pointer alignment. */
export const nativeInputSource = String.raw`
public class DesktopInput {
    public string kind, button, direction, text, @ref;
    public string[] keys;
    public int x, y, fromX, fromY, count, amount;
}
public static partial class PioraDesktop {
    [StructLayout(LayoutKind.Sequential)]
    struct Mouse { public int dx, dy, data; public uint flags, time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Sequential)]
    struct Key { public ushort vk, scan; public uint flags, time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Explicit)]
    struct Payload { [FieldOffset(0)] public Mouse mouse; [FieldOffset(0)] public Key key; }
    [StructLayout(LayoutKind.Sequential)]
    struct Input { public uint type; public Payload data; }
    [DllImport("user32.dll")] static extern uint SendInput(int count, Input[] inputs, int size);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flag);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int metric);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern short GetKeyState(int key);
    [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(int thread);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder text, int size);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern short VkKeyScanEx(char ch, IntPtr layout);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern uint MapVirtualKeyEx(uint vk, uint mode, IntPtr layout);
    [DllImport("user32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
    static extern int ToUnicodeEx(uint vk, uint scan, byte[] state, StringBuilder result, int size, uint flags, IntPtr layout);

    static readonly Dictionary<string,ushort> Keys = new Dictionary<string,ushort>(StringComparer.OrdinalIgnoreCase) {
        {"Backspace",8},{"Tab",9},{"Enter",13},{"Return",13},{"Shift",16},{"Ctrl",17},{"Control",17},
        {"Alt",18},{"Escape",27},{"Esc",27},{"Space",32},{"PageUp",33},{"PageDown",34},{"End",35},
        {"Home",36},{"Left",37},{"Up",38},{"Right",39},{"Down",40},{"Insert",45},{"Delete",46},
        {"ArrowLeft",37},{"ArrowUp",38},{"ArrowRight",39},{"ArrowDown",40},{"Del",46},
        {";",186},{"=",187},{",",188},{"-",189},{".",190},{"/",191},{"[",219},{"\\",220},{"]",221},{"'",222}
    };
    static ushort KeyCode(string name) {
        ushort vk;
        if (Keys.TryGetValue(name, out vk)) return vk;
        string key = name.ToUpperInvariant();
        if (key.Length == 1 && ((key[0] >= 'A' && key[0] <= 'Z') || (key[0] >= '0' && key[0] <= '9')))
            return key[0];
        int f;
        if (key.StartsWith("F") && Int32.TryParse(key.Substring(1), out f) && f>=1 && f<=12)
            return (ushort)(111 + f);
        throw new InvalidOperationException("Unsupported key.");
    }
    static Input Keyboard(ushort vk, ushort scan, bool up) {
        uint flags = vk == 0 ? 4u : ((vk>=33 && vk<=40) || vk==45 || vk==46) ? 1u : 0u;
        var key = new Key { vk=vk, scan=scan, flags = flags | (up ? 2u : 0u) };
        return new Input { type=1, data=new Payload { key=key } };
    }
    // Java AWT editors can ignore VK_PACKET. Choose their printable ASCII
    // path before dispatch, without changing the target's layout or IME.
    static bool JavaEditor(string className, string appName) {
        return className == "SunAwtFrame" || className == "SunAwtDialog" || className == "SunAwtWindow" ||
            String.Equals(appName, "devecostudio64", StringComparison.OrdinalIgnoreCase);
    }
    static IntPtr TargetLayout(IntPtr hwnd, int pid) {
        var info = new GuiInfo { size = Marshal.SizeOf(typeof(GuiInfo)) };
        if (!GetGUIThreadInfo(0, ref info) || info.active != hwnd || info.focus == IntPtr.Zero ||
            GetAncestor(info.focus, 2) != hwnd)
            throw new InvalidOperationException("Missing target keyboard focus. Observe again.");
        int owner;
        int thread = GetWindowThreadProcessId(info.focus, out owner);
        IntPtr layout = thread != 0 && owner == pid ? GetKeyboardLayout(thread) : IntPtr.Zero;
        if (layout == IntPtr.Zero) throw new InvalidOperationException("Cannot determine target keyboard layout.");
        return layout;
    }
    static bool TextKey(int mapping) {
        int vk = mapping & 255;
        // Shift is the only permitted modifier. Reject dead-key sequences,
        // AltGr, control/navigation keys and layout-specific function keys.
        return (mapping & ~511) == 0 && (mapping == 32 || (vk>=48 && vk<=57) ||
            (vk>=65 && vk<=90) || (vk>=186 && vk<=192) || (vk>=219 && vk<=223) || vk==226);
    }
    static void BuildKeys(List<Input> events, DesktopInput action, IntPtr layout=default(IntPtr), bool caps=false) {
        if (action.kind == "type") {
            if (String.IsNullOrEmpty(action.text) || action.text.Length > 16000 || action.text.Contains("\0"))
                throw new InvalidOperationException("Invalid text length or character.");
            bool held = false;
            foreach (char ch in action.text) {
                ushort vk = 0, scan = ch;
                bool shift = false;
                if (layout != IntPtr.Zero && ch >= ' ' && ch <= '~') {
                    const string unsupported = "Cannot type this text safely with the target keyboard layout.";
                    int mapping = VkKeyScanEx(ch, layout);
                    if (!TextKey(mapping)) throw new InvalidOperationException(unsupported);
                    vk = (ushort)(mapping & 255);
                    scan = (ushort)MapVirtualKeyEx(vk, 0, layout);
                    shift = (mapping & 256) != 0;
                    if (caps && vk>=65 && vk<=90) shift = !shift;
                    var state = new byte[256];
                    if (caps) state[20] = 1;
                    if (shift) state[16] = state[160] = 128;
                    var output = new StringBuilder(8);
                    // Flag 4 makes the translation probe non-mutating.
                    if (scan == 0 || ToUnicodeEx(vk, scan, state, output, output.Capacity, 4, layout) != 1 ||
                        output.Length != 1 || output[0] != ch) throw new InvalidOperationException(unsupported);
                }
                // Group uppercase runs. Never emit a Shift key per letter or
                // leave it held across a Unicode character or after the batch.
                if (held != shift) events.Add(Keyboard(16, 0, !shift));
                held = shift;
                events.Add(Keyboard(vk, scan, false));
                events.Add(Keyboard(vk, scan, true));
            }
            if (held) events.Add(Keyboard(16, 0, true));
            return;
        }
        var keys = Array.ConvertAll(action.keys, KeyCode);
        if (keys.Length < 1 || keys.Length > 4) throw new InvalidOperationException("Invalid shortcut.");
        ushort last = keys[keys.Length-1];
        for (int i=0; i<keys.Length; i++) {
            ushort vk = keys[i];
            if ((i < keys.Length-1) != (vk>=16 && vk<=18) || Array.IndexOf(keys, vk) != i)
                throw new InvalidOperationException("Use modifiers followed by one key.");
            if ((vk==18 && (last==9 || last==27 || last==32 || last==115 || last==46)) ||
                (vk==17 && last==27)) throw new InvalidOperationException("System shortcut not permitted.");
            events.Add(Keyboard(vk, 0, false));
        }
        for (int i=keys.Length-1; i>=0; i--) events.Add(Keyboard(keys[i], 0, true));
    }
    static Input Pointer(uint flags, int data=0, int x=0, int y=0) {
        var mouse = new Mouse { flags=flags, data=data, dx=x, dy=y };
        return new Input { data=new Payload { mouse=mouse } };
    }
    static int Absolute(int p, int origin, int pixels) {
        if (p < origin || p >= origin+pixels || pixels > 65536)
            throw new InvalidOperationException("Point is outside the virtual screen.");
        return (int)(((long)(p-origin)*2+1)*32768/pixels);
    }
    static Input MoveTo(IntPtr hwnd, Rect rect, int x, int y) {
        if (x < 0 || y < 0 || x >= rect.right-rect.left || y >= rect.bottom-rect.top)
            throw new InvalidOperationException("Point is outside the target.");
        var point = new Point(rect.left+x, rect.top+y);
        if (GetAncestor(WindowFromPoint(point), 2) != hwnd)
            throw new InvalidOperationException("Point is obscured or belongs to another window. Observe again.");
        return Pointer(0xC001, 0, Absolute(point.X, GetSystemMetrics(76), GetSystemMetrics(78)),
            Absolute(point.Y, GetSystemMetrics(77), GetSystemMetrics(79)));
    }
    static void BuildPointer(List<Input> events, IntPtr hwnd, Rect rect, DesktopInput action) {
        if (action.kind == "drag") {
            events.Add(MoveTo(hwnd, rect, action.fromX, action.fromY));
            events.Add(Pointer(2));
            for (int i=1; i<=16; i++)
                events.Add(MoveTo(hwnd, rect, action.fromX + (action.x-action.fromX)*i/16,
                    action.fromY + (action.y-action.fromY)*i/16));
            events.Add(Pointer(4));
            return;
        }
        events.Add(MoveTo(hwnd, rect, action.x, action.y));
        if (action.kind == "click" && (action.button == "left" || action.button == "right") &&
            (action.count == 1 || action.count == 2)) {
            for (int i=0; i<action.count; i++) {
                events.Add(Pointer(action.button == "left" ? 2u : 8u));
                events.Add(Pointer(action.button == "left" ? 4u : 16u));
            }
            return;
        }
        if (action.kind == "scroll" && action.amount>=1 && action.amount<=100) {
            int delta = 120*action.amount;
            switch (action.direction) {
                case "up": events.Add(Pointer(0x800, delta)); return;
                case "down": events.Add(Pointer(0x800, -delta)); return;
                case "left": events.Add(Pointer(0x1000, -delta)); return;
                case "right": events.Add(Pointer(0x1000, delta)); return;
            }
        }
        throw new InvalidOperationException("Invalid pointer action.");
    }
    // On partial insertion, release only buttons / keys we pressed. Never retry.
    static void ReleasePartial(Input[] batch, int sent, int size) {
        var pending = new List<Input>();
        for (int i=0; i<sent; i++) {
            var item = batch[i];
            if (item.type == 1) {
                var key = item.data.key;
                if ((key.flags & 2) == 0) pending.Add(Keyboard(key.vk, key.scan, true));
                else pending.RemoveAt(pending.Count-1);
            } else {
                uint flags = item.data.mouse.flags;
                if (flags==2 || flags==8) pending.Add(Pointer(flags*2));
                if (flags==4 || flags==16) pending.Clear();
            }
        }
        pending.Reverse();
        if (pending.Count > 0) SendInput(pending.Count, pending.ToArray(), size);
    }
    static void CheckInput(DesktopRequest request, IntPtr hwnd) {
        Rect rect;
        if (Geometry(request.target, hwnd, out rect) != request.geometry)
            throw new InvalidOperationException("Window changed. Observe again.");
        foreach (int vk in new int[]{1,2,4,16,17,18,91,92})
            if (GetAsyncKeyState(vk) < 0) throw new InvalidOperationException("User input is active. Wait and observe again.");
    }
    static void Act(DesktopRequest request, IntPtr hwnd) {
        Rect rect;
        if (Geometry(request.target, hwnd, out rect) != request.geometry)
            throw new InvalidOperationException("Window changed. Observe again.");
        var events = new List<Input>();
        var action = request.action;
        IntPtr layout = IntPtr.Zero;
        bool caps = false;
        if (action.kind == "invoke") { Invoke(request, hwnd, rect); return; }
        if (action.kind == "type" || action.kind == "key") {
            if (action.kind == "type") {
                var className = new StringBuilder(256);
                GetClassName(hwnd, className, className.Capacity);
                if (JavaEditor(className.ToString(), request.target.appName)) {
                    layout = TargetLayout(hwnd, request.target.pid);
                    caps = (GetKeyState(20) & 1) != 0;
                }
            }
            BuildKeys(events, action, layout, caps);
            if (keyboardTarget == null || keyboardTarget != FocusedControl())
                throw new InvalidOperationException("Missing, changed or sensitive keyboard focus. Check the target manually.");
        } else BuildPointer(events, hwnd, rect, action);
        Input[] batch = events.ToArray();
        int size = Marshal.SizeOf(typeof(Input));
        CheckInput(request, hwnd);
        if (layout != IntPtr.Zero && (layout != TargetLayout(hwnd, request.target.pid) || caps != ((GetKeyState(20) & 1) != 0)))
            throw new InvalidOperationException("Target keyboard layout or Caps Lock changed. Observe again.");
        int sent = (int)SendInput(batch.Length, batch, size);
        if (sent != batch.Length) {
            ReleasePartial(batch, sent, size);
            throw new InvalidOperationException("Input delivery incomplete. Inspect the window before acting again.");
        }
    }
}
`;
