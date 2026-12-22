// CheeseDigg built-in Lua trainer (0.10.623). For games whose Lua is compiled into their own program (Hades: Lua 5.2 in
// EngineWin64s.dll), so there is no Lua DLL to load a bridge into. This helper reads the game's Lua tables straight from
// memory and changes numbers that already exist there. It never runs code inside the game and never changes code.
//
// It speaks the same one-line protocol as the Lua bridge (native/lua/bridge.lua), so engine/lua-live.cjs uses it the same
// way: TCP on 127.0.0.1 port 47933-47942, port written to %TEMP%\cheesedigg-lua-<pid>.port, every request starts with the
// token from %TEMP%\cheesedigg-lua-<pid>.token. Commands: ping, scan, keys, read, write, hold, unhold, unholdall, holds,
// speed / pause (not available: "ERR no speed" / "ERR no pause").
//
// Lua layouts (64-bit): 5.1 and 5.2 share the same offsets. TValue 16 bytes {value 8, int tt 4}. TString: tt +8, len +0x10,
// chars +0x18. Table: tt +8, lsizenode +0xB, array +0x18, node +0x20, sizearray +0x38. Node 40 bytes: value TValue 0,
// key value 0x10, key tt 0x18, next 0x20. Tags (low 4 bits): number 3, string 4, table 5 (5.2 sets 0x40 on collectables).
// Safety: only slots whose type is number are written; every write looks the slot up again first (tables can be rebuilt
// by the game at any time); objects are validated before use.
// Usage: CheeseDiggLuaMem.exe <pid>      (exits when the game exits)
using System; using System.Collections.Generic; using System.Diagnostics; using System.Globalization; using System.IO; using System.Linq;
using System.Net; using System.Net.Sockets; using System.Runtime.InteropServices; using System.Text; using System.Threading; using System.Threading.Tasks;

class LuaMem {
  const int PROTOCOL = 3, HOLD_MS = 5000, MAX_HOLDS = 64;
  [DllImport("kernel32", SetLastError = true)] static extern IntPtr OpenProcess(int a, bool b, int pid);
  [DllImport("kernel32")] static extern bool ReadProcessMemory(IntPtr h, long addr, byte[] buf, long n, out IntPtr read);
  [DllImport("kernel32")] static extern bool WriteProcessMemory(IntPtr h, long addr, byte[] buf, long n, out IntPtr w);
  [DllImport("kernel32")] static extern int VirtualQueryEx(IntPtr h, long addr, out MBI m, int len);
  [DllImport("kernel32")] static extern bool IsWow64Process(IntPtr h, out bool wow);
  [DllImport("kernel32")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [StructLayout(LayoutKind.Sequential)] struct MBI { public long Base, AllocBase; public int AllocProtect, pad1; public long Size; public int State, Protect, Type, pad2; }

  static IntPtr h; static int pid; static readonly object gate = new object();
  // 0.10.643: the global-table search has its own lock. It runs inside requests (which hold `gate`) when the game has replaced
  // its Lua state since the last look (Hades does that right after starting); its parallel workers waiting for `gate` froze
  // the helper forever, so every trick switch after that did nothing.
  static readonly object findGate = new object();
  static long G;                     // the global table
  static bool F;                     // 0.10.625: numbers are 4-byte floats (CryEngine: Prey, Kingdom Come) instead of doubles
  // 0.10.703 Lua 5.3 / 5.4 keep whole numbers (64-bit integers) and decimals apart by a variant of the number tag:
  // 5.3 integer 0x13 / float 0x03, 5.4 integer 0x03 / float 0x13. 5.4 tags are one byte; 5.4 table keys keep theirs at node+9.
  static bool V53, V54; static int LLEN;
  static int RawTag(byte[] b, int s) { return V54 ? b[s + TTO] : BitConverter.ToInt32(b, s + TTO); }
  static bool IsInt(int raw) { return V53 ? (raw & 0x3F) == 0x13 : V54 && (raw & 0x3F) == 0x03; }
  static double NumV(byte[] b, int off, int raw) { if (IsInt(raw)) return (double)BitConverter.ToInt64(b, off); return F ? (double)BitConverter.ToSingle(b, off) : BitConverter.ToDouble(b, off); }
  static double NumVal(byte[] b, int off) { return (V53 || V54) ? NumV(b, off, RawTag(b, off)) : F ? (double)BitConverter.ToSingle(b, off) : BitConverter.ToDouble(b, off); }
  // the type / number of a table key whose value starts at b[kv] (5.4: tag byte at node+9 = kv-7)
  static int KT(byte[] b, int kv) { if (!V54) return TT(b, kv); int t = b[kv - 7]; return t & 0x0F; }
  static double KNum(byte[] b, int kv) { return V54 ? NumV(b, kv, b[kv - 7]) : NumVal(b, kv); }
  // string length: Lua 5.3/5.4 short strings keep it in one byte, long ones (tag 0x14) as a size after the hash
  static long StrLen(byte[] hd, int o) { if (JIT) return BitConverter.ToUInt32(hd, o + SLEN); if (V53 || V54) return (hd[o + STT] & 0x3F) == 0x14 ? PtrAt(hd, o + LLEN) : hd[o + SLEN]; return PtrAt(hd, o + SLEN); }
  static string version = "Lua_5.2_mem";

  // ---- layout (0.10.696: 32-bit games too, Don't Starve) ----
  // 64-bit: see the header. 32-bit, Lua numbers are doubles: TValue 16 {value 8, tt +8}; TString tt +4, len +0xC (4 bytes),
  // chars +0x10; Table tt +4, lsizenode +7, array +0xC, node +0x10, sizearray +0x1C; Node 32 {value 0, key value 0x10,
  // key tt 0x18}. 32-bit with float numbers: TValue 8 {value 4, tt +4}; Node 20 {value 0, key value 8, key tt 12}.
  static int P = 8, TV = 16, TTO = 8, STT = 8, SLEN = 0x10, SCHR = 0x18, TTT = 8, TLSZ = 0xB, TARR = 0x18, TNODE = 0x20, TSA = 0x38, NODE = 40, NKV = 0x10, NKT = 0x18;
  // 0.10.701 LuaJIT (built into the game: Helldivers / Bitsquid). TValue 8 bytes: a double, or a 32-bit object reference with
  // the type tag ~N in the upper 4 bytes (GC64 builds: 64-bit word, pointer in the low 47 bits, tag = word >> 47).
  // Tables: gct 11, array (index 0 included) and hmask (hash size - 1) instead of lsizenode; Node 24 {value 0, key 8}.
  static bool JIT, GC64; static int THM; static int layout = 0;
  static void Layout32(bool floats) {
    P = 4; STT = 4; SLEN = 0xC; SCHR = 0x10; TTT = 4; TLSZ = 7; TARR = 0xC; TNODE = 0x10; TSA = 0x1C; JIT = false; GC64 = false;
    if (floats) { TV = 8; TTO = 4; NODE = 20; NKV = 8; NKT = 12; F = true; version = "Lua_5.1_float_mem32"; layout = 2; }
    else { TV = 16; TTO = 8; NODE = 32; NKV = 0x10; NKT = 0x18; F = false; version = "Lua_5.1_mem32"; layout = 1; }
  }
  static void Layout64() { P = 8; TV = 16; TTO = 8; STT = 8; SLEN = 0x10; SCHR = 0x18; TTT = 8; TLSZ = 0xB; TARR = 0x18; TNODE = 0x20; TSA = 0x38; NODE = 40; NKV = 0x10; NKT = 0x18; JIT = false; GC64 = false; F = false; version = "Lua_5.2_mem"; layout = 0; }
  // 3: LuaJIT 2.0 / older 2.1 (32-bit references), 4: LuaJIT 2.1 with string ids, 5/6: the same two as GC64 builds
  static void LayoutJit(int id) {
    JIT = true; F = false; TV = 8; TTO = 4; NODE = 24; NKV = 8; NKT = 12; layout = id; GC64 = id >= 5;
    if (!GC64) { P = 4; STT = 5; TTT = 5; TARR = 8; TNODE = 20; TSA = 24; THM = 28; SLEN = id == 4 ? 16 : 12; SCHR = id == 4 ? 20 : 16; version = is32 ? "LuaJIT_mem32" : "LuaJIT_mem"; }
    else { P = 8; STT = 9; TTT = 9; TARR = 16; TNODE = 40; TSA = 48; THM = 52; SLEN = id == 6 ? 20 : 16; SCHR = 24; version = "LuaJIT_gc64_mem"; }
  }
  // 0.10.703 Lua 5.3 (7: 64-bit, 8: 32-bit) and Lua 5.4 (9: 64-bit, 10: 32-bit), numbers are doubles.
  // 5.3 64: TValue 16 {value, int tag +8}; TString tt +8, short length byte +11, long length +16, text +24;
  //    Table tt +8, lsizenode +11, sizearray +12, array +16, node +24; Node 32 {value 0, key value 16, key tag 24}.
  // 5.3 32: TString tt +4, short length +7, long +12, text +16; Table tt +4, lsizenode +7, sizearray +8, array +12, node +16; Node 32.
  // 5.4: like 5.3 but tags are one byte and Node is 24 {value 0, value tag 8, key tag 9, key value 16} on both sizes.
  static void Layout5x(int id) {
    JIT = false; GC64 = false; F = false; V53 = id == 7 || id == 8; V54 = !V53; layout = id; TV = 16; TTO = 8;
    if (id == 7 || id == 9) { P = 8; STT = 8; SLEN = 11; LLEN = 16; SCHR = 24; TTT = 8; TLSZ = 11; TSA = 12; TARR = 16; TNODE = 24; }
    else { P = 4; STT = 4; SLEN = 7; LLEN = 12; SCHR = 16; TTT = 4; TLSZ = 7; TSA = 8; TARR = 12; TNODE = 16; }
    if (V53) { NODE = 32; NKV = 16; NKT = 24; version = P == 8 ? "Lua_5.3_mem" : "Lua_5.3_mem32"; } else { NODE = 24; NKV = 16; NKT = 9; version = P == 8 ? "Lua_5.4_mem" : "Lua_5.4_mem32"; }
  }
  static void UseLayout(int id) { V53 = V54 = false; if (id == 0) Layout64(); else if (id == 1 || id == 2) Layout32(id == 2); else if (id >= 7) Layout5x(id); else LayoutJit(id); }
  static long PtrAt(byte[] b, int o) { return P == 8 ? BitConverter.ToInt64(b, o) : (long)BitConverter.ToUInt32(b, o); }
  // the object a TValue at b[s] points to
  static long GcAt(byte[] b, int s) { return GC64 ? BitConverter.ToInt64(b, s) & 0x7FFFFFFFFFFFL : PtrAt(b, s); }
  // the Lua type of the TValue at b[s]: 0 nil, 1 boolean, 3 number, 4 string, 5 table, 6 function, 7 anything else
  static int TT(byte[] b, int s) {
    if (V53 || V54) { int t = RawTag(b, s) & 0x7F; return t & 0x0F; }
    if (!JIT) { int t = BitConverter.ToInt32(b, s + TTO); int l = t & 0x0F; if (l == 3 && (t & 0x3F) != 3) return 7; return l; }
    uint it = GC64 ? (uint)(BitConverter.ToInt64(b, s) >> 47) : BitConverter.ToUInt32(b, s + 4);
    if (it < 0xFFFFFFF2u) return 3;
    switch (~it) { case 0: return 0; case 1: case 2: return 1; case 4: return 4; case 11: return 5; case 8: return 6; default: return 7; }
  }
  static bool is32;

  // ---- memory ----
  static byte[] R(long a, int n) { if (a < 0x10000 || n <= 0) return null; var b = new byte[n]; IntPtr r; return ReadProcessMemory(h, a, b, n, out r) && (long)r == n ? b : null; }
  static bool Ptr(long v) { return P == 8 ? v >= 0x10000 && v < 0x7FFFFFFFFFFF && (v & 7) == 0 : v >= 0x10000 && v <= 0xFFFFFFFF && (v & 3) == 0; }
  static List<KeyValuePair<long, long>> Regions() {
    var l = new List<KeyValuePair<long, long>>(); long a = 0x10000; MBI m; int sz = Marshal.SizeOf(typeof(MBI));
    while (a < 0x7FFFFFFF0000 && VirtualQueryEx(h, a, out m, sz) != 0) { if (m.State == 0x1000 && (m.Protect & 0x04) != 0 && (m.Protect & 0x100) == 0 && m.Type == 0x20000) l.Add(new KeyValuePair<long, long>(m.Base, m.Size)); a = m.Base + Math.Max(m.Size, 0x1000); }
    return l;
  }

  // ---- Lua objects ----
  static readonly Dictionary<long, string> strCache = new Dictionary<long, string>(); static int strCacheAt;
  static string Str(long ts) {
    // audit 2026-12-04: the cache is used by the parallel search workers too (lock), and it is emptied every 2 s and whenever the
    // game's Lua state is found again: the game frees and reuses string memory, so an old entry could name the wrong field.
    if (!Ptr(ts)) return null; string s; lock (strCache) { int now = Environment.TickCount; if (unchecked(now - strCacheAt) > 2000 || unchecked(now - strCacheAt) < 0) { strCache.Clear(); strCacheAt = now; } if (strCache.TryGetValue(ts, out s)) return s; }
    var hd = R(ts, SCHR); if (hd == null || (hd[STT] & 0x0F) != 4) return null; long len = StrLen(hd, 0); if (len < 0 || len > 200) return null;
    var b = len == 0 ? new byte[0] : R(ts + SCHR, (int)len); if (b == null) return null; s = Encoding.UTF8.GetString(b);
    lock (strCache) { if (strCache.Count > 200000) strCache.Clear(); strCache[ts] = s; } return s;
  }
  // a table header: node array, its size, array part
  struct Tab { public long t, node, array; public int nodes, sizearray; }
  static bool TableAt(long t, out Tab tb) {
    tb = new Tab(); if (!Ptr(t)) return false; var b = R(t, 0x40); if (b == null || (JIT ? b[TTT] != 11 : (b[TTT] & 0x0F) != 5)) return false;
    int nodes;
    if (JIT) { uint hm = BitConverter.ToUInt32(b, THM); if (hm > (1u << 26) || ((hm + 1) & hm) != 0) return false; nodes = (int)hm + 1; }
    else { int lsz = b[TLSZ]; if (lsz > 26) return false; nodes = 1 << lsz; }
    long node = PtrAt(b, TNODE), arr = PtrAt(b, TARR); int sa = BitConverter.ToInt32(b, TSA);
    if (!Ptr(node) || sa < 0 || sa > (1 << 26) || (sa > 0 && !Ptr(arr))) return false;
    tb = new Tab { t = t, node = node, array = arr, nodes = nodes, sizearray = sa }; return true;
  }
  // a key: string name or whole number
  struct Key { public string s; public double n; public bool num; public bool wild; }
  // the value slot (TValue address) of key k in table t, or 0
  static long Slot(long t, Key k) {
    Tab tb; if (!TableAt(t, out tb)) return 0;
    int ab = JIT ? 0 : 1;  // LuaJIT keeps index 0 in the array part too
    if (k.num && k.n >= ab && k.n - ab < tb.sizearray && k.n == Math.Floor(k.n)) return tb.array + ((long)k.n - ab) * TV;
    var b = R(tb.node, tb.nodes * NODE); if (b == null) return 0;
    for (int i = 0; i < tb.nodes; i++) { int o = i * NODE, ktt = KT(b, o + NKV);
      if (k.num) { if (ktt == 3 && KNum(b, o + NKV) == k.n) return tb.node + o; }
      else if (ktt == 4 && Str(GcAt(b, o + NKV)) == k.s) return tb.node + o; }
    return 0;
  }
  // 0.10.701: true/false values (game switches like Helldivers' player_invincibility). LuaJIT keeps them in the tag alone
  // (~1 false, ~2 true); regular Lua as an int 0/1 with tag 1. 0.10.761: GC64 LuaJIT keeps them in the whole 64-bit word
  // (~((~tag) << 47): true 0xFFFEFFFFFFFFFFFF, false 0xFFFF7FFFFFFFFFFF), proven on LuaJIT 2.1 built from the official source.
  const ulong GC64_TRUE = 0xFFFEFFFFFFFFFFFFUL, GC64_FALSE = 0xFFFF7FFFFFFFFFFFUL;
  static bool BoolAt(long tv, out bool v) { v = false; var b = R(tv, TV); if (b == null || TT(b, 0) != 1) return false; v = JIT && GC64 ? BitConverter.ToUInt64(b, 0) == GC64_TRUE : JIT ? BitConverter.ToUInt32(b, 4) == 0xFFFFFFFDu : V54 ? (b[TTO] & 0x3F) == 0x11 : BitConverter.ToInt32(b, 0) != 0; return true; }
  static bool WriteBool(long tv, bool v) { bool cur; if (!BoolAt(tv, out cur)) return false; if (cur == v) return true; IntPtr w;
    if (JIT && GC64) return WriteProcessMemory(h, tv, BitConverter.GetBytes(v ? GC64_TRUE : GC64_FALSE), 8, out w);
    if (V54) return WriteProcessMemory(h, tv + TTO, new byte[] { (byte)(v ? 0x11 : 0x01) }, 1, out w);
    return JIT ? WriteProcessMemory(h, tv + 4, BitConverter.GetBytes(v ? 0xFFFFFFFDu : 0xFFFFFFFEu), 4, out w) : WriteProcessMemory(h, tv, BitConverter.GetBytes(v ? 1 : 0), 4, out w); }
  static long ResolveBool(string p) {
    bool wild; var keys = Parse(p, out wild); if (keys == null || wild || !EnsureGlobals()) return 0; long t = G;
    for (int j = 0; j < keys.Count - 1; j++) { long s = Slot(t, keys[j]); if (s == 0) return 0; t = TableValue(s); if (t == 0) return 0; }
    long last = Slot(t, keys[keys.Count - 1]); bool v; return last != 0 && BoolAt(last, out v) ? last : 0;
  }
  static bool NumAt(long tv, out double v) { v = 0; var b = R(tv, TV); if (b == null || TT(b, 0) != 3) return false; v = NumVal(b, 0); return !double.IsNaN(v); }
  static long TableValue(long tv) { var b = R(tv, TV); if (b == null || TT(b, 0) != 5) return 0; long t = GcAt(b, 0); return Ptr(t) ? t : 0; }

  // ---- finding the global table: the table whose "_G" entry points to itself ----
  static bool IsGlobals(long t) { long s = Slot(t, new Key { s = "_G" }); if (s != 0 && TableValue(s) == t) return true; return envMode && IsEnv(t); }
  // 0.10.703 games that remove _G (Starbound: one environment per script): a table holding the standard toolkit
  // (pairs as a function, string and math as tables) is a script's global table
  static bool envMode;
  static bool IsEnv(long t) { long a = Slot(t, new Key { s = "pairs" }), b = Slot(t, new Key { s = "string" }), c = Slot(t, new Key { s = "math" }); if (a == 0 || b == 0 || c == 0) return false; var x = R(a, TV); return x != null && TT(x, 0) == 6 && TableValue(b) != 0 && TableValue(c) != 0; }
  static long FindEnv(List<KeyValuePair<long, long>> regions) {  // 0.10.761: LuaJIT layouts too (tables: gct 11 + hash mask)
    var strs = new System.Collections.Concurrent.ConcurrentBag<long>(); var wb = Encoding.ASCII.GetBytes("pairs\0");
    Parallel.ForEach(regions, new ParallelOptions { MaxDegreeOfParallelism = 6 }, r => {
      for (long off = 0; off < r.Value; off += 0x400000) { int n = (int)Math.Min(0x400000 + 32, r.Value - off); var b = R(r.Key + off, n); if (b == null) continue; int cs = SCHR % 8 == 0 ? 8 : 4;
        for (int i = SCHR; i + wb.Length <= b.Length; i += cs) { bool ok = true; for (int j = 0; j < wb.Length; j++) if (b[i + j] != wb[j]) { ok = false; break; } if (ok && (b[i - SCHR + STT] & 0x0F) == 4 && StrLen(b, i - SCHR) == 5) strs.Add(r.Key + off + i - SCHR); } } });
    if (strs.Count == 0) return 0; var keys = new HashSet<long>(strs); long lo = keys.Min(), hi = keys.Max(); int step = P == 8 ? 8 : 4;
    var nodes = new System.Collections.Concurrent.ConcurrentBag<long>();
    Parallel.ForEach(regions, new ParallelOptions { MaxDegreeOfParallelism = 6 }, r => {
      for (long off = 0; off < r.Value; off += 0x400000) { int n = (int)Math.Min(0x400000 + 64, r.Value - off); var b = R(r.Key + off, n); if (b == null) continue;
        for (int i = NKV; i + 0x10 <= b.Length; i += step) { long v = GcAt(b, i); if (v < lo || v > hi || !keys.Contains(v) || KT(b, i) != 4 || TT(b, i - NKV) != 6) continue; nodes.Add(r.Key + off + i - NKV); } } });
    if (nodes.Count == 0) return 0; var sorted = nodes.Distinct().OrderBy(x => x).ToArray();
    // the tables owning those nodes; the biggest one that holds the toolkit wins
    long best = 0; int bestN = 0; object bl = new object(); int tstep = P == 8 ? 8 : 4;
    Parallel.ForEach(regions, new ParallelOptions { MaxDegreeOfParallelism = 6 }, r => {
      for (long off = 0; off < r.Value; off += 0x400000) { int n = (int)Math.Min(0x400000 + 64, r.Value - off); var b = R(r.Key + off, n); if (b == null) continue;
        for (int i = 0; i + 0x40 <= b.Length; i += tstep) { int cnt;
          if (JIT) { if (b[i + TTT] != 11) continue; uint hm = BitConverter.ToUInt32(b, i + THM); if (hm > (1u << 20) || ((hm + 1) & hm) != 0) continue; cnt = (int)hm + 1; }
          else { if ((b[i + TTT] & 0x3F) != 5) continue; int lz = b[i + TLSZ]; if (lz > 20) continue; cnt = 1 << lz; }
          long node = PtrAt(b, i + TNODE); if (!Ptr(node)) continue; long end = node + (long)NODE * cnt;
          int k = Array.BinarySearch(sorted, node); if (k < 0) k = ~k; if (k >= sorted.Length || sorted[k] >= end || (sorted[k] - node) % NODE != 0) continue;
          long t = r.Key + off + i; if (!IsEnv(t)) continue; lock (bl) { if (cnt > bestN) { bestN = cnt; best = t; } } } } });
    return best;
  }
  static void SaveCache(long g) { try { File.WriteAllText(CacheFile(), g.ToString("x") + ":" + layout.ToString(CultureInfo.InvariantCulture) + (envMode ? ":env" : "")); } catch { } }
  static string CacheFile() { return Path.Combine(Path.GetTempPath(), "cheesedigg-luamem-" + pid + ".txt"); }
  static long FindGlobals() {
    try { var c = File.ReadAllText(CacheFile()).Trim().Split(':'); int id = c.Length > 1 ? (c[1] == "f" ? 2 : int.Parse(c[1], CultureInfo.InvariantCulture)) : (is32 ? 1 : 0);
      if (is32 ? !(id >= 1 && id <= 4 || id == 8 || id == 10) : !(id == 0 || (id >= 3 && id <= 7) || id == 9)) throw new Exception(); UseLayout(id); envMode = c.Length > 2 && c[2] == "env"; long g = Convert.ToInt64(c[0], 16); if (IsGlobals(g)) return g; envMode = false; } catch { }
    // regular Lua first (every game that worked before finds its table at the first try), then the LuaJIT layouts
    int[] order = is32 ? new[] { 1, 2, 8, 10, 3, 4 } : new[] { 0, 7, 9, 3, 4, 5, 6 };
    envMode = false; foreach (int id in order) { UseLayout(id); long r = FindWith(); if (r != 0) return r; }
    // no _G anywhere (Starbound): the biggest table holding the standard toolkit (every layout, LuaJIT too since 0.10.761)
    foreach (int id in order) { UseLayout(id); long e = FindEnv(Regions()); if (e != 0) { envMode = true; SaveCache(e); return e; } }
    UseLayout(order[0]); return 0;
  }
  static long FindWith() {
    var regions = Regions(); int step = P == 8 ? 8 : 4;
    // 1) string objects "_G" (objects are 8-aligned, so their text is too)
    var strs = new System.Collections.Concurrent.ConcurrentBag<long>();
    Parallel.ForEach(regions, new ParallelOptions { MaxDegreeOfParallelism = 6 }, r => {
      for (long off = 0; off < r.Value; off += 0x400000) { int n = (int)Math.Min(0x400000 + 32, r.Value - off); var b = R(r.Key + off, n); if (b == null) continue;
        int cs = SCHR % 8 == 0 ? 8 : 4;  // LuaJIT 2.1 text starts 4 bytes into an 8-byte block
        for (int i = SCHR; i + 3 <= b.Length; i += cs) { if (b[i] != (byte)'_' || b[i + 1] != (byte)'G' || b[i + 2] != 0) continue; if ((b[i - SCHR + STT] & 0x0F) == 4 && StrLen(b, i - SCHR) == 2) strs.Add(r.Key + off + i - SCHR); } }
    });
    if (strs.Count == 0) return 0;
    var keys = new HashSet<long>(strs); long lo = keys.Min(), hi = keys.Max();
    // 2) table slots keyed by one of them whose value is a table; that table must point to itself under "_G"
    long found = 0;
    Parallel.ForEach(regions, new ParallelOptions { MaxDegreeOfParallelism = 6 }, (r, st) => {
      for (long off = 0; off < r.Value && found == 0; off += 0x400000) { int n = (int)Math.Min(0x400000 + 32, r.Value - off); var b = R(r.Key + off, n); if (b == null) continue;
        for (int i = NKV; i + 0x10 <= b.Length; i += step) { long v = GcAt(b, i); if (v < lo || v > hi || !keys.Contains(v)) continue; if (KT(b, i) != 4) continue;
          if (TT(b, i - NKV) != 5) continue; long t = GcAt(b, i - NKV); if (!Ptr(t)) continue;
          lock (findGate) { if (found == 0 && IsGlobals(t)) { found = t; st.Stop(); } } } }
    });
    if (found != 0) SaveCache(found);
    return found;
  }
  static bool EnsureGlobals() { if (G != 0 && IsGlobals(G)) return true; lock (strCache) strCache.Clear(); G = FindGlobals(); lock (strCache) strCache.Clear(); if (G != 0 && !is32 && !JIT && !V53 && !V54) DetectNumbers(); return G != 0; }
  static void DetectNumbers() {
    Tab tb; if (!TableAt(G, out tb)) return; var b = R(tb.node, tb.nodes * NODE); if (b == null) return; int asDouble = 0, asFloat = 0;
    for (int i = 0; i < tb.nodes; i++) { int o = i * NODE; if ((BitConverter.ToInt32(b, o + TTO) & 0x3F) != 3) continue; double d = BitConverter.ToDouble(b, o); float fl = BitConverter.ToSingle(b, o);
      bool dOk = d == 0 || (Math.Abs(d) > 1e-6 && Math.Abs(d) < 1e15); bool fOk = !float.IsNaN(fl) && (fl == 0 || (Math.Abs(fl) > 1e-6 && Math.Abs(fl) < 1e15));
      if (dOk && d != 0) asDouble++; else if (!dOk && fOk) asFloat++; }
    F = asFloat > asDouble * 2 && asFloat >= 10; version = F ? "Lua_5.1_float_mem" : "Lua_5.2_mem";
  }

  // ---- paths: _G.a.b[3]["k"].x, one [*] allowed ----
  static List<Key> Parse(string p, out bool wild) {
    wild = false; if (p == null || p.Length > 400 || !p.StartsWith("_G")) return null; var keys = new List<Key>(); int i = 2;
    while (i < p.Length) {
      if (p[i] == '.') { int s = i + 1, e = s; while (e < p.Length && (char.IsLetterOrDigit(p[e]) || p[e] == '_')) e++; if (e == s || char.IsDigit(p[s])) return null; keys.Add(new Key { s = p.Substring(s, e - s) }); i = e; }
      else if (string.CompareOrdinal(p, i, "[*]", 0, 3) == 0) { if (wild) return null; wild = true; keys.Add(new Key { wild = true }); i += 3; }
      else if (p[i] == '[' && i + 1 < p.Length && p[i + 1] == '"') { int e = p.IndexOf("\"]", i + 2, StringComparison.Ordinal); if (e < 0) return null; keys.Add(new Key { s = p.Substring(i + 2, e - i - 2) }); i = e + 2; }
      else if (p[i] == '[') { int e = p.IndexOf(']', i); long n; if (e < 0 || !long.TryParse(p.Substring(i + 1, e - i - 1), NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out n)) return null; keys.Add(new Key { num = true, n = n }); i = e + 1; }
      else return null;
      if (keys.Count > 24) return null;
    }
    if (keys.Count == 0 || keys[keys.Count - 1].wild) return null; return keys;
  }
  // the number slot for a plain path, or 0
  static long Resolve(string p) {
    bool wild; var keys = Parse(p, out wild); if (keys == null || wild || !EnsureGlobals()) return 0; long t = G;
    for (int j = 0; j < keys.Count - 1; j++) { long s = Slot(t, keys[j]); if (s == 0) return 0; t = TableValue(s); if (t == 0) return 0; }
    long last = Slot(t, keys[keys.Count - 1]); double v; return last != 0 && NumAt(last, out v) ? last : 0;
  }
  // every number slot a group path matches (at most 2000)
  static List<long> Each(string p) {
    var outp = new List<long>(); bool wild; var keys = Parse(p, out wild); if (keys == null || !EnsureGlobals()) return outp;
    Action<long, int> walk = null; walk = (t, j) => {
      if (outp.Count >= 2000) return; var k = keys[j];
      if (j == keys.Count - 1) { long s = Slot(t, k); double v; if (s != 0 && NumAt(s, out v)) outp.Add(s); return; }
      if (k.wild) { foreach (var e in Entries(t, 4000)) { long ct = TableValue(e.Value); if (ct != 0) walk(ct, j + 1); if (outp.Count >= 2000) return; } }
      else { long s = Slot(t, k); long ct = s == 0 ? 0 : TableValue(s); if (ct != 0) walk(ct, j + 1); }
    };
    walk(G, 0); return outp;
  }
  // (key text or null for non-string keys, value slot) of a table: array part as numbers 1..n, then the hash part
  static IEnumerable<KeyValuePair<object, long>> Entries(long t, int max) {
    Tab tb; if (!TableAt(t, out tb)) yield break; int n = 0;
    int ab = JIT ? 0 : 1;
    for (int i = 0; i < tb.sizearray && n < max; i++, n++) yield return new KeyValuePair<object, long>((double)(i + ab), tb.array + (long)i * TV);
    var b = R(tb.node, tb.nodes * NODE); if (b == null) yield break;
    for (int i = 0; i < tb.nodes && n < max; i++) { int o = i * NODE, ktt = KT(b, o + NKV), vtt = TT(b, o); if (vtt == 0) continue;
      object k = ktt == 4 ? (object)Str(GcAt(b, o + NKV)) : ktt == 3 ? (object)KNum(b, o + NKV) : null; if (k == null) continue; n++; yield return new KeyValuePair<object, long>(k, tb.node + o); }
  }
  static bool Ident(string s) { if (string.IsNullOrEmpty(s) || s.Length > 64 || !(char.IsLetter(s[0]) || s[0] == '_')) return false; foreach (char c in s) if (!(c < 128 && (char.IsLetterOrDigit(c) || c == '_'))) return false; return true; }
  static string Seg(object k) {
    var s = k as string; if (s != null) { if (Ident(s)) return "." + s; if (s.Length <= 60 && s.IndexOfAny(new[] { '"', '\\', '[', ']', ' ', '\t', '\r', '\n' }) < 0 && !s.Any(char.IsControl)) return "[\"" + s + "\"]"; return null; }
    if (k is double) { double d = (double)k; if (d == Math.Floor(d) && d >= -1e9 && d <= 1e9) return "[" + ((long)d).ToString(CultureInfo.InvariantCulture) + "]"; } return null;
  }
  static string Num(double v) { return v.ToString("R", CultureInfo.InvariantCulture); }

  // ---- scan: bounded breadth-first walk from the global table (same rules as bridge.lua) ----
  static readonly System.Text.RegularExpressions.Regex PROP = new System.Text.RegularExpressions.Regex(@"\._\.[A-Za-z_][A-Za-z0-9_]*$");
  static readonly System.Text.RegularExpressions.Regex SWITCH = new System.Text.RegularExpressions.Regex("(?i)(invincib|invulnerab|god_?mode|immortal|infinite|unlimited|no_?damage|one_?hit|no_?clip)");
  static readonly string[] STD = { "string", "table", "math", "io", "os", "coroutine", "debug", "bit", "bit32", "jit", "ffi", "utf8", "package" };
  static string Scan() {
    if (!EnsureGlobals()) return "#tables\t0\t0\t0\n";
    var sb = new StringBuilder(); int nout = 0, visited = 0; long budget = 1500000; var seen = new HashSet<long> { G };
    foreach (var name in STD) { long s = Slot(G, new Key { s = name }); long t = s == 0 ? 0 : TableValue(s); if (t != 0) seen.Add(t); }
    // 0.10.697: two queues: tables under live-sounding names (players, character, state...) are explored first, so a huge Lua
    // state (Don't Starve Together's server) still reaches the player's values before the table limit
    var q = new Queue<Tuple<long, string, int>>(); var live = new Queue<Tuple<long, string, int>>(); var liveSet = new HashSet<long>();
    q.Enqueue(Tuple.Create(G, "_G", 0)); var sw = Stopwatch.StartNew();
    while ((q.Count > 0 || live.Count > 0) && visited < 40000 && nout < 40000 && budget > 0 && sw.ElapsedMilliseconds < 30000) {
      var cur = live.Count > 0 ? live.Dequeue() : q.Dequeue(); bool curLive = liveSet.Contains(cur.Item1); visited++; Tab tb; if (!TableAt(cur.Item1, out tb)) continue; int cap = cur.Item3 == 0 ? 30000 : 4000, cnt = 0;
      bool bigArray = tb.sizearray > 16; var kids = new List<Tuple<int, long, string>>();
      foreach (var e in Entries(cur.Item1, cap + (bigArray ? tb.sizearray : 0))) {
        if (bigArray && e.Key is double && (double)e.Key <= tb.sizearray) continue;  // big arrays (grids, long lists) are skipped
        if (++cnt > cap || --budget <= 0) break;
        var b = R(e.Value, TV); if (b == null) continue; int vtt = TT(b, 0);
        var ks = e.Key as string;
        // 0.10.697: Klei's watched values (Don't Starve Together) are kept as  component._.name = { value, setter }:
        // the number at [1] of such a cell is the stat itself
        if (vtt == 3 && ks == null && e.Key is double && (double)e.Key == 1 && PROP.IsMatch(cur.Item2)) { double v = NumVal(b, 0); if (!double.IsNaN(v) && v > -1e15 && v < 1e15) { sb.Append(cur.Item2).Append("[1]\t").Append(Num(v)).Append('\t').Append(cur.Item3).Append('\n'); if (++nout >= 40000) break; } continue; }
        // 0.10.701: game switches (true/false) with names like player_invincibility / infinite_respawns, reported as bool:0|1
        if (vtt == 1 && ks != null && Ident(ks) && SWITCH.IsMatch(ks)) { bool bv; if (BoolAt(e.Value, out bv)) { sb.Append(cur.Item2).Append('.').Append(ks).Append("\tbool:").Append(bv ? '1' : '0').Append('\t').Append(cur.Item3).Append('\n'); if (++nout >= 40000) break; } continue; }
        if (vtt == 3) { double v = NumVal(b, 0); if (ks != null && Ident(ks) && !double.IsNaN(v) && v > -1e15 && v < 1e15) { sb.Append(cur.Item2).Append('.').Append(ks).Append('\t').Append(Num(v)).Append('\t').Append(cur.Item3).Append('\n'); if (++nout >= 40000) break; } }
        else if (vtt == 5 && cur.Item3 < 7) { long ct = GcAt(b, 0); if (!Ptr(ct) || seen.Contains(ct)) continue; string s = Seg(e.Key); if (s == null) continue;
          if (e.Key is double && ((double)e.Key < 1 || (double)e.Key > 16)) continue; if (cur.Item2.Length + s.Length > 300) continue; kids.Add(Tuple.Create(Rank(e.Key as string), ct, s)); }
      }
      foreach (var k in kids.OrderBy(x => x.Item1)) { if (seen.Contains(k.Item2)) continue; seen.Add(k.Item2); var item = Tuple.Create(k.Item2, cur.Item2 + k.Item3, cur.Item3 + 1);
        if (k.Item1 == 0 || (curLive && k.Item1 == 1)) { liveSet.Add(k.Item2); live.Enqueue(item); } else q.Enqueue(item); }
    }
    sb.Append("#tables\t").Append(visited).Append('\t').Append(q.Count + live.Count).Append('\t').Append(budget).Append('\n'); return sb.ToString();
  }
  // 0 = sounds like live game state, 1 = neutral, 2 = data / UI / leftovers (PascalCase and snake_case words)
  static readonly System.Text.RegularExpressions.Regex LIVEW = new System.Text.RegularExpressions.Regex("^(current|state|game|run|player|players|hero|character|save|profile|inventory|resources|wallet|session|world|stats)$"), JUNKW = new System.Text.RegularExpressions.Regex("^(data|ui|ids|anchors|lookup|spacing|voice|lines|cache|record|records|args|last|format|presentation|text|defaults|settings|config|order|ordering|reverse|template|templates|debug|test|tests)$");
  static int Rank(string name) { if (name == null) return 1; var words = System.Text.RegularExpressions.Regex.Matches(name, "[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+").Cast<System.Text.RegularExpressions.Match>().Select(m => m.Value.ToLowerInvariant()).ToList(); if (words.Any(w => JUNKW.IsMatch(w))) return 2; if (words.Any(w => LIVEW.IsMatch(w))) return 0; return 1; }
  static string Keys(string p) {
    long t; if (p == null || p == "_G") { if (!EnsureGlobals()) return "ERR missing\n"; t = G; }
    else { bool wild; var keys = Parse(p, out wild); if (keys == null || wild || !EnsureGlobals()) return "ERR missing\n"; t = G; foreach (var k in keys) { long s = Slot(t, k); t = s == 0 ? 0 : TableValue(s); if (t == 0) return "ERR missing\n"; } }
    var sb = new StringBuilder(); int n = 0;
    foreach (var e in Entries(t, 400)) { var b = R(e.Value, TV); if (b == null) continue; int tt = TT(b, 0); string seg = Seg(e.Key) ?? "<key>";
      string type = tt == 0 ? "nil" : tt == 1 ? "boolean" : tt == 3 ? "number" : tt == 4 ? "string" : tt == 5 ? "table" : tt == 6 ? "function" : "userdata";
      sb.Append(seg).Append('\t').Append(type); if (tt == 3) sb.Append('\t').Append(Num(NumVal(b, 0))); else if (tt == 4) { var s = Str(GcAt(b, 0)); if (s != null) sb.Append('\t').Append(s.Length > 40 ? s.Substring(0, 40) : s); }
      sb.Append('\n'); if (++n >= 400) break; }
    return sb.ToString();
  }

  // ---- holds: re-applied about 60 times a second ----
  class Hold { public double value, seen; public long until; public int frames, fights; public bool group, isBool; public Dictionary<long, double> orig = new Dictionary<long, double>(); }
  static readonly Dictionary<string, Hold> holds = new Dictionary<string, Hold>();
  static long Now() { return Environment.TickCount & 0x7FFFFFFF; }
  static bool WriteNum(long slot, double v) { double cur; if (!NumAt(slot, out cur)) return false; /* only an existing number */ IntPtr w;
    // 0.10.703 Lua 5.3/5.4 whole numbers stay whole numbers (64-bit integer, rounded) so the game's integer math keeps working
    if (V53 || V54) { var tb = R(slot, TV); if (tb != null && IsInt(RawTag(tb, 0))) { if (Math.Abs(v) > 9e15) return false; return WriteProcessMemory(h, slot, BitConverter.GetBytes((long)Math.Round(v, MidpointRounding.AwayFromZero)), 8, out w); } }
    if (F) { if (Math.Abs(v) > 3e38) return false; return WriteProcessMemory(h, slot, BitConverter.GetBytes((float)v), 4, out w); } return WriteProcessMemory(h, slot, BitConverter.GetBytes(v), 8, out w); }
  static void RestoreGroup(Hold hd) { foreach (var kv in hd.orig) { double cur; if (NumAt(kv.Key, out cur) && cur == hd.value) WriteNum(kv.Key, kv.Value); } hd.orig.Clear(); }
  static void Drop(string p) { Hold hd; if (holds.TryGetValue(p, out hd)) { if (hd.group) RestoreGroup(hd); holds.Remove(p); } }
  static int ApplyGroup(string p, Hold hd) { var slots = Each(p); foreach (long s in slots) { double v; if (!NumAt(s, out v)) continue; if (!hd.orig.ContainsKey(s)) hd.orig[s] = v; hd.frames++; if (v != hd.value) WriteNum(s, hd.value); } return slots.Count; }
  static int groupTick;
  static void Tick() {
    lock (gate) {
      if (holds.Count == 0) return; long now = Now(); groupTick++;
      foreach (var p in holds.Keys.ToList()) { var hd = holds[p]; if (now - hd.until > 0) { Drop(p); continue; }
        if (hd.group) { if (groupTick % 6 == 0) ApplyGroup(p, hd); continue; }
        if (hd.isBool) { long bs = ResolveBool(p); bool bv; if (bs == 0 || !BoolAt(bs, out bv)) continue; hd.frames++; if (bv != (hd.value != 0)) { hd.fights++; hd.seen = bv ? 1 : 0; WriteBool(bs, hd.value != 0); } continue; }
        long s = Resolve(p); double v; if (s == 0 || !NumAt(s, out v)) continue; hd.frames++; if (v != hd.value) { hd.fights++; hd.seen = v; WriteNum(s, hd.value); } }
    }
  }

  // ---- requests ----
  static string Handle(string line) {
    var w = line.Split(new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries); if (w.Length == 0) return "ERR unknown command\n"; string cmd = w[0];
    lock (gate) {
      if (cmd == "ping") return EnsureGlobals() ? "OK CheeseDigg-Lua " + PROTOCOL + " " + version + " " + pid + "\n" : "ERR game busy\n";
      if (cmd == "scan") return Scan();
      if (cmd == "keys") return Keys(w.Length > 1 ? w[1] : null);
      if (cmd == "read") { var sb = new StringBuilder(); for (int i = 1; i < Math.Min(w.Length, 130); i++) { double v = 0; bool ok;
          if (w[i].Contains("[*]")) { var s = Each(w[i]); ok = s.Count > 0 && NumAt(s[0], out v); } else { long s = Resolve(w[i]); ok = s != 0 && NumAt(s, out v); if (!ok) { long bs = ResolveBool(w[i]); bool bv; if (bs != 0 && BoolAt(bs, out bv)) { ok = true; v = bv ? 1 : 0; } } }
          sb.Append(w[i]).Append('\t').Append(ok ? Num(v) : "-").Append('\n'); } return sb.ToString(); }
      if (cmd == "write" || cmd == "hold") {
        if (w.Length < 3) return "ERR value\n"; string p = w[1]; double val; if (!double.TryParse(w[2], NumberStyles.Float, CultureInfo.InvariantCulture, out val) || double.IsNaN(val) || double.IsInfinity(val)) return "ERR value\n";
        if (p.Contains("[*]")) { if (cmd == "write") return "ERR group\n"; Hold g; if (!holds.TryGetValue(p, out g)) { if (holds.Count >= MAX_HOLDS) return "ERR too many\n"; g = new Hold { value = val, until = Now() + HOLD_MS, group = true }; var first = Each(p); double fv = 0; if (first.Count > 0) NumAt(first[0], out fv); g.seen = fv; if (ApplyGroup(p, g) == 0) return "ERR missing\n"; holds[p] = g; } else { g.value = val; g.until = Now() + HOLD_MS; ApplyGroup(p, g); } return "OK\n"; }
        long slot = Resolve(p); double cur;
        if (slot == 0) { long bs = ResolveBool(p); bool bc; if (bs == 0 || !BoolAt(bs, out bc)) return "ERR missing\n";
          if (val != 0 && val != 1) return "ERR value\n"; if (cmd == "hold" && !holds.ContainsKey(p) && holds.Count >= MAX_HOLDS) return "ERR too many\n";
          if (!WriteBool(bs, val != 0)) return "ERR missing\n";
          if (cmd == "hold") { Hold hb; if (holds.TryGetValue(p, out hb)) { hb.value = val; hb.until = Now() + HOLD_MS; } else holds[p] = new Hold { value = val, until = Now() + HOLD_MS, seen = bc ? 1 : 0, isBool = true }; }
          return "OK\n"; }
        if (!NumAt(slot, out cur)) return "ERR missing\n";
        if (cmd == "hold" && !holds.ContainsKey(p) && holds.Count >= MAX_HOLDS) return "ERR too many\n";
        if (!WriteNum(slot, val)) return "ERR missing\n";
        if (cmd == "hold") { Hold hd; if (holds.TryGetValue(p, out hd)) { hd.value = val; hd.until = Now() + HOLD_MS; } else holds[p] = new Hold { value = val, until = Now() + HOLD_MS, seen = cur }; }
        return "OK\n";
      }
      if (cmd == "unhold") { for (int i = 1; i < w.Length; i++) Drop(w[i]); return "OK\n"; }
      if (cmd == "unholdall") { foreach (var p in holds.Keys.ToList()) Drop(p); return "OK\n"; }
      if (cmd == "holds") { var sb = new StringBuilder(); foreach (var kv in holds) { sb.Append(kv.Key).Append('\t').Append(kv.Value.frames).Append('\t').Append(kv.Value.fights).Append('\t').Append(Num(kv.Value.seen)).Append('\n'); kv.Value.frames = 0; kv.Value.fights = 0; } return sb.ToString(); }
      if (cmd == "speed") return "ERR no speed\n";
      if (cmd == "pause") return "ERR no pause\n";
    }
    return "ERR unknown command\n";
  }

  static string Tmp(string ext) { return Path.Combine(Path.GetTempPath(), "cheesedigg-lua-" + pid + "." + ext); }
  static int Main(string[] args) {
    if (args.Length < 1 || !int.TryParse(args[0], out pid) || pid <= 0) { Console.Error.WriteLine("usage: CheeseDiggLuaMem <pid>"); return 2; }
    // Started by the app, a child process inherits the app's open handles (its listening sockets stayed blocked while the game ran).
    // Start a clean copy through the shell (no handle inheritance) and leave at once.
    if (args.Length == 1) { try { Process.Start(new ProcessStartInfo(Process.GetCurrentProcess().MainModule.FileName, pid.ToString(CultureInfo.InvariantCulture) + " --run") { UseShellExecute = true, WindowStyle = ProcessWindowStyle.Hidden }); return 0; } catch { /* fall through: run here */ } }
    Process game; try { game = Process.GetProcessById(pid); } catch { return 3; }
    h = OpenProcess(0x0438 | 0x00100000 /* SYNCHRONIZE */, false, pid); if (h == IntPtr.Zero) { File.WriteAllText(Tmp("port"), "ERR no-access"); return 3; }
    bool wow; if (IsWow64Process(h, out wow) && wow) { is32 = true; Layout32(false); }
    string token = null; for (int i = 0; i < 50 && token == null; i++) { try { var t = File.ReadAllText(Tmp("token")).Trim(); if (t.Length == 48) token = t; } catch { } if (token == null) Thread.Sleep(100); }
    if (token == null) return 5;
    // the game's Lua may still be starting: wait up to 2 minutes for its global table
    var until = DateTime.UtcNow.AddMinutes(2); while (!EnsureGlobals()) { if (game.HasExited || DateTime.UtcNow > until) { try { File.WriteAllText(Tmp("port"), "ERR no-lua"); } catch { } return 6; } Thread.Sleep(2000); }
    TcpListener listener = null; int port = 0;
    for (int p = 47933; p < 47943 && listener == null; p++) { try { var l = new TcpListener(IPAddress.Loopback, p); l.Start(); listener = l; port = p; } catch { } }
    if (listener == null) { File.WriteAllText(Tmp("port"), "ERR no-port"); return 7; }
    File.WriteAllText(Tmp("port"), port.ToString(CultureInfo.InvariantCulture));
    var ticker = new Thread(() => { while (true) { try { Tick(); } catch { } Thread.Sleep(16); } }) { IsBackground = true }; ticker.Start();
    var watcher = new Thread(() => { WaitForSingleObject(h, 0xFFFFFFFF); try { File.Delete(Tmp("port")); File.Delete(CacheFile()); } catch { } Environment.Exit(0); }) { IsBackground = true }; watcher.Start();
    while (true) {
      TcpClient c; try { c = listener.AcceptTcpClient(); } catch { continue; }
      ThreadPool.QueueUserWorkItem(_ => { using (c) { try { c.ReceiveTimeout = 5000; var s = c.GetStream(); var buf = new List<byte>(); var one = new byte[1];
            while (buf.Count < 4096) { int r = s.Read(one, 0, 1); if (r <= 0 || one[0] == '\n') break; buf.Add(one[0]); }
            var line = Encoding.UTF8.GetString(buf.ToArray()).Trim(); string answer;
            if (!line.StartsWith(token + " ", StringComparison.Ordinal)) answer = "ERR auth\n"; else { try { answer = Handle(line.Substring(token.Length + 1)); } catch (Exception e) { answer = "ERR lua " + e.Message + "\n"; } }
            var o = Encoding.UTF8.GetBytes(answer); s.Write(o, 0, o.Length); } catch { } } });
    }
  }
}
