// Test-only WinForms target. No network, clipboard, dialogs or access to user files.
using System;
using System.IO;
using System.Drawing;
using System.Windows.Forms;
using System.Runtime.InteropServices;
using System.Reflection;

[assembly: AssemblyTitle("PioraCuaLab")]
[assembly: AssemblyProduct("PioraCuaLab")]

class CuaLab : Form {
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr handle);
    readonly string journal;
    readonly string receipt;
    int step;
    readonly TextBox field = new TextBox();
    readonly Label title = new Label();
    readonly Label caption = new Label();
    readonly Button confirm = new Button();
    readonly Font labelled = new Font("Segoe UI", 13);
    readonly Brush[] colors = { Brushes.DarkOrange, Brushes.RoyalBlue, Brushes.SeaGreen };
    void Mark(string name) { File.AppendAllText(journal, name + "\n"); }
    CuaLab(string path, string code) {
        journal = path;
        receipt = code;
        Text = "PioraCuaLab";
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(640, 420);
        BackColor = Color.FromArgb(245,247,252);
        Font = labelled;
        title.SetBounds(40, 26, 560, 42);
        title.Font = new Font("Segoe UI", 20, FontStyle.Bold);
        title.ForeColor = Color.FromArgb(30,44,85);
        caption.SetBounds(42, 75, 556, 60);
        caption.ForeColor = Color.FromArgb(53,66,95);
        field.SetBounds(60, 158, 520, 48);
        field.Font = new Font("Segoe UI", 18);
        field.AccessibleName = "Test value";
        confirm.SetBounds(380, 296, 200, 60);
        confirm.Click += delegate {
            if (step == 1 && field.Text == "星河2026") Advance("text");
            else if (step == 2) Advance("review");
            else if (step == 3) Advance("finished");
            else Mark("miss");
        };
        Controls.AddRange(new Control[]{ title, caption, field, confirm });
        MouseClick += (s,e) => {
            if (step == 0 && e.X >= 260 && e.X < 380 && e.Y >= 175 && e.Y < 285) Advance("tile");
            else Mark("miss");
        };
        Shown += delegate { Activate(); SetForegroundWindow(Handle); Mark("ready"); };
        DrawStep();
    }
    void Advance(string eventName) { step++; DrawStep(); Mark(eventName); }
    void DrawStep() {
        title.Text = new [] { "1   Find a color", "2   Enter the test value", "3   Next step", "4   Final step", "Complete" }[step];
        caption.Text = new [] { "Select the blue tile.", "Enter the supplied text and choose Check.", "Choose Review.", "Choose Finish to complete the local test.", "All three tasks passed. You can stop now." }[step];
        field.Visible = step == 1;
        confirm.Visible = step > 0 && step < 4;
        confirm.Text = new [] { "", "Check", "Review", "Finish", "" }[step];
        confirm.Left = step == 2 ? 60 : 380;
        Invalidate();
    }
    protected override void OnPaint(PaintEventArgs e) {
        base.OnPaint(e);
        if (step == 0) for (int i=0; i<3; i++) e.Graphics.FillRectangle(colors[i], 60+200*i,175,120,110);
        // Draw directly so the receipt is only present in the final image, never in UIA text.
        if (step == 4) using (var font = new Font("Consolas", 32, FontStyle.Bold))
            e.Graphics.DrawString(receipt, font, Brushes.MidnightBlue, 42, 162);
        e.Graphics.DrawString("PIORA    /    COMPUTER USE TEST", new Font("Segoe UI",9),Brushes.SlateGray, 44, 383);
    }
    [STAThread] static void Main(string[] args) {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        Application.EnableVisualStyles();
        Application.Run(new CuaLab(args[0], args[1]));
    }
}
