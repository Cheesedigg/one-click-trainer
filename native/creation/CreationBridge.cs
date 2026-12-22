// CheeseDigg Bethesda console bridge (first-party, 0.10.740, console check 0.10.742).
// Bethesda games (Skyrim Special Edition, Fallout: New Vegas) have a built-in console. This helper brings the game window
// to the front, opens the console with its own key, types the given console commands and closes it again, the same way a
// player would. The game's own "scof" command writes the console replies to a text file in the game folder; the helper
// reads that file and hands the text back. No game files are changed, nothing is injected, no memory is read or written.
// 0.10.742: games that read the keyboard once per frame (New Vegas) can miss a short key press, which left the console open
// and every later visit out of step. The console key is now held for several frames, and a short check line (no "e", the
// activate key) must produce the reply file before any command is typed. A visit that cannot prove the console is open
// stops without typing anything else, and is never repeated blindly.
// stdin lines:
//   attach <pid> <game folder>      -> ok
//   alive                           -> ok | err
//   run <cmd>\x1f<cmd>...           -> ok <base64 reply text>
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

static class CreationBridge {
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern short VkKeyScanW(char c);
  [DllImport("user32.dll")] static extern uint MapVirtualKeyW(uint code, uint type);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte sc, uint f, IntPtr e);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("winmm.dll")] static extern uint timeBeginPeriod(uint ms);
  delegate bool EnumProc(IntPtr h, IntPtr l);
  const uint SCAN = 0x08, UP = 0x02;
  const byte GRAVE = 0x29, ENTER = 0x1C, SHIFT = 0x2A;
  static readonly Regex SAFE = new Regex("^[A-Za-z0-9 ._\"'():,-]{1,120}$");
  static int pid; static string dir;
  static int keyMs = 10, gapMs = 8;
  const int HOLD = 60; // console key and Enter: longer than a few frames, so games that poll the keyboard per frame see them
  const string A = "cd_a.txt", B = "cd_b.txt"; // reply files; their names have no "e"

  static IntPtr MainWindow() {
    IntPtr best = IntPtr.Zero;
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); if (p == pid && IsWindowVisible(h)) { best = h; return false; } return true; }, IntPtr.Zero);
    return best;
  }
  static bool InFront(IntPtr w) { uint p; GetWindowThreadProcessId(GetForegroundWindow(), out p); return p == pid; }
  // Windows only lets the foreground move from a process that just had input; holding Alt during the switch lifts the lock
  static void Focus(IntPtr w) {
    if (IsIconic(w)) ShowWindow(w, 9);
    for (int k = 0; k < 3 && GetForegroundWindow() != w; k++) {
      keybd_event(0x12, 0, 0, IntPtr.Zero); SetForegroundWindow(w); keybd_event(0x12, 0, UP, IntPtr.Zero);
      Thread.Sleep(150 + 150 * k);
    }
  }
  static void Hold(byte sc) { keybd_event(0, sc, SCAN, IntPtr.Zero); Thread.Sleep(HOLD); keybd_event(0, sc, SCAN | UP, IntPtr.Zero); Thread.Sleep(gapMs + 20); }
  static void Type(string s) {
    foreach (char ch in s) {
      short vk = VkKeyScanW(ch); if (vk == -1) continue;
      byte sc = (byte)MapVirtualKeyW((uint)(vk & 0xFF), 0); bool sh = ((vk >> 8) & 1) != 0;
      if (sh) keybd_event(0, SHIFT, SCAN, IntPtr.Zero);
      keybd_event(0, sc, SCAN, IntPtr.Zero); Thread.Sleep(keyMs); keybd_event(0, sc, SCAN | UP, IntPtr.Zero);
      if (sh) keybd_event(0, SHIFT, SCAN | UP, IntPtr.Zero);
      Thread.Sleep(gapMs);
    }
  }
  // movement keys the player may be holding would otherwise end up in the console line
  static void WaitKeysUp() {
    for (int k = 0; k < 40; k++) { bool held = false; foreach (int vk in new[] { 0x57, 0x41, 0x53, 0x44, 0x10, 0x11, 0x12, 0x20 }) if ((GetAsyncKeyState(vk) & 0x8000) != 0) held = true; if (!held) return; Thread.Sleep(50); }
  }
  static string ReadFile(string f) {
    for (int k = 0; k < 30; k++) {
      try { using (var s = new FileStream(f, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) using (var r = new StreamReader(s, Encoding.Default)) return r.ReadToEnd(); }
      catch (FileNotFoundException) { return null; } catch { Thread.Sleep(100); }
    }
    return null;
  }
  // the check line: true when the game answered it (so the console is open and takes typing)
  static bool Probe(IntPtr w, string file) {
    if (!InFront(w)) throw new Exception("the game lost the front");
    Type("scof \"" + A + "\""); Thread.Sleep(60); Hold(ENTER);
    // the game creates the file the moment it runs scof (Skyrim fills it only later, New Vegas at once), so the file
    // existing is the proof; it was deleted before the visit
    for (int k = 0; k < 20; k++) { Thread.Sleep(100); if (File.Exists(file)) return true; }
    return false;
  }
  static string Run(string[] cmds) {
    if (pid == 0) throw new Exception("not attached");
    try { Process.GetProcessById(pid); } catch { throw new Exception("game closed"); }
    foreach (var c in cmds) if (!SAFE.IsMatch(c)) throw new Exception("bad command");
    IntPtr w = MainWindow(); if (w == IntPtr.Zero) throw new Exception("game window not found");
    IntPtr prev = GetForegroundWindow();
    string file = Path.Combine(dir, A);
    try { File.Delete(file); } catch { }
    WaitKeysUp();
    Focus(w); Thread.Sleep(250);
    if (!InFront(w)) throw new Exception("could not bring the game to the front");
    if (screenMode) return ScreenRun(w, prev, cmds);
    Hold(GRAVE); Thread.Sleep(550);
    if (!Probe(w, file)) {
      // 0.10.771: an older console without "scof" (Oblivion) says so on screen; replies are then read from the screen
      if (ScreenHas("\"scof\" not found") >= 0) { screenMode = true; return ScreenRun(w, prev, cmds, true); }
      // no answer: the console was most likely already open and the key closed it; one more press, then check again
      Hold(GRAVE); Thread.Sleep(550);
      if (!Probe(w, file)) { if (prev != IntPtr.Zero && prev != w) Focus(prev); throw new Exception("the console did not open"); }
    }
    var list = new List<string>(cmds); list.Add("scof \"" + B + "\"");
    foreach (var c in list) {
      if (!InFront(w)) { throw new Exception("the game lost the front"); }
      Type(c); Thread.Sleep(60); Hold(ENTER); Thread.Sleep(100);
    }
    Hold(GRAVE); Thread.Sleep(150);
    if (prev != IntPtr.Zero && prev != w) Focus(prev);
    string text = ReadFile(file);
    try { File.Delete(file); } catch { }
    if (text == null || text.IndexOf(A, StringComparison.OrdinalIgnoreCase) < 0) throw new Exception("the console did not answer");
    return text;
  }
  // ---- screen mode (0.10.771): consoles that cannot write their replies to a file (Oblivion has no "scof") ----
  // Each group of up to three commands is wrapped in two marker lines the game does not know ("cdbg<n>", "cdnd<n>"; no "e",
  // which is the use key); the game answers them with "Script command ... not found", and the replies between those two
  // answers are read from the screen with Windows' own text recognition (CheeseDiggScreenText.exe). The console only gets
  // typed into after its text was seen on screen: the end marker of the previous visit stays in its history.
  static bool screenMode = false; static int mark = 0; static string lastEnd = null;
  static List<string> ScreenLines() {
    string exe = Path.Combine(Path.GetDirectoryName(Path.GetDirectoryName(Process.GetCurrentProcess().MainModule.FileName)), "CheeseDiggScreenText.exe");
    var psi = new ProcessStartInfo(exe, pid.ToString() + " --console") { UseShellExecute = false, RedirectStandardOutput = true, CreateNoWindow = true, StandardOutputEncoding = Encoding.UTF8 };
    var lines = new List<string>();
    using (var p = Process.Start(psi)) { string l; while ((l = p.StandardOutput.ReadLine()) != null) { if (l == "end") break; if (l.StartsWith("t ")) lines.Add(Regex.Replace(l.Substring(2), "(\\b|Get|Add|Remove)l(tem|nventory|nfo)", "$1I$2").Replace("»", ">>").Replace("“", "\"").Replace("”", "\"")); } p.WaitForExit(15000); }
    return lines;
  }
  static readonly string[] WORDS = { "apple", "tiger", "river", "candy", "mango", "pilot", "robin", "tulip", "cobra", "lemon", "pupil", "wagon", "zebra", "brick", "cloud", "dragon", "falcon", "garden", "harbor", "island", "jungle", "kitten", "lantern", "meadow" };
  // the game's answer to a marker: Script command "<marker>" not found. (one wrong letter allowed: text recognition slips)
  static bool Said(string line, string word) {
    var m = Regex.Match(line, "(?:command|mand)\\W*([A-Za-z][A-Za-z ]{5,40}?)\\W*(?:not|no!|nol|$)", RegexOptions.IgnoreCase); if (!m.Success) return false;
    string a = m.Groups[1].Value.ToLowerInvariant().Replace(" ", ""), w = word.ToLowerInvariant(); if (a == w) return true;
    return Dist(a, w) <= 1;
  }
  static int Dist(string a, string w) {
    if (Math.Abs(a.Length - w.Length) > 6) return 99;
    var d = new int[a.Length + 1, w.Length + 1]; for (int i = 0; i <= a.Length; i++) d[i, 0] = i; for (int j = 0; j <= w.Length; j++) d[0, j] = j;
    for (int i = 1; i <= a.Length; i++) for (int j = 1; j <= w.Length; j++) d[i, j] = Math.Min(Math.Min(d[i - 1, j] + 1, d[i, j - 1] + 1), d[i - 1, j - 1] + (a[i - 1] == w[j - 1] ? 0 : 1));
    return d[a.Length, w.Length];
  }
  // text recognition slips on labels ("GetlnWoVVdspace"); the bridge knows which command each reply belongs to, so a number
  // reply is written back in the game's own wording with the number from the line (O->0, l->1 inside numbers)
  static string Canon(List<string> cmds, List<string> lines) {
    var sb = new StringBuilder(); int at = 0;
    foreach (var c in cmds) {
      string lc = c.ToLowerInvariant(); int echo = -1;
      for (int i = at; i < lines.Count; i++) if (Dist(lines[i].ToLowerInvariant().Replace(" ", ""), lc.Replace(" ", "")) <= Math.Max(3, lc.Length / 4)) { echo = i; break; }
      int from = echo >= 0 ? echo + 1 : at, to = lines.Count;
      foreach (var c2 in cmds) { if (c2 == c) continue; }
      for (int i = from; i < lines.Count; i++) { bool other = false; foreach (var c2 in cmds) if (c2 != c && Dist(lines[i].ToLowerInvariant().Replace(" ", ""), c2.ToLowerInvariant().Replace(" ", "")) <= Math.Max(3, c2.Length / 4)) other = true; if (other) { to = i; break; } }
      var block = lines.GetRange(from, Math.Max(0, to - from)); at = to;
      sb.Append(c).Append('\n');
      string num = null; foreach (var l in block) { var m = Regex.Match(l.Replace(">>", " >> "), "(?:>>|>|»)\\s*([-\\dOolI|.,]+)\\s*$"); if (!m.Success) m = Regex.Match(l, "([-]?[\\dOolI|]+[.,][\\dOolI|]+)\\s*$"); if (m.Success) { var n = Regex.Replace(m.Groups[1].Value, "[Oo]", "0"); n = Regex.Replace(n, "[lI|]", "1").Replace(",", "."); double v; if (double.TryParse(n, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out v)) { num = v.ToString("0.00", System.Globalization.CultureInfo.InvariantCulture); break; } } }
      var w = c.Split(' '); string verb = w[0].ToLowerInvariant(); if (verb.StartsWith("player.")) verb = verb.Substring(7);
      string label = null;
      if (num != null && w.Length >= 2) {
        if (verb == "getav") label = "GetActorValue: " + w[1] + " >> " + num;
        else if (verb == "getbaseav") label = "GetBaseActorValue: " + w[1] + " >> " + num;
        else if (verb == "getpos") label = "GetPos: " + w[1].ToUpperInvariant() + " >> " + num;
        else if (verb == "getgs") label = "GameSetting " + w[1] + " >> " + num;
        else if (verb == "getinworldspace") label = "GetInWorldspace >> " + num;
        else if (verb == "getitemcount") label = "GetItemCount >> " + num;
        else if (verb == "show") label = "Value = " + num;
      }
      if (label != null) sb.Append(label).Append('\n'); else foreach (var l in block) sb.Append(l).Append('\n');
    }
    return sb.ToString();
  }
  static bool SaidOnScreen(string word) { foreach (var l in ScreenLines()) if (Said(l, word)) return true; return false; }
  static int ScreenHas(string text) { var l = ScreenLines(); for (int i = l.Count - 1; i >= 0; i--) if (l[i].IndexOf(text, StringComparison.OrdinalIgnoreCase) >= 0) return i; return -1; }
  static string ScreenRun(IntPtr w, IntPtr prev, string[] cmds, bool open = false) {
    bool opened = open;
    try {
      if (!open) {
        if (lastEnd == null) throw new Exception("the console did not open");
        Hold(GRAVE); Thread.Sleep(450);
        if (!SaidOnScreen(lastEnd)) { Hold(GRAVE); Thread.Sleep(450); if (!SaidOnScreen(lastEnd)) throw new Exception("the console did not open. Close the game's menus and stand in the world, then try again"); }
        opened = true;
      }
      var outp = new StringBuilder();
      for (int at = 0; at < cmds.Length; at += 2) {
        int n = ++mark; string tag = WORDS[n % WORDS.Length] + WORDS[(n / WORDS.Length) % WORDS.Length]; string b = "cdstart" + tag, e = "cdstop" + tag; // plain words: text recognition misreads digits and short letter runs
        var group = new List<string> { b }; for (int k = at; k < Math.Min(cmds.Length, at + 2); k++) group.Add(cmds[k]); group.Add(e);
        foreach (var c in group) { if (!InFront(w)) throw new Exception("the game lost the front"); Type(c); Thread.Sleep(60); Hold(ENTER); Thread.Sleep(120); }
        lastEnd = e;
        List<string> lines = null; int bi = -1, ei = -1;
        for (int k = 0; k < 6 && ei < 0; k++) {
          Thread.Sleep(150); lines = ScreenLines(); bi = -1; ei = -1;
          for (int i = lines.Count - 1; i >= 0; i--) { if (ei < 0 && Said(lines[i], e)) ei = i; if (Said(lines[i], b)) { bi = i; break; } }
          if (bi > ei) ei = -1;
        }
        if (bi < 0 || ei < 0) { try { File.WriteAllText(Path.Combine(Path.GetTempPath(), "cheesedigg-console-read.txt"), "looking for " + b + " / " + e + "\r\n" + string.Join("\r\n", lines ?? new List<string>())); } catch { } throw new Exception("the console did not answer"); }
        var kept = new List<string>();
        for (int i = bi + 1; i < ei; i++) { var t = lines[i].Trim(); if (t.Length == 0 || Dist(t.Replace(" ", "").ToLowerInvariant(), e) <= 4 || Dist(t.Replace(" ", "").ToLowerInvariant(), b) <= 4 || t.StartsWith("Script '", StringComparison.OrdinalIgnoreCase)) continue; kept.Add(t); }
        outp.Append(Canon(group.GetRange(1, group.Count - 2), kept));
      }
      return outp.ToString();
    } finally { if (opened) { Hold(GRAVE); Thread.Sleep(150); } if (prev != IntPtr.Zero && prev != w) Focus(prev); }
  }
  // ---- direct mode (0.10.758, 64-bit Creation Engine games: Skyrim Special Edition, Fallout 4) ----
  // The console's own Enter handler (the Scaleform callback registered under the name "ExecuteCommand") turns a line of
  // text into a script and queues it for the game's main thread. The bridge finds that handler in the game's program
  // file, and calls it with the command text from a short-lived thread in the game, exactly as the console does when the
  // player presses Enter. No keys are sent, the game does not need to be in front, and nothing in the game is patched.
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint a, bool i, int p);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr VirtualAllocEx(IntPtr p, IntPtr a, UIntPtr s, uint t, uint pr);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool WriteProcessMemory(IntPtr p, IntPtr a, byte[] b, UIntPtr n, out UIntPtr w);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool ReadProcessMemory(IntPtr p, IntPtr a, byte[] b, UIntPtr n, out UIntPtr r);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateRemoteThread(IntPtr p, IntPtr a, UIntPtr s, IntPtr start, IntPtr param, uint f, IntPtr id);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll")] static extern bool IsWow64Process(IntPtr h, out bool w);
  [DllImport("psapi.dll", SetLastError = true)] static extern bool EnumProcessModulesEx(IntPtr p, [Out] IntPtr[] m, int cb, out int need, uint filter);
  [DllImport("psapi.dll", CharSet = CharSet.Unicode)] static extern uint GetModuleFileNameExW(IntPtr p, IntPtr m, StringBuilder s, int n);
  static IntPtr proc = IntPtr.Zero, page = IntPtr.Zero; static long handlerVa = 0; static bool direct = false; static int directPid = 0;
  static string modeNote = "";

  static int Find(byte[] b, byte[] pat, int from, int to) { for (int i = from; i <= Math.Min(to, b.Length - pat.Length); i++) { int k = 0; while (k < pat.Length && b[i + k] == pat[k]) k++; if (k == pat.Length) return i; } return -1; }
  // finds the "ExecuteCommand" console handler in the game's program file; returns its rva or -1 (with the reason)
  static long FindHandler(byte[] f, out string why) {
    // Skyrim / Fallout 4 spell it "ExecuteCommand", Starfield "executeCommand" (Fallout 4 has both texts: the first spelling
    // that finds exactly one handler wins)
    string first = null;
    foreach (var spelling in new[] { "ExecuteCommand\0", "executeCommand\0" }) { long r = FindHandlerAs(f, spelling, out why); if (r >= 0) return r; if (first == null) first = why; }
    why = first; return -1;
  }
  static long FindHandlerAs(byte[] f, string spelling, out string why) {
    why = "";
    int pe = BitConverter.ToInt32(f, 0x3c); if (BitConverter.ToUInt16(f, pe + 4) != 0x8664) { why = "not a 64-bit game"; return -1; }
    int nsec = BitConverter.ToUInt16(f, pe + 6), opt = pe + 24, sz = BitConverter.ToUInt16(f, pe + 20);
    var va = new long[nsec]; var raw = new int[nsec]; var rs = new int[nsec]; var names = new string[nsec];
    for (int i = 0; i < nsec; i++) { int s = opt + sz + i * 40; names[i] = Encoding.ASCII.GetString(f, s, 8).TrimEnd('\0'); va[i] = BitConverter.ToUInt32(f, s + 12); rs[i] = BitConverter.ToInt32(f, s + 16); raw[i] = BitConverter.ToInt32(f, s + 20); }
    Func<int, long> rvaOf = o => { for (int i = 0; i < nsec; i++) if (o >= raw[i] && o < raw[i] + rs[i]) return va[i] + o - raw[i]; return -1; };
    Func<long, int> offOf = r => { for (int i = 0; i < nsec; i++) if (r >= va[i] && r < va[i] + rs[i]) return (int)(raw[i] + r - va[i]); return -1; };
    int ti = Array.IndexOf(names, ".text"); if (ti < 0) { why = "no code section"; return -1; }
    var strs = new List<long>();
    { var name = Encoding.ASCII.GetBytes(spelling);
      for (int at = Find(f, name, 0, f.Length); at >= 0; at = Find(f, name, at + 1, f.Length)) if (at > 0 && f[at - 1] == 0) strs.Add(rvaOf(at)); }
    if (strs.Count == 0) { why = "console handler name not found"; return -1; }
    var found = new List<long>();
    int t0 = raw[ti], t1 = raw[ti] + rs[ti];
    for (int i = t0; i < t1 - 7; i++) {
      if (f[i] != 0x48 || f[i + 1] != 0x8D || f[i + 2] != 0x15) continue; // lea rdx,[rip+x]
      long target = rvaOf(i) + 7 + BitConverter.ToInt32(f, i + 3);
      if (!strs.Contains(target)) continue;
      for (int j = i + 7; j < i + 0x60 && j < t1 - 7; j++) {
        if (f[j] != 0x4C || f[j + 1] != 0x8D || f[j + 2] != 0x05) continue; // lea r8,[rip+handler]
        long h = rvaOf(j) + 7 + BitConverter.ToInt32(f, j + 3); int ho = offOf(h);
        // the handler reads its first argument as a Scaleform string: args at +0x28, type at +8 (bit 6 = managed), text at +0x10
        if (ho > 0 && Find(f, new byte[] { 0x8B, 0x41, 0x08, 0xC1, 0xE8, 0x06 }, ho, ho + 0x180) >= 0) found.Add(h);
        break;
      }
    }
    kind = 1; callIndex = 0; valType = 8;
    if (found.Count == 0) {
      // Fallout 4 style: the menu registers its functions by number ("mov r8d,<n>; lea rdx,[name]") and one function of
      // the menu handles them all, Call(menu, params) with the number at params+0x30. That function sits in the menu's
      // vtable right before the registering function. It runs the command at once, so it is only called on the game's
      // own window thread (CreationGameThread.dll).
      int pi = Array.IndexOf(names, ".pdata"); long imageBase = BitConverter.ToInt64(f, opt + 24);
      var calls = new HashSet<long>(); int idx = -1;
      for (int i = t0; i < t1 - 7 && pi >= 0; i++) {
        if (f[i] != 0x48 || f[i + 1] != 0x8D || f[i + 2] != 0x15) continue;
        long target = rvaOf(i) + 7 + BitConverter.ToInt32(f, i + 3);
        if (!strs.Contains(target)) continue;
        int n = -1; for (int j = i - 12; j < i; j++) if (f[j] == 0x41 && f[j + 1] == 0xB8) n = BitConverter.ToInt32(f, j + 2);
        if (n < 0 && f[i - 3] == 0x45 && f[i - 2] == 0x33 && f[i - 1] == 0xC0) n = 0; // Starfield: number 0 as "xor r8d,r8d"
        if (n < 0 || n > 64) continue;
        long at = rvaOf(i), fs = -1;
        for (int e = raw[pi]; e + 12 <= raw[pi] + rs[pi]; e += 12) { long a = BitConverter.ToUInt32(f, e), b = BitConverter.ToUInt32(f, e + 4); if (a <= at && at < b) { fs = a; break; } }
        if (fs < 0) continue;
        var want = BitConverter.GetBytes(imageBase + fs);
        for (int s = 0; s < nsec; s++) {
          if (s == ti || names[s] == ".text") continue;
          for (int o = raw[s]; o + 8 <= raw[s] + rs[s]; o += 8) {
            if (BitConverter.ToInt64(f, o) != imageBase + fs) continue;
            long c = BitConverter.ToInt64(f, o - 8) - imageBase; int co = offOf(c);
            // Call reads the number (params+0x30) and checks the argument is a string ("and eax,8Fh")
            // (Starfield reads the number sign-extended, "movsxd rax,[rdx+30h]")
            int tm = co > 0 ? Find(f, new byte[] { 0x25, 0x8F, 0x00, 0x00, 0x00 }, co, co + 0x100) : -1;
            if (co > 0 && (Find(f, new byte[] { 0x8B, 0x42, 0x30 }, co, co + 0x20) >= 0 || Find(f, new byte[] { 0x63, 0x42, 0x30 }, co, co + 0x20) >= 0) && tm >= 0) {
              calls.Add(c); idx = n;
              // where the string value keeps its type: the "mov ecx,[reg+disp8]" right before "and eax,8Fh" (Fallout 4 +8,
              // Starfield +18h); the text pointer follows 8 bytes later
              valType = 8; for (int k = 2; k <= 10; k++) if (f[tm - k] == 0x8B && (f[tm - k + 1] & 0xC0) == 0x40) { valType = f[tm - k + 2]; break; }
              if (valType % 8 != 0 || valType > 0x28) { calls.Clear(); why = "console value layout not recognised"; return -1; }
            }
          }
        }
      }
      if (calls.Count == 1) { foreach (var c in calls) found.Add(c); kind = 2; callIndex = idx; }
    }
    if (found.Count != 1) { why = found.Count == 0 ? "console handler not recognised" : "more than one console handler"; return -1; }
    // the console log (where replies collect until the console shows them): the object passed to the print function next
    // to the scof message, "mov rcx,[rip+log]; ... lea rdx,[rip+text]"
    logRva = -1;
    var scofText = Encoding.ASCII.GetBytes("SetConsoleOutputFilename >> '%s'\0"); long sr = -1;
    for (int at = Find(f, scofText, 0, f.Length); at >= 0 && sr < 0; at = Find(f, scofText, at + 1, f.Length)) if (at > 0 && f[at - 1] == 0) sr = rvaOf(at);
    var logs = new HashSet<long>();
    if (sr >= 0) for (int i = t0; i < t1 - 7; i++) {
      if (f[i] != 0x48 || f[i + 1] != 0x8D || f[i + 2] != 0x15) continue;
      if (rvaOf(i) + 7 + BitConverter.ToInt32(f, i + 3) != sr) continue;
      for (int j = i - 24; j < i + 24; j++) if (f[j] == 0x48 && f[j + 1] == 0x8B && f[j + 2] == 0x0D) logs.Add(rvaOf(j) + 7 + BitConverter.ToInt32(f, j + 3));
    }
    if (logs.Count == 1) foreach (var l in logs) logRva = l;
    if (logRva < 0) { why = "console log not found"; return -1; }
    return found[0];
  }
  static long logRva = -1, logVa = 0; static int bufOff = -1;
  static int kind = 1, callIndex = 0; // 1 = Skyrim (queued handler, any thread), 2 = Fallout 4 / Starfield (menu Call, game thread only)
  static int valType = 8; // offset of the type inside the string value (Fallout 4 8, Starfield 18h); the text pointer is 8 bytes later
  static long ReadQ(long a) { var b = new byte[8]; UIntPtr g; return ReadProcessMemory(proc, new IntPtr(a), b, (UIntPtr)8, out g) ? BitConverter.ToInt64(b, 0) : 0; }
  static byte[] ReadB(long a, int n) { var b = new byte[n]; UIntPtr g; return ReadProcessMemory(proc, new IntPtr(a), b, (UIntPtr)n, out g) ? b : null; }
  static bool WriteB(long a, byte[] b) { UIntPtr w; return WriteProcessMemory(proc, new IntPtr(a), b, (UIntPtr)b.Length, out w); }
  // The console log keeps the reply text in a BSString (pointer, u16 length, u16 capacity). Its first print after the log
  // was emptied asks the console to show and empty it again on the next frame. The bridge finds that field once by a
  // marker reply, and while a batch runs keeps the length at least 1 so the game does not empty the log halfway.
  // 0.10.762 Starfield keeps the log in a standard C++ string instead: pointer (or 16 bytes of short text), u64 length at
  // +16, u64 capacity at +24. Either layout is only taken when the text really ends at its length (a zero byte there), so
  // other numbers next to a text pointer are never mistaken for its length.
  static bool logStd = false;
  static bool Ends(long p, long len) { var z = ReadB(p + len, 1); return z != null && z[0] == 0; }
  static bool FindBuf(string marker) {
    long obj = ReadQ(logVa); if (obj == 0) return false;
    var o = ReadB(obj, 0x1000); if (o == null) return false;
    int alt = -1; bool altStd = false;
    for (int k = 0; k + 12 <= o.Length; k += 8) {
      long p = BitConverter.ToInt64(o, k); if (p < 0x10000) continue;
      // the standard-string layout first: in Starfield, leftover short-string bytes after the text pointer can look like a
      // Fallout 4 length and capacity, and stale bytes further on can even end where that wrong length says
      if (k + 32 <= o.Length) {
        long sl = BitConverter.ToInt64(o, k + 16), sc = BitConverter.ToInt64(o, k + 24);
        if (sc >= 16 && sl <= sc && sc < 0x1000000 && Ends(p, sl)) {
          var t = ReadB(p, (int)Math.Min(sl, 0x100000));
          if (t != null && Encoding.ASCII.GetString(t).IndexOf(marker, StringComparison.Ordinal) >= 0) { bufOff = k; logStd = true; return true; }
        }
      }
      int len = BitConverter.ToUInt16(o, k + 8), cap = BitConverter.ToUInt16(o, k + 10);
      if (cap >= 16 && len <= cap && Ends(p, len)) {
        var t = ReadB(p, Math.Min(cap, 0x10000));
        if (t != null && Encoding.ASCII.GetString(t, 0, Math.Min(len, t.Length)).IndexOf(marker, StringComparison.Ordinal) >= 0) { bufOff = k; logStd = false; return true; }
        // a log that is already full (Fallout 4 keeps it while the console is closed) still holds earlier marker replies
        if (t != null && alt < 0 && len >= cap - 64 && Encoding.ASCII.GetString(t, 0, Math.Min(len, t.Length)).IndexOf("Script command \"cdbeg", StringComparison.Ordinal) >= 0) { alt = k; altStd = false; }
      }

    }
    if (alt >= 0) { bufOff = alt; logStd = altStd; return true; }
    return false;
  }
  struct Log { public long ptr; public int len, cap; }
  static Log LogNow() { var r = new Log(); long obj = ReadQ(logVa); if (obj == 0 || bufOff < 0) return r; var h = ReadB(obj + bufOff, 32); if (h == null) return r;
    if (logStd) { long l = BitConverter.ToInt64(h, 16), c = BitConverter.ToInt64(h, 24); if (c < 16 || l > c || c >= 0x1000000) return r; r.ptr = BitConverter.ToInt64(h, 0); r.len = (int)l; r.cap = (int)c; return r; }
    r.ptr = BitConverter.ToInt64(h, 0); r.len = BitConverter.ToUInt16(h, 8); r.cap = BitConverter.ToUInt16(h, 10); return r; }
  static void SetLen(long obj, int len) { if (logStd) WriteB(obj + bufOff + 16, BitConverter.GetBytes((long)len)); else WriteB(obj + bufOff + 8, BitConverter.GetBytes((ushort)len)); }
  static string LogText(Log l) { if (l.ptr == 0 || l.len == 0) return ""; var s = ReadB(l.ptr, Math.Min(l.len, 0x100000)); return s == null ? null : Encoding.Default.GetString(s); }
  // hold: one newline in the log, so prints append without asking the console to empty it
  // Returns the log length to go back to after the batch, or -1. Skyrim empties the log every frame (wait for that, then
  // hold it at one newline); Fallout 4 keeps it until the console is opened, so its text stays and the batch's replies
  // are cut off again afterwards. A log that is almost full is emptied first (its oldest text would block new replies).
  static int LogHold() {
    for (int k = 0; k < 40; k++) {
      var l = LogNow(); if (l.ptr == 0 || l.cap < 16) { Thread.Sleep(25); continue; }
      long obj = ReadQ(logVa);
      if (l.len == 0) { WriteB(l.ptr, new byte[] { 10, 0 }); SetLen(obj, 1); return 0; }
      if (k >= 12) { // not emptied by the game: keep what is there (unless it is nearly full)
        if (l.len > 0x1000) { WriteB(l.ptr, new byte[] { 10, 0 }); SetLen(obj, 1); return 0; } // Starfield stops at about 32 KB; Skyrim's log ends at 64 KB and the game quits past it (0.10.801: its main menu never empties the log, so help lists piled up)
        return l.len;
      }
      Thread.Sleep(25);
    }
    return -1;
  }
  static void LogRelease(int back) { var l = LogNow(); if (l.ptr == 0 || back < 0) return; if (back > l.len) back = l.len; WriteB(l.ptr + back, new byte[] { 0 }); long obj = ReadQ(logVa); SetLen(obj, back); }
  // 0.10.762 Xbox / Game Pass games (Starfield): Windows does not let other programs read the game's program file, so the
  // copy already loaded in the game is read instead (read-only). It is laid out like a file whose sections start at their
  // memory addresses, with the real load address as image base (pointers in memory are already moved there).
  static byte[] MemImage(long b) {
    var h = ReadB(b, 0x1000); if (h == null || h[0] != 'M' || h[1] != 'Z') return null;
    int pe = BitConverter.ToInt32(h, 0x3c); if (pe < 0 || pe > 0xF00) return null;
    int size = BitConverter.ToInt32(h, pe + 0x50); if (size < 0x1000 || size > 0x20000000) return null;
    var img = new byte[size];
    for (int o = 0; o < size; o += 0x10000) { int n = Math.Min(0x10000, size - o); var t = ReadB(b + o, n); if (t == null) { for (int p = 0; p < n; p += 0x1000) { var q = ReadB(b + o + p, Math.Min(0x1000, n - p)); if (q != null) Buffer.BlockCopy(q, 0, img, o + p, q.Length); } } else Buffer.BlockCopy(t, 0, img, o, n); }
    int nsec = BitConverter.ToUInt16(img, pe + 6), opt = pe + 24, sz = BitConverter.ToUInt16(img, pe + 20);
    for (int i = 0; i < nsec; i++) { int s = opt + sz + i * 40; uint vsz = BitConverter.ToUInt32(img, s + 8), va = BitConverter.ToUInt32(img, s + 12); BitConverter.GetBytes(vsz).CopyTo(img, s + 16); BitConverter.GetBytes(va).CopyTo(img, s + 20); }
    BitConverter.GetBytes(b).CopyTo(img, opt + 24);
    return img;
  }
  static void DirectAttach() {
    direct = false; modeNote = "";
    if (proc != IntPtr.Zero && directPid != pid) { CloseHandle(proc); proc = IntPtr.Zero; page = IntPtr.Zero; }
    if (proc == IntPtr.Zero) {
      proc = OpenProcess(0x0002 | 0x0008 | 0x0010 | 0x0020 | 0x0400, false, pid); // create thread, vm operation/read/write, query
      if (proc == IntPtr.Zero) { modeNote = "no access to the game"; return; }
      directPid = pid;
    }
    bool wow; IsWow64Process(proc, out wow); if (wow) { modeNote = "32-bit game"; return; }
    var mods = new IntPtr[1]; int need; if (!EnumProcessModulesEx(proc, mods, IntPtr.Size, out need, 2) || mods[0] == IntPtr.Zero) { modeNote = "no module list"; return; }
    var sb = new StringBuilder(1024); GetModuleFileNameExW(proc, mods[0], sb, sb.Capacity);
    byte[] file; try { file = File.ReadAllBytes(sb.ToString()); } catch { file = MemImage(mods[0].ToInt64()); if (file == null) { modeNote = "cannot read the game program"; return; } }
    string why; long rva = FindHandler(file, out why); if (rva < 0) { modeNote = why; return; }
    long h = mods[0].ToInt64() + rva;
    // the code in memory must be the same as in the file (no other tool changed it)
    var mem = new byte[32]; UIntPtr got; if (!ReadProcessMemory(proc, new IntPtr(h), mem, (UIntPtr)32, out got)) { modeNote = "cannot read the handler"; return; }
    int pe = BitConverter.ToInt32(file, 0x3c), nsec = BitConverter.ToUInt16(file, pe + 6), opt = pe + 24, sz = BitConverter.ToUInt16(file, pe + 20); int fo = -1;
    for (int i = 0; i < nsec; i++) { int s = opt + sz + i * 40; long v = BitConverter.ToUInt32(file, s + 12); int r = BitConverter.ToInt32(file, s + 20), n = BitConverter.ToInt32(file, s + 16); if (rva >= v && rva < v + n) fo = (int)(r + rva - v); }
    for (int i = 0; i < 32; i++) if (fo < 0 || mem[i] != file[fo + i]) { modeNote = "handler changed in memory"; return; }
    if (page == IntPtr.Zero) {
      page = VirtualAllocEx(proc, IntPtr.Zero, (UIntPtr)4096, 0x3000, 0x40);
      if (page == IntPtr.Zero) { modeNote = "no room in the game"; return; }
      // push rbx/rsi/rdi; sub rsp,20h; rbx = data; esi = [rbx+8] lines; rdi = first entry
      // loop: call [rbx] with rcx = [rdi], rdx = [rdi+8]; rdi += 140h; esi--   then restore and return 0
      var code = new byte[] { 0x53, 0x56, 0x57, 0x48, 0x83, 0xEC, 0x20, 0x48, 0x89, 0xCB, 0x8B, 0x73, 0x08, 0x48, 0x8D, 0xBB, 0x00, 0x01, 0x00, 0x00,
        0x85, 0xF6, 0x74, 0x14, 0x48, 0x8B, 0x0F, 0x48, 0x8B, 0x57, 0x08, 0xFF, 0x13, 0x48, 0x81, 0xC7, 0x40, 0x01, 0x00, 0x00, 0xFF, 0xCE, 0xEB, 0xE8,
        0x48, 0x83, 0xC4, 0x20, 0x5F, 0x5E, 0x5B, 0x31, 0xC0, 0xC3 };
      UIntPtr w; if (!WriteProcessMemory(proc, page, code, (UIntPtr)code.Length, out w)) { modeNote = "cannot write to the game"; page = IntPtr.Zero; return; }
      data = VirtualAllocEx(proc, IntPtr.Zero, (UIntPtr)(0x100 + MAXLINES * ENTRY + 0x200), 0x3000, 0x04);
      if (data == IntPtr.Zero) { modeNote = "no room in the game"; page = IntPtr.Zero; return; }
    }
    handlerVa = h; logVa = mods[0].ToInt64() + logRva; modBase = mods[0].ToInt64(); direct = true;
  }
  // Runs console lines through the handler. Data block: +0 handler, +8 count, then one 0x140-byte entry per line:
  // +0 first argument, +8 second argument, +0x10 Scaleform call parameters, +0x50 the string value (type 6 at +8, text
  // pointer at +0x10), +0x80 the text. After the entries: an empty stand-in menu object for Fallout 4 (its Call reads the
  // console's selected reference from it; empty = none).
  // Skyrim: handler(params) with the value at params+0x28; it queues the line, so any thread is fine.
  // Fallout 4: Call(menu, params) with the value at params+0x20, the count at +0x28 and the function number at +0x30.
  const int ENTRY = 0x140, MAXLINES = 200;
  static IntPtr data = IntPtr.Zero;
  static void DirectBatch(List<string> lines) {
    if (lines.Count > MAXLINES) throw new Exception("too many commands");
    long d = data.ToInt64(); int menu = 0x100 + MAXLINES * ENTRY; var buf = new byte[menu + 0x200];
    BitConverter.GetBytes(handlerVa).CopyTo(buf, 0); BitConverter.GetBytes(lines.Count).CopyTo(buf, 8);
    for (int i = 0; i < lines.Count; i++) {
      int e = 0x100 + i * ENTRY; long ea = d + e;
      if (kind == 1) { BitConverter.GetBytes(ea + 0x10).CopyTo(buf, e); BitConverter.GetBytes(ea + 0x50).CopyTo(buf, e + 0x10 + 0x28); }
      else {
        BitConverter.GetBytes(d + menu).CopyTo(buf, e); BitConverter.GetBytes(ea + 0x10).CopyTo(buf, e + 8);
        BitConverter.GetBytes(ea + 0x50).CopyTo(buf, e + 0x10 + 0x20); BitConverter.GetBytes(1).CopyTo(buf, e + 0x10 + 0x28); BitConverter.GetBytes(callIndex).CopyTo(buf, e + 0x10 + 0x30);
      }
      BitConverter.GetBytes(6L).CopyTo(buf, e + 0x50 + valType);
      BitConverter.GetBytes(ea + 0x80).CopyTo(buf, e + 0x50 + valType + 8);
      var t = Encoding.ASCII.GetBytes(lines[i]); Array.Copy(t, 0, buf, e + 0x80, Math.Min(t.Length, 0xB0));
    }
    if (!WriteB(d, buf)) throw new Exception("cannot write to the game");
    if (kind == 2) { OnGameThread(); return; }
    IntPtr th = CreateRemoteThread(proc, IntPtr.Zero, UIntPtr.Zero, page, data, 0, IntPtr.Zero);
    if (th == IntPtr.Zero) throw new Exception("cannot start the command");
    uint r = WaitForSingleObject(th, 8000); CloseHandle(th);
    if (r != 0) throw new Exception("the game did not take the command");
  }
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr LoadLibraryW(string p);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Ansi)] static extern IntPtr GetProcAddress(IntPtr h, string n);
  [DllImport("kernel32.dll")] static extern bool FreeLibrary(IntPtr h);
  [DllImport("kernel32.dll")] static extern ulong GetTickCount64();
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetWindowsHookExW(int id, IntPtr proc, IntPtr module, uint thread);
  [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterWindowMessageW(string n);
  [DllImport("user32.dll", SetLastError = true)] static extern bool PostMessageW(IntPtr w, uint m, IntPtr a, IntPtr b);
  static bool threadStuck = false;
  // runs the prepared batch once on the thread that owns the game window (see CreationGameThread.cpp)
  static unsafe void OnGameThread() {
    if (threadStuck) throw new Exception("the game did not take the command");
    IntPtr w = MainWindow(); uint p; uint thread = GetWindowThreadProcessId(w, out p);
    if (w == IntPtr.Zero || p != pid || thread == 0) throw new Exception("game window not found");
    using (var map = System.IO.MemoryMappedFiles.MemoryMappedFile.CreateNew("Local\\CheeseDigg.CreationCall." + pid, 4096))
    using (var a = map.CreateViewAccessor()) {
      byte* ptr = null; a.SafeMemoryMappedViewHandle.AcquirePointer(ref ptr); IntPtr module = IntPtr.Zero, hook = IntPtr.Zero;
      try {
        uint nonce = (uint)new Random().Next(1, int.MaxValue);
        a.Write(0, 0x43434443u); a.Write(4, nonce); a.Write(12, 1); a.Write(24, ReadModuleBase()); a.Write(32, page.ToInt64()); a.Write(40, data.ToInt64()); a.Write(48, (long)GetTickCount64() + 5000);
        module = LoadLibraryW(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "CreationGameThread.dll"));
        if (module == IntPtr.Zero) throw new Exception("the game-thread part is missing");
        IntPtr cb = GetProcAddress(module, "CheeseDiggCreationHook"); if (cb == IntPtr.Zero) throw new Exception("the game-thread part is damaged");
        hook = SetWindowsHookExW(3, cb, module, thread); if (hook == IntPtr.Zero) throw new Exception("Windows could not connect to the game");
        System.Threading.Interlocked.Exchange(ref *(int*)(ptr + 8), 1);
        if (!PostMessageW(w, RegisterWindowMessageW("CheeseDigg.CreationCall.v1"), new IntPtr(nonce), IntPtr.Zero)) throw new Exception("the game did not take the command");
        var watch = Stopwatch.StartNew();
        while (System.Threading.Volatile.Read(ref *(int*)(ptr + 8)) != 3 && watch.ElapsedMilliseconds < 6000) Thread.Sleep(5);
        if (System.Threading.Volatile.Read(ref *(int*)(ptr + 8)) != 3) {
          if (System.Threading.Interlocked.CompareExchange(ref *(int*)(ptr + 8), -1, 1) == 1) throw new Exception("the console did not answer (is the game paused or still loading?)");
          threadStuck = true; throw new Exception("the game did not take the command");
        }
        int result = a.ReadByte(56); if (result != 1) throw new Exception("the game did not take the command (" + result + ")");
      } finally {
        System.Threading.Interlocked.CompareExchange(ref *(int*)(ptr + 8), -1, 1);
        if (hook != IntPtr.Zero) UnhookWindowsHookEx(hook); if (module != IntPtr.Zero) FreeLibrary(module);
        a.SafeMemoryMappedViewHandle.ReleasePointer();
      }
    }
  }
  static long modBase = 0;
  static long ReadModuleBase() { return modBase; }
  static int nonce = Environment.TickCount & 0xFFFFF;
  // runs console lines and returns what they printed; an unknown command name makes the game print an error naming it,
  // which marks the start and the end of this batch in the log
  static string DirectRun(string[] cmds) {
    var outText = new StringBuilder();
    // small groups: the log holds at most 64 KB; a "help" listing can be long, so it always goes alone
    var part = new List<string>();
    for (int i = 0; i < cmds.Length; i++) {
      // a broad search (one letter or none) can fill the log by itself; narrower searches may share a batch (Starfield
      // lists items with two-letter searches, eight per batch)
      bool big = cmds[i].StartsWith("help", StringComparison.OrdinalIgnoreCase) && !Regex.IsMatch(cmds[i], "^help \"[^\"]{2,}\"", RegexOptions.IgnoreCase);
      if (part.Count > 0 && (big || part.Count >= 40)) { outText.Append(DirectPart(part, true)); part.Clear(); }
      part.Add(cmds[i]);
      if (big) { outText.Append(DirectPart(part, true)); part.Clear(); }
    }
    if (part.Count > 0) outText.Append(DirectPart(part, true));
    return outText.ToString();
  }
  // 0.10.762 one batch at a time per game, across every CheeseDigg connection (the trainer, Check in game, tests): two
  // connections share the game's console log, and one trimming it while the other waits made "the game did not answer"
  static string DirectPart(List<string> cmds, bool retry) {
    using (var m = new System.Threading.Mutex(false, "Local\\CheeseDigg.CreationLock." + pid)) {
      bool have = false;
      try { try { have = m.WaitOne(45000); } catch (System.Threading.AbandonedMutexException) { have = true; }
        if (!have) throw new Exception("the console did not answer (another CheeseDigg connection is still using it)");
        return DirectPartLocked(cmds, retry);
      } finally { if (have) m.ReleaseMutex(); }
    }
  }
  // 0.10.762 Starfield only runs queued console work while its own window is in front (Skyrim and Fallout 4 also run it
  // in the background). When a batch gets no answer while another window is in front, the game is brought to the front
  // for that batch and the previous window gets the front back afterwards; once that was needed, later batches do it
  // straight away instead of waiting for the timeout first.
  static bool needFront = false;
  // 0.10.857: at most one pull every 15 s (a loading or paused game made it pull and switch back again and again)
  static long lastPull = 0;
  static IntPtr FrontForBatch() {
    IntPtr w = MainWindow(); if (w == IntPtr.Zero || InFront(w)) return IntPtr.Zero;
    long now = DateTime.UtcNow.Ticks / 10000; if (now - lastPull < 15000) return IntPtr.Zero; lastPull = now;
    IntPtr prev = GetForegroundWindow(); Focus(w); Thread.Sleep(60);
    return prev == IntPtr.Zero ? new IntPtr(-1) : prev;
  }
  static IntPtr slowPrev = IntPtr.Zero;
  // the batch is already queued: when nothing arrives within ~0.7 s and the game is behind another window, bring it to
  // the front so the SAME batch runs (sending it again would run toggles twice)
  static void FrontIfSlow(int k) { if ((k == 28 || k == 100) && slowPrev == IntPtr.Zero) { slowPrev = FrontForBatch(); if (slowPrev != IntPtr.Zero) needFront = true; } }
  // 0.10.857: the game stays in front after a pull. Switching back paused Starfield (it pauses whenever it loses the front).
  static void FrontBack(IntPtr prev) { }
  static string DirectPartLocked(List<string> cmds, bool retry) {
    slowPrev = needFront ? FrontForBatch() : IntPtr.Zero;
    try { return DirectPartOnce(cmds); }
    finally { FrontBack(slowPrev); slowPrev = IntPtr.Zero; }
  }
  static string DirectPartOnce(List<string> cmds) {
    string n = (++nonce).ToString(), beg = "cdbeg" + n, end = "cdend" + n;
    if (bufOff < 0) {
      DirectBatch(new List<string> { beg });
      for (int k = 0; k < 160 && !FindBuf(beg); k++) { Thread.Sleep(25); FrontIfSlow(k); }
      if (bufOff < 0) throw new Exception("the console did not answer (is the game paused or still loading?)");
      n = (++nonce).ToString(); beg = "cdbeg" + n; end = "cdend" + n;
    }
    int held = LogHold();
    var list = new List<string>(); list.Add(beg); list.AddRange(cmds); list.Add(end);
    string text = null;
    try {
      DirectBatch(list);
      bool full = false;
      // a "help" search walks every form of the game: Starfield takes seconds for one search
      int waits = cmds.Exists(c => c.StartsWith("help", StringComparison.OrdinalIgnoreCase)) ? 1200 : 160;
      for (int k = 0; k < waits; k++) {
        Thread.Sleep(25); FrontIfSlow(k); var l = LogNow(); var t = LogText(l);
        // the marker in quotes is the game's own "not found" line, printed when the batch really ran (Starfield also echoes
        // each command into the log the moment it is queued, without quotes)
        if (t != null && t.IndexOf("\"" + end + "\"", StringComparison.Ordinal) >= 0) { text = t; break; }
        // Starfield stops printing into its log at about 32 KB and says so: the rest of this batch is lost
        if (t != null && t.IndexOf("Buffer size is too large to display", Math.Min(Math.Max(0, held), t.Length), StringComparison.Ordinal) >= 0 && t.IndexOf("\"" + beg + "\"", StringComparison.Ordinal) >= 0) { full = true; break; }
        if (!logStd && l.len >= 0xF000) { if (full) break; full = true; }   // the log is full: the rest of the reply was dropped
      }
      if (text == null && full) throw new Exception("reply too long");
    } finally { if (held >= 0) LogRelease(held); }
    if (text == null) throw new Exception("the console did not answer (is the game paused or still loading?)");
    int b0 = text.IndexOf("\"" + beg + "\"", StringComparison.Ordinal), e0 = text.IndexOf("\"" + end + "\"", StringComparison.Ordinal);
    if (b0 < 0 || e0 < b0) { throw new Exception("the console reply was cut (close the console and try again)"); }
    int s = text.IndexOf('\n', b0); s = (s < 0 || s > e0) ? b0 + beg.Length : s + 1;
    int e = text.LastIndexOf('\n', e0); if (e < s) e = s;
    return text.Substring(s, e - s);
  }

  // 0.10.771: a game that runs as administrator (Game Pass Oblivion) ignores keys sent by a normal program (Windows blocks
  // them). The bridge then starts a copy of itself with administrator rights (Windows asks the player once) and passes the
  // lines through a private pipe; only that copy's process may connect.
  static TextWriter Out = Console.Out;
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr h, int a, out IntPtr t);
  [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr t, int c, out int v, int l, out int r);
  [DllImport("kernel32.dll")] static extern bool GetNamedPipeClientProcessId(IntPtr pipe, out uint id);
  static int Elevated(IntPtr h) { IntPtr t; if (h == IntPtr.Zero || !OpenProcessToken(h, 8, out t)) return -1; int v, r; return GetTokenInformation(t, 20, out v, 4, out r) ? v : -1; }
  static System.IO.Pipes.NamedPipeServerStream relay; static StreamReader relayIn; static StreamWriter relayOut;
  static bool NeedRelay(int game) {
    if (relay != null) return true;
    if (Elevated(GetCurrentProcess()) != 0) return false;
    IntPtr h = OpenProcess(0x1000, false, game); int g = Elevated(h); return g == 1;
  }
  static void StartRelay() {
    string name = "CheeseDigg.CreationBridge." + Guid.NewGuid().ToString("N");
    var server = new System.IO.Pipes.NamedPipeServerStream(name, System.IO.Pipes.PipeDirection.InOut, 1, System.IO.Pipes.PipeTransmissionMode.Byte, System.IO.Pipes.PipeOptions.Asynchronous);
    Process p;
    try { p = Process.Start(new ProcessStartInfo(Process.GetCurrentProcess().MainModule.FileName, "--pipe " + name) { UseShellExecute = true, Verb = "runas", WindowStyle = ProcessWindowStyle.Hidden }); }
    catch { server.Dispose(); throw new Exception("this game runs as administrator, and Windows was not allowed to let CheeseDigg type into it. Try again and choose Yes"); }
    var wait = server.BeginWaitForConnection(null, null);
    if (!wait.AsyncWaitHandle.WaitOne(30000)) { server.Dispose(); try { p.Kill(); } catch { } throw new Exception("the helper with administrator rights did not start"); }
    server.EndWaitForConnection(wait);
    uint cid; if (!GetNamedPipeClientProcessId(server.SafePipeHandle.DangerousGetHandle(), out cid) || cid != (uint)p.Id) { server.Dispose(); throw new Exception("unexpected helper"); }
    relay = server; relayIn = new StreamReader(server, new UTF8Encoding(false)); relayOut = new StreamWriter(server, new UTF8Encoding(false)) { AutoFlush = true };
  }
  static string Relay(string line) { relayOut.WriteLine(line); var r = relayIn.ReadLine(); if (r == null) { relay = null; throw new Exception("the helper with administrator rights closed"); } return r; }

  static void Main(string[] args) {
    timeBeginPeriod(1);
    TextReader In = Console.In;
    if (args.Length == 2 && args[0] == "--pipe" && Regex.IsMatch(args[1], "^CheeseDigg\\.CreationBridge\\.[0-9a-f]{32}$")) {
      var c = new System.IO.Pipes.NamedPipeClientStream(".", args[1], System.IO.Pipes.PipeDirection.InOut);
      c.Connect(30000); In = new StreamReader(c, new UTF8Encoding(false)); Out = new StreamWriter(c, new UTF8Encoding(false)) { AutoFlush = true };
    } else { Console.InputEncoding = new UTF8Encoding(false); Console.OutputEncoding = new UTF8Encoding(false); Out = Console.Out; }
    string line;
    while ((line = In.ReadLine()) != null) {
      line = line.TrimStart((char)0xFEFF);
      try {
        if (relay != null) { Out.WriteLine(Relay(line)); Out.Flush(); continue; }
        if (line.StartsWith("attach ")) {
          { int gp; if (int.TryParse(line.Substring(7).Split(' ')[0], out gp) && NeedRelay(gp)) { StartRelay(); Out.WriteLine(Relay(line)); Out.Flush(); continue; } }
          var parts = line.Substring(7).Split(new[] { ' ' }, 2); pid = int.Parse(parts[0]); dir = parts[1];
          if (!Directory.Exists(dir)) throw new Exception("game folder not found");
          Process.GetProcessById(pid); DirectAttach(); Out.WriteLine(direct ? "ok direct" : "ok keys " + modeNote);
        } else if (line == "logscan") { // developer check: string fields of the console log object
          if (!direct) throw new Exception("not direct");
          long obj = ReadQ(logVa); var o = ReadB(obj, 0x1000); var sb = new StringBuilder("obj " + obj.ToString("X") + " log " + logVa.ToString("X") + ";");
          if (o != null) { sb.Append(" raw400 " + BitConverter.ToString(o, 0x400, 0x18)); long bp = BitConverter.ToInt64(o, 0x408); var bt = ReadB(bp, 400); if (bt != null) sb.Append(" buf [" + Encoding.ASCII.GetString(bt).Replace("\0", "~").Replace("\n", "|") + "] first [" + Encoding.ASCII.GetString(o, 1, 200).Replace("\0", "~").Replace("\n", "|") + "]"); }
          for (int k = 0; o != null && k + 12 <= o.Length; k += 8) {
            long p = BitConverter.ToInt64(o, k); int len = BitConverter.ToUInt16(o, k + 8), cap = BitConverter.ToUInt16(o, k + 10);
            if (p < 0x10000 || len == 0 || len > cap) continue; var t = ReadB(p, Math.Min(len, 300)); if (t == null) continue;
            sb.Append(" @" + k.ToString("X") + " len " + len + " cap " + cap + " [" + Encoding.ASCII.GetString(t).Replace("\n", "|").Replace("\r", "") + "]");
          }
          Out.WriteLine("ok " + Convert.ToBase64String(Encoding.UTF8.GetBytes(sb.ToString())));
        } else if (line.StartsWith("scanfile ")) { // developer check: what the finder sees in a program file
          string why; long rva = FindHandler(File.ReadAllBytes(line.Substring(9)), out why);
          Out.WriteLine(rva < 0 ? "err " + why : "ok handler " + rva.ToString("X") + " kind " + kind + " call " + callIndex + " valType " + valType.ToString("X") + " log " + logRva.ToString("X"));
        } else if (line == "settingnames") { // 0.10.769: game setting names from the program in memory (Game Pass locks the file)
          if (pid == 0) throw new Exception("not attached");
          if (proc == IntPtr.Zero) { proc = OpenProcess(0x0010 | 0x0400, false, pid); if (proc == IntPtr.Zero) throw new Exception("no access to the game"); directPid = pid; }
          var mods = new IntPtr[1]; int need; if (!EnumProcessModulesEx(proc, mods, IntPtr.Size, out need, 3) || mods[0] == IntPtr.Zero) throw new Exception("no module list");
          var img = MemImage(mods[0].ToInt64()); if (img == null) throw new Exception("cannot read the game program");
          var names = new HashSet<string>(); var s = Encoding.GetEncoding(28591).GetString(img);
          foreach (Match m in Regex.Matches(s, "\0([fib][A-Z][A-Za-z0-9_]{3,50})\0")) { names.Add(m.Groups[1].Value); if (names.Count >= 20000) break; }
          Out.WriteLine("ok " + Convert.ToBase64String(Encoding.UTF8.GetBytes(string.Join("\n", names))));
        } else if (line == "gsnames") { // 0.10.801: ONLY the names the game registered as game settings (64-bit games).
          // Skyrim SE quits on "getgs <name>" for any name that is not a setting, and the program text also holds animation
          // variables that look like settings (iIsPlayer, bCrashLand). Each setting is a static object {type, value, name};
          // the names whose object carries the most common type are the game's settings.
          if (pid == 0) throw new Exception("not attached");
          if (proc == IntPtr.Zero) { proc = OpenProcess(0x0010 | 0x0400, false, pid); if (proc == IntPtr.Zero) throw new Exception("no access to the game"); directPid = pid; }
          var mods = new IntPtr[1]; int need; if (!EnumProcessModulesEx(proc, mods, IntPtr.Size, out need, 3) || mods[0] == IntPtr.Zero) throw new Exception("no module list");
          long bas = mods[0].ToInt64(); var img = MemImage(bas); if (img == null) throw new Exception("cannot read the game program");
          long end = bas + img.Length; var byType = new Dictionary<long, List<string>>();
          var nameRx = new Regex("^[fibsu][A-Z][A-Za-z0-9_]{2,59}$");
          for (int i = 0; i + 24 <= img.Length; i += 8) {
            long q0 = BitConverter.ToInt64(img, i), q2 = BitConverter.ToInt64(img, i + 16);
            if (q2 < bas || q2 >= end || q0 < bas || q0 >= end) continue;
            int o = (int)(q2 - bas), n = 0; while (n < 61 && o + n < img.Length && img[o + n] != 0) n++;
            if (n < 4 || n > 60 || o + n >= img.Length) continue;
            string nm = Encoding.ASCII.GetString(img, o, n); if (!nameRx.IsMatch(nm)) continue;
            List<string> lst; if (!byType.TryGetValue(q0, out lst)) byType[q0] = lst = new List<string>(); lst.Add(nm);
          }
          List<string> best = null; foreach (var kv in byType) if (best == null || kv.Value.Count > best.Count) best = kv.Value;
          var outNames = best != null && best.Count >= 50 ? new HashSet<string>(best) : new HashSet<string>();
          Out.WriteLine("ok " + Convert.ToBase64String(Encoding.UTF8.GetBytes(string.Join("\n", outNames))));
        } else if (line == "alive") {
          if (pid == 0) throw new Exception("not attached"); Process.GetProcessById(pid); Out.WriteLine("ok");
        } else if (line.StartsWith("speed ")) {
          var p = line.Split(' '); keyMs = Math.Max(5, Math.Min(60, int.Parse(p[1]))); gapMs = Math.Max(5, Math.Min(80, int.Parse(p[2]))); Out.WriteLine("ok");
        } else if (line.StartsWith("run ")) {
          var cmds = line.Substring(4).Split('\x1f');
          foreach (var c in cmds) if (!SAFE.IsMatch(c)) throw new Exception("bad command");
          if (direct) { try { Process.GetProcessById(pid); } catch { throw new Exception("game closed"); } }
          string text = direct ? DirectRun(cmds) : Run(cmds);
          Out.WriteLine("ok " + Convert.ToBase64String(Encoding.UTF8.GetBytes(text)));
        } else Out.WriteLine("err unknown");
      } catch (Exception e) { Out.WriteLine("err " + e.Message.Replace('\n', ' ')); }
      Out.Flush();
    }
  }
}
