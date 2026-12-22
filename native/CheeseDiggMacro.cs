// CheeseDigg macros helper (0.10.551): auto-clicker, key repeat and "hold a key" for the connected game.
// First-party, offline. It sends ordinary mouse/keyboard input (SendInput) and ONLY while the foreground window belongs
// to the game process CheeseDigg named: alt-tab away (or open the overlay) and it stops sending and lets go of held keys.
// It reads nothing and touches no game memory.
//
// stdin, one command per line:
//   game <pid>                         the game process (0 = none: nothing is sent)
//   set <id> click <left|right|middle> <perSecond>
//   set <id> key <scan hex> <0|1 extended> <perSecond>
//   set <id> wheel <up|down> <perSecond>                (0.10.552) one wheel notch each time
//   set <id> seq <perSecond> <scan,ext;scan,ext;...>     (0.10.552) up to 8 keys pressed one after another, then again
//   ... any repeating macro may end with n=<count>: it stops by itself after that many presses and prints "done <id>"
//   set <id> hold click <left|right|middle>
//   set <id> hold key <scan hex> <0|1 extended>
//   stop <id> | stopall | quit
// stdout: "ok" / "err <why>" per command. Exits (releasing everything) when stdin closes.
// --dry: prints "event <ms> <id> <down|up>" instead of sending input and treats the game as being in front (tests).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Threading;

static class Macro {
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct INPUT { [FieldOffset(0)] public uint type; [FieldOffset(8)] public MOUSEINPUT mi; [FieldOffset(8)] public KEYBDINPUT ki; }
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte sc, uint f, IntPtr e);
  // 0.10.762 effect tests: bring the game window to the front (Alt held while switching, which Windows allows) and say if it worked
  static string Front() {
    if (GamePid == 0) return "err no game"; if (Dry) return "ok front";
    IntPtr w = IntPtr.Zero; try { w = Process.GetProcessById((int)GamePid).MainWindowHandle; } catch { return "err game closed"; }
    if (w == IntPtr.Zero) return "err no window"; if (IsIconic(w)) ShowWindow(w, 9);
    for (int k = 0; k < 4 && !InFront(); k++) { keybd_event(0x12, 0x38, 0, IntPtr.Zero); SetForegroundWindow(w); keybd_event(0x12, 0x38, 2, IntPtr.Zero); Thread.Sleep(150); }
    return InFront() ? "ok front" : "ok back";
  }

  class Item { public int Wheel; public ushort[] Seq; public bool[] SeqExt; public int At; public long Left = -1; public string Id; public bool Mouse, Hold; public int Button; public ushort Scan; public bool Ext; public double Every; public double Next; public double UpAt = -1; public bool Down; }
  static readonly object Gate = new object();
  static readonly Dictionary<string, Item> Items = new Dictionary<string, Item>();
  static readonly List<string> Finished = new List<string>(); static readonly List<Item> Later = new List<Item>();
  static uint GamePid; static bool Dry, Quit; static readonly Stopwatch Clock = Stopwatch.StartNew();
  const double PRESS_MS = 25;   // how long a repeated click/key stays down (games that poll once a frame need a real press)

  static bool InFront() { if (Dry) return GamePid != 0; if (GamePid == 0) return false; uint pid; GetWindowThreadProcessId(GetForegroundWindow(), out pid); return pid == GamePid; }
  static void Send(Item it, bool down) {
    it.Down = down;
    if (it.Seq != null && down) { it.Scan = it.Seq[it.At]; it.Ext = it.SeqExt[it.At]; it.At = (it.At + 1) % it.Seq.Length; }
    if (Dry) { Console.WriteLine("event " + ((long)Clock.Elapsed.TotalMilliseconds).ToString(CultureInfo.InvariantCulture) + " " + it.Id + " " + (it.Wheel != 0 ? (it.Wheel > 0 ? "wheelup" : "wheeldown") : down ? "down" : "up") + (it.Seq != null ? " " + it.Scan.ToString("x") : "")); if (it.Wheel != 0) it.Down = false; return; }
    if (it.Wheel != 0) { var wi = new INPUT[1]; wi[0].type = 0; wi[0].mi.dwFlags = 0x0800u; wi[0].mi.mouseData = unchecked((uint)(it.Wheel * 120)); SendInput(1, wi, Marshal.SizeOf(typeof(INPUT))); it.Down = false; return; }
    var i = new INPUT[1];
    if (it.Mouse) { i[0].type = 0; i[0].mi.dwFlags = it.Button == 0 ? (down ? 0x0002u : 0x0004u) : it.Button == 1 ? (down ? 0x0008u : 0x0010u) : (down ? 0x0020u : 0x0040u); }
    else { i[0].type = 1; i[0].ki.wScan = it.Scan; i[0].ki.dwFlags = 0x0008u | (it.Ext ? 0x0001u : 0u) | (down ? 0u : 0x0002u); }
    SendInput(1, i, Marshal.SizeOf(typeof(INPUT)));
  }
  static void Release(Item it) { if (it.Down) Send(it, false); it.UpAt = -1; }

  static void Pump() {
    while (!Quit) {
      Thread.Sleep(4);
      lock (Gate) {
        double now = Clock.Elapsed.TotalMilliseconds; bool front = InFront();
        foreach (var it in Items.Values) {
          if (!front) { Release(it); it.Next = now; continue; }           // not the game in front: let go, send nothing
          if (it.Hold) { if (!it.Down) Send(it, true); continue; }
          if (it.Down && now >= it.UpAt) { Send(it, false); it.UpAt = -1; }
          if (!it.Down && now >= it.Next) { Send(it, true); it.UpAt = now + Math.Min(PRESS_MS, it.Every / 2); it.Next = Math.Max(it.Next + it.Every, now + it.Every / 2); if (it.Left > 0 && --it.Left == 0) Finished.Add(it.Id); }
        }
        foreach (var id in Finished) { Item f; if (Items.TryGetValue(id, out f)) { if (f.Down) Later.Add(f); Items.Remove(id); } Console.WriteLine("done " + id); }
        Finished.Clear();
        for (int i = Later.Count - 1; i >= 0; i--) if (now >= Later[i].UpAt) { Release(Later[i]); Later.RemoveAt(i); }
      }
    }
  }
  static int ButtonOf(string s) { return s == "left" ? 0 : s == "right" ? 1 : s == "middle" ? 2 : -1; }
  static string Run(string line) {
    int skip = 0; while (skip < line.Length && (line[skip] > 126 || line[skip] < 33)) skip++; var p = line.Substring(skip).Trim().Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries); if (p.Length == 0) return "ok"; // a byte-order mark before the first command is ignored
    lock (Gate) {
      if (p[0] == "game" && p.Length == 2) { uint pid; if (!uint.TryParse(p[1], out pid)) return "err pid"; if (pid != GamePid) foreach (var it in Items.Values) Release(it); GamePid = pid; return "ok"; }
      if (p[0] == "front") return Front();
      if (p[0] == "stopall") { foreach (var it in Items.Values) Release(it); Items.Clear(); return "ok"; }
      if (p[0] == "stop" && p.Length == 2) { Item it; if (Items.TryGetValue(p[1], out it)) { Release(it); Items.Remove(p[1]); } return "ok"; }
      if (p[0] == "set" && p.Length >= 4) {
        string id = p[1]; if (id.Length > 40 || Items.Count >= 16 && !Items.ContainsKey(id)) return "err too many";
        var n = new Item { Id = id }; int k = 2;
        if (p[k] == "hold") { n.Hold = true; k++; }
        if (k >= p.Length) return "err syntax";
        if (p[k] == "click") { if (k + 1 >= p.Length) return "err syntax"; n.Mouse = true; n.Button = ButtonOf(p[k + 1]); if (n.Button < 0) return "err button"; k += 2; }
        else if (p[k] == "wheel" && !n.Hold) { if (k + 1 >= p.Length) return "err syntax"; n.Mouse = true; n.Wheel = p[k + 1] == "up" ? 1 : p[k + 1] == "down" ? -1 : 0; if (n.Wheel == 0) return "err wheel"; k += 2; }
        else if (p[k] == "seq" && !n.Hold) { if (k + 2 >= p.Length) return "err syntax"; var parts = p[k + 2].Split(';'); if (parts.Length < 1 || parts.Length > 8) return "err seq"; n.Seq = new ushort[parts.Length]; n.SeqExt = new bool[parts.Length]; for (int q = 0; q < parts.Length; q++) { var se = parts[q].Split(','); ushort sc2; if (se.Length != 2 || !ushort.TryParse(se[0], NumberStyles.HexNumber, CultureInfo.InvariantCulture, out sc2) || sc2 == 0 || sc2 > 0xFF) return "err key"; n.Seq[q] = sc2; n.SeqExt[q] = se[1] == "1"; } n.Scan = n.Seq[0]; var keep = p[k + 1]; p[k + 2] = keep; k += 2; }
        else if (p[k] == "key") { if (k + 2 >= p.Length) return "err syntax"; ushort sc; if (!ushort.TryParse(p[k + 1], NumberStyles.HexNumber, CultureInfo.InvariantCulture, out sc) || sc == 0 || sc > 0xFF) return "err key"; n.Scan = sc; n.Ext = p[k + 2] == "1"; k += 3; }
        else return "err kind";
        if (!n.Hold) { double rate; if (k >= p.Length || !double.TryParse(p[k], NumberStyles.Float, CultureInfo.InvariantCulture, out rate) || rate < 0.2 || rate > 50) return "err rate"; n.Every = 1000.0 / rate; k++; if (k < p.Length) { long cnt; if (!p[k].StartsWith("n=") || !long.TryParse(p[k].Substring(2), out cnt) || cnt < 1 || cnt > 100000) return "err count"; n.Left = cnt; } }
        Item old; if (Items.TryGetValue(id, out old)) Release(old);
        n.Next = Clock.Elapsed.TotalMilliseconds; Items[id] = n; return "ok";
      }
    }
    return "err unknown";
  }
  static void Main(string[] args) {
    Dry = Array.IndexOf(args, "--dry") >= 0;
    var t = new Thread(Pump) { IsBackground = true }; t.Start();
    try { string line; while ((line = Console.ReadLine()) != null) { if (line.Trim() == "quit") break; Console.WriteLine(Run(line)); } }
    finally { Quit = true; t.Join(500); lock (Gate) { foreach (var it in Items.Values) Release(it); Items.Clear(); foreach (var it in Later) Release(it); Later.Clear(); /* audit 2026-12-04: a finished macro whose key is still down is released too */ } }
  }
}
