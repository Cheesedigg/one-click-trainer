// CheeseDiggScan, part 2 (0.10.596): making a found value last after the game restarts.
// The place a game keeps a number moves every start, but it is usually reached from a fixed spot inside the game's own
// program files (a "pointer path": module + offset, then one or two hops). This part finds such paths for a found value,
// and reads/writes a value through a saved path in a later session. Since 0.10.672 paths can be up to 5 steps deep. Read-only search; writes go through the same checks
// as the rest (ordinary writable data only).
//   paths <slot>                               {"ok":true,"paths":[{"m":"Game.exe","o":4660,"x":[16,8],"t":"i32"},...]}
//   resolve <type>|<module>|<offset>|<o1,o2>   {"ok":true,"value":"1234"}
//   slotpath <slot> <type>|<module>|<offset>|<o1,o2>   a list entry that follows the path every time it is used
using System; using System.Collections.Generic; using System.Globalization; using System.Runtime.InteropServices; using System.Text;
static partial class CheeseDiggScan {
 [DllImport("psapi.dll", CharSet = CharSet.Unicode)] static extern uint GetModuleBaseNameW(IntPtr h, IntPtr module, StringBuilder name, uint size);
 [DllImport("psapi.dll", CharSet = CharSet.Unicode)] static extern uint GetModuleFileNameExW(IntPtr h, IntPtr module, StringBuilder name, uint size);
 static readonly string WINDIR = (Environment.GetEnvironmentVariable("SystemRoot") ?? "C:\\Windows").TrimEnd('\\') + "\\";
 static bool is32;
 struct Range { public long Base, Start, Size; public string Mod; }
 static readonly Dictionary<string, long> moduleBase = new Dictionary<string, long>(StringComparer.OrdinalIgnoreCase);
 const long HOP1 = 0x2000, HOP2 = 0x1000; const int MAX_SECOND = 20000;
 static int PS { get { return is32 ? 4 : 8; } }
 static long ReadPtr(byte[] b, int i) { return is32 ? (long)BitConverter.ToUInt32(b, i) : BitConverter.ToInt64(b, i); }
 static string ModName(IntPtr allocationBase) { var sb = new StringBuilder(260); return GetModuleBaseNameW(handle, allocationBase, sb, 260) > 0 ? sb.ToString() : null; }
 static bool GameFile(IntPtr allocationBase) { var sb = new StringBuilder(1024); if (GetModuleFileNameExW(handle, allocationBase, sb, 1024) == 0) return false; return !sb.ToString().StartsWith(WINDIR, StringComparison.OrdinalIgnoreCase); }
 // writable parts of the game's own program files and libraries (their places do not move within one build)
 static List<Range> Statics() {
  var list = new List<Range>(); long address = 0, top = is32 ? 0x7FFF0000L : 0x7FFFFFFF0000L; MBI m; var names = new Dictionary<long, string>();
  while (address < top && VirtualQueryEx(handle, new IntPtr(address), out m, new IntPtr(Marshal.SizeOf(typeof(MBI)))) != IntPtr.Zero) {
   long size = m.RegionSize.ToInt64(), start = m.BaseAddress.ToInt64(); if (size <= 0) break;
   if (m.Type == 0x1000000 && Writable(m) && size <= MAX_REGION) { long b = m.AllocationBase.ToInt64(); string n; if (!names.TryGetValue(b, out n)) { n = ModName(m.AllocationBase); if (n != null) moduleBase[n] = b; if (n != null && !GameFile(m.AllocationBase)) n = null; names[b] = n; } if (n != null) list.Add(new Range { Base = b, Start = start, Size = size, Mod = n }); }
   address = start + size;
  }
  return list;
 }
 delegate void Visit(long at, long value);
 static void Each(long start, long size, Visit visit) {
  var buf = new byte[1 << 20]; int ps = PS;
  for (long off = 0; off < size; off += buf.Length) { int want = (int)Math.Min(buf.Length, size - off); IntPtr got; if (!ReadProcessMemory(handle, new IntPtr(start + off), buf, new IntPtr(want), out got)) continue; int n = (int)got.ToInt64(); for (int i = 0; i + ps <= n; i += ps) visit(start + off + i, ReadPtr(buf, i)); }
 }
 static string TypeName(byte t) { return t == 0 ? "i32" : t == 1 ? "f32" : "f64"; }
 // 0.10.672: deeper paths (up to MAX_LEVELS steps) for games that keep values far from a fixed spot (some large games:
 // world -> character -> weapons -> ammo). Works backwards from every found place, one memory pass per level, keeping
 // the closest candidates at each level; stops at TIME_LIMIT and returns what it has.
 const int MAX_LEVELS = 5, MAX_LEVEL_NODES = 30000; const long HOPN = 0x2000; const int TIME_LIMIT_MS = 210000;
 static string Paths(string id) {
  Slot s; lock (gate) slots.TryGetValue(id, out s); if (s == null || s.Path != null || s.H.Count == 0) return Err("Choose a found value from your list.");
  string t = TypeName(s.H[0].T); var statics = Statics(); var seen = new HashSet<string>();
  string main = null; try { main = proc.ProcessName + ".exe"; } catch { }
  var scored = new List<KeyValuePair<long, string>>();
  Action<Range, long, long[]> add = (r, at, offs) => { if (scored.Count >= 400) return; string key = r.Mod + "|" + (at - r.Base) + "|" + string.Join(",", offs); if (!seen.Add(key)) return;
   long score = offs.Length * 100000 + (string.Equals(r.Mod, main, StringComparison.OrdinalIgnoreCase) ? 0 : 50000) + (r.Mod.StartsWith("CheeseDigg", StringComparison.OrdinalIgnoreCase) || r.Mod.StartsWith("YYToolkit", StringComparison.OrdinalIgnoreCase) || r.Mod.StartsWith("Aurie", StringComparison.OrdinalIgnoreCase) ? 40000 : 0); foreach (var o in offs) score += o / 16;
   scored.Add(new KeyValuePair<long, string>(score, "{\"m\":\"" + J(r.Mod) + "\",\"o\":" + (at - r.Base) + ",\"x\":[" + string.Join(",", Array.ConvertAll(offs, o => o.ToString(CultureInfo.InvariantCulture))) + "],\"t\":\"" + t + "\"}")); };
  // statics sorted by start, for "is this place inside the game's own program data?"
  statics.Sort((x, y) => x.Start.CompareTo(y.Start)); var stStart = statics.ConvertAll(r => r.Start).ToArray();
  Func<long, int> staticAt = a => { int i = Array.BinarySearch(stStart, a); if (i < 0) i = ~i - 1; return i >= 0 && a < statics[i].Start + statics[i].Size ? i : -1; };
  // a node = a place in memory plus the offsets from it down to the value
  var level = new List<KeyValuePair<long, long[]>>(); var used = new HashSet<long>();
  foreach (var h in s.H) if (used.Add(h.A)) level.Add(new KeyValuePair<long, long[]>(h.A, new long[0]));
  var clock = System.Diagnostics.Stopwatch.StartNew(); long top = is32 ? 0x7FFF0000L : 0x7FFFFFFF0000L;
  for (int depth = 1; depth <= MAX_LEVELS && level.Count > 0 && scored.Count < 400; depth++) {
   if (clock.ElapsedMilliseconds > TIME_LIMIT_MS || !Alive()) break;
   level.Sort((x, y) => x.Key.CompareTo(y.Key)); var keys = level.ConvertAll(x => x.Key).ToArray();
   // every pointer-sized value v in writable memory with  target - HOPN <= v <= target  -> one step further up.
   // 0.10.672: regions are read in parallel (own buffer per thread) and values outside [lowest target - HOPN, highest
   // target] are rejected before the binary search, so big games (several GB) finish in time.
   var next = new List<KeyValuePair<long, long[]>>(); long addr = 0; MBI m; long limit = depth == MAX_LEVELS ? 0 : MAX_LEVEL_NODES * 8;
   var regions = new List<long[]>();
   while (addr < top && VirtualQueryEx(handle, new IntPtr(addr), out m, new IntPtr(Marshal.SizeOf(typeof(MBI)))) != IntPtr.Zero) {
    long size = m.RegionSize.ToInt64(), start = m.BaseAddress.ToInt64(); if (size <= 0) break;
    if (Writable(m) && size <= MAX_REGION) regions.Add(new[] { start, size });
    addr = start + size;
   }
   long lo = keys[0] - HOPN, hi = keys[keys.Length - 1]; var hits = new List<long[]>(); object hitLock = new object(); int ps = PS;
   System.Threading.Tasks.Parallel.ForEach(regions, new System.Threading.Tasks.ParallelOptions { MaxDegreeOfParallelism = Math.Max(2, Environment.ProcessorCount - 1) }, () => new byte[1 << 20], (rg, st, buf) => {
    if (clock.ElapsedMilliseconds > TIME_LIMIT_MS) { st.Stop(); return buf; }
    var local = new List<long[]>();
    for (long off = 0; off < rg[1]; off += buf.Length) {
     int want = (int)Math.Min(buf.Length, rg[1] - off); IntPtr got; if (!ReadProcessMemory(handle, new IntPtr(rg[0] + off), buf, new IntPtr(want), out got)) continue; int n = (int)got.ToInt64();
     for (int b = 0; b + ps <= n; b += ps) {
      long v = ReadPtr(buf, b); if (v < lo || v > hi || (v & 3) != 0 || v <= 0x10000) continue;
      int i = Array.BinarySearch(keys, v); if (i < 0) i = ~i;
      for (; i < keys.Length && keys[i] - v <= HOPN && local.Count < 1000000; i++) if (((keys[i] - v) & 3) == 0) local.Add(new[] { rg[0] + off + b, i, keys[i] - v });
     }
    }
    if (local.Count > 0) lock (hitLock) { if (hits.Count < 3000000) hits.AddRange(local); }
    return buf;
   }, buf => { });
   hits.Sort((x, y) => x[2].CompareTo(y[2]));   // closest first, so the kept candidates are the most likely ones
   foreach (var h in hits) {
    long at = h[0]; int i = (int)h[1]; long d = h[2];
    var offs = new long[level[i].Value.Length + 1]; offs[0] = d; Array.Copy(level[i].Value, 0, offs, 1, level[i].Value.Length);
    int si = staticAt(at); if (si >= 0) add(statics[si], at, offs);   // reached a fixed spot: a complete path
    else if (next.Count < limit && used.Add(at)) next.Add(new KeyValuePair<long, long[]>(at, offs));
   }
   // keep the most promising places for the next level: smallest total offset first
   next.Sort((x, y) => Sum(x.Value).CompareTo(Sum(y.Value))); if (next.Count > MAX_LEVEL_NODES) next.RemoveRange(MAX_LEVEL_NODES, next.Count - MAX_LEVEL_NODES);
   level = next;
  }
  if (!Alive()) return Err("The game closed.");
  scored.Sort((x, y) => x.Key.CompareTo(y.Key));
  var sb2 = new StringBuilder("{\"ok\":true,\"paths\":["); for (int i = 0; i < scored.Count && i < 12; i++) { if (i > 0) sb2.Append(','); sb2.Append(scored[i].Value); }
  return sb2.Append("],\"total\":" + scored.Count + ",\"ms\":" + clock.ElapsedMilliseconds + "}").ToString();
 }
 static long Sum(long[] a) { long n = 0; foreach (var x in a) n += x; return n; }
 // "i32|Game.exe|4660|16,8" -> where the value is now (0 when the path does not lead anywhere right now)
 static bool ParsePath(string a, out byte t, out string mod, out long off, out long[] offs) {
  t = 0; mod = null; off = 0; offs = null; var q = a.Split('|'); if (q.Length != 4) return false;
  if (q[0] == "i32") t = 0; else if (q[0] == "f32") t = 1; else if (q[0] == "f64") t = 2; else return false;
  mod = q[1]; if (mod.Length < 1 || mod.Length > 120 || mod.IndexOfAny(new[] { '\\', '/', ':' }) >= 0) return false;
  if (!long.TryParse(q[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out off) || off < 0 || off > 0x40000000) return false;
  var parts = q[3].Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries); if (parts.Length < 1 || parts.Length > 6) return false; offs = new long[parts.Length];
  for (int i = 0; i < parts.Length; i++) if (!long.TryParse(parts[i], NumberStyles.Integer, CultureInfo.InvariantCulture, out offs[i]) || offs[i] < 0 || offs[i] > 0x100000) return false;
  return true;
 }
 static long Follow(string mod, long off, long[] offs) {
  long b; if (!moduleBase.TryGetValue(mod, out b)) { Statics(); if (!moduleBase.TryGetValue(mod, out b)) return 0; }
  long p = b + off; var buf = new byte[8]; IntPtr got;
  foreach (var o in offs) { if (!ReadProcessMemory(handle, new IntPtr(p), buf, new IntPtr(PS), out got) || got.ToInt64() != PS) return 0; long v = ReadPtr(buf, 0); if (v <= 0x10000) return 0; p = v + o; }
  return p;
 }
 static List<Hit> SlotHits(Slot s) { if (s.Path == null) return s.H; long a = Follow(s.Mod, s.Off, s.Offs); return a == 0 ? new List<Hit>() : new List<Hit> { new Hit { A = a, T = s.Pt } }; }
 static string RunPaths(string c, string a) {
  if (c == "paths") return Paths(a.Trim());
  if (c == "resolve") { byte t; string mod; long off; long[] offs; if (!ParsePath(a, out t, out mod, out off, out offs)) return Err("Bad path."); long at = Follow(mod, off, offs); if (at == 0) return Err("The path does not lead to a value right now."); return "{\"ok\":true,\"value\":\"" + J(Value(new Hit { A = at, T = t })) + "\"}"; }
  if (c == "slotpath") { var q = a.Split(new[] { ' ' }, 2); if (q.Length < 2 || !SLOT.IsMatch(q[0])) return Err("Bad name."); byte t; string mod; long off; long[] offs; if (!ParsePath(q[1], out t, out mod, out off, out offs)) return Err("Bad path.");
   if (slots.Count >= 20 && !slots.ContainsKey(q[0])) return Err("Your list is full (20). Remove one first."); lock (gate) slots[q[0]] = new Slot { H = new List<Hit>(), Path = q[1], Mod = mod, Off = off, Offs = offs, Pt = t }; return "{\"ok\":true}"; }
  return null;
 }
}
