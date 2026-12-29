/** UIA discovery and semantic actions in the same isolated helper as input. */
export const nativeUiaSource = String.raw`
public static partial class PioraDesktop {
    class ControlReference {
        public string geometry, id, name, automationId;
        public System.Windows.Rect box;
        public ControlType role;
    }
    static int sequence;
    static readonly Dictionary<string,ControlReference> references = new Dictionary<string,ControlReference>();

    // Request the relevant properties in one query. Do not fetch values or
    // traverse adjacent applications, even for controls without a native HWND.
    static AutomationElementCollection Inspect(IntPtr hwnd) {
        var root = AutomationElement.FromHandle(hwnd);
        var cache = new CacheRequest { TreeScope = TreeScope.Element };
        cache.Add(AutomationElement.IsPasswordProperty);
        cache.Add(AutomationElement.BoundingRectangleProperty);
        cache.Add(AutomationElement.ControlTypeProperty);
        cache.Add(AutomationElement.NameProperty);
        cache.Add(AutomationElement.AutomationIdProperty);
        cache.Add(AutomationElement.RuntimeIdProperty);
        cache.Add(AutomationElement.IsOffscreenProperty);
        cache.Add(AutomationElement.IsEnabledProperty);
        cache.Add(AutomationElement.ProcessIdProperty);
        cache.Add(AutomationElement.IsInvokePatternAvailableProperty);
        using (cache.Activate()) {
            return root.FindAll(TreeScope.Descendants, new OrCondition(
                new PropertyCondition(AutomationElement.IsKeyboardFocusableProperty, true),
                new PropertyCondition(AutomationElement.IsPasswordProperty, true),
                new PropertyCondition(AutomationElement.IsInvokePatternAvailableProperty, true)));
        }
    }
    static string RuntimeId(AutomationElement item) {
        var id = item.GetCachedPropertyValue(AutomationElement.RuntimeIdProperty) as int[];
        return id == null || id.Length == 0 ? null : String.Join(".", id);
    }
    // Some applications use one native HWND for all edit fields. Bind typing
    // to the focused UIA element too, without reading its label or value.
    static string FocusedControl() {
        try {
            var focus = AutomationElement.FocusedElement;
            if (focus == null || focus.Current.IsPassword) return null;
            var id = focus.GetRuntimeId();
            return id == null || id.Length == 0 ? null : String.Join(".", id);
        } catch (ElementNotAvailableException) { return null; }
          catch (COMException) { return null; }
          catch (InvalidOperationException) { return null; }
    }
    // Inspect only whether a selection exists. Never read the selected text.
    static string SelectionState(int pid) {
        try {
            var focus = AutomationElement.FocusedElement;
            object pattern;
            if (focus == null || focus.Current.ProcessId != pid || focus.Current.IsPassword ||
                !focus.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) return null;
            var ranges = ((TextPattern)pattern).GetSelection();
            if (ranges.Length != 1) return null;
            var start = System.Windows.Automation.Text.TextPatternRangeEndpoint.Start;
            var end = System.Windows.Automation.Text.TextPatternRangeEndpoint.End;
            return ranges[0].CompareEndpoints(start, ranges[0], end) == 0 ? "caret" : "range";
        } catch (ElementNotAvailableException) { return null; }
          catch (COMException) { return null; }
          catch (InvalidOperationException) { return null; }
          catch (NotSupportedException) { return null; }
    }
    static bool CanInvoke(AutomationElement item, int pid) {
        var info = item.Cached;
        return !info.IsPassword && info.ProcessId == pid && info.IsEnabled && !info.IsOffscreen &&
            !info.BoundingRectangle.IsEmpty && info.BoundingRectangle.Width > 0 && info.BoundingRectangle.Height > 0 &&
            Object.Equals(item.GetCachedPropertyValue(AutomationElement.IsInvokePatternAvailableProperty), true);
    }
    static string Controls(DesktopTarget target, IntPtr hwnd, Graphics graphics, Rect rect, string geometry) {
        var labels = new StringBuilder();
        try {
            foreach (AutomationElement item in Inspect(hwnd)) {
                var info = item.Cached;
                var box = info.BoundingRectangle;
                if (info.IsPassword) {
                    if (!box.IsEmpty)
                        graphics.FillRectangle(Brushes.Black, (float)box.Left-rect.left-2, (float)box.Top-rect.top-2,
                            (float)box.Width+4, (float)box.Height+4);
                    continue;
                }
                if (labels.Length > 2100 || info.IsOffscreen || String.IsNullOrWhiteSpace(info.Name)) continue;
                string id = RuntimeId(item);
                if (id != null && CanInvoke(item, target.pid)) {
                    string key = "u" + (++sequence);
                    references[key] = new ControlReference { id=id, name=info.Name, box=box, role=info.ControlType,
                        automationId=info.AutomationId, geometry=geometry };
                    labels.Append("[ref=").Append(key).Append("] ");
                }
                string label = info.Name.Replace('\r', ' ').Replace('\n', ' ');
                labels.Append(info.ControlType.ProgrammaticName.Replace("ControlType.", "")).Append(" ")
                    .AppendLine(label.Substring(0, Math.Min(label.Length, 64)));
            }
        } catch (ElementNotAvailableException) { }
          catch (COMException) { }
          catch (InvalidOperationException) { }
        return labels.ToString();
    }

    static void Invoke(DesktopRequest request, IntPtr hwnd, Rect rect) {
        const string stale = "The control changed, is ambiguous or cannot be invoked. Observe again.";
        ControlReference expected;
        if (!references.TryGetValue(request.action.@ref, out expected) || request.geometry != expected.geometry)
            throw new InvalidOperationException(stale);
        AutomationElement match = null;
        foreach (AutomationElement item in Inspect(hwnd)) {
            if (RuntimeId(item) != expected.id) continue;
            if (match != null) throw new InvalidOperationException(stale);
            match = item;
        }
        if (match == null || !CanInvoke(match, request.target.pid)) throw new InvalidOperationException(stale);
        var info = match.Cached;
        var box = info.BoundingRectangle;
        object pattern;
        if (info.Name != expected.name || info.ControlType != expected.role || box != expected.box ||
            info.AutomationId != expected.automationId || !match.TryGetCurrentPattern(InvokePattern.Pattern, out pattern))
            throw new InvalidOperationException(stale);
        CheckInput(request, hwnd);
        // Reuse physical hit testing, without moving the pointer. No fallback
        // click if the provider rejects or times out during Invoke().
        MoveTo(hwnd, rect, (int)Math.Floor(box.Left+box.Width/2)-rect.left,
            (int)Math.Floor(box.Top+box.Height/2)-rect.top);
        ((InvokePattern)pattern).Invoke();
    }
}
`;
