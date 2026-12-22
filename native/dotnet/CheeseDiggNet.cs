// CheeseDigg .NET bridge (2026-12-03). First-party. Loaded into a .NET game:
//  - .NET 5+ games (Stardew Valley...): through the official DOTNET_STARTUP_HOOKS setting when CheeseDigg starts the game
//    (class StartupHook below). No game file is changed.
//  - .NET Framework games (later): Bridge.Start(string) through the CLR hosting API.
// It answers a fixed set of commands on 127.0.0.1 (ports 47953-47962), one line per connection, each starting with the
// secret token from %TEMP%\cheesedigg-net-<pid>.token (or the CHEESEDIGG_NET_TOKEN setting given at start):
//   ping | scan | read <path>... | write <path> <number> | hold <path> <number> | unhold <path>... | unholdall | holds
// A path is  Full.Type.Name::field.field.field  (static field of a game class, then instance fields). A value can be a
// number/bool field, or an object with a numeric "Value" property (wrappers like NetInt). Nothing received is run as code.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using System.Threading;

internal class StartupHook { public static void Initialize() { try { CheeseDiggNet.Bridge.Start("hook"); } catch { } } }

namespace CheeseDiggNet {
  public static class Bridge {
    const int PROTOCOL = 1, PORT0 = 47953, PORTS = 10, MAX_ROWS = 6000, MAX_OBJECTS = 40000, MAX_DEPTH = 4;
    static int started; static string token; static int pid;
    static readonly CultureInfo C = CultureInfo.InvariantCulture;
    const BindingFlags ALL = BindingFlags.Public | BindingFlags.NonPublic;

    public static int Start(string arg) {
      if (Interlocked.Exchange(ref started, 1) == 1) return 1;
      pid = System.Diagnostics.Process.GetCurrentProcess().Id;
      var t = new Thread(Run) { IsBackground = true, Name = "CheeseDigg bridge" }; t.Start();
      var h = new Thread(HoldLoop) { IsBackground = true, Name = "CheeseDigg hold" }; h.Start();
      return 0;
    }
    static string Tmp(string ext) { return Path.Combine(Path.GetTempPath(), "cheesedigg-net-" + pid + "." + ext); }

    static void Run() {
      try {
        token = Environment.GetEnvironmentVariable("CHEESEDIGG_NET_TOKEN");
        for (int i = 0; i < 600 && !ValidToken(token); i++) { try { token = File.ReadAllText(Tmp("token")).Trim(); } catch { } if (!ValidToken(token)) Thread.Sleep(500); }
        if (!ValidToken(token)) return;
        try { File.WriteAllText(Tmp("token"), token); } catch { }
        TcpListener l = null; int port = 0;
        for (int p = PORT0; p < PORT0 + PORTS; p++) { try { l = new TcpListener(IPAddress.Loopback, p); l.Start(); port = p; break; } catch { l = null; } }
        if (l == null) { try { File.WriteAllText(Tmp("port"), "ERR no-port"); } catch { } return; }
        File.WriteAllText(Tmp("port"), port.ToString(C));
        while (true) {
          TcpClient c = null;
          try { c = l.AcceptTcpClient(); Serve(c); } catch { }
          finally { try { if (c != null) c.Close(); } catch { } }
        }
      } catch { }
    }
    static bool ValidToken(string t) { if (t == null || t.Length != 48) return false; foreach (char ch in t) if (!((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f'))) return false; return true; }

    static void Serve(TcpClient c) {
      c.ReceiveTimeout = 5000; c.SendTimeout = 30000;
      var s = c.GetStream(); var buf = new List<byte>(); int b;
      while (buf.Count < 65536 && (b = s.ReadByte()) >= 0 && b != '\n') buf.Add((byte)b);
      string line = Encoding.UTF8.GetString(buf.ToArray()).Trim('\r', ' ');
      string answer;
      try {
        int sp = line.IndexOf(' ');
        if (sp != 48 || line.Substring(0, 48) != token) answer = "ERR auth";
        else answer = Command(line.Substring(49).Trim());
      } catch (Exception e) { answer = "ERR net " + Clean(e.Message); }
      var o = Encoding.UTF8.GetBytes(answer + "\n"); s.Write(o, 0, o.Length); s.Flush();
    }
    static string Clean(string m) { m = (m ?? "").Replace('\n', ' ').Replace('\r', ' ').Replace('\t', ' '); return m.Length > 150 ? m.Substring(0, 150) : m; }

    static string Command(string cmd) {
      string[] a = cmd.Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
      if (a.Length == 0) return "ERR empty";
      switch (a[0]) {
        case "ping": { var e = Assembly.GetEntryAssembly(); return "OK CheeseDigg-Net " + PROTOCOL + " " + Environment.Version + " " + (e != null ? e.GetName().Name.Replace(' ', '_') : "-") + (Ready() ? " ready" : " loading"); }
        case "scan": return Ready() ? Scan() : "ERR game busy";
        case "read": { var sb = new StringBuilder(); for (int i = 1; i < a.Length && i <= 200; i++) { double v; sb.Append(a[i]).Append('\t').Append(TryRead(a[i], out v) ? Num(v) : "-").Append('\n'); } return sb.ToString(); }
        case "write": { if (a.Length != 3) return "ERR args"; double v; if (!ParseNum(a[2], out v)) return "ERR value"; return TryWrite(a[1], v) ? "OK" : "ERR missing"; }
        case "hold": {
          if (a.Length != 3) return "ERR args"; double v; if (!ParseNum(a[2], out v)) return "ERR value";
          double cur; if (!TryRead(a[1], out cur)) return "ERR missing";
          lock (holds) { Hold h; if (!holds.TryGetValue(a[1], out h)) { if (holds.Count >= 96) return "ERR too many"; h = new Hold { Path = a[1] }; holds[a[1]] = h; } h.Value = v; h.Until = DateTime.UtcNow.AddSeconds(5); }
          TryWrite(a[1], v); return "OK";
        }
        case "unhold": { lock (holds) for (int i = 1; i < a.Length; i++) holds.Remove(a[i]); return "OK"; }
        case "unholdall": { lock (holds) holds.Clear(); return "OK"; }
        case "holds": { var sb = new StringBuilder(); lock (holds) foreach (var h in holds.Values) sb.Append(h.Path).Append('\t').Append(h.Frames).Append('\t').Append(h.Fights).Append('\t').Append(Num(h.Seen)).Append('\n'); return sb.ToString(); }
        case "speed": return "ERR no speed";
        case "pause": return "ERR no pause";
        default: return "ERR unknown command";
      }
    }
    // The game is ready once its window exists and it has run a few seconds (scanning while it still loads would run
    // its static setup code from our thread)
    static bool ready; static readonly DateTime started0 = DateTime.UtcNow;
    static bool Ready() {
      if (ready) return true;
      try { var p = System.Diagnostics.Process.GetCurrentProcess(); p.Refresh(); if (p.MainWindowHandle != IntPtr.Zero && (DateTime.UtcNow - started0).TotalSeconds > 8) ready = true; } catch { }
      return ready;
    }
    static string Num(double v) { if (double.IsNaN(v) || double.IsInfinity(v)) return "-"; return v.ToString("R", C); }
    static bool ParseNum(string s, out double v) { return double.TryParse(s, NumberStyles.Float, C, out v) && !double.IsNaN(v) && !double.IsInfinity(v) && Math.Abs(v) <= 1e15; }

    // ---- holding values (re-written every ~16 ms; expire 5 s after the last hold unless renewed) ----
    class Hold { public string Path; public double Value, Seen; public int Frames, Fights; public DateTime Until; public bool Fast, NoFast; public object Owner; public Action<object, double> Set; }
    static readonly Dictionary<string, Hold> holds = new Dictionary<string, Hold>();
    static Thread fastThread;
    static void HoldLoop() {
      while (true) {
        try {
          Hold[] list; lock (holds) { var now = DateTime.UtcNow; var gone = new List<string>(); foreach (var h in holds.Values) if (h.Until < now) gone.Add(h.Path); foreach (var g in gone) holds.Remove(g); list = new Hold[holds.Count]; holds.Values.CopyTo(list, 0); }
          foreach (var h in list) {
            double cur; if (!TryRead(h.Path, out cur)) continue; h.Frames++;
            if (Math.Abs(cur - h.Value) > 1e-6) { h.Fights++; h.Seen = cur; TryWrite(h.Path, h.Value); }
            // 2026-12-10 fast hold: the game sets this value back on every frame (Terraria's ResetEffects). A write 60 times
            // a second never lands at the moment the game reads it, so it is rewritten continuously on its own thread.
            if (!h.Fast && !h.NoFast && h.Frames >= 3 && h.Fights >= 2) { if (MakeFast(h)) { h.Fast = true; h.Frames = 0; h.Fights = 0; StartFast(); } else h.NoFast = true; }
            else if (h.Fast && h.Frames % 12 == 0) RefreshOwner(h);
          }
        } catch { }
        Thread.Sleep(16);
      }
    }
    // Owner object of the last step plus a compiled setter for that field (only plain number fields on class objects).
    static bool ResolveOwner(string path, out object owner, out FieldInfo field) {
      owner = null; field = null; Type t; string[] steps; if (!Split(path, out t, out steps)) return false;
      try {
        string last; int li; if (!StepOf(steps[steps.Length - 1], out last, out li) || li >= 0) return false;
        object cur = null; Type ft = t;
        for (int i = 0; i < steps.Length - 1; i++) {
          string name; int idx; if (!StepOf(steps[i], out name, out idx)) return false;
          FieldInfo f = i == 0 ? Field(t, name, true) : (cur == null ? null : Field(cur.GetType(), name, false)); if (f == null) return false;
          cur = f.GetValue(i == 0 ? null : cur); if (idx >= 0) { if (cur == null) return false; cur = Index(cur, idx); }
        }
        if (steps.Length == 1) return false;
        if (cur == null || cur.GetType().IsValueType) return false;
        var lf = Field(cur.GetType(), last, false); if (lf == null || lf.IsInitOnly || lf.IsLiteral || !IsNumber(lf.FieldType)) return false;
        owner = cur; field = lf; return true;
      } catch { return false; }
    }
    static bool MakeFast(Hold h) {
      object o; FieldInfo f; if (!ResolveOwner(h.Path, out o, out f)) return false;
      try {
        var dm = new System.Reflection.Emit.DynamicMethod("cdset", null, new[] { typeof(object), typeof(double) }, f.DeclaringType, true);
        var il = dm.GetILGenerator(); var ft = f.FieldType;
        il.Emit(System.Reflection.Emit.OpCodes.Ldarg_0); il.Emit(System.Reflection.Emit.OpCodes.Castclass, f.DeclaringType); il.Emit(System.Reflection.Emit.OpCodes.Ldarg_1);
        if (ft == typeof(bool)) { il.Emit(System.Reflection.Emit.OpCodes.Ldc_R8, 0.0); il.Emit(System.Reflection.Emit.OpCodes.Ceq); il.Emit(System.Reflection.Emit.OpCodes.Ldc_I4_0); il.Emit(System.Reflection.Emit.OpCodes.Ceq); }
        else if (ft == typeof(int)) il.Emit(System.Reflection.Emit.OpCodes.Conv_I4); else if (ft == typeof(float)) il.Emit(System.Reflection.Emit.OpCodes.Conv_R4);
        else if (ft == typeof(long)) il.Emit(System.Reflection.Emit.OpCodes.Conv_I8); else if (ft == typeof(short)) il.Emit(System.Reflection.Emit.OpCodes.Conv_I2);
        else if (ft == typeof(byte)) il.Emit(System.Reflection.Emit.OpCodes.Conv_U1); else if (ft == typeof(uint)) il.Emit(System.Reflection.Emit.OpCodes.Conv_U4);
        else if (ft == typeof(ushort)) il.Emit(System.Reflection.Emit.OpCodes.Conv_U2); else if (ft == typeof(sbyte)) il.Emit(System.Reflection.Emit.OpCodes.Conv_I1);
        else if (ft == typeof(ulong)) il.Emit(System.Reflection.Emit.OpCodes.Conv_U8); else if (ft != typeof(double)) return false;
        il.Emit(System.Reflection.Emit.OpCodes.Stfld, f); il.Emit(System.Reflection.Emit.OpCodes.Ret);
        var set = (Action<object, double>)dm.CreateDelegate(typeof(Action<object, double>));
        set(o, h.Value); h.Owner = o; h.Set = set; return true;
      } catch { return false; }
    }
    // the player object can be replaced (new world, other character): follow the path again now and then
    static void RefreshOwner(Hold h) { object o; FieldInfo f; if (ResolveOwner(h.Path, out o, out f) && f.DeclaringType.IsInstanceOfType(o)) h.Owner = o; else h.Owner = null; }
    static void StartFast() { lock (holds) { if (fastThread != null && fastThread.IsAlive) return; fastThread = new Thread(FastLoop) { IsBackground = true, Name = "CheeseDigg fast hold" }; fastThread.Start(); } }
    static void FastLoop() {
      int idle = 0;
      while (true) {
        Hold[] list; lock (holds) { var l = new List<Hold>(); foreach (var h in holds.Values) if (h.Fast && h.Set != null && h.Owner != null) l.Add(h); list = l.ToArray(); }
        if (list.Length == 0) { if (++idle > 50) { lock (holds) fastThread = null; return; } Thread.Sleep(20); continue; }
        idle = 0;
        for (int n = 0; n < 2000; n++) { foreach (var h in list) { try { h.Set(h.Owner, h.Value); } catch { h.Owner = null; } } Thread.SpinWait(20); }
      }
    }

    // ---- game types ----
    static Dictionary<string, Type> typeCache;
    static List<Assembly> GameAssemblies() {
      var r = new List<Assembly>(); string baseDir = "";
      try { baseDir = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory).TrimEnd('\\', '/').ToLowerInvariant(); } catch { }
      foreach (var asm in AppDomain.CurrentDomain.GetAssemblies()) {
        try {
          if (asm.IsDynamic) continue; string n = asm.GetName().Name ?? ""; string loc = "";
          try { loc = asm.Location ?? ""; } catch { }
          if (IsFrameworkName(n)) continue;
          if (loc.Length > 0 && baseDir.Length > 0 && !Path.GetDirectoryName(Path.GetFullPath(loc)).ToLowerInvariant().StartsWith(baseDir)) continue;
          r.Add(asm);
        } catch { }
      }
      return r;
    }
    static bool IsFrameworkName(string n) {
      string[] pre = { "System", "Microsoft.", "mscorlib", "netstandard", "WindowsBase", "PresentationCore", "PresentationFramework", "MonoGame.", "Microsoft.Xna", "FNA", "SDL", "Steamworks", "Galaxy", "GalaxyCSharp", "Newtonsoft", "Lidgren", "NAudio", "SkiaSharp", "Mono.", "TextCopy", "CheeseDigg", "xTile", "BmFont", "Sentry", "protobuf", "Google." };
      foreach (var p in pre) if (n == p || n.StartsWith(p + ".") || (p.EndsWith(".") && n.StartsWith(p))) return true;
      return false;
    }
    static Type[] TypesOf(Assembly a) { try { return a.GetTypes(); } catch (ReflectionTypeLoadException e) { var l = new List<Type>(); foreach (var t in e.Types) if (t != null) l.Add(t); return l.ToArray(); } catch { return new Type[0]; } }
    static Type FindType(string full) {
      if (typeCache == null || !typeCache.ContainsKey(full)) {
        var d = new Dictionary<string, Type>();
        foreach (var a in GameAssemblies()) foreach (var t in TypesOf(a)) if (t.FullName != null && !d.ContainsKey(t.FullName)) d[t.FullName] = t;
        typeCache = d;
      }
      Type r; return typeCache.TryGetValue(full, out r) ? r : null;
    }

    static bool IsNumber(Type t) { return t == typeof(int) || t == typeof(float) || t == typeof(double) || t == typeof(long) || t == typeof(short) || t == typeof(byte) || t == typeof(uint) || t == typeof(ushort) || t == typeof(sbyte) || t == typeof(ulong) || t == typeof(bool); }
    static bool IsWalkable(Type t) {
      if (t == null || t.IsPrimitive || t.IsEnum || t.IsPointer || t == typeof(string) || t.IsArray || typeof(Delegate).IsAssignableFrom(t)) return false;
      if (t.IsGenericType && !IsGameType(t)) return false;
      return IsGameType(t);
    }
    static Dictionary<Assembly, bool> gameAsm = new Dictionary<Assembly, bool>();
    static bool IsGameType(Type t) { var a = t.Assembly; bool v; lock (gameAsm) { if (!gameAsm.TryGetValue(a, out v)) { v = !IsFrameworkName(a.GetName().Name ?? "") && !a.IsDynamic; gameAsm[a] = v; } } return v; }
    // A wrapper (NetInt, ObservableValue...): object with a public numeric Value property
    static PropertyInfo ValueProp(Type t) {
      if (t == null || t.IsPrimitive || t == typeof(string)) return null;
      try { var p = t.GetProperty("Value", BindingFlags.Public | BindingFlags.Instance); if (p != null && p.CanRead && p.CanWrite && p.GetIndexParameters().Length == 0 && IsNumber(p.PropertyType)) return p; } catch { }
      return null;
    }
    static FieldInfo Field(Type t, string name, bool stat) {
      for (var x = t; x != null; x = x.BaseType) {
        var f = x.GetField(name, ALL | BindingFlags.DeclaredOnly | (stat ? BindingFlags.Static : BindingFlags.Instance));
        if (f != null) return f;
        if (stat) break;
      }
      return null;
    }
    static double ToD(object v) { if (v is bool) return (bool)v ? 1 : 0; return Convert.ToDouble(v, C); }
    static object FromD(double v, Type t) {
      if (t == typeof(bool)) return v != 0; if (t == typeof(float)) return (float)v; if (t == typeof(double)) return v;
      double r = Math.Round(v);
      if (t == typeof(int)) return (int)Math.Max(int.MinValue, Math.Min(int.MaxValue, r));
      if (t == typeof(long)) return (long)Math.Max(long.MinValue, Math.Min(long.MaxValue, r));
      if (t == typeof(short)) return (short)Math.Max(short.MinValue, Math.Min(short.MaxValue, r));
      if (t == typeof(byte)) return (byte)Math.Max(0, Math.Min(255, r));
      if (t == typeof(uint)) return (uint)Math.Max(0, Math.Min(uint.MaxValue, r));
      if (t == typeof(ushort)) return (ushort)Math.Max(0, Math.Min(ushort.MaxValue, r));
      if (t == typeof(sbyte)) return (sbyte)Math.Max(sbyte.MinValue, Math.Min(sbyte.MaxValue, r));
      if (t == typeof(ulong)) return (ulong)Math.Max(0, Math.Min(1e18, r));
      return null;
    }

    // ---- paths ----
    static bool Split(string path, out Type type, out string[] steps) {
      type = null; steps = null; int k = path.IndexOf("::", StringComparison.Ordinal);
      if (k <= 0 || path.Length > 400) return false;
      type = FindType(path.Substring(0, k)); if (type == null) return false;
      steps = path.Substring(k + 2).Split('.'); if (steps.Length < 1 || steps.Length > 8) return false;
      foreach (var s in steps) if (s.Length == 0 || s.Length > 80) return false;
      return true;
    }
    // A step is "name" or "name[i]" (entry i of an array or list of game objects)
    static bool StepOf(string s, out string name, out int idx) {
      name = s; idx = -1; int k = s.IndexOf('[');
      if (k < 0) return true;
      if (!s.EndsWith("]") || k == 0) return false;
      name = s.Substring(0, k);
      return int.TryParse(s.Substring(k + 1, s.Length - k - 2), NumberStyles.None, C, out idx) && idx >= 0 && idx < 10000;
    }
    static object Index(object c, int i) {
      var a = c as Array; if (a != null) return a.Rank == 1 && i < a.Length ? a.GetValue(i) : null;
      var l = c as System.Collections.IList; if (l != null) return i < l.Count ? l[i] : null;
      return null;
    }
    static bool SetIndex(object c, int i, object v) {
      var a = c as Array; if (a != null) { if (a.Rank != 1 || i >= a.Length) return false; a.SetValue(v, i); return true; }
      var l = c as System.Collections.IList; if (l != null) { if (i >= l.Count || l.IsReadOnly) return false; l[i] = v; return true; }
      return false;
    }
    static bool TryRead(string path, out double v) {
      v = 0; Type t; string[] steps; if (!Split(path, out t, out steps)) return false;
      try {
        object cur = null;
        for (int i = 0; i < steps.Length; i++) {
          string name; int idx; if (!StepOf(steps[i], out name, out idx)) return false;
          FieldInfo f;
          if (i == 0) { f = Field(t, name, true); if (f == null) return false; cur = f.GetValue(null); }
          else { if (cur == null) return false; f = Field(cur.GetType(), name, false); if (f == null) return false; cur = f.GetValue(cur); }
          if (idx >= 0) { if (cur == null) return false; cur = Index(cur, idx); }
        }
        if (cur == null) return false;
        if (IsNumber(cur.GetType())) { v = ToD(cur); return true; }
        var vp = ValueProp(cur.GetType()); if (vp == null) return false;
        v = ToD(vp.GetValue(cur, null)); return true;
      } catch { return false; }
    }
    static bool TryWrite(string path, double v) {
      Type t; string[] steps; if (!Split(path, out t, out steps)) return false;
      try {
        string name; int idx; if (!StepOf(steps[0], out name, out idx)) return false;
        var f = Field(t, name, true); if (f == null || f.IsLiteral) return false;
        object root = f.GetValue(null); object nv;
        if (idx >= 0) {
          if (root == null) return false; object elem = Index(root, idx);
          if (!SetAt(elem, steps, 1, v, out nv)) return false;
          if (elem != null && elem.GetType().IsValueType) return SetIndex(root, idx, nv);
          return true;
        }
        if (!SetAt(root, steps, 1, v, out nv)) return false;
        if (root != null && root.GetType().IsValueType) { if (f.IsInitOnly) return false; f.SetValue(null, nv); }
        return true;
      } catch { return false; }
    }
    // Sets the value at steps[i..] inside 'obj'. For value types (structs, numbers) returns the changed copy in 'updated' so the caller writes it back.
    static bool SetAt(object obj, string[] steps, int i, double v, out object updated) {
      updated = obj;
      if (i == steps.Length) {
        if (obj == null) return false;
        if (IsNumber(obj.GetType())) { updated = FromD(v, obj.GetType()); return updated != null; }
        var vp = ValueProp(obj.GetType()); if (vp == null) return false;
        var x = FromD(v, vp.PropertyType); if (x == null) return false; vp.SetValue(obj, x, null); updated = obj; return true;
      }
      if (obj == null) return false;
      string name; int idx; if (!StepOf(steps[i], out name, out idx)) return false;
      var f = Field(obj.GetType(), name, false); if (f == null || f.IsLiteral) return false;
      object child = f.GetValue(obj); object nv;
      if (idx >= 0) {
        if (child == null) return false; object elem = Index(child, idx);
        if (!SetAt(elem, steps, i + 1, v, out nv)) return false;
        if (elem != null && elem.GetType().IsValueType && !SetIndex(child, idx, nv)) return false;
        updated = obj; return true;
      }
      if (!SetAt(child, steps, i + 1, v, out nv)) return false;
      if (child != null && child.GetType().IsValueType) { if (f.IsInitOnly) return false; f.SetValue(obj, nv); }
      updated = obj; return true;
    }
    // Arrays / lists of game objects: the first few entries are walked as name[i] (enough for the local player, slot 0)
    const int MAX_ENTRIES = 4;
    static void Entries(Queue<object[]> queue, HashSet<object> seen, object v, string p, int depth) {
      Type et = null; var vt = v.GetType();
      if (vt.IsArray && vt.GetArrayRank() == 1) et = vt.GetElementType();
      else if (v is System.Collections.IList && vt.IsGenericType && vt.GetGenericArguments().Length == 1) et = vt.GetGenericArguments()[0];
      if (et == null || et.IsPrimitive || et.IsEnum || et == typeof(string) || !IsGameType(et)) return;
      int n = 0, len = 0; try { len = v is Array ? ((Array)v).Length : ((System.Collections.IList)v).Count; } catch { return; }
      for (int i = 0; i < len && i < 64 && n < MAX_ENTRIES; i++) {
        object e; try { e = Index(v, i); } catch { continue; }
        if (e == null) continue; n++;
        var t = e.GetType();
        if ((t.IsValueType && !t.IsPrimitive && !t.IsEnum && IsGameType(t)) || (IsWalkable(t) && seen.Add(e))) queue.Enqueue(new object[] { e, p + "[" + i + "]", depth });
      }
    }

    // ---- scan: every number reachable from static fields of the game's own classes (bounded) ----
    class RefEq : IEqualityComparer<object> { public new bool Equals(object a, object b) { return ReferenceEquals(a, b); } public int GetHashCode(object o) { return RuntimeHelpers.GetHashCode(o); } }
    static string Scan() {
      var sb = new StringBuilder(); int rows = 0; var seen = new HashSet<object>(new RefEq()); var start = DateTime.UtcNow;
      var queue = new Queue<object[]>(); // {object, path, depth}
      foreach (var a in GameAssemblies()) foreach (var t in TypesOf(a)) {
        if (rows >= MAX_ROWS) break;
        try {
          if (t.IsGenericTypeDefinition || t.IsInterface || t.IsEnum || (t.FullName ?? "").Contains("<") || t.FullName == null) continue;
          foreach (var f in t.GetFields(ALL | BindingFlags.Static | BindingFlags.DeclaredOnly)) {
            if (f.IsLiteral || f.Name.Contains("<>") || f.FieldType.IsGenericParameter) continue;
            if (f.IsInitOnly && (f.FieldType.IsPrimitive || f.FieldType.IsEnum)) continue; // fixed values (ID tables) can't be changed
            string p = t.FullName + "::" + f.Name; object v;
            try { v = f.GetValue(null); } catch { continue; }
            if (v == null) continue;
            if (Leaf(sb, p, v, 0, ref rows)) continue;
            if (IsWalkable(v.GetType()) && seen.Add(v)) queue.Enqueue(new object[] { v, p, 0 });
            else Entries(queue, seen, v, p, 0);
          }
        } catch { }
      }
      int objects = 0;
      while (queue.Count > 0 && rows < MAX_ROWS && objects < MAX_OBJECTS && (DateTime.UtcNow - start).TotalSeconds < 20) {
        var q = queue.Dequeue(); object o = q[0]; string p = (string)q[1]; int depth = (int)q[2]; objects++;
        if (depth >= MAX_DEPTH) continue;
        for (var x = o.GetType(); x != null && x != typeof(object) && IsGameType(x); x = x.BaseType) {
          FieldInfo[] fs; try { fs = x.GetFields(ALL | BindingFlags.Instance | BindingFlags.DeclaredOnly); } catch { continue; }
          foreach (var f in fs) {
            if (f.Name.Contains("<>")) continue; object v;
            try { v = f.GetValue(o); } catch { continue; }
            if (v == null) continue; string cp = p + "." + f.Name;
            if (Leaf(sb, cp, v, depth + 1, ref rows)) continue;
            var vt = v.GetType();
            if (vt.IsValueType && !vt.IsPrimitive && !vt.IsEnum && IsGameType(vt)) { queue.Enqueue(new object[] { v, cp, depth + 1 }); continue; }
            if (IsWalkable(vt) && seen.Add(v)) queue.Enqueue(new object[] { v, cp, depth + 1 });
            else Entries(queue, seen, v, cp, depth + 1);
          }
        }
      }
      sb.Insert(0, "# rows " + rows + " objects " + objects + "\n");
      return sb.ToString();
    }
    static bool Leaf(StringBuilder sb, string p, object v, int depth, ref int rows) {
      var t = v.GetType(); double d; string kind;
      if (IsNumber(t)) { d = ToD(v); kind = t == typeof(bool) ? "b" : (t == typeof(float) || t == typeof(double)) ? "f" : "i"; }
      else { var vp = ValueProp(t); if (vp == null) return false; try { d = ToD(vp.GetValue(v, null)); } catch { return true; } kind = vp.PropertyType == typeof(bool) ? "b" : (vp.PropertyType == typeof(float) || vp.PropertyType == typeof(double)) ? "f" : "i"; kind += "w"; }
      if (double.IsNaN(d) || double.IsInfinity(d)) return true;
      sb.Append(p).Append('\t').Append(Num(d)).Append('\t').Append(depth).Append('\t').Append(kind).Append('\n'); rows++; return true;
    }
  }
}
