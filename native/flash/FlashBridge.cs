// CheeseDigg Flash bridge (first-party). Reads and writes ActionScript 2 (AVM1) values of a running Flash game (Adobe AIR
// captive runtime or a Flash projector, 32-bit) from outside: no injection, no game files changed.
// Found on Adobe AIR 17 (Epic Battle Fantasy 3) and kept generic: every layout below is found at run time by checks on the
// game's own memory, never by fixed addresses.
//  - A timeline variable lives in a 16-byte "variable box" {vtable, flags, name, value}. The name is the variable's full
//    AVM1 path ("_level0/defs:gold") so it is the same in every session.
//  - A value is a 32-bit atom: low 3 bits = kind. 0 = whole number (value << 3), 1 = pointer+1 to an 8-byte double,
//    6 = object (pointer+6). Strings/booleans use other kinds and are never written.
//  - An object keeps a pointer to its property list: 12-byte records {value atom, flags, name string}.
// Paths: "<box name>" or "<box name>.<property>[.<property>]" e.g. "_level0/defs:player3.HP".
// Only whole numbers are written (as number atoms, which ActionScript 2 treats like any other Number), so nothing new has to
// be allocated in the game.
// Protocol: one JSON line {action, value} in, one JSON line {ok, data|error} out.
using System; using System.Collections.Generic; using System.Linq; using System.Runtime.InteropServices;
using System.Text; using System.Threading; using System.Web.Script.Serialization;

static class FlashBridge {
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
 // while a whole-memory pass runs, reads come from that pass's copy (thousands of small reads would be slow)
 static List<KeyValuePair<long, byte[]>> Snap; static long[] SnapAt;
 static byte[] Read(long a, int n) {
  if (a < 0x10000 || a > 0xFFFFFFFFL) return null;
  if (Snap != null) { int i = Array.BinarySearch(SnapAt, a); if (i < 0) i = ~i - 1; if (i >= 0) { var r0 = Snap[i]; long off = a - r0.Key; if (off >= 0 && off + n <= r0.Value.Length) { var c = new byte[n]; Buffer.BlockCopy(r0.Value, (int)off, c, 0, n); return c; } } return null; }
  var b = new byte[n]; int r; return ReadProcessMemory(H, (IntPtr)a, b, n, out r) && r == n ? b : null;
 }
 static void UseSnap(List<KeyValuePair<long, byte[]>> regs) { Snap = regs; SnapAt = regs == null ? null : regs.Select(x => x.Key).ToArray(); }
 static uint U32(long a) { var b = Read(a, 4); return b == null ? 0 : BitConverter.ToUInt32(b, 0); }
 static bool Write(long a, byte[] v) { int w; return WriteProcessMemory(H, (IntPtr)a, v, v.Length, out w) && w == v.Length; }
 static bool Alive() { int c; return H != IntPtr.Zero && GetExitCodeProcess(H, out c) && c == 259; }
 static IEnumerable<KeyValuePair<long, byte[]>> Regions() {
  long a = 0x10000; MBI m;
  while (a < 0xFFFF0000L && VirtualQueryEx(H, (IntPtr)a, out m, Marshal.SizeOf(typeof(MBI))) != 0) {
   long sz = (long)m.Size; if (sz <= 0) break;
   if (m.State == 0x1000 && m.Type != 0x1000000 && (m.Protect & 0x701) == 0 && (m.Protect & 0x44) != 0 && sz < 512L * 1024 * 1024) {
    var b = new byte[sz]; int r; if (ReadProcessMemory(H, m.Base, b, (int)sz, out r) && r > 0) yield return new KeyValuePair<long, byte[]>((long)m.Base, b);
   }
   a = (long)m.Base + sz;
  }
 }

 // ---- layout found at run time ----
 static uint StrVt, BoxVt;           // string object and variable box vtables
 static int StrText = -1, StrLen = -1; // offsets of the 8-bit text pointer and length inside a string object
 static int TableField = -1, RecStart = -1; // object: pointer to its property list; first record inside that list
 static Dictionary<string, long> Boxes = new Dictionary<string, long>(); static DateTime BoxesAt = DateTime.MinValue;
 static Dictionary<uint, string> NameCache = new Dictionary<uint, string>();

 static string Text(long p, int len) { if (len < 1 || len > 300) return null; var b = Read(p, len + 1); if (b == null || b[len] != 0) return null; for (int i = 0; i < len; i++) if (b[i] < 0x20 || b[i] > 0x7E) return null; return Encoding.ASCII.GetString(b, 0, len); }
 static string Str(uint o) {
  if (o < 0x10000 || StrText < 0) return null; string s; if (NameCache.TryGetValue(o, out s)) return s;
  var b = Read(o, 0x20); if (b == null || BitConverter.ToUInt32(b, 0) != StrVt) return null;
  int len = BitConverter.ToInt32(b, StrLen); uint t = BitConverter.ToUInt32(b, StrText);
  // some strings keep only their 16-bit text (the 8-bit copy is made on demand)
  s = t != 0 ? Text(t, len) : (StrWide >= 0 ? WText(BitConverter.ToUInt32(b, StrWide), len) : null);
  if (s != null && NameCache.Count < 200000) NameCache[o] = s; return s;
 }
 static int StrWide = -1;
 static string WText(long p, int len) { if (len < 1 || len > 300) return null; var b = Read(p, len * 2); if (b == null) return null; var cs = new char[len]; for (int i = 0; i < len; i++) { char c = (char)BitConverter.ToUInt16(b, i * 2); if (c < 0x20 || c > 0x7E) return null; cs[i] = c; } return new string(cs); }

 static void Discover() {
  NameCache.Clear(); Boxes.Clear(); StrText = -1; TableField = -1; TableMode = false; ListTables = false; ObjVts.Clear(); Roots = 0;
  // 1) string objects: {vtable, ...} with an 8-bit text pointer and its length; the vtable most such objects share wins
  var sw0 = System.Diagnostics.Stopwatch.StartNew(); Timing = ""; var votes = new Dictionary<string, int>(); var regs = Regions().ToList(); UseSnap(regs); Mark(sw0, "snapshot " + regs.Sum(r => (long)r.Value.Length) / 1048576 + "MB");
  // a game can use ActionScript 2, ActionScript 3 or both (a collection): each is looked for, one is enough
  try {
   Exception as2 = null; if (SkipAs2) as2 = new Exception("No ActionScript 2 in this game"); else { try { DiscoverIn(regs, votes); } catch (Exception e) { as2 = e; } } Mark(sw0, "as2");
   As2Ok = as2 == null; bool a3 = false; try { a3 = A3Discover(regs); } catch { A3On = false; } Mark(sw0, "as3");
   Discovered = As2Ok || a3; DiscoveredAt = DateTime.UtcNow;
   if (!Discovered) throw new Exception(A3.Count > 0 ? "CheeseDigg could not find this Flash game's values yet. Start playing (past the menu) and try again." : as2.Message);
  } finally { UseSnap(null); }
 }
 static string Timing = ""; static void Mark(System.Diagnostics.Stopwatch sw, string what) { Timing += what + " " + sw.ElapsedMilliseconds + "ms; "; }
 static bool As2Ok, Discovered, SkipAs2; static DateTime DiscoveredAt = DateTime.MinValue;
 static void DiscoverIn(List<KeyValuePair<long, byte[]>> regs, Dictionary<string, int> votes) {
  foreach (var r in regs) { var b = r.Value; for (int i = 0; i + 0x20 <= b.Length; i += 0x10) {
    uint vt = BitConverter.ToUInt32(b, i); if (vt < 0x10000) continue;
    // counted only for texts that are AVM1 variable paths ("_level0/..."), which every ActionScript 2 game has many of
    foreach (int tp in new[] { 0x14, 0x0C, 0x08, 0x10, 0x18 }) { int len = BitConverter.ToInt32(b, i + tp + 4); if (len < 8 || len > 300) continue; uint t = BitConverter.ToUInt32(b, i + tp); if (t < 0x10000) continue;
     var tb = Read(t, len + 1); if (tb == null || tb[len] != 0 || tb[0] != (byte)'_' || tb[1] != (byte)'l' || tb[2] != (byte)'e') continue; string s = Ascii(tb, 0, len); if (s == null || !s.StartsWith("_level")) continue;
     string k = vt.ToString("X8") + "/" + tp; int c; votes.TryGetValue(k, out c); votes[k] = c + 1; } } }
  if (votes.Count == 0) { DiscoverTables(regs); return; }
  var best = votes.OrderByDescending(x => x.Value).First(); var parts = best.Key.Split('/'); StrVt = Convert.ToUInt32(parts[0], 16); StrText = int.Parse(parts[1]); StrLen = StrText + 4;
  // where the same strings keep their 16-bit text
  var wv = new Dictionary<int, int>(); int seen = 0;
  foreach (var r in regs) { var b = r.Value; for (int i = 0; i + 0x20 <= b.Length && seen < 400; i += 0x10) { if (BitConverter.ToUInt32(b, i) != StrVt) continue; int len = BitConverter.ToInt32(b, i + StrLen); uint t = BitConverter.ToUInt32(b, i + StrText); if (t == 0 || len < 4 || len > 60) continue; var s0 = Text(t, len); if (s0 == null) continue; seen++;
    for (int w = 4; w < 0x20; w += 4) { if (w == StrText || w == StrLen) continue; var ws = WText(BitConverter.ToUInt32(b, i + w), len); if (ws == s0) { int c; wv.TryGetValue(w, out c); wv[w] = c + 1; } } } if (seen >= 400) break; }
  StrWide = wv.Count > 0 ? wv.OrderByDescending(x => x.Value).First().Key : -1;
  // 2) variable boxes: {vtable, flags, name atom (a string), value atom}; the name is an AVM1 path like "_level0/..."
  var bv = new Dictionary<uint, int>();
  foreach (var r in regs) { var b = r.Value; for (int i = 0; i + 16 <= b.Length; i += 8) { uint na = BitConverter.ToUInt32(b, i + 8); if ((na & 7) == 0 || na < 0x10000) continue;
    uint vt = BitConverter.ToUInt32(b, i); if (vt < 0x10000 || vt == StrVt) continue; string s = Str(na & ~7u); if (s == null || !s.StartsWith("_level")) continue; int c; bv.TryGetValue(vt, out c); bv[vt] = c + 1; } }
  if (bv.Count == 0) throw new Exception("No ActionScript 2 variables were found. This Flash game may use ActionScript 3, which isn't supported yet.");
  BoxVt = bv.OrderByDescending(x => x.Value).First().Key;
  LoadBoxes(regs);
  // older players make only a handful of "_level" names (the game's own values sit in property lists instead)
  if (Boxes.Count < 20) { ListTables = true; DiscoverTables(regs); return; }
  // 3) objects: find the field that points to the property list, and where its records start
  var votes2 = new Dictionary<string, int>();
  foreach (var o in Boxes.Values.Select(bx => U32(bx + 12)).Where(a => (a & 7) == 6).Select(a => (long)(a & ~7u)).Distinct().Take(300)) {
   var ob = Read(o, 0x40); if (ob == null) continue;
   for (int f = 4; f + 4 <= 0x40; f += 4) { uint t = BitConverter.ToUInt32(ob, f); if (t < 0x10000) continue; var tb = Read(t, 12 * 6 + 0x20); if (tb == null) continue;
    for (int k = 0; k <= 0x14; k += 4) { int good = 0; for (int n = 0; n < 6; n++) { uint nm = BitConverter.ToUInt32(tb, k + n * 12 + 8); if (Str(nm & ~7u) != null) good++; } if (good >= 4) { string key = f + "/" + k; int c; votes2.TryGetValue(key, out c); votes2[key] = c + 1; } } }
  }
  if (votes2.Count > 0) { var p2 = votes2.OrderByDescending(x => x.Value).First().Key.Split('/'); TableField = int.Parse(p2[0]); RecStart = int.Parse(p2[1]); }
  // the other naming style stays resolvable too (a Cheese built at another moment of the game may use it); its values are
  // only listed for games that need it
  ListTables = false; var keep = new Dictionary<string, long>(Boxes); var kd = Dups; uint bvt = BoxVt; int tf = TableField, rs = RecStart; uint svt = StrVt; int st = StrText, sl = StrLen, sw = StrWide;
  try { DiscoverTables(regs); } catch { TableMode = false; Boxes = keep; Dups = kd; BoxVt = bvt; TableField = tf; RecStart = rs; StrVt = svt; StrText = st; StrLen = sl; StrWide = sw; }
 }
 // ---- older Flash players (seen on Flash 11.3 / AIR 3.3, The Basement Collection): no "_level0/..." variable boxes. A movie
 // clip keeps its own variables in its property list like any object. Every AVM1 object has a "__proto__" property, which
 // finds the string layout, the property lists and the objects that own them. Top-level objects (not held by any other
 // object, e.g. the main timeline and named clips) become "boxes" named "#<anchor>:<variable>", where the anchor is one of
 // the object's own variable names that no other top-level object has, so the same object is found in every session.
 static bool TableMode, ListTables; static HashSet<uint> ObjVts = new HashSet<uint>();
 static List<long> FindWide(List<KeyValuePair<long, byte[]>> regs, string s) {
  var p = Encoding.Unicode.GetBytes(s + "\0"); var res = new List<long>();
  foreach (var r in regs) { var b = r.Value; for (int i = 0; i + p.Length <= b.Length && res.Count < 400; i += 2) { if (b[i] != p[0]) continue; int j = 1; while (j < p.Length && b[i + j] == p[j]) j++; if (j == p.Length) res.Add(r.Key + i); } }
  return res;
 }
 // a real object type's vtable lives inside a loaded program file (the Flash player), never in the heap
 static Dictionary<long, bool> ImageCache = new Dictionary<long, bool>();
 static bool InImage(uint a) { long page = a & ~0xFFFL; bool r; if (ImageCache.TryGetValue(page, out r)) return r; MBI m; r = VirtualQueryEx(H, (IntPtr)a, out m, Marshal.SizeOf(typeof(MBI))) != 0 && m.Type == 0x1000000 && m.State == 0x1000; ImageCache[page] = r; return r; }
 static List<long> FindDwords(List<KeyValuePair<long, byte[]>> regs, HashSet<uint> want, int max) {
  // all memory regions at once (one thread per core); a quick range check skips most values before the set lookup
  if (want.Count == 0) return new List<long>(); uint lo = want.Min(), hi = want.Max(); var parts = new List<long>[regs.Count];
  System.Threading.Tasks.Parallel.For(0, regs.Count, k => { var b = regs[k].Value; var l = new List<long>(); long key = regs[k].Key;
   for (int i = 0; i + 4 <= b.Length && l.Count < max; i += 4) { uint v = BitConverter.ToUInt32(b, i); if (v < lo || v > hi) continue; if (want.Contains(v)) l.Add(key + i); } parts[k] = l; });
  var res = new List<long>(); foreach (var l in parts) { if (l == null) continue; foreach (var x in l) { if (res.Count >= max) return res; res.Add(x); } } return res;
 }
 static void DiscoverTables(List<KeyValuePair<long, byte[]>> regs) {
  // 1) string objects: {vtable, ..., 16-bit text pointer, ..., length} found from the text "__proto__"
  var texts = FindWide(regs, "__proto__"); if (texts.Count == 0) throw new Exception("This Flash game's data was not found yet. Load into the game and try again.");
  var refs = FindDwords(regs, new HashSet<uint>(texts.Select(t => (uint)t)), 2000); var sv = new Dictionary<string, int>();
  foreach (var p in refs) for (int w = 4; w <= 0x10; w += 4) { uint vt = U32(p - w); if (vt < 0x10000) continue; for (int l = w + 4; l <= 0x1C; l += 4) if (U32(p - w + l) == 9) { string k = vt.ToString("X8") + "/" + w + "/" + l; int c; sv.TryGetValue(k, out c); sv[k] = c + 1; } }
  if (sv.Count == 0) throw new Exception("No ActionScript 2 variables were found. This Flash game may use ActionScript 3, which isn't supported yet.");
  var sp = sv.OrderByDescending(x => x.Value).First().Key.Split('/'); StrVt = Convert.ToUInt32(sp[0], 16); StrWide = int.Parse(sp[1]); StrLen = int.Parse(sp[2]); StrText = StrLen - 4 == StrWide ? StrLen + 4 : StrLen - 4;
  var protoNames = new HashSet<uint>(refs.Select(p => (uint)(p - StrWide)).Where(o => U32(o) == StrVt && Str(o) == "__proto__"));
  // 2) property records {value, flags, name}: walk back from each "__proto__" record to the first record of its list
  var recNames = new List<long>(); foreach (var r in regs) { var b = r.Value; for (int i = 8; i + 4 <= b.Length && recNames.Count < 400; i += 4) if (protoNames.Contains(BitConverter.ToUInt32(b, i) & ~7u)) recNames.Add(r.Key + i); }
  var starts = new Dictionary<uint, long>();
  foreach (var nmAt in recNames) { long rec = nmAt - 8; int guard = 0; while (guard++ < 4000 && Str(U32(rec - 12 + 8) & ~7u) != null) rec -= 12; for (int k = 4; k <= 0x20; k += 4) starts[(uint)(rec - k)] = k; }
  var tv = new Dictionary<string, int>(); var vtOf = new Dictionary<string, HashSet<uint>>();
  foreach (var p in FindDwords(regs, new HashSet<uint>(starts.Keys), 20000)) { uint t = U32(p); int k = (int)starts[t]; uint n = U32(p + 4); if (n < 1 || n > 4000) continue;
   for (int f = 4; f <= 0x40; f += 4) { uint vt = U32(p - f); if (vt < 0x10000 || vt == StrVt || !InImage(vt)) continue; string key = f + "/" + k; int c; tv.TryGetValue(key, out c); tv[key] = c + 1; HashSet<uint> hs; if (!vtOf.TryGetValue(key, out hs)) vtOf[key] = hs = new HashSet<uint>(); hs.Add(vt); } }
  if (tv.Count == 0) throw new Exception("This Flash game's objects were not found yet. Load into the game and try again.");
  var bestT = tv.OrderByDescending(x => x.Value).First().Key; var tp = bestT.Split('/'); TableField = int.Parse(tp[0]); RecStart = int.Parse(tp[1]);
  // object vtables: those whose objects point at a real property list at TableField
  ObjVts.Clear(); var cnt = new Dictionary<uint, int>();
  foreach (var p in FindDwords(regs, new HashSet<uint>(starts.Keys), 20000)) { if (starts[U32(p)] != RecStart) continue; uint vt = U32(p - TableField); if (vt < 0x10000 || vt == StrVt || !InImage(vt)) continue; int c; cnt.TryGetValue(vt, out c); cnt[vt] = c + 1; }
  foreach (var kv in cnt) if (kv.Value >= 2) ObjVts.Add(kv.Key);
  if (ObjVts.Count == 0) throw new Exception("This Flash game's objects were not found yet. Load into the game and try again.");
  TableMode = true; LoadRoots(regs);
 }
 static void LoadRoots(List<KeyValuePair<long, byte[]>> regs) {
  bool own = regs == null; if (own) { regs = Regions().ToList(); UseSnap(regs); }
  try {
   NameCache.Clear(); var objs = new List<long>(); foreach (var a in FindDwords(regs, ObjVts, 400000)) { uint t = U32(a + TableField); uint n = U32(a + TableField + 4); if (t < 0x10000 || n < 1 || n > 4000) continue; objs.Add(a); }
   var props = new Dictionary<long, List<KeyValuePair<long, string>>>(); var held = new HashSet<long>();
   foreach (var o in objs) { var ps = Props(o); if (ps.Count == 0) continue; props[o] = ps; foreach (var p in ps) { uint at = U32(p.Key); if ((at & 7) == 6) held.Add(at & ~7u); } }
   // every object with numbers gets its own box name (a clip can move under another object while the game runs, so the
   // name never depends on who holds it); the anchor must be unique among all objects
   var roots = props.Where(kv => kv.Value.Any(p => !Skip(p.Value) && Num(U32(p.Key)).HasValue)).ToList();
   // names are counted per kind: an object/function-valued name is compared only with others holding an object, so leftover
   // memory of old objects that kept the same name with a number cannot spoil a function anchor
   var seen = new Dictionary<string, int>(); foreach (var r in props) foreach (var p in r.Value) { string n = ((U32(p.Key) & 7) == 6 ? "o:" : "v:") + p.Value; int c; seen.TryGetValue(n, out c); seen[n] = c + 1; }
   Func<KeyValuePair<long, string>, int> seenOf = p => { int c; seen.TryGetValue(((U32(p.Key) & 7) == 6 ? "o:" : "v:") + p.Value, out c); return (U32(p.Key) & 7) == 6 ? c : c + SeenOther(seen, p.Value); };
   var map = new Dictionary<string, long>(); var anchored = new HashSet<long>(); var names = new HashSet<string>();
   foreach (var r in roots) {
    // functions/objects defined by the game stay put; short names are often temporaries, so longer names come first
    var anchor = r.Value.Where(p => !Skip(p.Value) && seenOf(p) == 1).OrderBy(p => (U32(p.Key) & 7) == 6 ? 0 : 1).ThenBy(p => p.Value.Length >= 4 ? 0 : 1)
     .ThenBy(p => p.Value, StringComparer.Ordinal).Select(p => p.Value).FirstOrDefault(); if (anchor == null) continue;
    anchored.Add(U32(r.Key + TableField)); names.Add(anchor); foreach (var p in r.Value) { if (Skip(p.Value)) continue; map["#" + anchor + ":" + p.Value] = p.Key - 12; }
   }
   // a game can have both kinds: its few "_level" variable boxes stay reachable by their own names
   var dupsB = new Dictionary<string, List<long>>();
   if (BoxVt != 0) foreach (var rg in regs) { var b = rg.Value; for (int i = 0; i + 16 <= b.Length; i += 8) { if (BitConverter.ToUInt32(b, i) != BoxVt) continue; uint na = BitConverter.ToUInt32(b, i + 8); if ((na & 7) == 0) continue;
     string s = Str(na & ~7u); if (s == null || !s.StartsWith("_level")) continue; if (map.ContainsKey(s)) { List<long> l; if (!dupsB.TryGetValue(s, out l)) dupsB[s] = l = new List<long> { map[s] }; l.Add(rg.Key + i); } map[s] = rg.Key + i; } }
   Boxes = map; Dups = dupsB; Anchored = anchored; AnchorNames = names; BoxesAt = DateTime.UtcNow; Roots = roots.Count;
  } finally { if (own) UseSnap(null); }
  if (BoxVt != 0) FindOwners(regs, false);
 }
 static int SeenOther(Dictionary<string, int> seen, string n) { int c; seen.TryGetValue("o:" + n, out c); return c; }
 static int Roots; static HashSet<long> Anchored = new HashSet<long>(); static HashSet<string> AnchorNames = new HashSet<string>();
 // an object that already has its own box name (or another copy of it) is listed there, not again under whoever holds it
 static bool IsAnchored(long o) { return Anchored.Contains(U32(o + TableField)) || Props(o).Any(p => AnchorNames.Contains(p.Value)); }
 static string Ascii(byte[] b, int at, int len) { for (int i = 0; i < len; i++) if (b[at + i] < 0x20 || b[at + i] > 0x7E) return null; return Encoding.ASCII.GetString(b, at, len); }

 static void LoadBoxes(List<KeyValuePair<long, byte[]>> regs) {
  NameCache.Clear(); var map = new Dictionary<string, long>(); var dups = new Dictionary<string, List<long>>(); bool own = regs == null; if (own) { regs = Regions().ToList(); UseSnap(regs); }
  try { foreach (var r in regs) { var b = r.Value; for (int i = 0; i + 16 <= b.Length; i += 8) { if (BitConverter.ToUInt32(b, i) != BoxVt) continue; uint na = BitConverter.ToUInt32(b, i + 8); if ((na & 7) == 0) continue;
    string s = Str(na & ~7u); if (s == null || !s.StartsWith("_level")) continue; if (map.ContainsKey(s)) { List<long> l; if (!dups.TryGetValue(s, out l)) dups[s] = l = new List<long> { map[s] }; l.Add(r.Key + i); } map[s] = r.Key + i; } } } finally { if (own) UseSnap(null); }
  Boxes = map; Dups = dups; BoxesAt = DateTime.UtcNow; FindOwners(regs, false);
 }
 // a box entry still in place: a variable box with that path, or (older players) the property record named after the variable
 static bool BoxOk(long a, string name) {
  if (!name.StartsWith("#")) return U32(a) == BoxVt && Str(U32(a + 8) & ~7u) == name;
  return Str(U32(a + 12 + 8) & ~7u) == name.Substring(name.IndexOf(':') + 1);
 }
 static void Reload() { if (TableMode) LoadRoots(null); else LoadBoxes(null); }
 // the same name can sit in several places (copies the game left behind): the one that still holds it right now wins
 static Dictionary<string, List<long>> Dups = new Dictionary<string, List<long>>();
 // older players move a variable box now and then; the owning object's property record points at the current box with a
 // kind-7 value (box reference), so the record finds the live box every time
 static Dictionary<string, long> Owner = new Dictionary<string, long>();
 static void FindOwners(List<KeyValuePair<long, byte[]>> regs, bool own) {
  Owner = new Dictionary<string, long>(); var want = new Dictionary<uint, string>();
  foreach (var kv in Boxes) want[(uint)(kv.Value | 7)] = kv.Key; foreach (var kv in Dups) foreach (var c in kv.Value) want[(uint)(c | 7)] = kv.Key;
  if (own) { regs = Regions().ToList(); UseSnap(regs); }
  try { foreach (var r in regs) { var b = r.Value; for (int i = 0; i + 4 <= b.Length; i += 4) { string n; if (want.TryGetValue(BitConverter.ToUInt32(b, i), out n)) Owner[n] = r.Key + i; } } } finally { if (own) UseSnap(null); }
 }
 static long Pick(string name) {
  long rec; if (!name.StartsWith("#") && Owner.TryGetValue(name, out rec)) { uint at = U32(rec); if ((at & 7) == 7 && BoxOk(at & ~7u, name)) return at & ~7u; }
  long a; if (Boxes.TryGetValue(name, out a) && BoxOk(a, name)) { List<long> l0; if (!Dups.TryGetValue(name, out l0)) return a; }
  List<long> l; if (Dups.TryGetValue(name, out l)) { long best = 0; foreach (var c in l) if (BoxOk(c, name) && (best == 0 || Num(U32(c + 12)).HasValue && !Num(U32(best + 12)).HasValue)) best = c; if (best != 0) { Boxes[name] = best; return best; } }
  return BoxOk(a, name) ? a : 0;
 }
 static long Box(string name) {
  long a = Pick(name); if (a != 0) return a;
  if ((DateTime.UtcNow - BoxesAt).TotalSeconds > 3) { Reload(); return Pick(name); }
  return 0;
 }

 // records of an object's property list: (address of the value atom, name)
 static List<KeyValuePair<long, string>> Props(long obj) {
  var res = new List<KeyValuePair<long, string>>(); if (TableField < 0) return res;
  long t = U32(obj + TableField); int n = (int)U32(obj + TableField + 4); if (t < 0x10000) return res; if (n < 1 || n > 4000) n = 64;
  var b = Read(t + RecStart, (n + 1) * 12); if (b == null) b = Read(t + RecStart, 64 * 12); if (b == null) return res;
  for (int i = 0; i + 12 <= b.Length; i += 12) { string nm = Str(BitConverter.ToUInt32(b, i + 8) & ~7u); if (nm != null) res.Add(new KeyValuePair<long, string>(t + RecStart + i, nm)); }
  return res;
 }

 // ---- ActionScript 3 (AVM2), 0.10.778 ----
 // The app reads the game's own class list from its .swf files (name, base class, variables with types, in slot order) and
 // passes it as a file. In memory a class instance is {C++ vtable, ..., VTable*} with VTable -> Traits; a Traits names its
 // class (a String) and says where the class's own variables start and end. Inside that area the player stores 32-bit
 // numbers (int, uint, Boolean) first, then links (objects, strings, "*" values), then 8-byte Numbers (8-aligned). All
 // structure offsets are found at run time by votes against the class list; a class is only read when the area size it
 // gives matches the one computed from the list, so a wrong guess reads nothing rather than the wrong value.
 // Paths: "@Class.var[.var[.var]]" (the one live object of that class) and "@Class$.var" (a static variable).
 class A3Class { public string N, S; public List<string[]> I = new List<string[]>(), C = new List<string[]>(); }
 class A3Field { public string N, T; public char K; public int Off; }
 static Dictionary<string, List<A3Class>> A3 = new Dictionary<string, List<A3Class>>();
 static string A3File; static bool A3On;
 static uint A3StrVt, A3TrVt; static int A3SBuf = -1, A3SLen, A3TName, A3TStart = -1, A3TBase = -1, A3VtTr, A3IVt;
 static HashSet<long> A3Traits = new HashSet<long>();
 static Dictionary<long, List<long>> A3Inst = new Dictionary<long, List<long>>(); static DateTime A3At = DateTime.MinValue;
 static Dictionary<long, Dictionary<string, A3Field>> A3Lay = new Dictionary<long, Dictionary<string, A3Field>>();
 static Dictionary<long, string> A3Names = new Dictionary<long, string>();
 static char KindOf(string t) { return t == "int" ? 'i' : t == "uint" ? 'u' : t == "Boolean" ? 'b' : t == "Number" ? 'd' : (t == "*" || t == "Object" || string.IsNullOrEmpty(t)) ? 'a' : 'p'; }
 static void A3Load(string file) {
  A3.Clear(); A3File = file; if (string.IsNullOrEmpty(file) || !System.IO.File.Exists(file)) return;
  var root = Json.Deserialize<Dictionary<string, object>>(System.IO.File.ReadAllText(file));
  foreach (var o in (System.Collections.ArrayList)root["classes"]) { var d = (Dictionary<string, object>)o; var c = new A3Class { N = (string)d["n"], S = (string)d["s"] };
   foreach (var s in (System.Collections.ArrayList)d["i"]) { var a = (System.Collections.ArrayList)s; c.I.Add(new[] { (string)a[0], (string)a[1] }); }
   if (d.ContainsKey("c")) foreach (var s in (System.Collections.ArrayList)d["c"]) { var a = (System.Collections.ArrayList)s; c.C.Add(new[] { (string)a[0], (string)a[1] }); }
   List<A3Class> l; if (!A3.TryGetValue(c.N, out l)) A3[c.N] = l = new List<A3Class>(); l.Add(c);
   if (c.C.Count > 0) { var st = new A3Class { N = c.N + "$", S = "Class", I = c.C }; if (!A3.TryGetValue(st.N, out l)) A3[st.N] = l = new List<A3Class>(); l.Add(st); } }
 }
 // own variables of one class laid out from 'start'; returns the end
 static int A3Layout(List<string[]> slots, int start, Dictionary<string, A3Field> into) {
  int off = start;
  foreach (var g in new[] { 0, 1, 2 }) { if (g == 2) off = (off + 7) & ~7;
   foreach (var s in slots) { char k = KindOf(s[1]); int grp = (k == 'i' || k == 'u' || k == 'b') ? 0 : k == 'd' ? 2 : 1; if (grp != g) continue;
    if (into != null && !into.ContainsKey(s[0])) into[s[0]] = new A3Field { N = s[0], T = s[1], K = k, Off = off }; off += g == 2 ? 8 : 4; } }
  return off;
 }
 static bool EndOk(int computed, int e) { return e == computed || e == ((computed + 7) & ~7); }
 // a Traits keeps {start of its own variables, offset of the dynamic-property table (0 when the class is not dynamic), total size}
 static bool AreaOk(int computed, int ht, int total) { return ht != 0 ? EndOk(computed, ht) && total >= ht : EndOk(computed, total); }
 static string A3Votes = "";
 static string A3Str(uint o) {
  if (o < 0x10000 || A3SBuf < 0) return null; if (U32(o) != A3StrVt) return null; uint buf = U32(o + A3SBuf); int len = (int)U32(o + A3SLen); if (len < 1 || len > 300 || buf < 0x10000) return null;
  var b = Read(buf, len); if (b != null) { bool ok = true; for (int i = 0; i < len; i++) if (b[i] < 0x20 || b[i] > 0x7E) { ok = false; break; } if (ok) return Encoding.ASCII.GetString(b); }
  return WText(buf, len);
 }
 static string TraitsName(long t) { string s; if (A3Names.TryGetValue(t, out s)) return s; s = A3Str(U32(t + A3TName)); A3Names[t] = s; return s; }
 static System.Diagnostics.Stopwatch A3Sw;
 static bool A3Discover(List<KeyValuePair<long, byte[]>> regs) { A3Sw = System.Diagnostics.Stopwatch.StartNew();
  A3On = false; A3Traits.Clear(); A3Inst.Clear(); A3Lay.Clear(); A3Names.Clear(); A3RootCache.Clear(); if (A3.Count == 0) return false;
  // 1) string objects: the class names are texts in memory; objects pointing at those texts with the right length
  var names = A3.Keys.Where(n => n.Length >= 7 && !n.EndsWith("$")).OrderByDescending(n => n.Length).Take(40).ToList(); if (names.Count == 0) return false;
  var first = new Dictionary<uint, List<string>>(); foreach (var n in names) { uint k = BitConverter.ToUInt32(Encoding.ASCII.GetBytes(n), 0); List<string> l; if (!first.TryGetValue(k, out l)) first[k] = l = new List<string>(); l.Add(n); }
  // texts of class names: all regions in parallel, a 2-byte table skips almost every position cheaply, and a few thousand
  // finds are plenty for the vote
  var two = new bool[65536]; foreach (var n in names) two[(byte)n[0] | (byte)n[1] << 8] = true;
  var occParts = new Dictionary<uint, int>[regs.Count];
  System.Threading.Tasks.Parallel.For(0, regs.Count, k => { var b = regs[k].Value; long key = regs[k].Key; var o = new Dictionary<uint, int>();
   for (int i = 0; i + 4 <= b.Length && o.Count < 500; i++) { if (!two[b[i] | b[i + 1] << 8]) continue; List<string> l; if (!first.TryGetValue(BitConverter.ToUInt32(b, i), out l)) continue;
    foreach (var n in l) { if (i + n.Length > b.Length) continue; bool ok = true; for (int j = 4; j < n.Length; j++) if (b[i + j] != (byte)n[j]) { ok = false; break; } if (ok) o[(uint)(key + i)] = n.Length; } }
   occParts[k] = o; });
  var occ = new Dictionary<uint, int>(); foreach (var o in occParts) if (o != null) foreach (var kv in o) { if (occ.Count >= 6000) break; occ[kv.Key] = kv.Value; }
  Mark(A3Sw, "a3 texts"); var sv = new Dictionary<string, int>();
  foreach (var h in FindDwords(regs, new HashSet<uint>(occ.Keys), 400000)) { int len = occ[U32(h)];
   foreach (int bo in new[] { 4, 8, 0xC, 0x10 }) { long o = h - bo; uint vt = U32(o); if ((vt & 3) != 0 || !InImage(vt)) continue;
    foreach (int lo in new[] { bo + 4, bo + 8, 0x10, 0x14, 0xC }) { if (lo == bo) continue; if (U32(o + lo) != len) continue; string key = vt.ToString("X8") + "/" + bo + "/" + lo; int c; sv.TryGetValue(key, out c); sv[key] = c + 1; } } }
  if (sv.Count == 0) return false;
  var sb = sv.OrderByDescending(x => x.Value).First().Key.Split('/'); A3StrVt = Convert.ToUInt32(sb[0], 16); A3SBuf = int.Parse(sb[1]); A3SLen = int.Parse(sb[2]);
  // 2) every string object holding a class name (or "Name$" for a class's statics)
  Mark(A3Sw, "a3 strlayout"); var want = new HashSet<string>(A3.Keys); var strs = new Dictionary<uint, string>();
  foreach (var h in FindDwords(regs, new HashSet<uint> { A3StrVt }, 4000000)) { string s = A3Str((uint)h); if (s != null && want.Contains(s)) strs[(uint)h] = s; }
  if (strs.Count == 0) return false;
  Mark(A3Sw, "a3 strings");
  // 3) Traits: objects whose field points at such a string
  var tv = new Dictionary<string, int>(); var hits = FindDwords(regs, new HashSet<uint>(strs.Keys), 400000);
  foreach (var h in hits) for (int no = 0x10; no <= 0x80; no += 4) { long t = h - no; uint vt = U32(t); if ((vt & 3) != 0 || !InImage(vt)) continue; string key = vt.ToString("X8") + "/" + no; int c; tv.TryGetValue(key, out c); tv[key] = c + 1; }
  if (tv.Count == 0) return false;
  var tb = tv.OrderByDescending(x => x.Value).First().Key.Split('/'); A3TrVt = Convert.ToUInt32(tb[0], 16); A3TName = int.Parse(tb[1]);
  foreach (var h in hits) { long t = h - A3TName; if (U32(t) == A3TrVt) A3Traits.Add(t); }
  Mark(A3Sw, "a3 traits");
  // 4) where a Traits keeps the start and end of its class's own variables: the pair that matches the class list
  var pv = new Dictionary<int, int>();
  foreach (var t in A3Traits) { string n = TraitsName(t); if (n == null) continue; var tb2 = Read(t, 0x100); if (tb2 == null) continue;
   for (int k = 0x20; k + 12 <= 0x100; k += 4) { int s = BitConverter.ToInt32(tb2, k), ht = BitConverter.ToInt32(tb2, k + 4), e = BitConverter.ToInt32(tb2, k + 8); if (s < 8 || e <= s || e > 0x20000 || (s & 3) != 0 || ht != 0 && (ht < s || ht > e)) continue;
    foreach (var c in A3[n]) if (c.I.Count > 0 && AreaOk(A3Layout(c.I, s, null), ht, e)) { int cc; pv.TryGetValue(k, out cc); pv[k] = cc + 1; break; } } }
  A3Votes = "area " + string.Join(",", pv.OrderByDescending(x => x.Value).Take(4).Select(x => x.Key.ToString("X") + ":" + x.Value));
  if (pv.Count == 0) return false; A3TStart = pv.OrderByDescending(x => x.Value).First().Key;
  // 5) the base class's Traits (for variables declared in a game base class)
  var bv = new Dictionary<int, int>();
  foreach (var t in A3Traits) { string n = TraitsName(t); if (n == null || n.EndsWith("$")) continue; var sup = A3[n].Select(c => c.S).Where(x => A3.ContainsKey(x)).ToList(); if (sup.Count == 0) continue;
   for (int k = 0x10; k <= 0x80; k += 4) { uint bt = U32(t + k); if (bt == 0 || !A3Traits.Contains(bt)) continue; if (sup.Contains(TraitsName(bt))) { int c; bv.TryGetValue(k, out c); bv[k] = c + 1; } } }
  A3TBase = bv.Count > 0 ? bv.OrderByDescending(x => x.Value).First().Key : -1; A3Votes += " base " + string.Join(",", bv.OrderByDescending(x => x.Value).Take(4).Select(x => x.Key.ToString("X") + ":" + x.Value));
  // 6) objects: {C++ vtable, ..., VTable* at A3IVt} with VTable -> Traits at A3VtTr
  Mark(A3Sw, "a3 layout"); A3FindInstances(regs, true); Mark(A3Sw, "a3 instances");
  A3On = A3Inst.Count > 0; A3At = DateTime.UtcNow; return A3On;
 }
 static void A3FindInstances(List<KeyValuePair<long, byte[]>> regs, bool vote) {
  var vtab = new Dictionary<uint, List<KeyValuePair<long, int>>>();
  foreach (var h in FindDwords(regs, new HashSet<uint>(A3Traits.Select(t => (uint)t)), 400000)) { long t = U32(h);
   for (int k = 4; k <= 0x24; k += 4) { if (!vote && k != A3VtTr) continue; uint v = (uint)(h - k); List<KeyValuePair<long, int>> l; if (!vtab.TryGetValue(v, out l)) vtab[v] = l = new List<KeyValuePair<long, int>>(); l.Add(new KeyValuePair<long, int>(t, k)); } }
  var hits2 = FindDwords(regs, new HashSet<uint>(vtab.Keys), 2000000);
  if (vote) { var iv = new Dictionary<string, int>();
   // only objects whose variables look like their class's variables count (other structures also point near a Traits)
   foreach (var h in hits2) foreach (int io in new[] { 4, 8, 0xC }) { long o = h - io; if ((o & 7) != 0) continue; uint vt = U32(o); if ((vt & 3) != 0 || !InImage(vt)) continue; foreach (var tk in vtab[U32(h)]) { int nf = A3Fields(tk.Key).Count; if (nf < 2 || !A3Plausible(o, tk.Key)) continue; string key = tk.Value + "/" + io; int c; iv.TryGetValue(key, out c); iv[key] = c + Math.Min(20, nf); } }
   if (iv.Count == 0) return; var w = iv.OrderByDescending(x => x.Value).First().Key.Split('/'); A3VtTr = int.Parse(w[0]); A3IVt = int.Parse(w[1]); A3Votes += " inst " + string.Join(",", iv.OrderByDescending(x => x.Value).Take(4).Select(x => x.Key + ":" + x.Value)); }
  var inst = new Dictionary<long, List<long>>();
  foreach (var h in hits2) { long o = h - A3IVt; if ((o & 7) != 0) continue; uint vt = U32(o); if ((vt & 3) != 0 || !InImage(vt)) continue;
   foreach (var tk in vtab[U32(h)]) { if (tk.Value != A3VtTr) continue; List<long> l; if (!inst.TryGetValue(tk.Key, out l)) inst[tk.Key] = l = new List<long>(); if (!l.Contains(o)) l.Add(o); } }
  A3Inst = inst; A3At = DateTime.UtcNow; try { A3FindWrappers(); } catch { A3Wrap = new Dictionary<long, Wrap>(); }
 }
 // ---- numbers kept with a hidden offset (0.10.780) ----
 // Some games keep important numbers in a small wrapper object {Number, Boolean} and store value + key, the key picked by
 // the Boolean (GemCraft: mana, XP, waves, costs). Found without knowing the game: a class with many live objects and only
 // such fields, where most objects hold the same stored number in each group (that is the stored form of 0, so the key is
 // minus that number). Such a link is then read and written as the plain value.
 class Wrap { public int Num, Flag = -1; public Dictionary<uint, double> Key = new Dictionary<uint, double>(); }
 static Dictionary<long, Wrap> A3Wrap = new Dictionary<long, Wrap>();
 static void A3FindWrappers() {
  A3Wrap = new Dictionary<long, Wrap>();
  foreach (var kv in A3Inst) {
   if (kv.Value.Count < 20) continue; var fs = A3Fields(kv.Key).Values.ToList(); var nums = fs.Where(f => f.K == 'd').ToList(); var flags = fs.Where(f => f.K == 'b').ToList();
   if (nums.Count != 1 || flags.Count > 1 || nums.Count + flags.Count != fs.Count) continue;
   var groups = new Dictionary<uint, List<double>>();
   foreach (var o in kv.Value) { if (TraitsOf(o) != kv.Key) continue; var b = Read(o, Math.Max(nums[0].Off, flags.Count > 0 ? flags[0].Off : 0) + 8); if (b == null) continue;
    double a = BitConverter.ToDouble(b, nums[0].Off); if (double.IsNaN(a) || double.IsInfinity(a)) continue; uint g = flags.Count > 0 ? BitConverter.ToUInt32(b, flags[0].Off) : 0u; if (g > 1) continue;
    List<double> l; if (!groups.TryGetValue(g, out l)) groups[g] = l = new List<double>(); l.Add(a); }
   var w = new Wrap { Num = nums[0].Off, Flag = flags.Count > 0 ? flags[0].Off : -1 }; bool ok = groups.Count > 0;
   foreach (var g in groups) {
    if (g.Value.Count < 6) { ok = false; break; }
    var modes = g.Value.GroupBy(x => x).OrderByDescending(x => x.Count()).Take(3).ToList(); var mode = modes[0]; double m = mode.Key;
    // the stored form of 0 is common, far from 0, and the other values sit near it
    if (mode.Count() * 5 < g.Value.Count || Math.Abs(m) < 1000 || m != Math.Floor(m)) { ok = false; break; }
    int near = g.Value.Count(x => Math.Abs(x - m) < Math.Abs(m) * 0.5); if (near * 10 < g.Value.Count * 8) { ok = false; break; }
    // the most common stored value can be a placeholder like -1 instead of 0: of the common ones, the key that turns the
    // most other values into round positive numbers (costs, caps) wins
    double best = -m; int bestScore = -1;
    foreach (var c in modes) { if (c.Count() * 20 < g.Value.Count) continue; double k = -c.Key; int sc = g.Value.Count(x => { double d = x + k; return d > 0 && Math.Abs(d % 10) < 1e-9; }); /* the zero group itself does not count: only the other values say which key is right */ if (sc > bestScore) { bestScore = sc; best = k; } }
    w.Key[g.Key] = best; }
   if (ok) A3Wrap[kv.Key] = w;
  }
 }
 static Wrap WrapOf(long obj) { long t = TraitsOf(obj); Wrap w; return t != 0 && A3Wrap.TryGetValue(t, out w) ? w : null; }
 static double? WrapGet(long obj) { var w = WrapOf(obj); if (w == null) return null; uint g = w.Flag >= 0 ? U32(obj + w.Flag) : 0u; double k; if (!w.Key.TryGetValue(g, out k)) return null; var b = Read(obj + w.Num, 8); if (b == null) return null; double a = BitConverter.ToDouble(b, 0); if (double.IsNaN(a) || double.IsInfinity(a)) return null; return Math.Round((a + k) * 1e6) / 1e6; }
 static bool WrapSet(long obj, double v) { var w = WrapOf(obj); if (w == null) return false; uint g = w.Flag >= 0 ? U32(obj + w.Flag) : 0u; double k; if (!w.Key.TryGetValue(g, out k)) return false; return Write(obj + w.Num, BitConverter.GetBytes(v - k)); }
 static long TraitsOf(long obj) { if (obj < 0x10000) return 0; uint v = U32(obj + A3IVt); if (v < 0x10000) return 0; long t = U32(v + A3VtTr); return A3Traits.Contains(t) ? t : 0; }
 // all variables of an object's class and its game base classes, by name
 static Dictionary<string, A3Field> A3Fields(long t) {
  Dictionary<string, A3Field> f; if (A3Lay.TryGetValue(t, out f)) return f; f = new Dictionary<string, A3Field>();
  long cur = t; int guard = 0;
  while (cur != 0 && guard++ < 12) { string n = TraitsName(cur); List<A3Class> cl; if (n == null || !A3.TryGetValue(n, out cl)) break;
   int s = (int)U32(cur + A3TStart), ht = (int)U32(cur + A3TStart + 4), e = (int)U32(cur + A3TStart + 8);
   foreach (var c in cl) if (AreaOk(A3Layout(c.I, s, null), ht, e)) { A3Layout(c.I, s, f); break; }
   if (A3TBase < 0) break; long b = U32(cur + A3TBase); cur = A3Traits.Contains(b) ? b : 0; }
  A3Lay[t] = f; return f;
 }
 // an object only counts when its variables look like that class's variables (links are 0 or real objects, any-value
 // fields hold proper values, numbers are not leftover bytes); other things that happen to point at the same VTable fail
 static bool A3Plausible(long obj, long t) {
  var fs = A3Fields(t); if (fs.Count == 0) return false; int end = fs.Values.Max(f => f.Off + (f.K == 'd' ? 8 : 4)); var b = Read(obj, end); if (b == null) return false;
  int bad = 0, n = 0;
  foreach (var f in fs.Values) { n++; uint v = BitConverter.ToUInt32(b, f.Off);
   switch (f.K) {
    case 'p': if (v != 0 && (v < 0x10000 || (v & 3) != 0 || !InImage(U32(v)))) bad++; break;
    case 'a': { uint tag = v & 7; if (v == 0) break; if (tag == 0 || (tag == 1 || tag == 2 || tag == 7) && v > 7 && Read(v & ~7u, 4) == null) bad++; break; }
    case 'b': if (v > 1) bad++; break;
    case 'i': case 'u': if (v >= 0x10000 && (v & 3) == 0 && InImage(v)) bad++; break; // a number field holding a program address is not a number
    case 'd': { double d = BitConverter.ToDouble(b, f.Off); if (!double.IsNaN(d) && (double.IsInfinity(d) || d != 0 && (Math.Abs(d) < 1e-30 || Math.Abs(d) > 1e15))) bad++; break; }
   } }
  return bad <= Math.Max(1, n / 10);
 }
 static Dictionary<string, long> A3RootCache = new Dictionary<string, long>();
 static long A3Root(string cls, string field, bool fresh) {
  long c0; if (!fresh && A3RootCache.TryGetValue(cls + "." + field, out c0)) { long t0 = TraitsOf(c0); if (t0 != 0 && TraitsName(t0) == cls) return c0; A3RootCache.Remove(cls + "." + field); }
  if (fresh && (DateTime.UtcNow - A3At).TotalSeconds > 3) { var regs = Regions().ToList(); UseSnap(regs); try { A3FindInstances(regs, false); } finally { UseSnap(null); } }
  long found = 0; int n = 0;
  foreach (var kv in A3Inst) { if (TraitsName(kv.Key) != cls || !A3Fields(kv.Key).ContainsKey(field)) continue;
   foreach (var o in kv.Value) if (TraitsOf(o) == kv.Key && A3Plausible(o, kv.Key)) { if (found == 0) found = o; n++; } }
  // two live objects of the same class cannot be told apart: nothing is changed
  if (n != 1) return 0;
  A3RootCache[cls + "." + field] = found; return found;
 }
 struct Ref { public long At; public char K; }
 static Ref A3Resolve(string path) {
  var parts = path.Substring(1).Split('.'); if (parts.Length < 2) return new Ref();
  long obj = A3Root(parts[0], parts[1], false); if (obj == 0) obj = A3Root(parts[0], parts[1], true); if (obj == 0) return new Ref();
  for (int i = 1; i < parts.Length; i++) {
   long t = TraitsOf(obj); if (t == 0) return new Ref(); A3Field f; if (!A3Fields(t).TryGetValue(parts[i], out f)) return new Ref();
   long at = obj + f.Off; if (i == parts.Length - 1) { if (f.K == 'p') { uint wo = U32(at); if (wo != 0 && WrapOf(wo) != null) return new Ref { At = wo, K = 'e' }; } return new Ref { At = at, K = f.K }; }
   uint p = U32(at); if (f.K == 'a') { if ((p & 7) != 1) return new Ref(); p &= ~7u; } else if (f.K != 'p') return new Ref();
   obj = p; }
  return new Ref();
 }
 static double? A3Get(Ref r) {
  switch (r.K) {
   case 'e': return WrapGet(r.At);
   case 'i': case 'b': { var b = Read(r.At, 4); return b == null ? (double?)null : BitConverter.ToInt32(b, 0); }
   case 'u': { var b = Read(r.At, 4); return b == null ? (double?)null : BitConverter.ToUInt32(b, 0); }
   case 'd': { var b = Read(r.At, 8); if (b == null) return null; double v = BitConverter.ToDouble(b, 0); return double.IsNaN(v) || double.IsInfinity(v) ? (double?)null : v; }
   case 'a': { uint a = U32(r.At); if ((a & 7) == 6) return (int)a >> 3; if ((a & 7) == 7) { var d = Read(a & ~7u, 8); if (d == null) return null; double v = BitConverter.ToDouble(d, 0); return double.IsNaN(v) || double.IsInfinity(v) ? (double?)null : v; } return null; }
  }
  return null;
 }
 static bool A3Set(Ref r, double v) {
  if (r.At == 0 || A3Get(r) == null && r.K != 'd') return false;
  switch (r.K) {
   case 'e': if (double.IsNaN(v) || double.IsInfinity(v) || Math.Abs(v) > 1e12) return false; return WrapSet(r.At, v);
   case 'i': if (Math.Abs(v) > int.MaxValue) return false; return Write(r.At, BitConverter.GetBytes((int)Math.Round(v)));
   case 'b': return Write(r.At, BitConverter.GetBytes(v != 0 ? 1 : 0));
   case 'u': if (v < 0 || v > uint.MaxValue) return false; return Write(r.At, BitConverter.GetBytes((uint)Math.Round(v)));
   case 'd': if (double.IsNaN(v) || double.IsInfinity(v)) return false; return Write(r.At, BitConverter.GetBytes(v));
   case 'a': { uint a = U32(r.At); if ((a & 7) != 6) return false; double x = Math.Round(v); if (Math.Abs(x) > 0x0FFFFFFF) return false; return Write(r.At, BitConverter.GetBytes((uint)(((int)x << 3) | 6))); }
  }
  return false;
 }
 static int A3Size(char k) { return k == 'd' ? 8 : 4; }
 static int SizeE(long obj) { var w = WrapOf(obj); return w == null ? 8 : Math.Max(w.Num + 8, w.Flag + 4); }
 static HashSet<long> A3RootObjs = new HashSet<long>();
 static void A3Rows(List<object> rows, int max) {
  if (!A3On) return; if ((DateTime.UtcNow - A3At).TotalSeconds > 8) { var regs = Regions().ToList(); UseSnap(regs); try { A3FindInstances(regs, false); } finally { UseSnap(null); } }
  // roots: classes with exactly one live object (the game, the player, a level) and every class's static variables
  var byName = new Dictionary<string, List<KeyValuePair<long, long>>>();
  foreach (var kv in A3Inst) { string n = TraitsName(kv.Key); if (n == null) continue; foreach (var o in kv.Value) if (TraitsOf(o) == kv.Key && A3Plausible(o, kv.Key)) { List<KeyValuePair<long, long>> l; if (!byName.TryGetValue(n, out l)) byName[n] = l = new List<KeyValuePair<long, long>>(); l.Add(new KeyValuePair<long, long>(kv.Key, o)); } }
  // objects that have their own root are listed from it, never through another object (shorter, stable paths)
  A3RootObjs = new HashSet<long>(); foreach (var kv in byName) { var fsN = new Dictionary<string, int>(); foreach (var x in kv.Value) foreach (var f in A3Fields(x.Key).Keys) { int c; fsN.TryGetValue(f, out c); fsN[f] = c + 1; } foreach (var x in kv.Value) if (A3Fields(x.Key).Keys.Any(f => fsN[f] == 1)) A3RootObjs.Add(x.Value); }
  // first every root's own values, then values one or two steps inside, so a long chain cannot use up the row limit
  for (int pass = 0; pass < 2; pass++)
  foreach (var kv in byName.OrderBy(k => k.Key)) {
   if (rows.Count >= max) break;
   var fields = new Dictionary<string, int>(); foreach (var x in kv.Value) foreach (var f in A3Fields(x.Key).Keys) { int c; fields.TryGetValue(f, out c); fields[f] = c + 1; }
   foreach (var x in kv.Value) {
    var fs = A3Fields(x.Key); if (fs.Count == 0) continue;
    foreach (var f in fs.Values) {
     if (rows.Count >= max) break; if (fields[f.N] != 1) continue; // the same name on two live objects cannot be told apart
     bool inner = f.K == 'p' && WrapOf(U32(x.Value + f.Off)) == null || f.K == 'a' && (U32(x.Value + f.Off) & 7) == 1; if (inner != (pass == 1)) continue;
     string p = "@" + kv.Key + "." + f.N; A3Emit(rows, p, x.Value, f, 0, max, null);
    }
   }
  }
 }
 static string A3OwnerName(long obj) {
  long t = TraitsOf(obj); if (t == 0) return null;
  foreach (var f in A3Fields(t).Values) { if (f.T != "String" || !System.Text.RegularExpressions.Regex.IsMatch(f.N, "^(name|[a-z]*Name|title|label)$", System.Text.RegularExpressions.RegexOptions.IgnoreCase)) continue; var s = A3Str(U32(obj + f.Off)); if (s != null && s.Length <= 30) return s; }
  return null;
 }
 static void A3Emit(List<object> rows, string path, long obj, A3Field f, int depth, int max, string owner) {
  if (rows.Count >= max) return; var r = new Ref { At = obj + f.Off, K = f.K };
  if (f.K != 'p' && f.K != 'a' || f.K == 'a' && (U32(r.At) & 7) != 1) { var v = A3Get(r); if (v.HasValue) { var row = Row(path, v.Value, f.K == 'd' || f.K == 'a' && (U32(r.At) & 7) == 7, owner, obj); if (f.K == 'b') row["bool"] = true; rows.Add(row); } return; }
  if (f.K == 'p') { uint wo = U32(r.At); if (wo != 0 && WrapOf(wo) != null) { var wv = WrapGet(wo); if (wv.HasValue) rows.Add(Row(path, wv.Value, wv.Value != Math.Floor(wv.Value), owner, obj)); return; } }
  if (depth >= 2) return; uint p = U32(r.At); if (f.K == 'a') p &= ~7u; if (A3RootObjs.Contains(p)) return; long t = TraitsOf(p); if (t == 0) return; var fs = A3Fields(t); if (fs.Count == 0 || fs.Count > 400) return; string own = A3OwnerName(p) ?? owner;
  foreach (var g in fs.Values) A3Emit(rows, path + "." + g.N, p, g, depth + 1, max, own);
 }

 // ---- values ----
 static long Resolve(string path) {
  // "<box name>[.<prop>[.<prop>]]": box names contain ':' or '/' but never '.'... except in nested clips, so split on the last ':' first
  string box = path; var rest = new List<string>(); int colon = path.LastIndexOf(':'); int dot = colon < 0 ? path.IndexOf('.') : path.IndexOf('.', colon);
  if (dot > 0) { box = path.Substring(0, dot); rest = path.Substring(dot + 1).Split('.').ToList(); }
  long b = Box(box); if (b == 0) return 0; long at = b + 12;
  foreach (var p in rest) { uint atom = U32(at); if ((atom & 7) != 6) return 0; var hit = Props(atom & ~7u).FirstOrDefault(x => x.Value == p); if (hit.Key == 0) return 0; at = hit.Key; }
  return at;
 }
 static double? Num(uint atom) {
  if ((atom & 7) == 0) return (int)atom >> 3;
  if ((atom & 7) == 1) { var d = Read(atom - 1, 8); if (d == null) return null; double v = BitConverter.ToDouble(d, 0); return double.IsNaN(v) || double.IsInfinity(v) ? (double?)null : v; }
  return null;
 }
 static double? Get(long at) { if (at == 0) return null; return Num(U32(at)); }
 // one place for both kinds of path: ActionScript 2 atoms ('v') and ActionScript 3 typed variables
 static Ref Find(string path) { if (path.StartsWith("@")) return A3On ? A3Resolve(path) : new Ref(); if (!As2Ok) return new Ref(); return new Ref { At = Resolve(path), K = 'v' }; }
 static double? GetR(Ref r) { if (r.At == 0) return null; return r.K == 'v' ? Get(r.At) : A3Get(r); }
 static bool SetR(Ref r, double v) { if (r.At == 0) return false; return r.K == 'v' ? Set(r.At, v) : A3Set(r, v); }
 static int SizeR(Ref r) { return r.K == 'v' ? 4 : r.K == 'e' ? SizeE(r.At) : A3Size(r.K); }
 static bool Set(long at, double v) {
  if (at == 0 || Get(at) == null) return false; double r = Math.Round(v); if (Math.Abs(r) > 0x0FFFFFFF) return false;
  return Write(at, BitConverter.GetBytes((uint)((int)r << 3)));
 }

 // ---- tricks ----
 class Slot { public string Id, Path; public double Min, Max; }
 static Dictionary<string, Slot> Slots = new Dictionary<string, Slot>();
 static Dictionary<string, double> Held = new Dictionary<string, double>();
 class Orig { public Ref R; public byte[] Was, Ours; }
 static Dictionary<string, Orig> Origs = new Dictionary<string, Orig>();
 static bool Held1(double held, double cur, Ref r) { return r.K == 'd' ? Math.Abs(cur - held) < 1e-9 : Math.Abs(cur - Math.Round(held)) < 1e-9; }

 static void HoldLoop() {
  while (true) {
   Thread.Sleep(30);
   lock (Gate) {
    if (!Alive()) continue;
    foreach (var kv in Held.ToList()) { Slot s; if (!Slots.TryGetValue(kv.Key, out s)) continue; try { var p = Find(s.Path); if (p.At == 0) continue; Remember(kv.Key, p); var cur = GetR(p); if ((cur.HasValue || p.K == 'd') && !(cur.HasValue && Held1(kv.Value, cur.Value, p))) { SetR(p, kv.Value); Ours(kv.Key, p); } } catch { } }
   }
  }
 }
 static void Remember(string id, Ref p) { Orig o; if (Origs.TryGetValue(id, out o) && o.R.At == p.At) return; Origs[id] = new Orig { R = p, Was = Read(p.At, SizeR(p)) }; }
 static void Ours(string id, Ref p) { Orig o; if (Origs.TryGetValue(id, out o) && o.R.At == p.At) o.Ours = Read(p.At, SizeR(p)); }
 static void Release(string id) {
  Held.Remove(id); Orig o; if (!Origs.TryGetValue(id, out o)) return; Origs.Remove(id);
  // the original value goes back only where the value is still ours; an ActionScript 2 double's original atom is only put
  // back while its number box still holds a number (the box belongs to the game)
  if (o.Ours == null || o.Was == null) return; var now = Read(o.R.At, o.Ours.Length); if (now == null || !now.SequenceEqual(o.Ours)) return;
  if (o.R.K == 'v' && !Num(BitConverter.ToUInt32(o.Was, 0)).HasValue) return;
  Write(o.R.At, o.Was);
 }

 static object State() {
  var values = new Dictionary<string, object>(); var controls = new Dictionary<string, object>();
  foreach (var s in Slots.Values) { var v = GetR(Find(s.Path)); if (v.HasValue) values[s.Id] = v.Value; }
  foreach (var kv in Held) controls[kv.Key] = kv.Value;
  return new Dictionary<string, object> { { "connected", Alive() }, { "values", values }, { "controls", controls }, { "pid", Pid } };
 }

 static Dictionary<string, object> Row(string path, double v, bool dbl, string owner, long obj = 0) { var r = new Dictionary<string, object> { { "path", path }, { "value", v }, { "type", dbl ? "float" : "int" } }; if (owner != null) r["owner"] = owner; if (obj != 0) r["obj"] = obj.ToString("X8"); return r; }
 // a readable name for an object: its own string property called name/playerName/title/id..., when it has one
 static string OwnerName(long obj) {
  foreach (var p in Props(obj)) { if (!System.Text.RegularExpressions.Regex.IsMatch(p.Value, "^(name|[a-z]*Name|title|label|id)$", System.Text.RegularExpressions.RegexOptions.IgnoreCase)) continue; uint a = U32(p.Key); if ((a & 7) == 0 || (a & 7) == 1 || (a & 7) == 6) continue; var s = Str(a & ~7u); if (s != null && s.Length <= 30) return s; }
  return null;
 }
 // property names never offered: prototype/constructor internals and names a path cannot hold
 static bool Skip(string n) { return n.StartsWith("__") || n == "constructor" || n == "prototype" || n.IndexOf('.') >= 0 || n.IndexOf(':') >= 0 || n.IndexOf('/') >= 0; }
 static object Scan(int max) {
  var rows = new List<object>(); if (As2Ok) Reload();
  try { A3Rows(rows, max / 2); } catch { }
  foreach (var kv in (As2Ok ? Boxes : new Dictionary<string, long>()).OrderBy(k => k.Key).ToList()) {
   if (rows.Count >= max) break; if (!ListTables && kv.Key.StartsWith("#")) continue; long bx = Pick(kv.Key); if (bx == 0) continue; uint atom = U32(bx + 12);
   var v = Num(atom); if (v.HasValue) { rows.Add(Row(kv.Key, v.Value, (atom & 7) == 1, null)); continue; }
   if ((atom & 7) != 6) continue; long obj = atom & ~7u; if (ListTables && IsAnchored(obj)) continue; var props = Props(obj); if (props.Count == 0 || props.Count > 400) continue; string own = OwnerName(obj);
   foreach (var p in props) {
    if (rows.Count >= max) break; if (Skip(p.Value)) continue; uint pa = U32(p.Key); var pv = Num(pa);
    if (pv.HasValue) { rows.Add(Row(kv.Key + "." + p.Value, pv.Value, (pa & 7) == 1, own, obj)); continue; }
    if ((pa & 7) != 6) continue; long o2 = pa & ~7u; if (ListTables && IsAnchored(o2)) continue; var pp = Props(o2); if (pp.Count == 0 || pp.Count > 200) continue; string own2 = OwnerName(o2);
    foreach (var q in pp) { if (Skip(q.Value)) continue; uint qa = U32(q.Key); var qv = Num(qa); if (qv.HasValue && rows.Count < max) rows.Add(Row(kv.Key + "." + p.Value + "." + q.Value, qv.Value, (qa & 7) == 1, own2 ?? own, o2)); }
   }
  }
  return new Dictionary<string, object> { { "rows", rows }, { "boxes", Boxes.Count } };
 }

 static object Diag() {
  return new Dictionary<string, object> { { "strVt", StrVt.ToString("X8") }, { "strText", StrText }, { "boxVt", BoxVt.ToString("X8") }, { "table", TableField }, { "rec", RecStart }, { "boxes", Boxes.Count }, { "tableMode", TableMode }, { "objVts", string.Join(",", ObjVts.Select(x => x.ToString("X8"))) }, { "roots", Roots }, { "strWide", StrWide }, { "strLen", StrLen } };
 }

 static object Handle(string action, Dictionary<string, object> v) {
  if (action == "attach") {
   int pid = Convert.ToInt32(v["pid"]);
   if (pid != Pid || !Alive()) { H = OpenProcess(0x438, false, pid); if (H == IntPtr.Zero) throw new Exception("CheeseDigg could not open the game."); bool wow; IsWow64Process(H, out wow); if (!wow) throw new Exception("Only 32-bit Flash games are supported."); Pid = pid; StrText = -1; Discovered = false; A3On = false; ImageCache.Clear(); }
   // the app knows from the game files when there is no ActionScript 2 code at all: that search is skipped (it takes seconds)
   bool skip2 = v.ContainsKey("as2") && v["as2"] is bool && !(bool)v["as2"]; if (skip2 != SkipAs2) { SkipAs2 = skip2; Discovered = false; }
   string a3f = v.ContainsKey("as3") ? v["as3"] as string : null; if (a3f != A3File) { A3Load(a3f); Discovered = false; }
   if (!Discovered || (As2Ok && Boxes.Count == 0 || A3.Count > 0 && !A3On) && (DateTime.UtcNow - DiscoveredAt).TotalSeconds > 10) Discover();
   Slots.Clear(); if (v.ContainsKey("slots")) foreach (var o in (System.Collections.ArrayList)v["slots"]) { var d = (Dictionary<string, object>)o; var s = new Slot { Id = (string)d["id"], Path = (string)d["path"], Min = Convert.ToDouble(d["min"]), Max = Convert.ToDouble(d["max"]) }; Slots[s.Id] = s; }
   foreach (var id in Held.Keys.ToList()) if (!Slots.ContainsKey(id)) Release(id);
   return State();
  }
  if (H == IntPtr.Zero) throw new Exception("Not connected");
  if (!Alive()) throw new Exception("The game closed.");
  switch (action) {
   case "status": return State();
   case "diag": return Diag();
   case "boxinfo": { string n = (string)v["path"]; long a; bool has = Boxes.TryGetValue(n, out a); return new Dictionary<string, object> { { "has", has }, { "addr", a.ToString("X8") }, { "vt", U32(a).ToString("X8") }, { "name", has ? Str(U32(a + 8) & ~7u) : null }, { "ok", has && BoxOk(a, n) }, { "keys", Boxes.Keys.Where(k => k.Contains("bar1")).ToArray() } }; }
   case "scan": return Scan(v != null && v.ContainsKey("max") ? Convert.ToInt32(v["max"]) : 12000);
   case "read": { var r = GetR(Find((string)v["path"])); if (!r.HasValue) throw new Exception("Value not found"); return r.Value; }
   case "set": { // one-off change (giving items); never held, the game owns the value afterwards
    double val = Convert.ToDouble(v["value"]); if (double.IsNaN(val) || Math.Abs(val) > 1e8) throw new Exception("Value out of range");
    var p = Find((string)v["path"]); if (p.At == 0 || !SetR(p, val)) throw new Exception("This value could not be changed."); return GetR(p) ?? val; }
   case "as3": return new Dictionary<string, object> { { "on", A3On }, { "classes", A3.Count }, { "traits", A3Traits.Count }, { "objects", A3Inst.Sum(x => x.Value.Count) }, { "strVt", A3StrVt.ToString("X8") }, { "sBuf", A3SBuf }, { "sLen", A3SLen }, { "trVt", A3TrVt.ToString("X8") }, { "tName", A3TName }, { "tStart", A3TStart }, { "tBase", A3TBase }, { "vtTr", A3VtTr }, { "iVt", A3IVt }, { "votes", A3Votes }, { "timing", Timing }, { "wrappers", string.Join(",", A3Wrap.Select(w => TraitsName(w.Key) + ":" + string.Join("/", w.Value.Key.Select(k => k.Key + "=" + k.Value)))) } };
   case "as3class": { string cn = (string)v["name"]; var outl = new List<object>();
    foreach (var t in A3Traits.Where(t => TraitsName(t) == cn)) { List<long> il; A3Inst.TryGetValue(t, out il); var fs = A3Fields(t);
     outl.Add(new Dictionary<string, object> { { "traits", t.ToString("X8") }, { "start", U32(t + A3TStart) }, { "ht", U32(t + A3TStart + 4) }, { "end", U32(t + A3TStart + 8) }, { "base", A3TBase >= 0 ? TraitsName(U32(t + A3TBase)) : null }, { "inst", il == null ? new string[0] : il.Select(x => x.ToString("X8")).ToArray() }, { "fields", fs.Values.Take(400).Select(f => f.N + ":" + f.K + "@" + f.Off.ToString("X")).ToArray() } }); }
    return outl; }
   case "control": {
    Slot s; if (!Slots.TryGetValue((string)v["id"], out s)) throw new Exception("Unknown trick");
    if (Convert.ToBoolean(v["enabled"])) { double val = Convert.ToDouble(v["value"]); if (double.IsNaN(val) || val < s.Min || val > s.Max) throw new Exception("Value out of range"); var p = Find(s.Path); if (p.At == 0) throw new Exception("This value is not in the game right now."); Remember(s.Id, p); if (!SetR(p, val)) throw new Exception("This value could not be changed."); Ours(s.Id, p); Held[s.Id] = val; }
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
   line = line.TrimStart((char)0xFEFF); if (line.Trim().Length == 0) continue; string outp;
   try {
    var req = Json.Deserialize<Dictionary<string, object>>(line); object data;
    lock (Gate) data = Handle((string)req["action"], req.ContainsKey("value") ? req["value"] as Dictionary<string, object> : null);
    outp = Json.Serialize(new Dictionary<string, object> { { "ok", true }, { "data", data } });
   } catch (Exception e) { outp = Json.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", e.Message } }); }
   Console.WriteLine(outp); Console.Out.Flush();
  }
  lock (Gate) foreach (var id in Held.Keys.ToList()) Release(id);
 }
}
