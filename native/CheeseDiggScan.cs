// CheeseDiggScan (0.10.590, experiment "Find a value"): finds where a running single-player game keeps a number the
// player can see (gold, health, ammo...), by searching the game's memory for the value and narrowing down as it changes.
// First-party code, no third-party parts. It reads the process, and writes ONLY to the addresses it found, which are
// always in ordinary writable data pages (never code). Nothing is injected. What it finds lasts until the game closes.
//   stdin (one command per line)            stdout (one JSON line per command)
//   open <pid>                              {"ok":true,"name":"Game.exe","bits":64}
//   first <value>                           {"ok":true,"count":N,"truncated":false}
//   next <value>                            {"ok":true,"count":N}
//   list                                    {"ok":true,"count":N,"items":[{"type":"i32","value":"100"},...]}   (first 20)
//   set <value>                             {"ok":true,"written":N}          (every place left, max 50)
//   hold <value> | hold off                 {"ok":true,"holding":true}       (rewritten 10 times a second, max 50 places)
//   reset                                   {"ok":true}
// A typed whole number matches int32, and float/double values that show as that number (within 0.5). A typed decimal
// matches float/double within 0.01. Exits when stdin closes; a held value simply stops being rewritten.
using System; using System.Collections.Generic; using System.Diagnostics; using System.Globalization; using System.Runtime.InteropServices; using System.Text; using System.Threading;
static partial class CheeseDiggScan {
 [StructLayout(LayoutKind.Sequential)] struct MBI { public IntPtr BaseAddress, AllocationBase; public uint AllocationProtect; public IntPtr RegionSize; public uint State, Protect, Type; }
 [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
 [DllImport("kernel32.dll")] static extern IntPtr VirtualQueryEx(IntPtr h, IntPtr address, out MBI info, IntPtr size);
 [DllImport("kernel32.dll")] static extern bool ReadProcessMemory(IntPtr h, IntPtr address, byte[] buffer, IntPtr size, out IntPtr read);
 [DllImport("kernel32.dll")] static extern bool WriteProcessMemory(IntPtr h, IntPtr address, byte[] buffer, IntPtr size, out IntPtr written);
 [DllImport("kernel32.dll")] static extern bool IsWow64Process(IntPtr h, out bool wow);
 const int MAX = 6000000, MAX_WRITE = 5; const long MAX_REGION = 512L * 1024 * 1024;
 struct Hit { public long A; public byte T; public double L; }   // T: 0 int32, 1 float, 2 double; L: value at the last look
 static IntPtr handle = IntPtr.Zero; static Process proc; static List<Hit> hits = null; static bool truncated; static readonly object gate = new object();
 static volatile bool holding; static double holdValue; static Thread holdThread;
 class Slot { public List<Hit> H; public bool Hold; public double V; public string Path, Mod; public long Off; public long[] Offs; public byte Pt; }
 static readonly Dictionary<string, Slot> slots = new Dictionary<string, Slot>();
 static readonly System.Text.RegularExpressions.Regex SLOT = new System.Text.RegularExpressions.Regex("^s[0-9]{1,2}$");
 static readonly Dictionary<long, byte[]> orig = new Dictionary<long, byte[]>(), mine = new Dictionary<long, byte[]>();   // what was there before CheeseDigg wrote, and what it wrote
 static string J(string s) { var b = new StringBuilder(); foreach (char c in s) { if (c == '"' || c == '\\') b.Append('\\').Append(c); else if (c < 32) b.Append(' '); else b.Append(c); } return b.ToString(); }
 static string Err(string m) { return "{\"ok\":false,\"error\":\"" + J(m) + "\"}"; }
 static bool Alive() { try { return proc != null && !proc.HasExited; } catch { return false; } }
 static bool Writable(MBI m) { if (m.State != 0x1000) return false; uint p = m.Protect; if ((p & 0x100) != 0 || (p & 0x01) != 0) return false; p &= 0xFF; return p == 0x04 || p == 0x08 || p == 0x40 || p == 0x80; }
 static bool Parse(string s, out double v, out bool whole) { whole = s.IndexOf('.') < 0 && s.IndexOf(',') < 0; return double.TryParse(s.Replace(',', '.'), NumberStyles.Float, CultureInfo.InvariantCulture, out v) && !double.IsNaN(v) && !double.IsInfinity(v) && Math.Abs(v) < 1e15; }
 static bool Match(byte t, byte[] b, int o, double v, bool whole) {
  if (t == 0) return whole && v >= int.MinValue && v <= int.MaxValue && BitConverter.ToInt32(b, o) == (int)v;
  double x = t == 1 ? BitConverter.ToSingle(b, o) : BitConverter.ToDouble(b, o); if (double.IsNaN(x) || double.IsInfinity(x)) return false;
  if (whole) { if (v == 0) return false; return Math.Abs(x - v) < 0.5 && Math.Abs(x) > 1e-6; }   // zero as a float matches too much to be useful
  return Math.Abs(x - v) < 0.01;
 }
 static string First(string s) {
  double v; bool whole; if (!Parse(s, out v, out whole)) return Err("Type a number.");
  var found = new List<Hit>(); bool cut = false; long address = 0, top = Environment.Is64BitProcess ? 0x7FFFFFFF0000L : 0x7FFF0000L; var buf = new byte[1 << 20]; MBI m;
  while (address < top && VirtualQueryEx(handle, new IntPtr(address), out m, new IntPtr(Marshal.SizeOf(typeof(MBI)))) != IntPtr.Zero) {
   long size = m.RegionSize.ToInt64(), start = m.BaseAddress.ToInt64(); if (size <= 0) break;
   if (Writable(m) && size <= MAX_REGION) {
    for (long off = 0; off < size && !cut; off += buf.Length) {
     int want = (int)Math.Min(buf.Length, size - off); IntPtr got; if (!ReadProcessMemory(handle, new IntPtr(start + off), buf, new IntPtr(want), out got)) continue; int n = (int)got.ToInt64();
     for (int i = 0; i + 4 <= n; i += 4) {
      if (Match(0, buf, i, v, whole)) found.Add(new Hit { A = start + off + i, T = 0, L = BitConverter.ToInt32(buf, i) });
      else if (Match(1, buf, i, v, whole)) found.Add(new Hit { A = start + off + i, T = 1, L = BitConverter.ToSingle(buf, i) });
      if ((i & 7) == 0 && i + 8 <= n && Match(2, buf, i, v, whole)) found.Add(new Hit { A = start + off + i, T = 2, L = BitConverter.ToDouble(buf, i) });
      if (found.Count >= MAX) { cut = true; break; }
     }
    }
   }
   address = start + size; if (cut) break;
  }
  if (!Alive()) return Err("The game closed.");
  lock (gate) { hits = found; truncated = cut; }
  return "{\"ok\":true,\"count\":" + found.Count + ",\"truncated\":" + (cut ? "true" : "false") + "}";
 }
 static string Next(string s) {
  double v; bool whole; if (!Parse(s, out v, out whole)) return Err("Type a number."); if (hits == null) return Err("Search first.");
  var keep = new List<Hit>(); var b = new byte[8]; IntPtr got;
  foreach (var h in hits) { int size = h.T == 2 ? 8 : 4; if (!ReadProcessMemory(handle, new IntPtr(h.A), b, new IntPtr(size), out got) || got.ToInt64() != size) continue; if (Match(h.T, b, 0, v, whole)) keep.Add(new Hit { A = h.A, T = h.T, L = Num(h.T, b) }); }
  if (!Alive()) return Err("The game closed.");
  if (whole && keep.Exists(h => h.T == 0)) keep = keep.FindAll(h => h.T == 0);   // games keep counts as whole numbers; a float that happens to match is usually something else
  lock (gate) { hits = keep; truncated = false; }
  return "{\"ok\":true,\"count\":" + keep.Count + "}";
 }
 static double Num(byte t, byte[] b) { return t == 0 ? BitConverter.ToInt32(b, 0) : t == 1 ? BitConverter.ToSingle(b, 0) : BitConverter.ToDouble(b, 0); }
 // keeps the places whose value went up / down / changed / stayed the same since the last look
 static string Compare(string how) {
  if (hits == null) return Err("Search first."); if (how != "up" && how != "down" && how != "changed" && how != "same") return Err("Unknown choice.");
  var keep = new List<Hit>(); var b = new byte[8]; IntPtr got; List<Hit> list; lock (gate) list = new List<Hit>(hits);
  foreach (var h in list) { int size = h.T == 2 ? 8 : 4; if (!ReadProcessMemory(handle, new IntPtr(h.A), b, new IntPtr(size), out got) || got.ToInt64() != size) continue; double now = Num(h.T, b); if (double.IsNaN(now) || double.IsInfinity(now)) continue;
   bool ok = how == "up" ? now > h.L : how == "down" ? now < h.L : how == "changed" ? now != h.L : now == h.L; if (ok) keep.Add(new Hit { A = h.A, T = h.T, L = now }); }
  if (!Alive()) return Err("The game closed.");
  lock (gate) { hits = keep; truncated = false; }
  return "{\"ok\":true,\"count\":" + keep.Count + "}";
 }
 static string Value(Hit h) { var b = new byte[8]; IntPtr got; int size = h.T == 2 ? 8 : 4; if (!ReadProcessMemory(handle, new IntPtr(h.A), b, new IntPtr(size), out got)) return "?"; return h.T == 0 ? BitConverter.ToInt32(b, 0).ToString(CultureInfo.InvariantCulture) : (h.T == 1 ? (double)BitConverter.ToSingle(b, 0) : BitConverter.ToDouble(b, 0)).ToString("0.###", CultureInfo.InvariantCulture); }
 static string ListHits() { if (hits == null) return Err("Search first."); var sb = new StringBuilder("{\"ok\":true,\"count\":" + hits.Count + ",\"items\":["); for (int i = 0; i < hits.Count && i < 20; i++) { if (i > 0) sb.Append(','); sb.Append("{\"type\":\"" + (hits[i].T == 0 ? "i32" : hits[i].T == 1 ? "f32" : "f64") + "\",\"value\":\"" + J(Value(hits[i])) + "\"}"); } return sb.Append("]}").ToString(); }
 static int WriteAll(double v) { List<Hit> list; lock (gate) list = hits == null ? new List<Hit>() : new List<Hit>(hits); return WriteTo(list, v); }
 static int WriteTo(List<Hit> list, double v) { int n = 0; if (list.Count > MAX_WRITE) return -1;
  foreach (var h in list) { byte[] b = h.T == 0 ? BitConverter.GetBytes((int)Math.Max(int.MinValue, Math.Min(int.MaxValue, Math.Round(v)))) : h.T == 1 ? BitConverter.GetBytes((float)v) : BitConverter.GetBytes(v); IntPtr w; MBI m;
   if (VirtualQueryEx(handle, new IntPtr(h.A), out m, new IntPtr(Marshal.SizeOf(typeof(MBI)))) == IntPtr.Zero || !Writable(m)) continue;           // still ordinary writable data
   bool known; lock (gate) known = orig.ContainsKey(h.A); /* audit 2026-12-04: read under the lock (the hold thread and undo run at the same time) */
   if (!known) { var o = new byte[b.Length]; IntPtr r; if (!ReadProcessMemory(handle, new IntPtr(h.A), o, new IntPtr(b.Length), out r) || r.ToInt64() != b.Length) continue; lock (gate) orig[h.A] = o; }
   if (WriteProcessMemory(handle, new IntPtr(h.A), b, new IntPtr(b.Length), out w) && w.ToInt64() == b.Length) { n++; lock (gate) mine[h.A] = b; } }
  return n; }
 static bool AnyHold() { if (holding) return true; lock (gate) foreach (var s in slots.Values) if (s.Hold) return true; return false; }
 static void HoldLoop() { while (AnyHold()) { try { if (!Alive()) { holding = false; lock (gate) foreach (var s in slots.Values) s.Hold = false; break; } if (holding) WriteAll(holdValue); List<Slot> list; lock (gate) list = new List<Slot>(slots.Values); foreach (var s in list) if (s.Hold) WriteTo(SlotHits(s), s.V); } catch { } Thread.Sleep(100); } holdThread = null; if (AnyHold()) EnsureHold(); /* a hold set just as the loop ended is not lost */ }
 static void EnsureHold() { if (holdThread == null || !holdThread.IsAlive) { holdThread = new Thread(HoldLoop) { IsBackground = true }; holdThread.Start(); } }
 // puts back the original bytes of these places where the value is still what CheeseDigg wrote
 static int[] UndoTo(List<Hit> only) { int back = 0, changed = 0; List<KeyValuePair<long, byte[]>> list; lock (gate) list = new List<KeyValuePair<long, byte[]>>(orig); var want = only == null ? null : new HashSet<long>(only.ConvertAll(h => h.A));
  foreach (var kv in list) { if (want != null && !want.Contains(kv.Key)) continue; byte[] mineB; lock (gate) mine.TryGetValue(kv.Key, out mineB); var cur = new byte[kv.Value.Length]; IntPtr r, w; if (mineB == null || !ReadProcessMemory(handle, new IntPtr(kv.Key), cur, new IntPtr(cur.Length), out r)) continue; bool same = true; for (int i = 0; i < cur.Length && i < mineB.Length; i++) if (cur[i] != mineB[i]) same = false; /* a place written with two sizes: compare what both have */ if (!same) changed++; else if (WriteProcessMemory(handle, new IntPtr(kv.Key), kv.Value, new IntPtr(kv.Value.Length), out w)) back++; lock (gate) { orig.Remove(kv.Key); mine.Remove(kv.Key); } }
  return new[] { back, changed }; }
 static string Run(string line) {
  var p = line.Trim().Split(new[] { ' ' }, 2, StringSplitOptions.RemoveEmptyEntries); if (p.Length == 0) return "{\"ok\":true}"; string c = p[0], a = p.Length > 1 ? p[1].Trim() : "";
  if (c == "open") { int pid; if (!int.TryParse(a, out pid) || pid <= 4) return Err("Bad process."); if (handle != IntPtr.Zero) return Err("Already connected."); lock (gate) { orig.Clear(); mine.Clear(); slots.Clear(); } /* only a real new connection forgets the undo list */
   try { proc = Process.GetProcessById(pid); } catch { return Err("The game is not running."); }
   handle = OpenProcess(0x0400 | 0x0010 | 0x0020 | 0x0008, false, pid); if (handle == IntPtr.Zero) return Err("Windows did not allow CheeseDigg to read this game (it may be protected).");
   bool wow = false; IsWow64Process(handle, out wow); is32 = wow; moduleBase.Clear(); string name = "game"; try { name = proc.ProcessName + ".exe"; } catch { } return "{\"ok\":true,\"name\":\"" + J(name) + "\",\"bits\":" + (wow ? 32 : 64) + "}"; }
  if (handle == IntPtr.Zero) return Err("Connect to a game first."); if (!Alive()) return Err("The game closed.");
  { var pr = RunPaths(c, a); if (pr != null) return pr; }
  if (c == "first") return First(a); if (c == "next") return Next(a); if (c == "list") return ListHits(); if (c == "cmp") return Compare(a);
  if (c == "undo") { holding = false; List<Hit> cur; lock (gate) cur = hits == null ? new List<Hit>() : new List<Hit>(hits); Thread.Sleep(150); var u = UndoTo(cur); return "{\"ok\":true,\"restored\":" + u[0] + ",\"changed\":" + u[1] + "}"; }
  // the session list of found values
  if (c == "save") { if (!SLOT.IsMatch(a)) return Err("Bad name."); List<Hit> cur; lock (gate) cur = hits == null ? null : new List<Hit>(hits); if (cur == null || cur.Count == 0) return Err("Nothing found yet."); if (cur.Count > MAX_WRITE) return Err("Too many places are left. Narrow it down first."); if (slots.Count >= 20 && !slots.ContainsKey(a)) return Err("Your list is full (20). Remove one first.");
   var s = new Slot { H = cur }; if (holding) { s.Hold = true; s.V = holdValue; holding = false; } lock (gate) { slots[a] = s; hits = null; truncated = false; } if (s.Hold) EnsureHold(); return "{\"ok\":true}"; }
  if (c == "slots") { var sb = new StringBuilder("{\"ok\":true,\"slots\":["); bool firstOne = true; List<KeyValuePair<string, Slot>> list; lock (gate) list = new List<KeyValuePair<string, Slot>>(slots); foreach (var kv in list) { if (!firstOne) sb.Append(','); firstOne = false; sb.Append("{\"id\":\"" + kv.Key + "\",\"value\":\"" + J(SlotHits(kv.Value).Count > 0 ? Value(SlotHits(kv.Value)[0]) : "?") + "\",\"holding\":" + (kv.Value.Hold ? "true" : "false") + ",\"places\":" + kv.Value.H.Count + ",\"path\":" + (kv.Value.Path != null ? "true" : "false") + ",\"type\":\"" + TypeName(kv.Value.Path != null ? kv.Value.Pt : (kv.Value.H.Count > 0 ? kv.Value.H[0].T : (byte)0)) + "\"}"); } return sb.Append("]}").ToString(); }
  if (c == "sset" || c == "shold" || c == "sundo" || c == "sdrop") { var q = a.Split(new[] { ' ' }, 2, StringSplitOptions.RemoveEmptyEntries); Slot s; lock (gate) slots.TryGetValue(q.Length > 0 ? q[0] : "", out s); if (s == null) return Err("That value is no longer in your list.");
   if (c == "sdrop") { lock (gate) slots.Remove(q[0]); return "{\"ok\":true}"; }
   if (c == "sundo") { s.Hold = false; Thread.Sleep(150); var u = UndoTo(SlotHits(s)); return "{\"ok\":true,\"restored\":" + u[0] + ",\"changed\":" + u[1] + "}"; }
   if (c == "shold" && q.Length > 1 && q[1] == "off") { s.Hold = false; return "{\"ok\":true}"; }
   double v; bool wh; if (q.Length < 2 || !Parse(q[1], out v, out wh)) return Err("Type a number.");
   if (c == "sset") { int n = WriteTo(SlotHits(s), v); if (n == 0 && s.Path != null) return Err("The saved place does not lead to a value right now (load your save first)."); return "{\"ok\":true,\"written\":" + n + "}"; }
   s.V = v; s.Hold = true; EnsureHold(); return "{\"ok\":true}"; }
  if (c == "reset") { holding = false; lock (gate) { hits = null; truncated = false; } return "{\"ok\":true}"; }
  if (c == "set") { double v; bool w; if (!Parse(a, out v, out w)) return Err("Type a number."); if (hits == null || hits.Count == 0) return Err("Nothing found yet."); int n = WriteAll(v); if (n < 0) return Err("Too many places are left. Narrow it down first."); return "{\"ok\":true,\"written\":" + n + "}"; }
  if (c == "hold") { if (a == "off") { holding = false; return "{\"ok\":true,\"holding\":false}"; } double v; bool w; if (!Parse(a, out v, out w)) return Err("Type a number."); if (hits == null || hits.Count == 0) return Err("Nothing found yet."); if (hits.Count > MAX_WRITE) return Err("Too many places are left. Narrow it down first.");
   holdValue = v; holding = true; EnsureHold(); return "{\"ok\":true,\"holding\":true}"; }
  return Err("Unknown command.");
 }
 static void Main() { Console.OutputEncoding = new UTF8Encoding(false); string line; while ((line = Console.ReadLine()) != null) { string r; try { r = Run(line); } catch (Exception e) { r = Err(e.Message); } Console.Out.WriteLine(r); Console.Out.Flush(); } holding = false; if (handle != IntPtr.Zero) CloseHandle(handle); }
}
