// CheeseDigg Clickteam bridge (first-party). Reads and writes values of a running Multimedia Fusion 2 / Clickteam Fusion 2.5
// game from outside (no injection, no game files changed). The game's object layout is found at run time by checks on the
// game's own memory, not by fixed addresses. Paths:
//   o:<object name>:<n>:<0-25>  alterable value A..Z of the n-th object with that name
//   c:<object name>:<n>         value of the n-th counter with that name
//   g:<index>                   global value
// Protocol: one JSON line {action, value} in, one JSON line {ok, data|error} out.
using System; using System.Collections.Generic; using System.Diagnostics; using System.Linq; using System.Runtime.InteropServices;
using System.Text; using System.Threading; using System.Web.Script.Serialization;

static class ClickteamBridge {
 [DllImport("kernel32")] static extern IntPtr OpenProcess(int a, bool b, int pid);
 [DllImport("kernel32")] static extern bool ReadProcessMemory(IntPtr h, IntPtr addr, byte[] buf, int size, out int read);
 [DllImport("kernel32")] static extern bool WriteProcessMemory(IntPtr h, IntPtr addr, byte[] buf, int size, out int written);
 [DllImport("kernel32")] static extern int VirtualQueryEx(IntPtr h, IntPtr addr, out MBI mbi, int len);
 [DllImport("kernel32")] static extern bool GetExitCodeProcess(IntPtr h, out int code);
 [DllImport("kernel32")] static extern bool IsWow64Process(IntPtr h, out bool wow);
 [StructLayout(LayoutKind.Sequential)] struct MBI { public IntPtr Base, AllocBase; public uint AllocProt; public IntPtr Size; public uint State, Protect, Type; }

 static IntPtr H = IntPtr.Zero; static int Pid; static readonly object Gate = new object();
 static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 64 * 1024 * 1024 };

 // ---- memory ----
 static byte[] Read(long a, int n) { var b = new byte[n]; int r; if (a < 0x10000 || a > 0xFFFFFFFFL) return null; return ReadProcessMemory(H, (IntPtr)a, b, n, out r) && r == n ? b : null; }
 static uint U32(long a) { var b = Read(a, 4); return b == null ? 0 : BitConverter.ToUInt32(b, 0); }
 static bool Write(long a, byte[] v) { int w; return WriteProcessMemory(H, (IntPtr)a, v, v.Length, out w) && w == v.Length; }
 static bool Alive() { int c; return H != IntPtr.Zero && GetExitCodeProcess(H, out c) && c == 259; }
 static IEnumerable<KeyValuePair<long, byte[]>> Regions() {
  long a = 0x10000; MBI m;
  while (a < 0xFFFF0000L && VirtualQueryEx(H, (IntPtr)a, out m, Marshal.SizeOf(typeof(MBI))) != 0) {
   long sz = (long)m.Size; if (sz <= 0) break;
   if (m.State == 0x1000 && m.Type == 0x20000 && (m.Protect & 0x701) == 0 && (m.Protect & 0x44) != 0 && sz < 512L * 1024 * 1024) {
    var b = new byte[sz]; int r; if (ReadProcessMemory(H, m.Base, b, (int)sz, out r) && r > 0) yield return new KeyValuePair<long, byte[]>((long)m.Base, b);
   }
   a = (long)m.Base + sz;
  }
 }

 // ---- layout found at run time ----
 static long RH;            // run header
 static long ListPtrField = -1; static int ListStride = 8; // run-header field holding the object list
 static int NameOff = -1; static bool Unicode;            // object name inside the object info (oil)
 static int AltOff = -1;    // pointer to 26 alterable values inside an active object
 static int CounterOff = -1;// counter value (a 16-byte CValue followed by min, max) inside a counter object
 static long GlobalsPtrAt = -1, GlobalsCountAt = -1;       // inside the application object
 static List<long> Objects = new List<long>(); static long ObjectsAt;
 static string Engine = "";

 static bool IsObj(long o) { var b = Read(o, 0x20); if (b == null) return false; return BitConverter.ToUInt32(b, 0xC) == (uint)o && BitConverter.ToUInt32(b, 8) == (uint)RH; }

 static void Discover() {
  // every object header points to itself (+0xC) and to its run header (+8); the run header with most objects is the game
  var groups = new Dictionary<uint, List<long>>();
  foreach (var r in Regions()) {
   var b = r.Value;
   for (int i = 0; i + 0x20 <= b.Length; i += 2) {
    uint me = (uint)(r.Key + i); if (BitConverter.ToUInt32(b, i + 0xC) != me) continue;
    uint rh = BitConverter.ToUInt32(b, i + 8); if (rh < 0x10000) continue;
    int size = BitConverter.ToInt32(b, i + 4); short num = BitConverter.ToInt16(b, i); uint oil = BitConverter.ToUInt32(b, i + 0x1C);
    if (size < 0x40 || size > 0x10000 || num < 0 || oil < 0x10000) continue;
    List<long> l; if (!groups.TryGetValue(rh, out l)) groups[rh] = l = new List<long>(); l.Add(me);
   }
  }
  var best = groups.OrderByDescending(g => g.Value.Count).FirstOrDefault();
  if (best.Value == null || best.Value.Count < 3) throw new Exception("The game's objects were not found. Load into the game and try again.");
  // the real run header points back to... (the group must point to readable memory)
  RH = best.Key; var objs = best.Value.Where(IsObj).ToList();
  FindList(objs); FindName(objs); FindAlt(objs); FindCounter(objs); FindGlobals();
  Refresh(true);
 }

 static void FindList(List<long> objs) {
  var known = new HashSet<uint>(objs.Select(o => (uint)o)); var rh = Read(RH, 0x4000) ?? Read(RH, 0x1000); if (rh == null) return;
  int bestHits = 0;
  for (int f = 0; f + 4 <= rh.Length; f += 4) {
   uint p = BitConverter.ToUInt32(rh, f); if (p < 0x10000) continue;
   foreach (int stride in new[] { 8, 4, 16 }) {
    int n = Math.Min(objs.Count * 3 + 64, 20000); var arr = Read(p, n * stride); if (arr == null) { arr = Read(p, 64 * stride); if (arr == null) continue; n = 64; }
    int hits = 0; for (int k = 0; k < n; k++) if (known.Contains(BitConverter.ToUInt32(arr, k * stride))) hits++;
    if (hits > bestHits) { bestHits = hits; ListPtrField = f; ListStride = stride; }
   }
  }
  if (bestHits < objs.Count / 2) ListPtrField = -1; // fall back to memory scans
 }

 static string NameAt(long oil) {
  if (NameOff < 0) return null; var b = Read(oil + NameOff, 64); if (b == null) return null;
  return Unicode ? StrW(b, 0, 32) : StrA(b, 0, 64);
 }
 static string StrA(byte[] b, int at, int max) { int n = 0; while (n < max && at + n < b.Length && b[at + n] != 0) { if (b[at + n] < 0x20) return null; n++; } if (n < 1 || n >= max) return null; return Ansi.GetString(b, at, n); }
  static readonly Encoding Ansi = MakeAnsi();
  static Encoding MakeAnsi() { try { return Encoding.GetEncoding(1252); } catch { return Encoding.GetEncoding(28591); } }
 static string StrW(byte[] b, int at, int max) { int n = 0; while (n < max && at + n * 2 + 1 < b.Length) { char c = (char)BitConverter.ToUInt16(b, at + n * 2); if (c == 0) break; if (c < 0x20) return null; n++; } if (n < 1 || n >= max) return null; return Encoding.Unicode.GetString(b, at, n * 2); }
 static bool Printable(string s) { return s != null && s.Length >= 2 && s.Count(char.IsLetter) >= 2 && s.Count(c => c >= 0x20 && c < 0x7F) * 10 >= s.Length * 9; }

 static void FindName(List<long> objs) {
  var oils = objs.Select(o => (long)U32(o + 0x1C)).Distinct().Take(400).ToList(); int bestScore = 0; var names = new HashSet<string>();
  for (int off = 0x20; off <= 0xA0; off++) foreach (bool w in new[] { false, true }) {
   if (w && (off & 1) == 1) continue; int score = 0;
   foreach (var oil in oils) { var b = Read(oil + off, 64); if (b == null) continue; if (!w) { var pb = Read(oil + off - 1, 1); if (pb != null && pb[0] >= 0x20 && pb[0] < 0x7F) continue; } var s = w ? StrW(b, 0, 32) : StrA(b, 0, 64); if (Printable(s) && names.Add(s)) score++; } names.Clear();
   if (score > bestScore) { bestScore = score; NameOff = off; Unicode = w; }
  }
  if (bestScore < oils.Count / 2) NameOff = -1;
 }

 static bool ValuesOk(long p, int n) { var t = Read(p, n * 16); if (t == null) return false; for (int k = 0; k < n; k++) { uint ty = BitConverter.ToUInt32(t, k * 16); if (ty > 2) return false; if (ty == 2) { double d = BitConverter.ToDouble(t, k * 16 + 8); if (double.IsNaN(d) || Math.Abs(d) > 1e15) return false; } } return true; }

 static void FindAlt(List<long> objs) {
  var actives = objs.Where(o => { var b = Read(o, 0x1A); return b != null && BitConverter.ToInt16(b, 0x18) == 2; }).Take(200).ToList();
  if (actives.Count == 0) actives = objs.Take(200).ToList();
  var score = new Dictionary<int, int>();
  foreach (var o in actives) { int size = BitConverter.ToInt32(Read(o, 8) ?? new byte[8], 4); var b = Read(o, Math.Min(Math.Max(size, 0x100), 0x800)); if (b == null) continue;
   for (int off = 0x20; off + 4 <= b.Length; off += 2) { uint p = BitConverter.ToUInt32(b, off); if (p < 0x10000 || p == (uint)o) continue; if (ValuesOk(p, 26)) { int c; score.TryGetValue(off, out c); score[off] = c + 1; } } }
  if (score.Count > 0) { var b = score.OrderByDescending(k => k.Value).ThenBy(k => k.Key).First(); if (b.Value >= Math.Max(1, actives.Count / 3)) AltOff = b.Key; }
 }

 // A counter keeps: int minimum (off), int maximum (off+4), its value stored bit-inverted (off+0x10, ~value), and the minimum
 // and maximum again as doubles (off+0x20, off+0x28). All of these must agree before a place counts as the counter's value.
 // Found on MMF2 build 253 (Treasure Adventure Game): writing ~500 there showed 0500 on the game's own counter.
 static bool CounterAt(byte[] b, int off) {
  if (off + 0x30 > b.Length) return false; int mn = BitConverter.ToInt32(b, off), mx = BitConverter.ToInt32(b, off + 4);
  if (mn >= mx || mn < -1000000000 || mx > 1000000000) return false;
  if (BitConverter.ToDouble(b, off + 0x20) != mn || BitConverter.ToDouble(b, off + 0x28) != mx) return false;
  int v = ~BitConverter.ToInt32(b, off + 0x10); return v >= mn && v <= mx;
 }
 static void FindCounter(List<long> objs) {
  var cs = objs.Where(o => { var b = Read(o, 0x1A); return b != null && BitConverter.ToInt16(b, 0x18) == 7; }).Take(100).ToList(); if (cs.Count == 0) return;
  var score = new Dictionary<int, int>();
  foreach (var o in cs) { var b = Read(o, 0x400); if (b == null) continue; for (int off = 0x40; off + 0x30 <= b.Length; off += 2) if (CounterAt(b, off)) { int c; score.TryGetValue(off, out c); score[off] = c + 1; } }
  if (score.Count > 0) CounterOff = score.OrderByDescending(k => k.Value).ThenBy(k => k.Key).First().Key;
 }

 static void FindGlobals() {
  // the application object (run header +0x18 in MMF2) keeps a count and a pointer to that many global values
  foreach (int at in new[] { 0x18, 0x14, 0x1C, 0x10, 0x20 }) {
   long app = U32(RH + at); var b = Read(app, 0x1000); if (b == null) continue;
   for (int f = 0; f + 8 <= b.Length; f += 4) {
    int n = BitConverter.ToInt32(b, f); if (n < 1 || n > 2000) continue;
    // count, then the pointer; the list holds exactly that many values (the slot after it is not a value)
    int g = f + 4; uint p = BitConverter.ToUInt32(b, g); if (p < 0x10000 || (p & 7) != 0) continue;
    if (ValuesOk(p, n) && !ValuesOk(p + n * 16L, 1)) GlobalCands.Add((app + g).ToString("X8") + " n=" + n + " +" + f.ToString("X"));
    if (ValuesOk(p, n) && !ValuesOk(p + n * 16L, 1) && GlobalsPtrAt < 0) { GlobalsPtrAt = app + g; GlobalsCountAt = app + f; }
   }
   if (GlobalsPtrAt >= 0) return;
  }
 }
 static List<string> GlobalCands = new List<string>();

 static DateTime Refreshed = DateTime.MinValue;
 static void Refresh(bool force) {
  if (!force && (DateTime.UtcNow - Refreshed).TotalMilliseconds < 400) return; Refreshed = DateTime.UtcNow;
  var list = new List<long>();
  if (ListPtrField >= 0) {
   long p = U32(RH + ListPtrField);
   if (p != 0) { for (int chunk = 0; chunk < 40; chunk++) { var arr = Read(p + chunk * 512L * ListStride, 512 * ListStride); if (arr == null) break; int found = 0; for (int k = 0; k < 512; k++) { long o = BitConverter.ToUInt32(arr, k * ListStride); if (o >= 0x10000 && IsObj(o)) { list.Add(o); found++; } } if (found == 0 && chunk > 0) break; } }
  }
  if (list.Count == 0) { // the list moved or was not found: scan for object headers again
   foreach (var r in Regions()) { var b = r.Value; for (int i = 0; i + 0x20 <= b.Length; i += 2) { uint me = (uint)(r.Key + i); if (BitConverter.ToUInt32(b, i + 0xC) == me && BitConverter.ToUInt32(b, i + 8) == (uint)RH) list.Add(me); } }
  }
  Objects = list.Distinct().ToList();
 }

 class Obj { public long Addr; public string Name; public int Type; public int Index; }
 static List<Obj> Named() {
  Refresh(false); var count = new Dictionary<string, int>(); var res = new List<Obj>();
  foreach (var o in Objects) { var h = Read(o, 0x20); if (h == null) continue; string n = NameAt(BitConverter.ToUInt32(h, 0x1C)); if (n == null) continue; int c; count.TryGetValue(n, out c); count[n] = c + 1;
   res.Add(new Obj { Addr = o, Name = n, Type = BitConverter.ToInt16(h, 0x18), Index = c }); }
  return res;
 }

 // ---- values ----
 class Place { public long At; public bool Dbl, Inv; }
 static Place Resolve(string path) {
  if (path.StartsWith("g:")) { int i; if (!int.TryParse(path.Substring(2), out i) || GlobalsPtrAt < 0) return null; int n = (int)U32(GlobalsCountAt); if (i < 0 || i >= n || n > 2000) return null; long p = U32(GlobalsPtrAt); return Cv(p + i * 16L); }
  var parts = path.Split(':'); if (parts.Length < 3) return null;
  string name = parts[1]; int idx; if (!int.TryParse(parts[2], out idx)) return null;
  var o = Named().FirstOrDefault(x => x.Name == name && x.Index == idx); if (o == null) return null;
  if (parts[0] == "o" && parts.Length == 4) { int v; if (!int.TryParse(parts[3], out v) || v < 0 || v > 25 || AltOff < 0) return null; long p = U32(o.Addr + AltOff); if (!ValuesOk(p, 26)) return null; return Cv(p + v * 16L); }
  if (parts[0] == "c" && parts.Length == 3) { if (CounterOff < 0 || o.Type != 7) return null; var b = Read(o.Addr + CounterOff, 0x30); if (b == null || !CounterAt(b, 0)) return null; return new Place { At = o.Addr + CounterOff + 0x10, Inv = true }; }
  return null;
 }
 static Place Cv(long at) { var b = Read(at, 16); if (b == null) return null; uint ty = BitConverter.ToUInt32(b, 0); if (ty != 0 && ty != 2) return null; return new Place { At = at + 8, Dbl = ty == 2 }; }
 static double? Get(Place p) { if (p == null) return null; var b = Read(p.At, 8); if (b == null) return null; return p.Dbl ? BitConverter.ToDouble(b, 0) : p.Inv ? ~BitConverter.ToInt32(b, 0) : BitConverter.ToInt32(b, 0); }
 static bool Set(Place p, double v) { if (p == null) return false; return Write(p.At, p.Dbl ? BitConverter.GetBytes(v) : BitConverter.GetBytes(p.Inv ? ~(int)Math.Round(v) : (int)Math.Round(v))); }

 // ---- tricks ----
 class Slot { public string Id, Path; public double Min, Max; }
 static Dictionary<string, Slot> Slots = new Dictionary<string, Slot>();
 static Dictionary<string, double> Held = new Dictionary<string, double>();
 class Orig { public long At; public byte[] Bytes; public byte[] Ours; }
 static Dictionary<string, Orig> Origs = new Dictionary<string, Orig>();

 static void HoldLoop() {
  while (true) {
   Thread.Sleep(30);
   lock (Gate) {
    if (!Alive()) continue;
    foreach (var kv in Held.ToList()) { Slot s; if (!Slots.TryGetValue(kv.Key, out s)) continue; try { var p = Resolve(s.Path); if (p == null) continue; Remember(kv.Key, p); var cur = Get(p); if (cur.HasValue && Math.Abs(cur.Value - kv.Value) > 1e-9) { Set(p, kv.Value); Ours(kv.Key, p); } } catch { } }
   }
  }
 }
 static void Remember(string id, Place p) { Orig o; if (Origs.TryGetValue(id, out o) && o.At == p.At) return; var b = Read(p.At, p.Dbl ? 8 : 4); if (b != null) Origs[id] = new Orig { At = p.At, Bytes = b }; }
 static void Ours(string id, Place p) { Orig o; if (Origs.TryGetValue(id, out o) && o.At == p.At) o.Ours = Read(p.At, p.Dbl ? 8 : 4); }
 static void Release(string id) {
  Held.Remove(id); Orig o; if (!Origs.TryGetValue(id, out o)) return; Origs.Remove(id);
  var cur = Read(o.At, o.Bytes.Length); if (cur != null && (o.Ours == null || cur.SequenceEqual(o.Ours))) Write(o.At, o.Bytes); // only where the value is still ours
 }

 static object State() {
  var values = new Dictionary<string, object>(); var controls = new Dictionary<string, object>();
  foreach (var s in Slots.Values) { var v = Get(Resolve(s.Path)); if (v.HasValue) values[s.Id] = v.Value; }
  foreach (var kv in Held) controls[kv.Key] = kv.Value;
  return new Dictionary<string, object> { { "connected", Alive() }, { "values", values }, { "controls", controls }, { "pid", Pid } };
 }

 static object Scan(int max) {
  var rows = new List<object>(); var seen = new HashSet<string>();
  var objs = Named();
  foreach (var o in objs) {
   if (o.Index != 0 || !seen.Add(o.Name)) continue;
   if (o.Type == 7 && CounterOff >= 0) { var p = Resolve("c:" + o.Name + ":0"); var v = Get(p); if (v.HasValue) { var row = (Dictionary<string, object>)Row("c:" + o.Name + ":0", "counter", o.Name, -1, v.Value, p.Dbl); var mm = Read(o.Addr + CounterOff, 8); if (mm != null) { row["min"] = BitConverter.ToInt32(mm, 0); row["max"] = BitConverter.ToInt32(mm, 4); } rows.Add(row); } }
   if (AltOff >= 0) { long ap = U32(o.Addr + AltOff); if (ValuesOk(ap, 26)) { var t = Read(ap, 26 * 16); for (int k = 0; k < 26; k++) { uint ty = BitConverter.ToUInt32(t, k * 16); if (ty == 1) continue; double v = ty == 2 ? BitConverter.ToDouble(t, k * 16 + 8) : BitConverter.ToInt32(t, k * 16 + 8); rows.Add(Row("o:" + o.Name + ":0:" + k, "alt", o.Name, k, v, ty == 2)); } } }
   if (rows.Count >= max) break;
  }
  if (GlobalsPtrAt >= 0) { int n = (int)U32(GlobalsCountAt); for (int i = 0; i < n && i < 500; i++) { var p = Resolve("g:" + i); var v = Get(p); if (v.HasValue) rows.Add(Row("g:" + i, "global", "", i, v.Value, p.Dbl)); } }
  return new Dictionary<string, object> { { "rows", rows.Take(max).ToList() }, { "objects", objs.Count } };
 }
 static object Row(string path, string kind, string obj, int index, double value, bool dbl) { return new Dictionary<string, object> { { "path", path }, { "kind", kind }, { "object", obj }, { "index", index }, { "value", value }, { "type", dbl ? "float" : "int" } }; }

 static object Diag() {
  var objs = Named(); var types = objs.GroupBy(o => o.Type).ToDictionary(g => g.Key.ToString(), g => (object)g.Count());
  return new Dictionary<string, object> { { "rh", RH.ToString("X8") }, { "list", ListPtrField }, { "stride", ListStride }, { "name", NameOff }, { "unicode", Unicode }, { "alt", AltOff }, { "counter", CounterOff }, { "globals", GlobalsPtrAt < 0 ? -1 : (int)U32(GlobalsCountAt) }, { "gcands", GlobalCands }, { "objects", objs.Count }, { "types", types }, { "names", objs.Where(o => o.Index == 0).Take(400).Select(o => o.Type + " " + o.Name).ToList() } };
 }

 static object Handle(string action, Dictionary<string, object> v) {
  if (action == "attach") {
   int pid = Convert.ToInt32(v["pid"]);
   if (pid != Pid || !Alive()) { if (H != IntPtr.Zero) H = IntPtr.Zero; H = OpenProcess(0x438, false, pid); if (H == IntPtr.Zero) throw new Exception("CheeseDigg could not open the game."); bool wow; IsWow64Process(H, out wow); if (!wow) throw new Exception("Only 32-bit Clickteam games are supported."); Pid = pid; RH = 0; }
   if (RH == 0 || !IsObj(Objects.FirstOrDefault())) Discover();
   Slots.Clear(); if (v.ContainsKey("slots")) foreach (var o in (System.Collections.ArrayList)v["slots"]) { var d = (Dictionary<string, object>)o; var s = new Slot { Id = (string)d["id"], Path = (string)d["path"], Min = Convert.ToDouble(d["min"]), Max = Convert.ToDouble(d["max"]) }; Slots[s.Id] = s; }
   foreach (var id in Held.Keys.ToList()) if (!Slots.ContainsKey(id)) Release(id);
   return State();
  }
  if (H == IntPtr.Zero) throw new Exception("Not connected");
  if (!Alive()) throw new Exception("The game closed.");
  switch (action) {
   case "status": return State();
   case "diag": return Diag();
   case "where": { // developer research: which object value or global holds these addresses
    var res = new List<object>(); var objs = Named(); long gp = GlobalsPtrAt < 0 ? 0 : U32(GlobalsPtrAt); int gn = GlobalsCountAt < 0 ? 0 : (int)U32(GlobalsCountAt);
    foreach (var x in (System.Collections.ArrayList)v["addrs"]) { long ad = Convert.ToInt64((string)x, 16); string w = null;
     if (gp != 0 && ad >= gp && ad < gp + gn * 16L) w = "g:" + ((ad - gp) / 16);
     foreach (var o in objs) { if (w != null) break; if (AltOff >= 0) { long ap = U32(o.Addr + AltOff); if (ad >= ap && ad < ap + 416) w = "o:" + o.Name + ":" + o.Index + ":" + ((ad - ap) / 16); } if (w == null && ad >= o.Addr && ad < o.Addr + 0x800) w = "in " + o.Name + "+" + (ad - o.Addr).ToString("X"); }
     res.Add((string)x + " " + (w ?? "?")); }
    return new Dictionary<string, object> { { "app", U32(RH + 0x18).ToString("X8") }, { "globals", gp.ToString("X8") + " n=" + gn }, { "hits", res } };
   }
   case "scan": return Scan(v != null && v.ContainsKey("max") ? Convert.ToInt32(v["max"]) : 12000);
   case "read": { var p = Resolve((string)v["path"]); var r = Get(p); if (!r.HasValue) throw new Exception("Value not found"); return r.Value; }
   case "control": {
    Slot s; if (!Slots.TryGetValue((string)v["id"], out s)) throw new Exception("Unknown trick");
    if (Convert.ToBoolean(v["enabled"])) { double val = Convert.ToDouble(v["value"]); if (double.IsNaN(val) || val < s.Min || val > s.Max) throw new Exception("Value out of range"); var p = Resolve(s.Path); if (p == null) throw new Exception("This value is not in the game right now."); Remember(s.Id, p); Set(p, val); Ours(s.Id, p); Held[s.Id] = val; }
    else Release(s.Id);
    return State();
   }
   case "restore": foreach (var id in Held.Keys.ToList()) Release(id); return State();
   case "detach": foreach (var id in Held.Keys.ToList()) Release(id); return true;
  }
  throw new Exception("Unknown request");
 }

 static void Main() {
  Console.InputEncoding = new UTF8Encoding(false); Console.OutputEncoding = new UTF8Encoding(false);
  new Thread(HoldLoop) { IsBackground = true }.Start();
  string line;
  while ((line = Console.ReadLine()) != null) {
   line = line.TrimStart('﻿'); if (line.Trim().Length == 0) continue; string outp;
   try {
    var req = Json.Deserialize<Dictionary<string, object>>(line); object data;
    lock (Gate) data = Handle((string)req["action"], req.ContainsKey("value") ? req["value"] as Dictionary<string, object> : null);
    outp = Json.Serialize(new Dictionary<string, object> { { "ok", true }, { "data", data } });
   } catch (Exception e) { outp = Json.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", e.Message } }); }
   Console.WriteLine(outp); Console.Out.Flush();
   if (line.Contains("\"detach\"")) { lock (Gate) { } }
  }
  lock (Gate) foreach (var id in Held.Keys.ToList()) Release(id);
 }
}
