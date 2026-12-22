// CheeseDigg RE Engine bridge (first-party). Reads and writes Capcom RE Engine games from outside the game (no injection,
// no game files changed). Finds the engine's VM and type database (TDB 71 layout, e.g. Monster Hunter Rise), the static field
// table and the game's singleton objects, then reads/writes named fields: path "<singleton type>|field.field[i].field".
// Protocol (stdin/stdout JSON lines, like CeTableRuntime): {action, value} -> {ok, data | error}.
// actions: attach {executable, slots:[{id, path, min, max}]}, status, control {id, enabled, value}, restore, detach, scan {max}
using System; using System.Collections.Generic; using System.Diagnostics; using System.IO; using System.Linq; using System.Runtime.InteropServices; using System.Text; using System.Threading; using System.Web.Script.Serialization;
class ReBridge {
  [DllImport("kernel32")] static extern IntPtr OpenProcess(int a, bool b, int pid);
  [DllImport("kernel32")] static extern bool ReadProcessMemory(IntPtr h, long a, byte[] b, int n, out IntPtr r);
  [DllImport("kernel32")] static extern bool WriteProcessMemory(IntPtr h, long a, byte[] b, int n, out IntPtr r);
  [DllImport("kernel32")] static extern bool CloseHandle(IntPtr h);
  static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 64 << 20 };
  static readonly object Gate = new object();
  static IntPtr H; static Process Game; static long VM, TdbA, StaticTbl, TypesA; static int NumTypes;
  static byte[] TypesB, ImplB, PoolB, FieldsB, FimplB;
  // TDB 69 (Resident Evil Village and its demo): type entries are 0x50 bytes, name index in word 1 bits 36..53, parent in
  // word 0 bits 18..35, fields found by their declaring type, field offset = field word >> 38, flags = plain FieldAttributes
  static int Ver = 71, TS = 0x48; static bool Old { get { return Ver == 69 || Ver == 70; } } static Dictionary<int, List<int>> FieldsOf;
  // TDB 70 (updated Resident Evil 2/3/7 builds) uses the 69 layout with the names table at +0xD0
  static Dictionary<string, long> Singletons = new Dictionary<string, long>(); static DateTime SingletonsAt;
  class Slot { public string Id, Path, Type; public double Min, Max; public bool On; public double Value; public long Addr; public byte[] Original; public byte[] Mine; public string Problem; }
  static Dictionary<string, Slot> Slots = new Dictionary<string, Slot>();
  static volatile bool Quit;

  // ---------- memory ----------
  static byte[] R(long a, int n) { if (H == IntPtr.Zero || a < 0x10000 || n <= 0) return null; var b = new byte[n]; IntPtr r; return ReadProcessMemory(H, a, b, n, out r) && (long)r == n ? b : null; }
  static byte[] Big(long a, long n) { if (n <= 0 || n > 256L << 20) throw new Exception("The game's type data looks wrong"); var b = new byte[n]; for (long o = 0; o < n; o += 0x100000) { var c = R(a + o, (int)Math.Min(0x100000, n - o)); if (c == null) throw new Exception("Could not read the game's type data"); Buffer.BlockCopy(c, 0, b, (int)o, c.Length); } return b; }
  static long Q(long a) { var b = R(a, 8); return b == null ? 0 : BitConverter.ToInt64(b, 0); }
  static uint U(long a) { var b = R(a, 4); return b == null ? 0 : BitConverter.ToUInt32(b, 0); }

  // ---------- type database ----------
  static string PStr(int off) { if (off < 0 || off >= PoolB.Length) return ""; int e = Array.IndexOf(PoolB, (byte)0, off); return Encoding.UTF8.GetString(PoolB, off, (e < 0 ? PoolB.Length : e) - off); }
  static int ImplOf(int t) { return Old ? (int)((BitConverter.ToUInt64(TypesB, t * TS + 8) >> 36) & 0x3FFFF) : (int)((BitConverter.ToUInt64(TypesB, t * 0x48 + 8) >> 38) & 0x3FFFF); }
  static string[] NameCache;
  static string Name(int t) { if (t <= 0 || t >= NumTypes) return ""; if (NameCache[t] != null) return NameCache[t]; int i = ImplOf(t); if ((i + 1) * 0x30 > ImplB.Length) return NameCache[t] = ""; string ns = PStr(BitConverter.ToInt32(ImplB, i * 0x30 + 4)), n = PStr(BitConverter.ToInt32(ImplB, i * 0x30)); return NameCache[t] = ns.Length > 0 ? ns + "." + n : n; }
  static int Parent(int t) { return Old ? (int)((BitConverter.ToUInt64(TypesB, t * TS) >> 18) & 0x3FFFF) : (int)((BitConverter.ToUInt64(TypesB, t * 0x48) >> 19) & 0x7FFFF); }
  static int TypeOf(long o) { long info = Q(o); if (info < 0x10000) return -1; long ci = Q(info); if (ci < TypesA || (ci - TypesA) % TS != 0) return -1; long i = (ci - TypesA) / TS; return i > 0 && i < NumTypes ? (int)i : -1; }
  static long FieldBase(long o) { long info = Q(o); var b = R(info - 8, 4); int fp = b == null ? 0x10 : BitConverter.ToInt32(b, 0); return o + (fp > 0 && fp < 0x1000 ? fp : 0x10); }
  struct F { public string Name; public int Type, Off, Flags; }
  static Dictionary<int, F[]> FieldCache = new Dictionary<int, F[]>();
  static F[] Own(int x) {
    F[] c; if (FieldCache.TryGetValue(x, out c)) return c; var l = new List<F>();
    if (Old) { List<int> fl; if (FieldsOf.TryGetValue(x, out fl)) foreach (int f in fl) { ulong fw = BitConverter.ToUInt64(FieldsB, f * 8); int fi = (int)((fw >> 18) & 0x3FFFF); if ((fi + 1) * 12 > FimplB.Length) continue;
          l.Add(new F { Name = PStr((int)(BitConverter.ToUInt32(FimplB, fi * 12 + 8) & 0xFFFFFFF)), Type = (int)(BitConverter.ToUInt32(FimplB, fi * 12 + 4) & 0x3FFFF), Off = (int)(fw >> 38), Flags = BitConverter.ToUInt16(FimplB, fi * 12 + 2) }); }
      return FieldCache[x] = l.ToArray(); }
    ulong w4 = BitConverter.ToUInt64(TypesB, x * 0x48 + 0x20); int first = (int)((w4 >> 44) & 0x7FFFF);
    for (int f = first; f < first + 4000 && (f + 1) * 8 <= FieldsB.Length; f++) { ulong fw = BitConverter.ToUInt64(FieldsB, f * 8); if ((int)(fw & 0x7FFFF) != x) break; int fi = (int)((fw >> 19) & 0x7FFFF); if ((fi + 1) * 12 > FimplB.Length) break;
      l.Add(new F { Name = PStr((int)(BitConverter.ToUInt32(FimplB, fi * 12 + 8) & 0xFFFFFFF)), Type = (int)((fw >> 38) & 0x7FFFF), Off = (int)(BitConverter.ToUInt32(FimplB, fi * 12 + 4) & 0x3FFFFFF), Flags = BitConverter.ToUInt16(FimplB, fi * 12 + 2) >> 1 }); }
    return FieldCache[x] = l.ToArray();
  }
  static IEnumerable<F> AllFields(int t) { var chain = new List<int>(); for (int x = t, g = 0; x > 0 && x < NumTypes && g < 32; x = Parent(x), g++) chain.Add(x); for (int i = chain.Count - 1; i >= 0; i--) foreach (var f in Own(chain[i])) yield return f; }
  static bool IsStatic(F f) { return (f.Flags & 0x10) != 0; }
  static readonly Dictionary<string, string> Prim = new Dictionary<string, string> { { "System.Int32", "int32" }, { "System.UInt32", "uint32" }, { "System.Single", "float32" }, { "System.Boolean", "bool" }, { "System.Int16", "int16" }, { "System.UInt16", "uint16" }, { "System.Byte", "uint8" }, { "System.SByte", "int8" }, { "System.Int64", "int64" }, { "System.UInt64", "uint64" }, { "System.Double", "float64" } };
  static bool IsArray(long o) { int t = TypeOf(o); if (t < 0) return false; string n = Name(t); if (n.EndsWith("[]")) return true; if (n.Length > 0) return false; long et = Q(o + 0x10); return et >= TypesA && et < TypesA + (long)NumTypes * 0x48; }

  static void Find(int pid) {
    Game = Process.GetProcessById(pid); H = OpenProcess(0x438, false, pid); if (H == IntPtr.Zero) throw new Exception("CheeseDigg could not open the game");
    long baseA = (long)Game.MainModule.BaseAddress; int size = Game.MainModule.ModuleMemorySize;
    var img = new byte[size]; for (int o = 0; o < size; o += 0x10000) { int n = Math.Min(0x10000, size - o); var b = R(baseA + o, n); if (b != null) Buffer.BlockCopy(b, 0, img, o, n); }
    byte[] pat = { 0x48, 0x8B, 0x0D, 0, 0, 0, 0, 0xBA, 0xFF, 0xFF, 0xFF, 0xFF, 0xE8 }; var tried = new HashSet<long>();
    for (int i = 0; i + 13 <= img.Length; i++) {
      if (img[i] != 0x48 || img[i + 1] != 0x8B || img[i + 2] != 0x0D || img[i + 7] != 0xBA || img[i + 8] != 0xFF || img[i + 9] != 0xFF || img[i + 10] != 0xFF || img[i + 11] != 0xFF || img[i + 12] != 0xE8) continue;
      long g = baseA + i + 7 + BitConverter.ToInt32(img, i + 3); if (!tried.Add(g)) continue; long vm = Q(g); if (vm < 0x10000) continue; var vb = R(vm, 0x20000); if (vb == null) continue;
      for (int k = 0x30; k + 8 <= vb.Length; k += 8) { long p = BitConverter.ToInt64(vb, k); if (p < 0x10000 || U(p) != 0x00424454) continue; uint ver = U(p + 4);
        if (ver < 69 || ver > 71) throw new Exception("This RE Engine game uses type data version " + ver + ", which CheeseDigg does not read yet (only versions 69 to 71 work)");
        Ver = (int)ver; TS = ver == 71 ? 0x48 : 0x50; VM = vm; TdbA = p; StaticTbl = Q(vm + k - 0x30); LoadTdb(); return; } }
    throw new Exception("The game is still starting, or this is not an RE Engine game. Load your save and try again.");
  }
  static void LoadTdb() {
    var hd = R(TdbA, 0x100); NumTypes = (int)BitConverter.ToUInt32(hd, 0x0C); TypesA = BitConverter.ToInt64(hd, 0x60);
    if (NumTypes < 100 || NumTypes > 2000000) throw new Exception("The game's type data looks wrong");
    TypesB = Big(TypesA, (long)NumTypes * TS); ImplB = Big(BitConverter.ToInt64(hd, 0x68), (long)BitConverter.ToUInt32(hd, 0x18) * 0x30); PoolB = Big(BitConverter.ToInt64(hd, Ver == 69 ? 0xC8 : 0xD0), BitConverter.ToUInt32(hd, 0x50));
    FieldsB = Big(BitConverter.ToInt64(hd, 0x80), (long)BitConverter.ToUInt32(hd, 0x14) * 8); FimplB = Big(BitConverter.ToInt64(hd, 0x88), (long)BitConverter.ToUInt32(hd, 0x1C) * 12);
    FieldsOf = new Dictionary<int, List<int>>(); if (Old) for (int f = 1; f * 8 + 8 <= FieldsB.Length; f++) { int d = (int)(BitConverter.ToUInt64(FieldsB, f * 8) & 0x3FFFF); List<int> l; if (!FieldsOf.TryGetValue(d, out l)) FieldsOf[d] = l = new List<int>(); l.Add(f); }
    NameCache = new string[NumTypes]; FieldCache.Clear(); Singletons.Clear();
  }
  // every type's own static object fields -> the live objects they hold, by runtime type name (first one wins)
  static void RefreshSingletons() {
    var map = new Dictionary<string, long>();
    for (int t = 1; t < NumTypes; t++) { long st = 0; foreach (var f in Own(t)) { if (!IsStatic(f) || (f.Flags & 0x40) != 0 || Prim.ContainsKey(Name(f.Type))) continue; if (st == 0) { st = Q(StaticTbl + t * 8L); if (st < 0x10000) break; }
        long v = Q(st + f.Off); if (v < 0x10000 || (v & 7) != 0) continue; int rt = TypeOf(v); if (rt < 0) continue; string rn = Name(rt); if (rn.Length == 0 || map.ContainsKey(rn)) continue; map[rn] = v; } }
    Singletons = map; SingletonsAt = DateTime.UtcNow;
  }
  static long Anchor(string name) { long o; if ((DateTime.UtcNow - SingletonsAt).TotalSeconds > 5 || !Singletons.TryGetValue(name, out o) || TypeOf(o) < 0 || Name(TypeOf(o)) != name) { RefreshSingletons(); if (!Singletons.TryGetValue(name, out o)) return 0; } return o; }

  // A via.GameObject keeps its components in a chain: first at +0x18, each next at +0x18, owner at +0x10.
  // Path step "@ns/Type" (dots written as '/') = that object's component of exactly that type.
  static IEnumerable<long> Components(long go) { long c = Q(go + 0x18); var seen = new HashSet<long>(); while (c > 0x10000 && (c & 7) == 0 && seen.Add(c) && seen.Count <= 400) { if (Q(c + 0x10) != go) yield break; yield return c; c = Q(c + 0x18); } }
  static long Component(long go, string type) { int t = TypeOf(go); if (t < 0 || Name(t) != "via.GameObject") return 0; foreach (long c in Components(go)) { int ct = TypeOf(c); if (ct >= 0 && Name(ct) == type) return c; } return 0; }
  // "<anchor>|a.b[0].c" -> address + primitive type of the last field
  static long Resolve(string path, out string type) {
    type = null; int bar = path.IndexOf('|'); if (bar <= 0) throw new Exception("Bad trick path"); long o = Anchor(path.Substring(0, bar)); if (o == 0) return 0;
    var steps = path.Substring(bar + 1).Split('.'); if (steps.Length == 0 || steps.Length > 8) throw new Exception("Bad trick path");
    for (int s = 0; s < steps.Length; s++) {
      if (steps[s].StartsWith("@")) { if (s == steps.Length - 1) return 0; o = Component(o, steps[s].Substring(1).Replace('/', '.')); if (o == 0) return 0; continue; }
      string st = steps[s]; int idx = -1, lb = st.IndexOf('['); if (lb > 0) { idx = int.Parse(st.Substring(lb + 1, st.Length - lb - 2)); st = st.Substring(0, lb); }
      int t = TypeOf(o); if (t < 0) return 0; var f = AllFields(t).FirstOrDefault(x => x.Name == st && !IsStatic(x)); if (f.Name == null) return 0;
      long at = FieldBase(o) + f.Off; string tn = Name(f.Type);
      if (s == steps.Length - 1 && idx < 0) { string p; if (!Prim.TryGetValue(tn, out p)) return 0; type = p; return at; }
      o = Q(at); if (o < 0x10000) return 0;
      if (idx >= 0) { if (!IsArray(o) || idx < 0 || idx >= (int)U(o + 0x1C)) return 0; o = Q(o + 0x20 + idx * 8L); if (o < 0x10000) return 0; }
    }
    return 0;
  }
  static int Width(string t) { switch (t) { case "bool": case "uint8": case "int8": return 1; case "int16": case "uint16": return 2; case "int64": case "uint64": case "float64": return 8; default: return 4; } }
  static double Decode(string t, byte[] b) { switch (t) { case "bool": case "uint8": return b[0]; case "int8": return (sbyte)b[0]; case "int16": return BitConverter.ToInt16(b, 0); case "uint16": return BitConverter.ToUInt16(b, 0); case "int32": return BitConverter.ToInt32(b, 0); case "uint32": return BitConverter.ToUInt32(b, 0); case "float32": return BitConverter.ToSingle(b, 0); case "int64": return BitConverter.ToInt64(b, 0); case "uint64": return BitConverter.ToUInt64(b, 0); case "float64": return BitConverter.ToDouble(b, 0); } return 0; }
  static byte[] Encode(string t, double v) { switch (t) { case "bool": return new[] { (byte)(v != 0 ? 1 : 0) }; case "uint8": return new[] { (byte)Math.Max(0, Math.Min(255, Math.Round(v))) }; case "int8": return new[] { (byte)(sbyte)Math.Max(-128, Math.Min(127, Math.Round(v))) };
      case "int16": return BitConverter.GetBytes((short)Math.Max(short.MinValue, Math.Min(short.MaxValue, Math.Round(v)))); case "uint16": return BitConverter.GetBytes((ushort)Math.Max(0, Math.Min(ushort.MaxValue, Math.Round(v))));
      case "int32": return BitConverter.GetBytes((int)Math.Max(int.MinValue, Math.Min(int.MaxValue, Math.Round(v)))); case "uint32": return BitConverter.GetBytes((uint)Math.Max(0, Math.Min(uint.MaxValue, Math.Round(v)))); case "float32": return BitConverter.GetBytes((float)v);
      case "int64": return BitConverter.GetBytes((long)Math.Round(v)); case "uint64": return BitConverter.GetBytes((ulong)Math.Max(0, Math.Round(v))); case "float64": return BitConverter.GetBytes(v); } throw new Exception("Unknown value type"); }
  static bool Same(byte[] a, byte[] b) { return a != null && b != null && a.Length == b.Length && a.SequenceEqual(b); }
  static void Write(long a, byte[] b) { IntPtr r; if (!WriteProcessMemory(H, a, b, b.Length, out r) || (int)r != b.Length) throw new Exception("The game refused the change"); }

  // ---------- tricks ----------
  static void Apply(Slot s) {
    string type; long a = Resolve(s.Path, out type); if (a == 0) { s.Problem = "Not in the game world right now"; return; } s.Problem = null;
    var cur = R(a, Width(type)); if (cur == null) { s.Problem = "Not readable right now"; return; }
    var mine = Encode(type, s.Value);
    if (a != s.Addr) { s.Addr = a; s.Type = type; s.Original = cur; s.Mine = mine; } // a new place (new character/scene): remember its own original
    else if (!Same(cur, s.Mine) && !Same(cur, s.Original)) { /* the game changed it itself: keep holding */ }
    s.Mine = mine; if (!Same(cur, mine)) Write(a, mine);
  }
  static void Release(Slot s) { if (s.Addr == 0 || s.Original == null) return; var cur = R(s.Addr, s.Original.Length); if (Same(cur, s.Mine)) { try { Write(s.Addr, s.Original); } catch { } } s.Addr = 0; s.Original = null; s.Mine = null; }
  static void Pump() { while (!Quit) { Thread.Sleep(100); lock (Gate) { if (H == IntPtr.Zero) continue; if (Game != null && Game.HasExited) { Close(); continue; } foreach (var s in Slots.Values) if (s.On) { try { Apply(s); } catch (Exception e) { s.Problem = e.Message; } } } } }
  static void Close() { foreach (var s in Slots.Values) { if (s.On) { try { Release(s); } catch { } } s.On = false; } if (H != IntPtr.Zero) CloseHandle(H); H = IntPtr.Zero; Game = null; }

  static Dictionary<string, object> D(params object[] kv) { var d = new Dictionary<string, object>(); for (int i = 0; i + 1 < kv.Length; i += 2) d[(string)kv[i]] = kv[i + 1]; return d; }
  static object State() {
    var controls = new Dictionary<string, object>(); var values = new Dictionary<string, object>(); var problems = new Dictionary<string, object>();
    if (H != IntPtr.Zero) foreach (var s in Slots.Values) { if (s.On) controls[s.Id] = s.Value; string t; long a = 0; try { a = Resolve(s.Path, out t); if (a != 0) { var b = R(a, Width(t)); if (b != null) values[s.Id] = Decode(t, b); } } catch { } if (s.Problem != null) problems[s.Id] = s.Problem; }
    return D("connected", H != IntPtr.Zero, "loaded", H != IntPtr.Zero && Anchor(Slots.Values.Select(x => x.Path.Split('|')[0]).FirstOrDefault() ?? "") != 0, "pid", Game == null ? 0 : Game.Id, "controls", controls, "values", values, "problems", problems);
  }
  static object Attach(Dictionary<string, object> p) {
    Close(); string exe = Path.GetFullPath((string)p["executable"]); string name = Path.GetFileNameWithoutExtension(exe);
    var proc = Process.GetProcessesByName(name).FirstOrDefault(x => { try { return string.Equals(Path.GetFullPath(x.MainModule.FileName), exe, StringComparison.OrdinalIgnoreCase); } catch { return false; } });
    if (proc == null) throw new Exception("Start the game and load your save first");
    Find(proc.Id); Slots.Clear();
    object sl; if (p.TryGetValue("slots", out sl) && sl is object[]) foreach (Dictionary<string, object> s in (object[])sl) { var path = (string)s["path"]; if (path.IndexOf('|') <= 0 || path.Length > 400) continue;
        Slots[(string)s["id"]] = new Slot { Id = (string)s["id"], Path = path, Min = Convert.ToDouble(s["min"]), Max = Convert.ToDouble(s["max"]) }; }
    RefreshSingletons(); return State();
  }
  static object Control(Dictionary<string, object> v) {
    Slot s; if (!Slots.TryGetValue((string)v["id"], out s)) throw new Exception("Unknown cheat");
    if (!Convert.ToBoolean(v["enabled"])) { s.On = false; Release(s); return State(); }
    double val = Convert.ToDouble(v["value"]); if (double.IsNaN(val) || val < s.Min || val > s.Max) throw new Exception("Choose a value between " + s.Min + " and " + s.Max);
    s.Value = val; s.On = true; Apply(s); if (s.Problem != null) { s.On = false; throw new Exception(s.Problem + ": load into the game and try again"); } return State();
  }
  // Build Cheese: numbers and switches reachable from the game's singletons (game namespaces only)
  static object Scan(int max) {
    RefreshSingletons(); var rows = new List<object>(); var seen = new HashSet<long>();
    var q = new Queue<Tuple<string, string, long, int>>(); foreach (var kv in Singletons) if (Game0(kv.Key)) q.Enqueue(Tuple.Create(kv.Key, "", kv.Value, 0));
    int objects = 0;
    while (q.Count > 0 && rows.Count < max && objects < 20000) { var it = q.Dequeue(); if (!seen.Add(it.Item3)) continue; objects++; int t = TypeOf(it.Item3); if (t < 0) continue; long fb = FieldBase(it.Item3);
      foreach (var f in AllFields(t)) { if (IsStatic(f) || f.Name.Length == 0) continue; string tn = Name(f.Type), p, path = it.Item2.Length == 0 ? f.Name : it.Item2 + "." + f.Name; long at = fb + f.Off;
        if (Prim.TryGetValue(tn, out p)) { var b = R(at, Width(p)); if (b == null) continue; double v = Decode(p, b); if (double.IsNaN(v) || double.IsInfinity(v)) continue; rows.Add(D("anchor", it.Item1, "path", path, "field", f.Name, "class", Name(t), "type", p, "value", v)); if (rows.Count >= max) break; continue; }
        if (it.Item4 >= 3) continue; long o = Q(at); if (o < 0x10000 || (o & 7) != 0) continue;
        if (IsArray(o)) { int n = (int)U(o + 0x1C); for (int i = 0; i < Math.Min(n, 4); i++) { long e = Q(o + 0x20 + i * 8L); if (e > 0x10000 && TypeOf(e) >= 0 && Game0(Name(TypeOf(e)))) q.Enqueue(Tuple.Create(it.Item1, path + "[" + i + "]", e, it.Item4 + 1)); } continue; }
        int rt = TypeOf(o); if (rt < 0) continue; string rn = Name(rt);
        // a GameObject held by a manager (e.g. the player): look at its game components, at the holder's own depth
        if (rn == "via.GameObject") { if (it.Item4 <= 1 && path.IndexOf('@') < 0) foreach (long c in Components(o)) { int ct = TypeOf(c); if (ct < 0) continue; string cn = Name(ct); if (Game0(cn) && cn.IndexOf('/') < 0) q.Enqueue(Tuple.Create(it.Item1, path + ".@" + cn.Replace('.', '/'), c, it.Item4)); } continue; }
        if (Game0(rn)) q.Enqueue(Tuple.Create(it.Item1, path, o, it.Item4 + 1)); } }
    return D("rows", rows, "objects", objects, "singletons", Singletons.Count);
  }
  static bool Game0(string n) { return n.Length > 0 && !n.StartsWith("via.") && !n.StartsWith("System.") && !n.StartsWith("ace.") && n.IndexOf("Shell", StringComparison.Ordinal) < 0 && n.IndexOf("wwise", StringComparison.OrdinalIgnoreCase) < 0 && n.IndexOf("Effect", StringComparison.Ordinal) < 0 && n.IndexOf(".gui.", StringComparison.Ordinal) < 0; }
  static object Dispatch(string action, object value) {
    var v = value as Dictionary<string, object> ?? new Dictionary<string, object>();
    lock (Gate) {
      switch (action) {
        case "attach": return Attach(v);
        case "status": return State();
        case "control": return Control(v);
        case "restore": foreach (var s in Slots.Values) { if (s.On) Release(s); s.On = false; } return State();
        case "detach": Close(); return D("connected", false, "controls", new Dictionary<string, object>());
        case "scan": if (H == IntPtr.Zero) throw new Exception("Connect first"); return Scan(v.ContainsKey("max") ? Math.Min(20000, Convert.ToInt32(v["max"])) : 12000);
        case "ping": return D("ok", true);
      } }
    throw new Exception("Unknown trainer request");
  }
  static void Main() {
    var w = new Thread(Pump) { IsBackground = true }; w.Start();
    try { string line; while ((line = Console.ReadLine()) != null) { try { if (line.Length > 1048576) throw new Exception("Request too large"); var req = (Dictionary<string, object>)Json.DeserializeObject(line); object value; req.TryGetValue("value", out value);
          Console.WriteLine(Json.Serialize(D("ok", true, "data", Dispatch((string)req["action"], value)))); } catch (Exception e) { Console.WriteLine(Json.Serialize(D("ok", false, "error", e.Message))); } } }
    finally { Quit = true; lock (Gate) Close(); }
  }
}
