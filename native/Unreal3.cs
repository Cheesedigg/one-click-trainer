// CheeseDigg Unreal Engine 3 support (v0.10.684). Part of UnrealGenericBridge.exe: when the app attaches with engine 3,
// the bridge hands every request to this class. It reads and writes the game's memory from outside (no code is put
// into the game) and finds everything by itself in each game, from the engine's own data:
//   - the name table (GNames): an array of name entries whose first two names are "None" and "ByteProperty";
//   - the object table (GObjects): the largest array of object pointers whose objects have their class tables in the
//     game program;
//   - the object layout (name, class, owner, index), the class layout (parent class, member list, next member) and the
//     property layout (value offset, size, bit mask / linked class), each checked against the engine's own classes
//     (Object, Actor, Pawn, PlayerController) before anything is used.
// Tricks use the same anchors and steps as the newer Unreal support: your pawn (character), your player controller and
// the world (WorldInfo), plus object links and structs by name. Works for 32-bit and 64-bit UE3 games.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

sealed class Ue3 : IDisposable {
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(int a, bool i, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool ReadProcessMemory(IntPtr h, IntPtr a, byte[] b, IntPtr n, out IntPtr r);
  [DllImport("kernel32.dll")] static extern bool WriteProcessMemory(IntPtr h, IntPtr a, byte[] b, IntPtr n, out IntPtr w);
  [DllImport("kernel32.dll")] static extern bool IsWow64Process(IntPtr h, out bool w);

  static readonly Regex ProcessName = new Regex("^[A-Za-z0-9 ._()+-]{1,120}$"), Sha = new Regex("^[A-F0-9]{64}$"), Build = new Regex("^\\d{1,12}$"), Ident = new Regex("^[A-Za-z0-9_]{1,120}$"), StepRe = new Regex("^([A-Za-z0-9_]{1,120})(?:\\[(\\d{1,3})\\])?$");
  readonly object gate = new object();
  IntPtr h = IntPtr.Zero; Process process; Timer timer; string gameName = "the game", sha = "", build = "", problem = "";
  int P = 4; long modBase, modSize;
  // engine tables and layout
  long namesData; int namesNum, nameText = -1; long objData; int objNum; long namesHead, objHead; // where the game keeps each table's pointer + count; the tables move when they grow
  int oIndex = -1, oOuter = -1, oName = -1, oClass = -1, fNext = -1, cSuper = -1, cChildren = -1, pDim = -1, pSize = -1, pOffset = -1, pExtra = -1;
  long clsObject, clsActor, clsPawn, clsController, clsPlayerController;
  long pawn, playerController, world;

  // ---- memory ----
  byte[] Read(long a, int n) { var b = new byte[n]; IntPtr r; if (a < 0x10000 || !ReadProcessMemory(h, new IntPtr(a), b, new IntPtr(n), out r) || (long)r != n) throw new Exception("read"); return b; }
  bool TryRead(long a, byte[] b) { IntPtr r; return a >= 0x10000 && ReadProcessMemory(h, new IntPtr(a), b, new IntPtr(b.Length), out r) && (long)r == b.Length; }
  void Write(long a, byte[] b) { IntPtr w; if (!WriteProcessMemory(h, new IntPtr(a), b, new IntPtr(b.Length), out w) || (long)w != b.Length) throw new Exception("The game did not accept the change"); }
  int I(long a) { var b = new byte[4]; return TryRead(a, b) ? BitConverter.ToInt32(b, 0) : 0; }
  long Ptr(long a) { var b = new byte[P]; if (!TryRead(a, b)) return 0; return P == 4 ? (long)BitConverter.ToUInt32(b, 0) : BitConverter.ToInt64(b, 0); }
  string Ascii(long a, int max) { var b = new byte[max]; if (!TryRead(a, b)) { b = new byte[16]; if (!TryRead(a, b)) return null; } int n = Array.IndexOf(b, (byte)0); if (n <= 0) return n == 0 ? "" : null; for (int i = 0; i < n; i++) if (b[i] < 0x20 || b[i] > 0x7E) return null; return Encoding.ASCII.GetString(b, 0, n); }
  static bool InRange(long v) { return v > 0x10000 && v < 0x7FFFFFFFFFFF; }

  // ---- names / objects ----
  readonly Dictionary<int, string> nameCache = new Dictionary<int, string>();
  // v0.10.871: some games (Batman: Arkham City) keep a property's size and place as two 16-bit numbers in one field
  bool pPacked;
  int PSz(long f) { return pPacked ? (I(f + pSize) & 0xFFFF) : I(f + pSize); }
  int POff(long f) { return pPacked ? (int)((uint)I(f + pOffset) >> 16) : I(f + pOffset); }
  // name text: plain bytes in most games; some (Batman: Arkham City) store every name as 16-bit text
  string Wide(long a, int max) { var b = new byte[max * 2]; if (!TryRead(a, b)) { b = new byte[32]; if (!TryRead(a, b)) return null; } var sb = new StringBuilder(); for (int i = 0; i + 1 < b.Length; i += 2) { int c = b[i] | (b[i + 1] << 8); if (c == 0) return sb.ToString(); if (c < 0x20 || (c >= 0x7F && c < 0xA0) || c > 0xFF) return null; sb.Append((char)c); } return null; }
  // 0.10.873: Batman: Arkham Knight keeps the engine's built-in names (None, ByteProperty...) as a pointer to text inside the program, other names inline
  string EntryText(long e, int max) { string s = Text(e, max); if (s != null && s.Length > 0) return s; long t = Ptr(e); return InRange(t) ? Text(t, max) : s; }
  string Text(long a, int max) { string s = Ascii(a, max); if (s != null && s.Length != 1) return s; string w = Wide(a, max); return w != null && w.Length > 1 ? w : s; }
  string Name(int i) { if (i >= namesNum && i < 8000000) Tables(); if (i < 0 || i >= namesNum) return null; string s; if (nameCache.TryGetValue(i, out s)) return s; long e = Ptr(namesData + (long)i * P); s = e == 0 ? null : EntryText(e + nameText, 128); if (s != null) nameCache[i] = s; return s; }
  string ObjName(long o) { return o == 0 ? null : Name(I(o + oName)); }
  long ClassOf(long o) { return Ptr(o + oClass); }
  string ClassName(long o) { long c = ClassOf(o); return c == 0 ? null : ObjName(c); }
  long Outer(long o) { return Ptr(o + oOuter); }
  long Super(long c) { return Ptr(c + cSuper); }
  long ObjAt(int i) { return Ptr(objData + (long)i * P); }
  bool Alive(long o) { if (o == 0) return false; int ix = I(o + oIndex); return ix >= 0 && ix < objNum && ObjAt(ix) == o; }
  string Package(long o) { long top = o; for (int d = 0; d < 32; d++) { long up = Outer(top); if (up == 0) break; top = up; } return ObjName(top); }
  bool Inherits(long cls, long baseCls) { for (int d = 0; cls != 0 && d < 64; d++, cls = Super(cls)) if (cls == baseCls) return true; return false; }
  string FieldType(long f) { return ClassName(f) ?? ""; }
  // Gearbox-style attribute numbers (FloatAttributeProperty...) are stored like the plain number type.
  static string BaseType(string t) { if (t.EndsWith("AttributeProperty")) return t.Substring(0, t.Length - "AttributeProperty".Length) + "Property"; return t; }
  readonly Dictionary<string, long> propCache = new Dictionary<string, long>();
  long Prop(long cls, string name) {
    string key = cls.ToString("X") + "/" + name; long hit; if (propCache.TryGetValue(key, out hit)) return hit;
    long found = 0;
    for (long c = cls; c != 0 && found == 0; c = Super(c)) { long f = Ptr(c + cChildren); for (int i = 0; f != 0 && i < 2000; i++, f = Ptr(f + fNext)) { if (ObjName(f) == name && FieldType(f).EndsWith("Property")) { found = f; break; } } }
    propCache[key] = found; return found;
  }
  // every class object by name, built in one pass over the object table (the "Class" class is the class of itself)
  Dictionary<string, long> classMap;
  long FindClass(string name) {
    if (classMap == null) {
      classMap = new Dictionary<string, long>(); long classClass = 0; var block = new byte[objNum * P]; TryRead(objData, block);
      for (int i = 0; i < objNum; i++) { long o = P == 4 ? BitConverter.ToUInt32(block, i * 4) : BitConverter.ToInt64(block, i * 8); if (o == 0) continue; long c = ClassOf(o); if (c == 0) continue;
        if (classClass == 0) { if (Ptr(c + oClass) == c && ObjName(c) == "Class") classClass = c; else continue; }
        if (c != classClass) continue; string n = ObjName(o); if (n != null && !classMap.ContainsKey(n)) classMap[n] = o; }
    }
    long hit; return classMap.TryGetValue(name, out hit) ? hit : 0;
  }

  // ---- discovery ----
  void Discover() {
    var sw = Stopwatch.StartNew();
    byte[] image = new byte[modSize]; for (long at = 0; at < modSize; at += 0x10000) { var chunk = new byte[(int)Math.Min(0x10000, modSize - at)]; if (TryRead(modBase + at, chunk)) Buffer.BlockCopy(chunk, 0, image, (int)at, chunk.Length); }
    int stride = P == 4 ? 12 : 16, step = P;
    // GNames: TArray {data, num, max}; data[0] is "None", data[1] is "ByteProperty"
    for (int j = 0; j + stride <= image.Length && namesData == 0; j += step) {
      long data = P == 4 ? BitConverter.ToUInt32(image, j) : BitConverter.ToInt64(image, j); int num = BitConverter.ToInt32(image, j + P), max = BitConverter.ToInt32(image, j + P + 4);
      if (num < 1000 || num > 4000000 || max < num || max > num * 4 || !InRange(data) || (data & (P - 1)) != 0) continue;
      long e0 = Ptr(data), e1 = Ptr(data + P); if (!InRange(e0) || !InRange(e1)) continue;
      foreach (int k in new[] { 0x8, 0xC, 0x10, 0x14, 0x18, 0x1C, 0x20 }) if (EntryText(e0 + k, 8) == "None" && EntryText(e1 + k, 16) == "ByteProperty") { namesData = data; namesNum = num; nameText = k; namesHead = modBase + j; break; }
    }
    if (namesData == 0) throw new Exception("Could not find this game's name table (Unreal Engine 3)");
    // GObjects: the biggest object pointer array whose first objects have their class tables (vtables) inside the program
    int bestNum = 0;
    for (int j = 0; j + stride <= image.Length; j += step) {
      long data = P == 4 ? BitConverter.ToUInt32(image, j) : BitConverter.ToInt64(image, j); int num = BitConverter.ToInt32(image, j + P), max = BitConverter.ToInt32(image, j + P + 4);
      if (num < 20000 || num > 6000000 || max < num || max > num * 4 || !InRange(data) || data == namesData || num <= bestNum) continue;
      var first = new byte[64 * P]; if (!TryRead(data, first)) continue; int ok = 0;
      for (int q = 0; q < 64; q++) { long o = P == 4 ? BitConverter.ToUInt32(first, q * P) : BitConverter.ToInt64(first, q * P); long vt = InRange(o) ? Ptr(o) : 0; if (vt >= modBase && vt < modBase + modSize) ok++; }
      // a real object table numbers its objects: some field of each of the first objects holds its own slot (Dishonored has
      // junk arrays with millions of "entries" that pass the class-table test alone)
      if (ok >= 56) { bool numbered = false; var objs = new long[64]; for (int q = 0; q < 64; q++) objs[q] = P == 4 ? BitConverter.ToUInt32(first, q * P) : BitConverter.ToInt64(first, q * P);
        for (int off = P; off < 0x80 && !numbered; off += 4) { int hit = 0; for (int q = 0; q < 64; q++) if (objs[q] != 0 && I(objs[q] + off) == q) hit++; if (hit >= 56) numbered = true; }
        if (numbered) { objData = data; objNum = num; bestNum = num; objHead = modBase + j; } }
    }
    if (objData == 0) throw new Exception("Could not find this game's object table (Unreal Engine 3)");
    Log("names at module+0x" + (namesHead - modBase).ToString("X") + " (" + namesNum + ", text +0x" + nameText.ToString("X") + "), objects at module+0x" + (objHead - modBase).ToString("X") + " (" + objNum + ") after " + sw.ElapsedMilliseconds + " ms");
    var sample = new List<long>(); for (int q = 0; q < objNum && sample.Count < 600; q++) { long o = ObjAt(q); if (o != 0) sample.Add(o); }
    // object index: the slot of the object in the table
    for (int off = P; off < 0x80 && oIndex < 0; off += 4) { int good = 0; for (int q = 0; q < 200; q++) { long o = ObjAt(q); if (o != 0 && I(o + off) == q) good++; } if (good > 190) oIndex = off; }
    // object name: the offset with a valid name index and the most different names
    int bestDistinct = 0;
    for (int off = P; off < 0x80; off += 4) { var seen = new HashSet<int>(); int good = 0; foreach (var o in sample) { int ix = I(o + off); if (Name(ix) != null) { good++; seen.Add(ix); } } if (good > sample.Count * 9 / 10 && seen.Count > bestDistinct) { bestDistinct = seen.Count; oName = off; } }
    if (oIndex < 0 || oName < 0) throw new Exception("Unknown Unreal Engine 3 object layout (index " + oIndex + ", name " + oName + ")");
    // class: the class of the object named "Class" is itself
    for (int off = P; off < 0x80 && oClass < 0; off += P) { if (off == oName) continue; int good = 0; foreach (var o in sample) { long c = Ptr(o + off); if (!InRange(c)) continue; long cc = Ptr(c + off); if (InRange(cc) && Name(I(cc + oName)) == "Class" && Ptr(cc + off) == cc) good++; } if (good > sample.Count * 8 / 10) oClass = off; }
    if (oClass < 0) throw new Exception("Unknown Unreal Engine 3 object layout (class)");
    clsObject = FindClass("Object"); clsActor = FindClass("Actor"); clsPawn = FindClass("Pawn"); clsController = FindClass("Controller"); clsPlayerController = FindClass("PlayerController");
    if (clsObject == 0 || clsActor == 0 || clsPawn == 0 || clsPlayerController == 0) throw new Exception("This game's engine classes were not found (Object/Actor/Pawn/PlayerController)");
    // owner (Outer): the engine's classes all belong to packages ("Core" for Object, "Engine" for Actor)
    for (int off = P; off < 0x80 && oOuter < 0; off += P) { if (off == oName || off == oClass) continue; long a = Ptr(clsObject + off), b = Ptr(clsActor + off); if (InRange(a) && InRange(b) && ObjName(a) == "Core" && ObjName(b) == "Engine") oOuter = off; }
    if (oOuter < 0) throw new Exception("Unknown Unreal Engine 3 object layout (outer)");
    // parent class: Pawn's parent is Actor, Actor's parent is Object
    for (int off = oClass + P; off < 0x200 && cSuper < 0; off += P) if (Ptr(clsPawn + off) == clsActor) { /* some games put their own class between Actor and Object (Arkham City: StateObject) */ long up = clsActor; for (int hop = 0; hop < 4 && up != 0 && up != clsObject; hop++) { up = Ptr(up + off); if (!InRange(up)) up = 0; } if (up == clsObject) cSuper = off; }
    if (cSuper < 0) { Log("parent: class +0x" + oClass.ToString("X") + " outer +0x" + oOuter.ToString("X") + " name +0x" + oName.ToString("X") + " index +0x" + oIndex.ToString("X")); foreach (long k in new[] { clsPawn, clsActor }) for (int c = 0; c < 0x140; c += P) { long v = Ptr(k + c); if (InRange(v) && ObjName(v) != null) Log("  " + ObjName(k) + "+0x" + c.ToString("X") + " = " + ObjName(v) + " (" + (ObjName(ClassOf(v)) ?? "?") + ")"); } }
    if (cSuper < 0) throw new Exception("Unknown Unreal Engine 3 class layout (parent)");
    // member list and next member: a chain of fields owned by Pawn
    /* 2026-12-11: older UE3 (Arkham Asylum, 2009) keep the member list further from the parent link */for (int c = cSuper - 2 * P; c <= cSuper + 12 * P && cChildren < 0; c += P) {
      long first = Ptr(clsPawn + c); if (!InRange(first) || Outer(first) != clsPawn) continue;
      for (int n = oClass + P; n < cSuper + 8 * P && fNext < 0; n += P) { if (n == cSuper || n == c) continue; int len = 0; long f = first; while (f != 0 && len < 40 && Outer(f) == clsPawn) { len++; f = Ptr(f + n); } if (len >= 20 || (f == 0 && len >= 5)) { cChildren = c; fNext = n; } }
    }
    if (cChildren < 0 || fNext < 0) { Log("members: super +0x" + cSuper.ToString("X") + " class +0x" + oClass.ToString("X") + " outer +0x" + oOuter.ToString("X") + " name +0x" + oName.ToString("X")); for (int c = 0; c < cSuper + 16 * P; c += P) { long v = Ptr(clsPawn + c); Log("  pawn+0x" + c.ToString("X") + " = " + v.ToString("X") + (InRange(v) ? " " + (ObjName(v) ?? "?") + " outer " + (ObjName(Outer(v)) ?? "?") : "")); } throw new Exception("Unknown Unreal Engine 3 class layout (members)"); }
    DiscoverProperties();
    Log("discovered in " + sw.ElapsedMilliseconds + " ms");
  }
  void DiscoverProperties() {
    var props = new List<long>(); var types = new List<string>();
    foreach (long cls in new[] { clsPawn, clsActor, clsPlayerController }) for (long f = Ptr(cls + cChildren); f != 0 && props.Count < 1500; f = Ptr(f + fNext)) { string t = FieldType(f); if (t.EndsWith("Property")) { props.Add(f); types.Add(t); } }
    Func<string, int> expected = t => t == "IntProperty" || t == "FloatProperty" ? 4 : t == "ByteProperty" ? 1 : t == "ObjectProperty" ? P : -1;
    for (int off = fNext + P; off < fNext + 0x60 && pSize < 0; off += 4) { int good = 0, tested = 0; for (int i = 0; i < props.Count; i++) { int e = expected(types[i]); if (e < 0) continue; tested++; if (I(props[i] + off) == e) good++; } if (tested > 20 && good == tested) pSize = off; }
    if (pSize < 0) for (int off = fNext + P; off < fNext + 0x60 && pSize < 0; off += 4) { int good = 0, tested = 0, placed = 0; for (int i = 0; i < props.Count; i++) { int e = expected(types[i]); if (e < 0) continue; tested++; int v = I(props[i] + off); if ((v & 0xFFFF) == e) good++; if (((uint)v >> 16) != 0) placed++; } if (tested > 20 && good == tested && placed > tested / 2) { pSize = off; pPacked = true; } }
    if (pSize < 0) { Log("props: children +0x" + cChildren.ToString("X") + " next +0x" + fNext.ToString("X") + " super +0x" + cSuper.ToString("X") + " count " + props.Count); int shown = 0; for (int i = 0; i < props.Count && shown < 14; i++) { if (expected(types[i]) < 0) continue; shown++; var sb = new StringBuilder(types[i] + " " + ObjName(props[i]) + ":"); for (int o = 0; o < 0xA0; o += 4) sb.Append(" " + I(props[i] + o).ToString("X")); Log(sb.ToString()); } }
    if (pSize < 0) throw new Exception("Unknown Unreal Engine 3 property layout (size)");
    { int good = 0; foreach (var f in props) if (I(f + pSize - 4) >= 1 && I(f + pSize - 4) <= 64) good++; pDim = good == props.Count ? pSize - 4 : -1; }
    for (int off = pSize - 8; off > fNext && pDim < 0; off -= 4) { int good = 0; foreach (var f in props) if (I(f + off) >= 1 && I(f + off) <= 64) good++; if (good == props.Count) pDim = off; }
    if (pDim < 0) throw new Exception("Unknown Unreal Engine 3 property layout (array size)");
    // value offset: per class, non-bool values are 4-aligned (ints/floats/pointers), all different, inside the object
    int fewest = int.MaxValue;
    if (pPacked) { pOffset = pSize; fewest = 0; }
    else for (int off = pSize + 4; off < pSize + 0x60; off += 4) {
      int bad = 0, tested = 0;
      foreach (long cls in new[] { clsPawn, clsActor, clsPlayerController }) {
        var seen = new HashSet<int>();
        for (long f = Ptr(cls + cChildren); f != 0; f = Ptr(f + fNext)) { string t = FieldType(f); if (!t.EndsWith("Property") || t == "BoolProperty" || t == "ByteProperty") continue; int v = I(f + off); tested++; if (v < P || v > 0x20000 || (v & 3) != 0 || !seen.Add(v)) bad++; }
      }
      if (tested > 30 && bad * 50 <= tested && bad < fewest) { fewest = bad; pOffset = off; }
    }
    Log("value offset +0x" + pOffset.ToString("X") + " (" + fewest + " mismatches)");
    if (pOffset < 0) throw new Exception("Unknown Unreal Engine 3 property layout (offset)");
    // linked class of object properties (also the bit mask of bool properties, and the struct of struct properties)
    for (int off = pOffset + 4; off < pOffset + 0x60 && pExtra < 0; off += P) { int good = 0, tested = 0; for (int i = 0; i < props.Count; i++) { if (types[i] != "ObjectProperty") continue; tested++; long c = Ptr(props[i] + off); if (InRange(c) && ClassName(c) == "Class") good++; } if (tested > 5 && good >= tested * 9 / 10) pExtra = off; }
    if (pExtra < 0) throw new Exception("Unknown Unreal Engine 3 property layout (links)");
  }
  void Log(string s) { try { Console.Error.WriteLine("[ue3] " + s); } catch { } }

  // ---- your character, controller and world ----
  DateTime lastFind = DateTime.MinValue;
  readonly Dictionary<long, bool> inheritsPc = new Dictionary<long, bool>();
  // v0.10.685: games add objects and names while you travel; the engine then moves both tables to a bigger block.
  // Read their current place again from the fixed spot in the program (the old block may be freed memory).
  void Tables() {
    if (objHead != 0) { long d = Ptr(objHead); int n = I(objHead + P); if (n >= 1000 && n <= 6000000 && d != 0 && (d & (P - 1)) == 0) { objData = d; objNum = n; } }
    if (namesHead != 0) { long d = Ptr(namesHead); int n = I(namesHead + P); if (n >= 1000 && n <= 8000000 && d != 0 && (d & (P - 1)) == 0) { namesData = d; namesNum = n; } }
  }
  void FindTargets() {
    Tables();
    long best = 0, bestPawn = 0; int bestScore = -1;
    var block = new byte[objNum * P]; TryRead(objData, block);
    for (int i = 0; i < objNum; i++) {
      long o = P == 4 ? BitConverter.ToUInt32(block, i * 4) : BitConverter.ToInt64(block, i * 8); if (o == 0) continue; long c = ClassOf(o); if (c == 0) continue;
      bool isPc; if (!inheritsPc.TryGetValue(c, out isPc)) inheritsPc[c] = isPc = Inherits(c, clsPlayerController);
      if (!isPc) continue; string n = ObjName(o); if (n == null || n.StartsWith("Default__")) continue;
      long pp = Prop(c, "Pawn"), pl = Prop(c, "Player"); long pw = pp == 0 ? 0 : Ptr(o + POff(pp)); long player = pl == 0 ? 0 : Ptr(o + POff(pl));
      int score = (pw != 0 ? 2 : 0) + (player != 0 ? 1 : 0); if (score > bestScore) { bestScore = score; best = o; bestPawn = pw; }
    }
    playerController = best; pawn = bestPawn != 0 && Alive(bestPawn) ? bestPawn : 0; FollowWorld();
  }
  void FollowPawn() { long pp = Prop(ClassOf(playerController), "Pawn"); long pw = pp == 0 ? 0 : Ptr(playerController + POff(pp)); pawn = pw != 0 && Alive(pw) ? pw : 0; FollowWorld(); }
  void FollowWorld() { long from = pawn != 0 ? pawn : playerController; world = 0; if (from == 0) return; long pw = Prop(ClassOf(from), "WorldInfo"); long w = pw == 0 ? 0 : Ptr(from + POff(pw)); if (w != 0 && Alive(w)) world = w; }
  void Refresh(bool force) {
    long oldPawn = pawn, oldPc = playerController;
    if (!force && playerController != 0 && Alive(playerController)) FollowPawn();
    else { if (!force && (DateTime.UtcNow - lastFind).TotalSeconds < 3) return; FindTargets(); lastFind = DateTime.UtcNow;
      // a fresh search that finds nobody never drops a controller that is still alive (its pawn is followed again)
      if (pawn == 0 && oldPc != 0 && Alive(oldPc)) { playerController = oldPc; FollowPawn(); } }
    if (pawn != oldPawn) foreach (var s in slots) if (s.live && s.anchor == "pawn") s.live = false;
  }
  long Anchor(string a) { switch (a) { case "pawn": case "movement": return pawn; case "controller": return playerController; case "world": return world; } return 0; }

  // ---- tricks (same kinds as the newer Unreal support) ----
  enum K { Toggle = 1, Scale = 3, Lock = 4, Set = 5, Ceil = 6, Mode = 7 }
  class Slot { public string id, anchor, field, type; public string[] via; public int kind, size; public double on = 1, off = double.NaN, original, value; public bool wanted, live; public long holder, addr; public uint mask; }
  Slot[] slots = new Slot[0];
  bool Resolve(Slot s) {
    s.live = false; long o = Anchor(s.anchor); if (o == 0) return false; long cls = ClassOf(o), bas = o;
    foreach (string step in s.via) {
      // a step is a property name, or "Name[i]" for entry i of a list (TArray) of structs or objects
      string v = step; int index = -1; var m = StepRe.Match(step); if (!m.Success) return false; if (m.Groups[2].Success) { v = m.Groups[1].Value; index = int.Parse(m.Groups[2].Value); }
      long p = Prop(cls, v); if (p == 0) return false; int pdim = I(p + pDim); string pt = FieldType(p);
      if (index >= 0 && pdim > 1) {
        // fixed-size list inside the object (Borderlands: Currency[13]): entry i is i element sizes further on
        if (index >= pdim) return false; long at = bas + POff(p) + (long)index * PSz(p);
        if (pt == "StructProperty") { long st = Ptr(p + pExtra); if (st == 0) return false; bas = at; cls = st; }
        else if (pt == "ObjectProperty" || pt == "ComponentProperty") { long next = Ptr(at); if (next == 0 || !Alive(next)) return false; o = next; bas = next; cls = ClassOf(next); }
        else return false;
        continue;
      }
      if (pdim != 1) return false;
      if (index >= 0) {
        if (pt != "ArrayProperty") return false; long arr = bas + POff(p), data = Ptr(arr); int num = I(arr + P); if (data == 0 || index >= num || num > 100000) return false;
        long inner = Ptr(p + pExtra); string it = inner == 0 ? "" : FieldType(inner);
        if (it == "StructProperty") { long st = Ptr(inner + pExtra); int es = PSz(inner); if (st == 0 || es <= 0 || es > 0x10000) return false; bas = data + (long)index * es; cls = st; }
        else if (it == "ObjectProperty") { long next = Ptr(data + (long)index * P); if (next == 0 || !Alive(next)) return false; o = next; bas = next; cls = ClassOf(next); }
        else return false;
      }
      else if (pt == "ObjectProperty" || pt == "ComponentProperty") { long next = Ptr(bas + POff(p)); if (next == 0 || !Alive(next)) return false; o = next; bas = next; cls = ClassOf(next); }
      else if (pt == "StructProperty") { long st = Ptr(p + pExtra); if (st == 0) return false; bas += POff(p); cls = st; } else return false; }
    long f = Prop(cls, s.field); if (f == 0 || I(f + pDim) != 1) return false; string t = BaseType(FieldType(f)); s.type = t; s.holder = o; s.mask = 0;
    int off = POff(f);
    if (t == "BoolProperty") { s.addr = bas + off; s.size = 4; s.mask = (uint)I(f + pExtra); if (s.mask == 0 || (s.mask & (s.mask - 1)) != 0) return false; }
    else if (t == "FloatProperty" || t == "IntProperty") { s.addr = bas + off; s.size = 4; }
    else if (t == "ByteProperty") { s.addr = bas + off; s.size = 1; } else return false;
    if (s.kind == (int)K.Toggle && t != "BoolProperty") return false; return true;
  }
  double Load(Slot s) { byte[] b = Read(s.addr, s.size); if (s.mask != 0) return (BitConverter.ToUInt32(b, 0) & s.mask) != 0 ? 1 : 0; if (s.type == "FloatProperty") return BitConverter.ToSingle(b, 0); if (s.type == "IntProperty") return BitConverter.ToInt32(b, 0); return b[0]; }
  void Store(Slot s, double v) {
    byte[] b;
    if (s.mask != 0) { uint cur = BitConverter.ToUInt32(Read(s.addr, 4), 0); b = BitConverter.GetBytes(v != 0 ? cur | s.mask : cur & ~s.mask); }
    else if (s.type == "FloatProperty") b = BitConverter.GetBytes((float)v);
    else if (s.type == "IntProperty") b = BitConverter.GetBytes((int)Math.Max(int.MinValue, Math.Min(int.MaxValue, Math.Round(v))));
    else b = new[] { (byte)Math.Max(0, Math.Min(255, Math.Round(v))) };
    Write(s.addr, b);
  }
  double Goal(Slot s) { switch ((K)s.kind) { case K.Toggle: return s.on; case K.Scale: return s.original * s.value; case K.Lock: case K.Ceil: return s.original; case K.Mode: return s.on; } return s.value; }
  static bool Near(double a, double b) { return Math.Abs(a - b) <= Math.Abs(b) * 1e-6 + 1e-7; }
  bool Acquire(Slot s) { if (!Resolve(s)) return false; s.original = Load(s); s.live = true; Store(s, Goal(s)); return true; }
  void Hold(Slot s) { if (!s.wanted || !s.live) return; if (!Alive(s.holder)) { s.live = false; return; } double v = Load(s), g = Goal(s); if (s.kind == (int)K.Lock) { if (v < g) Store(s, g); } else if (s.kind == (int)K.Ceil) { if (v > g) Store(s, g); } else if (!Near(v, g)) Store(s, g); }
  void Restore(Slot s) { if (s.live && s.kind != (int)K.Lock && s.kind != (int)K.Ceil) { try { if (Alive(s.holder)) Store(s, !double.IsNaN(s.off) ? s.off : s.original); } catch { } } s.live = false; s.wanted = false; }
  float Report(Slot s) {
    if (!s.live) { var t = new Slot { id = s.id, anchor = s.anchor, field = s.field, via = s.via, kind = s.kind, on = s.on }; if (!Resolve(t)) return -99999; s = t; }
    double v = Load(s);
    switch ((K)s.kind) { case K.Toggle: case K.Mode: return Near(v, s.on) ? 1 : 0; case K.Lock: case K.Ceil: return s.wanted && s.live ? 1 : 0; case K.Scale: if (!(s.wanted && s.live)) return 1; return s.original != 0 ? (float)Math.Round(v / s.original, 4) : -99999; }
    return (float)v;
  }
  Dictionary<string, object> Snapshot() {
    var values = new Dictionary<string, object>(); var controls = new Dictionary<string, object>();
    foreach (var s in slots) { float v; try { v = Report(s); } catch { v = -99999; } values[s.id] = v; if (s.wanted) controls[s.id] = v; }
    return new Dictionary<string, object> { { "connected", true }, { "running", true }, { "pid", process != null ? process.Id : 0 }, { "buildId", build }, { "sha256", sha }, { "saveKey", "loaded-game" }, { "playerIdentity", pawn.ToString("X") }, { "controls", controls }, { "values", values }, { "message", problem.Length > 0 ? problem : (pawn == 0 ? "Load into the game so your character can be found" : gameName + " connected") } };
  }
  void Tick(object ignored) { lock (gate) { if (h == IntPtr.Zero) return; try { if (process.HasExited) { problem = gameName + " closed"; return; } Refresh(false); foreach (var s in slots) { try { if (s.wanted && !s.live) Acquire(s); Hold(s); } catch { s.live = false; } } KeepPause(); } catch (Exception e) { problem = e.Message; } } }

  // ---- requests ----
  static string Str(Dictionary<string, object> d, string k) { object v; return d != null && d.TryGetValue(k, out v) && v != null ? Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture) : ""; }
  public object Handle(string action, Dictionary<string, object> v) {
    lock (gate) {
      if (action == "attach") return Attach(v, false);
      if (action == "probe") { try { return Attach(v, true); } finally { Dispose(); } }
      if (action == "detach") { Dispose(); return new Dictionary<string, object> { { "connected", false } }; }
      if (h == IntPtr.Zero) { if (action == "status") return new Dictionary<string, object> { { "connected", false }, { "message", "Turn on the trainer" } }; throw new Exception("Turn on the trainer first"); }
      if (process.HasExited) throw new Exception(gameName + " closed");
      if (action == "status") { Refresh(false); return Snapshot(); }
      if (action == "restore") { PhotoOff(); Unpause(); foreach (var s in slots) Restore(s); return Snapshot(); }
      if (action == "control") {
        string id = Str(v, "id"); Slot s = Array.Find(slots, x => x.id == id); if (s == null) throw new Exception("Unknown cheat");
        bool on = v.ContainsKey("enabled") && Convert.ToBoolean(v["enabled"]); double value = v.ContainsKey("value") ? Convert.ToDouble(v["value"], System.Globalization.CultureInfo.InvariantCulture) : 1;
        if (double.IsNaN(value) || double.IsInfinity(value) || Math.Abs(value) > 1e12 || (s.kind == (int)K.Scale && (value < 0 || value > 100))) throw new Exception("Value is out of range");
        if (on) { Refresh(false); bool was = s.wanted; double before = s.value; s.value = value; s.wanted = true; if (!s.live && !Acquire(s)) { s.wanted = was; s.value = before; throw new Exception(pawn == 0 ? "Load into the game so your character can be found" : "This cheat's target is not available in this game"); } Store(s, Goal(s)); }
        else if (s.wanted) Restore(s);
        return Snapshot();
      }
      if (action == "scan") return Scan();
      if (action == "struct-info") return Members(Str(v, "name"));
      if (action == "position") return Position();
      if (action == "teleport") return TeleportTo(v);
      if (action == "pause-state") return PauseState();
      if (action == "pause") { bool want = v != null && v.ContainsKey("paused") && v["paused"] is bool && (bool)v["paused"]; return SetPause(want); }
      if (action == "photo") { bool want = v != null && v.ContainsKey("on") && v["on"] is bool && (bool)v["on"]; return Photo(want); }
      if (action == "pe-survey") return PeSurvey();
      if (action == "call") return CallFunction(Str(v, "call"));
      if (action == "call-info") return CallInfo();
      throw new Exception("This is not available for this game yet");
    }
  }
  object Attach(Dictionary<string, object> p, bool probeOnly) {
    Dispose();
    string exeName = Str(p, "process"); sha = Str(p, "sha256").ToUpperInvariant(); build = Str(p, "buildId"); gameName = Str(p, "name"); if (gameName.Length == 0 || gameName.Length > 120) gameName = "the game";
    if (!ProcessName.IsMatch(exeName) || !exeName.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) throw new Exception("This game's definition has no valid executable name");
    if (!Sha.IsMatch(sha)) throw new Exception("This game's definition has no tested executable hash"); if (build.Length > 0 && !Build.IsMatch(build)) throw new Exception("Invalid build id");
    var ps = Process.GetProcessesByName(exeName.Substring(0, exeName.Length - 4)); if (ps.Length == 0) throw new Exception("Start " + gameName + " first"); if (ps.Length > 1) throw new Exception("More than one copy of " + gameName + " is running"); process = ps[0];
    string exe = process.MainModule.FileName; if (UnrealGenericBridge.FileHash(exe) != sha) throw new Exception("This copy of " + gameName + " is not the tested build");
    h = OpenProcess(0x0438, false, process.Id); if (h == IntPtr.Zero) throw new Exception("Cannot open " + gameName + ": " + Marshal.GetLastWin32Error());
    bool wow; P = IsWow64Process(h, out wow) && wow ? 4 : 8;
    modBase = process.MainModule.BaseAddress.ToInt64(); modSize = process.MainModule.ModuleMemorySize;
    // the engine builds its tables while the game starts: try again for a while
    Exception last = null;
    for (int tries = 0; tries < 8; tries++) { try { ResetLayout(); Discover(); last = null; break; } catch (Exception e) { last = e; if (process.HasExited) break; Thread.Sleep(1500); } }
    if (last != null) { if (!process.HasExited) throw new Exception(gameName + " is still loading or uses an Unreal Engine 3 version CheeseDigg cannot read yet (" + last.Message + ")"); throw last; }
    Refresh(true);
    if (probeOnly) return Probe();
    LoadSlots(p); KeepFocusPause(); timer = new Timer(Tick, null, 250, 250); return Snapshot();
  }
  // v0.10.686: many Unreal Engine 3 games pause and open their menu when another window takes the keyboard
  // (Engine.bPauseOnLossOfFocus, Dishonored). CheeseDigg's panel needs the keyboard, so while the trainer is connected that
  // engine setting is off; it is put back on detach (only if it is still the value CheeseDigg wrote).
  long focusPauseAt; uint focusPauseMask;
  void KeepFocusPause() {
    try {
      long clsEngine = FindClass("Engine"); if (clsEngine == 0) return; long prop = Prop(clsEngine, "bPauseOnLossOfFocus"); if (prop == 0 || FieldType(prop) != "BoolProperty") return;
      uint mask = (uint)I(prop + pExtra); if (mask == 0 || (mask & (mask - 1)) != 0) return; int off = POff(prop); Tables();
      for (int i = 0; i < objNum; i++) { long o = ObjAt(i); if (o == 0) continue; long c = ClassOf(o); if (c == 0 || !Inherits(c, clsEngine)) continue; string n = ObjName(o); if (n == null || n.StartsWith("Default__")) continue;
        uint bits = (uint)I(o + off); if ((bits & mask) == 0) return; Write(o + off, BitConverter.GetBytes(bits & ~mask)); focusPauseAt = o + off; focusPauseMask = mask; Log("pause on focus loss switched off while connected"); return; }
    } catch { }
  }
  void RestoreFocusPause() { if (focusPauseAt == 0) return; try { uint bits = (uint)I(focusPauseAt); if (h != IntPtr.Zero && (bits & focusPauseMask) == 0) Write(focusPauseAt, BitConverter.GetBytes(bits | focusPauseMask)); } catch { } focusPauseAt = 0; focusPauseMask = 0; }
  void ResetLayout() { classMap = null; pPacked = false; inheritsPc.Clear(); namesData = objData = 0; namesNum = objNum = 0; nameText = oIndex = oOuter = oName = oClass = fNext = cSuper = cChildren = pDim = pSize = pOffset = pExtra = -1; nameCache.Clear(); propCache.Clear(); pawn = playerController = world = 0; }
  void LoadSlots(Dictionary<string, object> p) {
    var list = p.ContainsKey("slots") ? p["slots"] as System.Collections.ArrayList : null; if (list == null || list.Count == 0 || list.Count > 128) throw new Exception("This game has no cheats the Unreal trainer can run"); var made = new List<Slot>();
    foreach (var item in list) {
      var d = item as Dictionary<string, object>; var s = new Slot { id = Str(d, "id"), anchor = Str(d, "anchor"), field = Str(d, "field") }; int k; int.TryParse(Str(d, "kind"), out k); s.kind = k;
      if (!Regex.IsMatch(s.id, "^[a-z0-9][a-z0-9-]{0,63}$") || Array.IndexOf(new[] { "pawn", "movement", "controller", "world" }, s.anchor) < 0 || !Ident.IsMatch(s.field) || Array.IndexOf(new[] { 1, 3, 4, 5, 6, 7 }, k) < 0) throw new Exception("Invalid cheat definition: " + s.id);
      var via = new List<string>(); var vl = d.ContainsKey("via") ? d["via"] as System.Collections.ArrayList : null; if (vl != null) foreach (var x in vl) { string n = Convert.ToString(x); if (!StepRe.IsMatch(n) || via.Count >= 4) throw new Exception("Invalid cheat definition: " + s.id); via.Add(n); } s.via = via.ToArray();
      double on, off; if (double.TryParse(Str(d, "on"), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out on)) s.on = on; if (double.TryParse(Str(d, "off"), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out off)) s.off = off; made.Add(s);
    }
    slots = made.ToArray();
  }
  Dictionary<string, object> Probe() {
    var r = new Dictionary<string, object>(); var first = new List<string>(); for (int i = 0; i < 12; i++) first.Add(Name(i));
    r["engine"] = 3; r["pointerSize"] = P; r["names"] = first; r["nameCount"] = namesNum; r["objectCount"] = objNum;
    r["layout"] = new Dictionary<string, object> { { "nameText", nameText }, { "index", oIndex }, { "outer", oOuter }, { "name", oName }, { "class", oClass }, { "next", fNext }, { "super", cSuper }, { "children", cChildren }, { "arrayDim", pDim }, { "elementSize", pSize }, { "offset", pOffset }, { "extra", pExtra } };
    r["targets"] = new Dictionary<string, object> { { "playerController", playerController == 0 ? "" : ObjName(playerController) + " (" + ClassName(playerController) + ")" }, { "pawn", pawn == 0 ? "" : ObjName(pawn) + " (" + ClassName(pawn) + ")" }, { "world", world == 0 ? "" : ObjName(world) + " (" + ClassName(world) + ")" } };
    var std = new Dictionary<string, object>();
    foreach (var pair in new[] { new[] { "pawn", "Health" }, new[] { "pawn", "HealthMax" }, new[] { "pawn", "GroundSpeed" }, new[] { "pawn", "JumpZ" }, new[] { "pawn", "bCanBeDamaged" }, new[] { "pawn", "CustomTimeDilation" }, new[] { "controller", "bGodMode" }, new[] { "world", "TimeDilation" } }) {
      var s = new Slot { anchor = pair[0], field = pair[1], via = new string[0], kind = 5 }; try { std[pair[0] + "." + pair[1]] = Resolve(s) ? (object)new Dictionary<string, object> { { "type", s.type }, { "value", Load(s) } } : "not found"; } catch (Exception e) { std[pair[0] + "." + pair[1]] = "error: " + e.Message; }
    }
    r["standard"] = std; return r;
  }

  // ---- game value scan for Improve with AI / Ask for a cheat: numbers and switches on your character, your controller
  // and objects/structs they point to (two steps). Engine plumbing classes are left out except directly on your
  // character and controller (UE3 keeps health, speeds and jump height on the engine's own Pawn class). ----
  // UE3 games often keep their own gameplay data in the Engine package (Gearbox: resource pools), so only the core and the UI/network/audio plumbing packages are left out.
  static readonly HashSet<string> EnginePkgs = new HashSet<string> { "Core", "GFxUI", "IpDrv", "OnlineSubsystemSteamworks", "OnlineSubsystemLive", "OnlineSubsystemPC", "OnlineSubsystemGameSpy", "WinDrv", "XAudio2", "UnrealEd", "Editor", "UnrealScriptTest", "AkAudio" };
  static readonly HashSet<string> NumTypes = new HashSet<string> { "FloatProperty", "IntProperty", "ByteProperty", "BoolProperty" };
  const int MaxRows = 12000;
  object Scan() {
    Refresh(true); if (pawn == 0) throw new Exception("Load into the game so your character can be found"); scanFunctions.Clear();
    var rows = new List<object>(); var seen = new HashSet<long> { pawn, playerController };
    var queue = new Queue<Tuple<string, List<string>, long>>(); queue.Enqueue(Tuple.Create("pawn", new List<string>(), pawn)); if (playerController != 0) queue.Enqueue(Tuple.Create("controller", new List<string>(), playerController));
    while (queue.Count > 0 && rows.Count < MaxRows && seen.Count < 600) {
      var it = queue.Dequeue(); var next = new List<KeyValuePair<List<string>, long>>(); ScanFunctions(it.Item1, it.Item2, it.Item3);
      try { ScanMembers(it.Item1, it.Item2, it.Item3, ClassOf(it.Item3), rows, next, 0); } catch { }
      foreach (var nx in next) { if (it.Item2.Count >= 2 || nx.Key.Count > 4 || !seen.Add(nx.Value)) continue; queue.Enqueue(Tuple.Create(it.Item1, nx.Key, nx.Value)); }
    }
    return new Dictionary<string, object> { { "rows", rows.ToArray() }, { "objects", seen.Count }, { "functions", scanFunctions.ToArray() } };
  }
  // Read-only diagnostics for developers: the members a class or struct declares (name, type, offset, count).
  object Members(string name) {
    if (!Ident.IsMatch(name ?? "")) throw new Exception("Choose a class or struct name");
    long cls = FindClass(name);
    if (cls == 0) for (int i = 0; i < objNum && cls == 0; i++) { long o = ObjAt(i); if (o != 0 && ObjName(o) == name && ClassName(o) == "ScriptStruct") cls = o; }
    if (cls == 0) throw new Exception("Not found: " + name);
    var list = new List<object>();
    for (long f = Ptr(cls + cChildren); f != 0 && list.Count < 1500; f = Ptr(f + fNext)) { string t = FieldType(f); if (!t.EndsWith("Property")) continue; long x = Ptr(f + pExtra); list.Add(new Dictionary<string, object> { { "name", ObjName(f) }, { "type", t }, { "offset", POff(f) }, { "dim", I(f + pDim) }, { "size", PSz(f) }, { "link", InRange(x) ? ObjName(x) + ":" + ClassName(x) : "" } }); }
    return new Dictionary<string, object> { { "name", name }, { "package", Package(cls) }, { "parent", ObjName(Super(cls)) }, { "members", list.ToArray() } };
  }
  // A linked object worth looking into: alive, part of the map you play in (not a game data template), and not another
  // character or controller.
  bool LiveLink(long o) {
    if (!InRange(o) || !Alive(o)) return false; string n = ObjName(o); if (n == null || n.StartsWith("Default__")) return false;
    long c = ClassOf(o); if (o != pawn && Inherits(c, clsPawn)) return false; if (o != playerController && clsController != 0 && Inherits(c, clsController)) return false;
    return pawn == 0 || Package(o) == Package(pawn);
  }
  void ScanMembers(string anchor, List<string> via, long bas, long cls, List<object> rows, List<KeyValuePair<List<string>, long>> next, int structDepth) {
    for (long c = cls; c != 0 && rows.Count < MaxRows; c = Super(c)) {
      string cname = ObjName(c) ?? "?"; bool game = cname != "Object" && (!EnginePkgs.Contains(Package(c) ?? "Core") || (via.Count == 0 && structDepth == 0)) && !(cname == "Actor" && via.Count > 0);
      long f = Ptr(c + cChildren);
      for (int i = 0; f != 0 && i < 1500; i++, f = Ptr(f + fNext)) {
        try {
          string t = BaseType(FieldType(f)); if (!t.EndsWith("Property")) continue; string n = ObjName(f); int off = POff(f), dim = I(f + pDim);
          if (n == null || dim < 1 || off < 0 || off > 0x20000) continue;
          if (dim > 1) {
            // fixed-size lists: step into each entry of a list of game structs (Currency[0], Currency[1]...)
            if (t == "StructProperty" && dim <= 32 && structDepth < 2 && via.Count < 4) { long st = Ptr(f + pExtra); int es = PSz(f); if (st != 0 && es > 0 && es <= 0x10000 && !EnginePkgs.Contains(Package(st) ?? "Core")) for (int k = 0; k < dim; k++) { var vs = new List<string>(via); vs.Add(n + "[" + k + "]"); ScanMembers(anchor, vs, bas + off + (long)k * es, st, rows, next, structDepth + 1); } }
            continue;
          }
          if (game && NumTypes.Contains(t)) {
            var s = new Slot { field = n, type = t, addr = bas + off, size = t == "ByteProperty" ? 1 : 4 }; if (t == "BoolProperty") { s.mask = (uint)I(f + pExtra); if (s.mask == 0) continue; }
            double v; try { v = Load(s); } catch { continue; }
            if (!double.IsNaN(v) && !double.IsInfinity(v)) rows.Add(new Dictionary<string, object> { { "anchor", anchor }, { "via", via.ToArray() }, { "field", n }, { "class", cname }, { "type", t.Replace("Property", "") }, { "value", Math.Abs(v) < 1e15 ? Math.Round(v, 4) : 0 } });
          } else if (t == "ObjectProperty" || t == "ComponentProperty") { long o = Ptr(bas + off); if (LiveLink(o)) { var vv = new List<string>(via); vv.Add(n); next.Add(new KeyValuePair<List<string>, long>(vv, o)); } }
          else if (t == "StructProperty" && structDepth < 2 && via.Count < 4) { long st = Ptr(f + pExtra); if (st != 0 && !EnginePkgs.Contains(Package(st) ?? "Core")) { var vs = new List<string>(via); vs.Add(n); ScanMembers(anchor, vs, bas + off, st, rows, next, structDepth + 1); } }
          else if (t == "ArrayProperty" && structDepth < 2 && via.Count < 4) {
            // lists (TArray): the first entries of a list of game structs or of live objects
            long arr = bas + off, data = Ptr(arr); int num = I(arr + P); long inner = Ptr(f + pExtra); if (data == 0 || num <= 0 || num > 100000 || inner == 0) continue; string it = FieldType(inner);
            if (it == "StructProperty") { long st = Ptr(inner + pExtra); int es = PSz(inner); if (st == 0 || es <= 0 || es > 0x10000 || EnginePkgs.Contains(Package(st) ?? "Core")) continue;
              for (int k = 0; k < Math.Min(num, 8); k++) { var vs = new List<string>(via); vs.Add(n + "[" + k + "]"); ScanMembers(anchor, vs, data + (long)k * es, st, rows, next, structDepth + 1); } }
            else if (it == "ObjectProperty") { for (int k = 0; k < Math.Min(num, 8); k++) { long o = Ptr(data + (long)k * P); if (!LiveLink(o)) continue; var vv = new List<string>(via); vv.Add(n + "[" + k + "]"); next.Add(new KeyValuePair<List<string>, long>(vv, o)); } }
          }
        } catch { }
      }
    }
  }

  // ---- position / teleport: Actor.Location (a vector of three floats) ----
  long LocationAddr() { if (pawn == 0) throw new Exception("Load into the game so your character can be found"); long p = Prop(ClassOf(pawn), "Location"); if (p == 0 || FieldType(p) != "StructProperty") throw new Exception("Teleport is not available in this game yet"); return pawn + POff(p); }
  double[] ReadPos() { var b = Read(LocationAddr(), 12); return new double[] { BitConverter.ToSingle(b, 0), BitConverter.ToSingle(b, 4), BitConverter.ToSingle(b, 8) }; }
  string Scene() { try { return Package(pawn) ?? ""; } catch { return ""; } }
  object Position() { Refresh(false); var p = ReadPos(); return new Dictionary<string, object> { { "x", p[0] }, { "y", p[1] }, { "z", p[2] }, { "dims", 3 }, { "scene", Scene() } }; }
  object TeleportTo(Dictionary<string, object> v) {
    Refresh(false); var to = new double[3]; string[] k = { "x", "y", "z" };
    for (int i = 0; i < 3; i++) { if (v == null || !v.ContainsKey(k[i])) throw new Exception("Choose where to go"); to[i] = Convert.ToDouble(v[k[i]], System.Globalization.CultureInfo.InvariantCulture); if (double.IsNaN(to[i]) || double.IsInfinity(to[i]) || Math.Abs(to[i]) > 1e7) throw new Exception("Choose where to go"); }
    long pb = Prop(ClassOf(pawn), "Base"); if (pb != 0) { long b = Ptr(pawn + POff(pb)); if (b != 0 && Inherits(ClassOf(b), clsPawn)) throw new Exception("Get off your vehicle first, then teleport"); }
    var here = ReadPos(); long at = LocationAddr(); var nb = new byte[12]; for (int i = 0; i < 3; i++) Buffer.BlockCopy(BitConverter.GetBytes((float)to[i]), 0, nb, i * 4, 4); Write(at, nb);
    long pv = Prop(ClassOf(pawn), "Velocity"); if (pv != 0) Write(pawn + POff(pv), new byte[12]);
    // A walking character keeps "walking" in mid-air until something changes it; switch it to falling (PHYS_Walking 1 -> PHYS_Falling 2)
    long ph = Prop(ClassOf(pawn), "Physics"); if (ph != 0 && FieldType(ph) == "ByteProperty") { long pa = pawn + POff(ph); var cur = Read(pa, 1); if (cur != null && cur[0] == 1) Write(pa, new byte[] { 2 }); }
    Thread.Sleep(250); var now = ReadPos();
    double dTo = Math.Sqrt(Math.Pow(now[0] - to[0], 2) + Math.Pow(now[1] - to[1], 2) + Math.Pow(now[2] - to[2], 2)), dBack = Math.Sqrt(Math.Pow(now[0] - here[0], 2) + Math.Pow(now[1] - here[1], 2) + Math.Pow(now[2] - here[2], 2));
    if (dTo > 500 && dBack < dTo) throw new Exception("The game moved your character back. Teleport does not work in this game");
    return new Dictionary<string, object> { { "x", now[0] }, { "y", now[1] }, { "z", now[2] }, { "dims", 3 }, { "scene", Scene() } };
  }

  // ---- pause: the engine's own pause (WorldInfo.Pauser = your player's info), cleared only when it is ours ----
  long pauseAddr, pausedBy;
  object SetPause(bool want) {
    Refresh(false);
    if (want) {
      if (world == 0 || playerController == 0) throw new Exception("Load into the game first");
      long pp = Prop(ClassOf(world), "Pauser"), pr = Prop(ClassOf(playerController), "PlayerReplicationInfo");
      // v0.10.686: older Unreal Engine 3 games (Dishonored) have an on/off WorldInfo.Paused switch instead of Pauser
      if (pp == 0) { long pb = Prop(ClassOf(world), "Paused"); if (pb == 0 || FieldType(pb) != "BoolProperty") throw new Exception("Pause is not available in this game yet");
        uint mask = (uint)I(pb + pExtra); if (mask == 0 || (mask & (mask - 1)) != 0) throw new Exception("Pause is not available in this game yet");
        long at = world + POff(pb); uint bits = (uint)I(at);
        if (pauseBoolAt == at) { if ((bits & mask) == 0) Write(at, BitConverter.GetBytes(bits | mask)); BlockInput(); return new Dictionary<string, object> { { "paused", true }, { "ours", true } }; }
        if ((bits & mask) != 0) return new Dictionary<string, object> { { "paused", true }, { "ours", false } };
        Write(at, BitConverter.GetBytes(bits | mask)); pauseBoolAt = at; pauseBoolMask = mask; BlockInput(); return new Dictionary<string, object> { { "paused", true }, { "ours", true } }; }
      if (pr == 0) throw new Exception("Pause is not available in this game yet");
      long pri = Ptr(playerController + POff(pr)); if (pri == 0) throw new Exception("Pause is not available in this game yet");
      long a = world + POff(pp), cur = Ptr(a); if (cur != 0 && cur != pri) return new Dictionary<string, object> { { "paused", true }, { "ours", false } };
      Write(a, P == 4 ? BitConverter.GetBytes((uint)pri) : BitConverter.GetBytes(pri)); pauseAddr = a; pausedBy = pri; BlockInput(); return new Dictionary<string, object> { { "paused", true }, { "ours", true } };
    }
    Unpause(); return new Dictionary<string, object> { { "paused", false }, { "ours", false } };
  }
  // v0.10.686: the engine pause still lets the camera turn (Borderlands 2: the gun follows the mouse). The player controller's
  // own counters bIgnoreMoveInput / bIgnoreLookInput / bIgnoreButtonInput are raised by one while paused and put back on resume
  // (only where they still hold our value). Renewing the pause never raises them twice.
  readonly List<long[]> inputBlocks = new List<long[]>();
  void BlockInput() {
    if (inputBlocks.Count > 0 || playerController == 0) return; long c = ClassOf(playerController);
    foreach (var n in new[] { "bIgnoreMoveInput", "bIgnoreLookInput", "bIgnoreButtonInput" }) {
      long p = Prop(c, n); if (p == 0 || FieldType(p) != "ByteProperty") continue; long at = playerController + POff(p);
      var b = new byte[1]; if (!TryRead(at, b) || b[0] >= 250) continue; byte mine = (byte)(b[0] + 1);
      try { Write(at, new[] { mine }); inputBlocks.Add(new long[] { at, b[0], mine }); } catch { }
    }
    // the gun sway still reads raw mouse movement: mouse sensitivity 0 while paused (PlayerInput.MouseSensitivity)
    try {
      long pi = Prop(c, "PlayerInput"), inp = pi == 0 ? 0 : Ptr(playerController + POff(pi));
      long ms = inp == 0 || !Alive(inp) ? 0 : Prop(ClassOf(inp), "MouseSensitivity");
      if (ms != 0 && FieldType(ms) == "FloatProperty") { long at = inp + POff(ms); var b = new byte[4]; if (TryRead(at, b) && BitConverter.ToSingle(b, 0) != 0) { Write(at, new byte[4]); sensAt = at; sensWas = b; } }
    } catch { }
  }
  long sensAt; byte[] sensWas;
  void UnblockInput() {
    foreach (var x in inputBlocks) { try { var b = new byte[1]; if (h != IntPtr.Zero && TryRead(x[0], b) && b[0] == (byte)x[2]) Write(x[0], new[] { (byte)x[1] }); } catch { } }
    inputBlocks.Clear();
    if (sensAt != 0) { try { var b = new byte[4]; if (h != IntPtr.Zero && TryRead(sensAt, b) && BitConverter.ToSingle(b, 0) == 0) Write(sensAt, sensWas); } catch { } sensAt = 0; sensWas = null; }
  }
  void KeepPause() { }
  long pauseBoolAt; uint pauseBoolMask;
  // v0.10.686: is the game paused right now, and was it only CheeseDigg? (a game that opens its own pause menu when another
  // window takes the keyboard is then given a mouse-only panel). Read-only.
  object PauseState() {
    Refresh(false); bool paused = false; if (world != 0) { long pp = Prop(ClassOf(world), "Pauser");
      if (pp != 0) paused = Ptr(world + POff(pp)) != 0;
      else { long pb = Prop(ClassOf(world), "Paused"); if (pb != 0 && FieldType(pb) == "BoolProperty") paused = (((uint)I(world + POff(pb))) & (uint)I(pb + pExtra)) != 0; } }
    return new Dictionary<string, object> { { "paused", paused }, { "ours", pauseAddr != 0 || pauseBoolAt != 0 } };
  }
  void Unpause() { UnblockInput();
    if (pauseBoolAt != 0) { try { uint cur = (uint)I(pauseBoolAt); if (h != IntPtr.Zero && (cur & pauseBoolMask) != 0) Write(pauseBoolAt, BitConverter.GetBytes(cur & ~pauseBoolMask)); } catch { } pauseBoolAt = 0; pauseBoolMask = 0; }
    if (pauseAddr == 0) return; try { if (h != IntPtr.Zero && Ptr(pauseAddr) == pausedBy) Write(pauseAddr, new byte[P]); } catch { } pauseAddr = 0; pausedBy = 0; }

  // ---- read-only research: which virtual function is ProcessEvent (the engine's "run this function")? ----
  byte[] CodeAt(long f, int n) { var b = new byte[n]; if (!TryRead(f, b)) return null; if (b[0] == 0xE9) { long t = f + 5 + BitConverter.ToInt32(b, 1); if (!TryRead(t, b)) return null; } return b; }
  static List<long> CallTargets(long f, byte[] b) { var r = new List<long>(); for (int i = 0; i + 5 <= b.Length; i++) if (b[i] == 0xE8 || b[i] == 0xE9) r.Add(f + i + 5 + BitConverter.ToInt32(b, i + 1)); return r; }
  // test dword ptr [reg+disp8], 0x20000000 (pending kill) in any spot, or test byte ptr [reg+disp8+3], 0x20
  static string FlagSpot(byte[] b) { for (int i = 0; i + 7 <= b.Length; i++) { if (b[i] == 0xF7 && (b[i + 1] & 0xF8) == 0x40 && (b[i + 1] & 7) != 4 && b[i + 3] == 0 && b[i + 4] == 0 && b[i + 5] == 0 && b[i + 6] == 0x20) return "d+" + b[i + 2]; if (b[i] == 0xF6 && (b[i + 1] & 0xF8) == 0x40 && (b[i + 1] & 7) != 4 && b[i + 3] == 0x20) return "b+" + b[i + 2]; } return null; }
  object PeSurvey() {
    Refresh(false); long actor = pawn;
    if (actor == 0) { Tables(); for (int i = 0; i < objNum && actor == 0; i++) { long o = ObjAt(i); if (o == 0) continue; long c = ClassOf(o); string n = ObjName(o); if (c != 0 && n != null && !n.StartsWith("Default__") && Inherits(c, clsActor) && Alive(o)) actor = o; } }
    if (actor == 0) throw new Exception("No actor found");
    long vtCls = Ptr(clsPawn), vtPawn = Ptr(actor), end = modBase + modSize; var rows = new List<object>();
    for (int i = 0; i < 300; i++) {
      long f = Ptr(vtCls + (long)i * P), a = Ptr(vtPawn + (long)i * P); if (f < modBase || f >= end) continue;
      byte[] code = CodeAt(f, 0x200); string flag = code == null ? null : FlagSpot(code);
      bool calls = false; int callAt = -1; string head = ""; if (a != f && a >= modBase && a < end) { var ac = CodeAt(a, 0x400); if (ac != null) { var tg = CallTargets(a, ac); int k = tg.IndexOf(f); calls = k >= 0; if (calls) { for (int j = 0; j + 5 <= ac.Length; j++) if ((ac[j] == 0xE8 || ac[j] == 0xE9) && a + j + 5 + BitConverter.ToInt32(ac, j + 1) == f) { callAt = j; break; } head = BitConverter.ToString(ac, 0, Math.Min(ac.Length, Math.Max(callAt + 5, 16))); } } }
      if (flag != null || calls) rows.Add(new Dictionary<string, object> { { "i", i }, { "flag", flag ?? "" }, { "actorCalls", calls }, { "callAt", callAt }, { "fn", (f - modBase).ToString("X") }, { "ovr", (a - modBase).ToString("X") }, { "head", head } });
    }
    return new Dictionary<string, object> { { "index", oIndex }, { "rows", rows.ToArray() } };
  }

  // ---- game actions (v0.10.692): run one of the GAME's own functions that takes nothing and returns nothing, once, on the
  // game's own thread (UnrealGameThread.dll, the same component the newer Unreal support uses). 64-bit games only.
  // ProcessEvent is found from the engine's own code: the one virtual function that Actor overrides with
  // "only when the world has begun play or this is a class default object (flag bit 9), then call the original".
  // Only functions declared by game packages (not Core/Engine) whose parameter list is empty are offered or run.
  static readonly HashSet<string> EngineCodePkgs = new HashSet<string> { "Core", "Engine", "GameFramework" };
  static readonly string[] SkipFn3 = { "Destroy", "Suicide", "Quit", "Exit", "Disconnect", "Delete", "Reset", "Restart", "Clear", "Remove", "Save", "Load", "Server", "Client", "Net", "Replicated", "Debug", "Kill" };
  long clsFunction; int pFlags = -2, peIndex3 = -1; long peAddr3; string peNote3 = ""; bool callPoisoned3;
  // the property flag word: every function's "ReturnValue" is a parameter (0x80) and the return value (0x400)
  void FlagLayout() {
    if (pFlags != -2) return; pFlags = -1; clsFunction = FindClass("Function"); if (clsFunction == 0) return;
    var rets = new List<long>();
    foreach (long cls in new[] { clsActor, clsPawn, clsPlayerController }) for (long f = Ptr(cls + cChildren); f != 0 && rets.Count < 60; f = Ptr(f + fNext)) { if (ClassOf(f) != clsFunction) continue; for (long q = Ptr(f + cChildren); q != 0; q = Ptr(q + fNext)) if (ObjName(q) == "ReturnValue") rets.Add(q); }
    if (rets.Count < 5) return;
    for (int off = pSize + 4; off < pOffset && pFlags < 0; off += 4) { bool all = true; foreach (long q in rets) if ((I(q + off) & 0x480) != 0x480) { all = false; break; } if (all) pFlags = off; }
  }
  bool NoParams(long fn) {
    long q = Ptr(fn + cChildren); if (q == 0) return true; if (pFlags < 0) return false;
    for (int i = 0; q != 0 && i < 200; i++, q = Ptr(q + fNext)) { if (!FieldType(q).EndsWith("Property")) continue; if ((I(q + pFlags) & 0x80) != 0) return false; }
    return true;
  }
  static bool SkipName3(string n) { if (n == null || n.Contains("__") || !Regex.IsMatch(n, "^[A-Za-z][A-Za-z0-9_]{0,79}$")) return true; foreach (var s in SkipFn3) if (n.StartsWith(s, StringComparison.OrdinalIgnoreCase)) return true; foreach (var s in DangerFn3) if (n.IndexOf(s, StringComparison.OrdinalIgnoreCase) >= 0) return true; return false; }
  static readonly string[] DangerFn3 = { "Suicide", "Destroy", "Kill", "Quit", "Delete", "Crash", "Disconnect", "Shutdown", "Wipe", "Erase", "GameEnding", "EndGame", "StartMatch", "EndMatch", "Logout", "Travel", "ReceivedPlayer", "OpenPauseMenu" }; // v0.10.694: seen in Dishonored
  IEnumerable<KeyValuePair<string, long>> GameFunctions(long cls) {
    FlagLayout(); if (clsFunction == 0) yield break; var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    for (long c = cls; c != 0; c = Super(c)) {
      string pkg = Package(c) ?? "Core"; if (EngineCodePkgs.Contains(pkg) || EnginePkgs.Contains(pkg)) continue;
      long f = Ptr(c + cChildren);
      for (int i = 0; f != 0 && i < 3000; i++, f = Ptr(f + fNext)) { if (ClassOf(f) != clsFunction) continue; string n = ObjName(f); if (SkipName3(n) || !seen.Add(n)) continue; if (NoParams(f)) yield return new KeyValuePair<string, long>(n, f); }
    }
  }
  readonly List<object> scanFunctions = new List<object>();
  void ScanFunctions(string anchor, List<string> via, long o) {
    if (scanFunctions.Count >= 1500 || via.Exists(s => s.Contains("["))) return; long cls = ClassOf(o); string cname = ObjName(cls) ?? "?";
    try { foreach (var kv in GameFunctions(cls)) { if (scanFunctions.Count >= 1500) break; scanFunctions.Add(new Dictionary<string, object> { { "anchor", anchor }, { "via", via.ToArray() }, { "class", cname }, { "function", kv.Key } }); } } catch { }
  }
  static bool CdoTest(byte[] b, int end) {
    for (int i = 0; i + 4 <= end; i++) {
      if (b[i] == 0x0F && b[i + 1] == 0xBA && b[i + 2] >= 0xE0 && b[i + 2] <= 0xE7 && b[i + 3] == 0x09) return true; // bt reg, 9
      if (b[i] == 0xA9 && i + 5 <= end && b[i + 1] == 0 && b[i + 2] == 2 && b[i + 3] == 0 && b[i + 4] == 0) return true; // test eax, 0x200
      if (b[i] == 0x25 && i + 5 <= end && b[i + 1] == 0 && b[i + 2] == 2 && b[i + 3] == 0 && b[i + 4] == 0) return true; // and eax, 0x200 (32-bit games)
      if (b[i] == 0xF6 && b[i + 1] == 0xC4 && b[i + 2] == 0x02) return true; // test ah, 2
      if (b[i] == 0xF7 && (b[i + 1] & 0xF8) == 0x40 && (b[i + 1] & 7) != 4 && i + 7 <= end && b[i + 3] == 0 && b[i + 4] == 2 && b[i + 5] == 0 && b[i + 6] == 0) return true; // test dword [reg+d8], 0x200
    }
    return false;
  }
  // ProcessEvent hands its own arguments on to the original: 64-bit "mov r9, ..." (the 4th argument) or 32-bit three pushes,
  // in the 16 bytes before the call
  bool PassesArgs(byte[] b, int callAt) {
    int from = Math.Max(0, callAt - 16);
    if (P == 8) { for (int i = from; i + 3 <= callAt; i++) if ((b[i] == 0x4C || b[i] == 0x4D) && b[i + 1] == 0x8B && b[i + 2] >= 0xC8 && b[i + 2] <= 0xCF) return true; return false; }
    int pushes = 0; for (int i = from; i < callAt; i++) { if (b[i] >= 0x50 && b[i] <= 0x57) pushes++; else if (b[i] == 0xFF && i + 1 < callAt && b[i + 1] == 0x75) { pushes++; i += 2; } }
    return pushes >= 3;
  }
  void FindProcessEvent3() {
    if (peIndex3 >= 0) return;
    long actor = pawn != 0 ? pawn : playerController; if (actor == 0) throw new Exception("Load into the game so your character can be found");
    long vtCls = Ptr(clsPawn), vtAct = Ptr(actor), end = modBase + modSize; var picks = new List<int>();
    for (int i = 0; i < 300; i++) {
      long f = Ptr(vtCls + (long)i * P), a = Ptr(vtAct + (long)i * P); if (f < modBase || f >= end || a == f || a < modBase || a >= end) continue;
      var ac = CodeAt(a, 0x180); if (ac == null) continue; int callAt = -1;
      for (int j = 0; j + 5 <= ac.Length; j++) if ((ac[j] == 0xE8 || ac[j] == 0xE9) && a + j + 5 + BitConverter.ToInt32(ac, j + 1) == f) { callAt = j; break; }
      if (callAt > 0 && callAt < 0x100 && CdoTest(ac, callAt) && PassesArgs(ac, callAt)) picks.Add(i);
    }
    peNote3 = "candidates " + string.Join(",", picks);
    if (picks.Count != 1) throw new Exception("Game actions are not available in this game yet (the engine's function call could not be identified: " + peNote3 + ")");
    peIndex3 = picks[0]; peAddr3 = Ptr(vtCls + (long)peIndex3 * P);
  }
  long ObjectAt(string anchor, string[] via) {
    long o = Anchor(anchor); if (o == 0) return 0;
    foreach (string v in via) { long p = Prop(ClassOf(o), v); if (p == 0 || I(p + pDim) != 1) return 0; string t = FieldType(p); if (t != "ObjectProperty" && t != "ComponentProperty") return 0; long next = Ptr(o + POff(p)); if (next == 0 || !Alive(next)) return 0; o = next; }
    return o;
  }
  static readonly Regex CallSpec3 = new Regex("^(pawn|movement|controller|world)\\|([A-Za-z0-9_]{1,120}(\\.[A-Za-z0-9_]{1,120}){0,3})?\\|[A-Za-z][A-Za-z0-9_]{0,79}$");
  object CallFunction(string spec) {
    if (spec == null || !CallSpec3.IsMatch(spec)) throw new Exception("Unknown game action");
    if (callPoisoned3) throw new Exception("The last game action timed out. Reconnect the trainer before trying again.");
    string[] parts = spec.Split('|'); string[] via = parts[1].Length > 0 ? parts[1].Split('.') : new string[0];
    Refresh(false); if (pawn == 0) throw new Exception("Load into the game so your character can be found");
    long o = ObjectAt(parts[0], via); if (o == 0) throw new Exception("This game action's object is not there right now");
    long cls = ClassOf(o), fn = 0; foreach (var kv in GameFunctions(cls)) if (string.Equals(kv.Key, parts[2], StringComparison.OrdinalIgnoreCase)) { fn = kv.Value; break; }
    if (fn == 0) throw new Exception("This game function is not available in this version of the game");
    FindProcessEvent3(); long own = Ptr(Ptr(o) + (long)peIndex3 * P); if (own < modBase || own >= modBase + modSize) throw new Exception("Game actions are not available for this object");
    long[,] guards = { { o + oClass, cls }, { fn + oClass, clsFunction }, { Ptr(o) + (long)peIndex3 * P, own } };
    DispatchCall(o, fn, own, guards); return Snapshot();
  }
  object CallInfo() {
    Refresh(false); string err = null; try { FindProcessEvent3(); } catch (Exception e) { err = e.Message; }
    var fns = new List<string>(); if (pawn != 0) foreach (var kv in GameFunctions(ClassOf(pawn))) { fns.Add(kv.Key); if (fns.Count >= 60) break; }
    return new Dictionary<string, object> { { "processEventIndex", peIndex3 }, { "note", peNote3 }, { "error", err }, { "flags", pFlags }, { "pawnFunctions", fns.ToArray() } };
  }
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr LoadLibraryW(string p);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr GetProcAddress(IntPtr h, string n);
  [DllImport("kernel32.dll")] static extern bool FreeLibrary(IntPtr h);
  [DllImport("kernel32.dll")] static extern ulong GetTickCount64();
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetWindowsHookExW(int id, IntPtr proc, IntPtr module, uint thread);
  [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterWindowMessageW(string n);
  [DllImport("user32.dll", SetLastError = true)] static extern bool PostMessageW(IntPtr w, uint m, IntPtr a, IntPtr b);
  // same page protocol as UnrealCall.cs; version 3 = Unreal Engine 3 ProcessEvent(function, parameters, result = none)
  Process helper32;
  unsafe void DispatchCall(long obj, long fn, long pe, long[,] guards) {
    process.Refresh(); IntPtr window = process.MainWindowHandle; uint pid; uint thread = GetWindowThreadProcessId(window, out pid); if (window == IntPtr.Zero || pid != process.Id || thread == 0) throw new Exception(gameName + "'s game window is not available");
    using (var map = System.IO.MemoryMappedFiles.MemoryMappedFile.CreateNew("Local\\CheeseDigg.UnrealCall." + pid, 4096)) using (var a = map.CreateViewAccessor()) {
      byte* pointer = null; a.SafeMemoryMappedViewHandle.AcquirePointer(ref pointer); IntPtr module = IntPtr.Zero, hook = IntPtr.Zero;
      try {
        uint nonce = (uint)new Random().Next(1, int.MaxValue); a.Write(0, 0x43554443u); a.Write(4, nonce); a.Write(12, 3); a.Write(24, obj); a.Write(32, fn); a.Write(40, modBase); a.Write(48, pe); a.Write(56, peIndex3); a.Write(64, (long)GetTickCount64() + 5000);
        int n = guards.GetLength(0); a.Write(72, n); for (int i = 0; i < n; i++) { a.Write(80 + i * 16, guards[i, 0]); a.Write(88 + i * 16, guards[i, 1]); }
        if (P == 4) {
          // v0.10.693: 32-bit games: a 64-bit program cannot connect a 32-bit hook, so the small 32-bit helper connects it
          var psi = new ProcessStartInfo(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "UnrealHook32.exe"), thread.ToString()) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, CreateNoWindow = true };
          helper32 = Process.Start(psi); string line = helper32.StandardOutput.ReadLine() ?? "";
          if (line != "ready") throw new Exception("The game action component could not connect (" + line + ")");
        } else {
        module = LoadLibraryW(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "UnrealGameThread.dll")); if (module == IntPtr.Zero) throw new Exception("The game action component could not load: " + Marshal.GetLastWin32Error());
        IntPtr cb = GetProcAddress(module, "CheeseDiggUnrealHook"); if (cb == IntPtr.Zero) throw new Exception("The game action component is damaged");
        hook = SetWindowsHookExW(3, cb, module, thread); if (hook == IntPtr.Zero) throw new Exception("Windows could not connect the game action: " + Marshal.GetLastWin32Error());
        }
        Interlocked.Exchange(ref *(int*)(pointer + 8), 1);
        if (!PostMessageW(window, RegisterWindowMessageW("CheeseDigg.UnrealCall.v1"), new IntPtr(nonce), IntPtr.Zero)) throw new Exception(gameName + " did not accept the game action");
        var watch = Stopwatch.StartNew(); while (Volatile.Read(ref *(int*)(pointer + 8)) != 3 && watch.ElapsedMilliseconds < 6000) Thread.Sleep(10);
        if (Volatile.Read(ref *(int*)(pointer + 8)) != 3) { if (Interlocked.CompareExchange(ref *(int*)(pointer + 8), -1, 1) == 1) throw new Exception("The game did not run the action (is it paused in a menu or minimized?). Nothing was changed."); callPoisoned3 = true; throw new Exception("The game action timed out. Return to the game, then reconnect the trainer."); }
        int result = a.ReadByte(60); if (result == 1) return;
        var desc = new StringBuilder(); for (int k = 0; k < 31; k++) { char ch = (char)a.ReadUInt16(512 + k * 2); if (ch == 0) break; desc.Append(ch); }
        throw new Exception(result == 252 ? "The game runs its window on a different thread" + (desc.Length > 0 ? " (" + desc + ")" : "") + ", so game actions are not available yet. Nothing was changed." : result == 253 ? "The game changed before the action could run. Nothing was changed." : result == 254 ? "The engine's function call changed. Nothing was changed." : result == 251 ? "The game was too slow to answer. Nothing was changed." : result == 250 ? "The game action component is too old. Nothing was changed." : "The game action could not run (" + result + "). Nothing was changed.");
      } finally { Interlocked.CompareExchange(ref *(int*)(pointer + 8), -1, 1); if (helper32 != null) { try { helper32.StandardInput.Close(); if (!helper32.WaitForExit(3000)) helper32.Kill(); } catch { } helper32.Dispose(); helper32 = null; } if (hook != IntPtr.Zero) UnhookWindowsHookEx(hook); if (module != IntPtr.Zero) FreeLibrary(module); a.SafeMemoryMappedViewHandle.ReleasePointer(); }
    }
  }

  // ---- photo mode (v0.10.691): free camera like the newer Unreal support. The player's camera (PlayerController.PlayerCamera)
  // is set to the engine's own "Fixed" style (keep the previous view), and the view it renders (ViewTarget.POV and
  // CameraCache.POV: location floats, rotation in whole numbers where 65536 = a full turn, field of view) is written about
  // 120 times a second from W A S D / mouse while the game window is in front. The game's HUD switch (myHUD.bShowHUD) is
  // turned off and back on. Leaving puts the camera style and HUD back exactly. Keys come from the overlay helper's block.
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out CursorPoint p);
  struct CursorPoint { public int X, Y; }
  const string PhotoCant = "This game moves its camera in its own way, so photo mode can't take it over yet";
  volatile bool photoOn; Thread photoThread; long photoCam, photoStyleAt, photoPovAt, photoCacheAt; byte[] photoStyleWas; int photoFixed = -1; int pLoc, pRot, pFov;
  double[] photoPos = new double[3]; double photoPitch, photoYaw, photoFovNow;
  long photoHudAt; uint photoHudMask; bool photoHudHidden, photoHudKey;
  long StructProp(long owner, string name, out long structObj) { structObj = 0; long p = Prop(owner, name); if (p == 0 || FieldType(p) != "StructProperty") return 0; structObj = Ptr(p + pExtra); return structObj == 0 ? 0 : p; }
  int FindNameIndex(string text) { Tables(); for (int i = 0; i < namesNum; i++) { string n = Name(i); if (n != null && string.Equals(n, text, StringComparison.OrdinalIgnoreCase)) return i; } return -1; }
  void PhotoWrite(long pov) {
    var b = new byte[28]; for (int k = 0; k < 3; k++) Buffer.BlockCopy(BitConverter.GetBytes((float)photoPos[k]), 0, b, pLoc + k * 4, 4);
    int pitch = (int)Math.Round(photoPitch * 65536 / 360), yaw = (int)Math.Round(photoYaw * 65536 / 360);
    Buffer.BlockCopy(BitConverter.GetBytes(pitch), 0, b, pRot, 4); Buffer.BlockCopy(BitConverter.GetBytes(yaw), 0, b, pRot + 4, 4); Buffer.BlockCopy(BitConverter.GetBytes(0), 0, b, pRot + 8, 4);
    Buffer.BlockCopy(BitConverter.GetBytes((float)photoFovNow), 0, b, pFov, 4); Write(pov, b);
  }
  void PhotoView() { if (photoVt) { PhotoTargetWrite(); return; } PhotoWrite(photoPovAt); if (photoCacheAt != 0) PhotoWrite(photoCacheAt); }
  Dictionary<string, object> PhotoInfo() { return new Dictionary<string, object> { { "photo", photoOn }, { "copy", false }, { "hud", photoHudHidden ? 1 : 0 }, { "fov", photoOn ? photoFovNow : 0 }, { "pos", new[] { photoPos[0], photoPos[1], photoPos[2] } } }; }
  void PhotoHudHide() {
    try { if (photoHudHidden || playerController == 0) return; long ph = Prop(ClassOf(playerController), "myHUD"); long hud = ph == 0 ? 0 : Ptr(playerController + POff(ph)); if (hud == 0 || !Alive(hud)) return;
      long pb = Prop(ClassOf(hud), "bShowHUD"); if (pb == 0 || FieldType(pb) != "BoolProperty") return; uint mask = (uint)I(pb + pExtra); if (mask == 0 || (mask & (mask - 1)) != 0) return;
      long at = hud + POff(pb); uint cur = (uint)I(at); if ((cur & mask) == 0) return; Write(at, BitConverter.GetBytes(cur & ~mask)); photoHudAt = at; photoHudMask = mask; photoHudHidden = true; } catch { }
  }
  void PhotoHudShow() { if (!photoHudHidden) return; photoHudHidden = false; try { if (h != IntPtr.Zero && photoHudAt != 0) { uint cur = (uint)I(photoHudAt); Write(photoHudAt, BitConverter.GetBytes(cur | photoHudMask)); } } catch { } photoHudAt = 0; }
  void PhotoOff() {
    bool was = photoOn; photoOn = false; PhotoHudShow();
    if (was && photoStyleWas != null && photoStyleAt != 0) { try { if (h != IntPtr.Zero && Alive(photoCam)) Write(photoStyleAt, photoStyleWas); } catch { } }
    if (photoVt) { try { if (h != IntPtr.Zero) { if (Ptr(photoVtAt) == photoCam && Alive(photoVtWas)) Write(photoVtAt, P == 4 ? BitConverter.GetBytes((uint)photoVtWas) : BitConverter.GetBytes(photoVtWas)); if (Alive(photoCam)) { Write(photoLocAt, photoLocWas); Write(photoRotAt, photoRotWas); } if (photoFovAt != 0) Write(photoFovAt, photoFovWas); } } catch { } photoVt = false; photoFovAt = 0; }
    photoStyleWas = null; photoStyleAt = 0; photoCam = 0;
  }
  // Games without a camera object (Borderlands GOTY Enhanced: the view comes straight from your character): the player's
  // view is pointed at the level's WorldInfo (an info actor that is never drawn and never moves) and that actor is moved
  // instead. Leaving points the view back at what it was and puts WorldInfo's position and turn back exactly.
  bool photoVt; long photoVtAt, photoVtWas, photoLocAt, photoRotAt, photoFovAt; byte[] photoLocWas, photoRotWas, photoFovWas;
  long VecAt(long o, string name) { long p = Prop(ClassOf(o), name); if (p == 0 || FieldType(p) != "StructProperty" || PSz(p) != 12) return 0; return o + POff(p); }
  object PhotoViaTarget() {
    if (pawn == 0 || world == 0) throw new Exception("Load into the game first: there is no camera to fly yet.");
    long pv = Prop(ClassOf(playerController), "ViewTarget"); if (pv == 0 || FieldType(pv) != "ObjectProperty") throw new Exception(PhotoCant + " (step 10)");
    long vtAt = playerController + POff(pv), was = Ptr(vtAt); if (was == 0) throw new Exception(PhotoCant + " (step 11)");
    long locAt = VecAt(world, "Location"), rotAt = VecAt(world, "Rotation"), pLocAt = VecAt(pawn, "Location"), cRotAt = VecAt(playerController, "Rotation");
    if (locAt == 0 || rotAt == 0 || pLocAt == 0 || cRotAt == 0) throw new Exception(PhotoCant + " (step 12)");
    byte[] pl = Read(pLocAt, 12), cr = Read(cRotAt, 12); double eye = 64; long pe = Prop(ClassOf(pawn), "BaseEyeHeight"); if (pe != 0 && FieldType(pe) == "FloatProperty") { float e = BitConverter.ToSingle(Read(pawn + POff(pe), 4), 0); if (e > 0 && e < 1000) eye = e; }
    for (int k = 0; k < 3; k++) photoPos[k] = BitConverter.ToSingle(pl, k * 4); photoPos[2] += eye;
    photoPitch = (BitConverter.ToInt32(cr, 0) & 0xFFFF) * 360.0 / 65536; if (photoPitch > 180) photoPitch -= 360; photoYaw = (BitConverter.ToInt32(cr, 4) & 0xFFFF) * 360.0 / 65536;
    foreach (double v in photoPos) if (double.IsNaN(v) || Math.Abs(v) > 1e8) throw new Exception(PhotoCant + " (step 13)");
    { double yr = photoYaw * Math.PI / 180; photoPos[0] -= Math.Cos(yr) * 150; photoPos[1] -= Math.Sin(yr) * 150; photoPos[2] += 30; } // start just behind your head, not inside your character
    photoFovNow = 90; photoFovAt = 0; long pf = Prop(ClassOf(playerController), "FOVAngle"); if (pf != 0 && FieldType(pf) == "FloatProperty") { long at = playerController + POff(pf); var fb = Read(at, 4); float fv = BitConverter.ToSingle(fb, 0); if (fv > 1 && fv < 179) { photoFovNow = fv; photoFovAt = at; photoFovWas = fb; } }
    photoVt = true; photoVtAt = vtAt; photoVtWas = was; photoLocAt = locAt; photoRotAt = rotAt; photoLocWas = Read(locAt, 12); photoRotWas = Read(rotAt, 12); photoCam = world; photoStyleAt = 0;
    PhotoView(); Thread.Sleep(300);
    if (Ptr(vtAt) != world) { photoOn = true; PhotoOff(); throw new Exception(PhotoCant + "."); }
    PhotoView(); photoOn = true; PhotoHudHide(); photoThread = new Thread(PhotoLoop) { IsBackground = true }; photoThread.Start(); return PhotoInfo();
  }
  void PhotoTargetWrite() {
    var b = new byte[12]; for (int k = 0; k < 3; k++) Buffer.BlockCopy(BitConverter.GetBytes((float)photoPos[k]), 0, b, k * 4, 4); Write(photoLocAt, b);
    var r = new byte[12]; Buffer.BlockCopy(BitConverter.GetBytes((int)Math.Round(photoPitch * 65536 / 360)), 0, r, 0, 4); Buffer.BlockCopy(BitConverter.GetBytes((int)Math.Round(photoYaw * 65536 / 360)), 0, r, 4, 4); Write(photoRotAt, r);
    if (Ptr(photoVtAt) != photoCam) Write(photoVtAt, P == 4 ? BitConverter.GetBytes((uint)photoCam) : BitConverter.GetBytes(photoCam));
    if (photoFovAt != 0) Write(photoFovAt, BitConverter.GetBytes((float)photoFovNow));
  }
  object Photo(bool on) {
    if (!on) { PhotoOff(); return PhotoInfo(); }
    if (photoOn) return PhotoInfo();
    Refresh(false); if (playerController == 0) throw new Exception("Load into the game first: there is no camera to fly yet.");
    long pc = Prop(ClassOf(playerController), "PlayerCamera"); long cam = pc == 0 ? 0 : Ptr(playerController + POff(pc));
    // some games (Borderlands) leave PlayerCamera empty and keep their camera elsewhere: the live Camera whose PCOwner is you
    if (cam == 0 || !Alive(cam)) { long camCls = FindClass("Camera"); if (camCls != 0) { Tables(); for (int i = 0; i < objNum && (cam == 0 || !Alive(cam)); i++) { long o = ObjAt(i); if (o == 0) continue; long c = ClassOf(o); if (c == 0 || !Inherits(c, camCls)) continue; string n = ObjName(o); if (n == null || n.StartsWith("Default__")) continue; long po = Prop(c, "PCOwner"); if (po != 0 && Ptr(o + POff(po)) == playerController) cam = o; } } }
    if (cam == 0 || !Alive(cam)) return PhotoViaTarget();
    long cc = ClassOf(cam), ps = Prop(cc, "CameraStyle"); if (ps == 0 || FieldType(ps) != "NameProperty") throw new Exception(PhotoCant + " (step 1)");
    long vtS, cacheS, povS = 0, tmp; long pVt = StructProp(cc, "ViewTarget", out vtS), pCache = StructProp(cc, "CameraCache", out cacheS);
    long pVtPov = vtS == 0 ? 0 : StructProp(vtS, "POV", out povS); if (pVt == 0 || pVtPov == 0) throw new Exception(PhotoCant + " (step 2)");
    long pl = Prop(povS, "Location"), pr = Prop(povS, "Rotation"), pf = Prop(povS, "FOV"); if (pl == 0 || pr == 0 || pf == 0 || PSz(pl) != 12 || PSz(pr) != 12) throw new Exception(PhotoCant + " (step 3)");
    pLoc = POff(pl); pRot = POff(pr); pFov = POff(pf); if (pLoc < 0 || pLoc > 16 || pRot < 0 || pRot > 16 || pFov < 0 || pFov > 24) throw new Exception(PhotoCant + " (step 4)");
    long povAt = cam + POff(pVt) + POff(pVtPov), cacheAt = 0;
    if (pCache != 0) { long pCp = StructProp(cacheS, "POV", out tmp); if (pCp != 0 && tmp == povS) cacheAt = cam + POff(pCache) + POff(pCp); }
    if (photoFixed < 0) photoFixed = FindNameIndex("Fixed"); if (photoFixed < 0) throw new Exception(PhotoCant + " (step 5)");
    // start from the view the game shows now (the camera cache is what was last rendered)
    var b = Read(cacheAt != 0 ? cacheAt : povAt, 28);
    for (int k = 0; k < 3; k++) photoPos[k] = BitConverter.ToSingle(b, pLoc + k * 4);
    photoPitch = (BitConverter.ToInt32(b, pRot) & 0xFFFF) * 360.0 / 65536; if (photoPitch > 180) photoPitch -= 360; photoYaw = (BitConverter.ToInt32(b, pRot + 4) & 0xFFFF) * 360.0 / 65536; photoFovNow = BitConverter.ToSingle(b, pFov);
    foreach (double v in photoPos) if (double.IsNaN(v) || Math.Abs(v) > 1e8) throw new Exception(PhotoCant + " (step 6)");
    if (double.IsNaN(photoFovNow) || photoFovNow < 1 || photoFovNow > 179) photoFovNow = 90;
    long styleAt = cam + POff(ps); photoStyleWas = Read(styleAt, 8); photoStyleAt = styleAt; photoCam = cam; photoPovAt = povAt; photoCacheAt = cacheAt;
    var fixedName = new byte[8]; BitConverter.GetBytes(photoFixed).CopyTo(fixedName, 0); Write(styleAt, fixedName);
    // does the game keep the view we give it? Lift it a little and look again a few frames later
    Thread.Sleep(120); double z0 = photoPos[2]; photoPos[2] = z0 + 3; PhotoView(); Thread.Sleep(160);
    double back = BitConverter.ToSingle(Read(povAt + pLoc + 8, 4), 0); photoPos[2] = z0;
    if (Math.Abs(back - (z0 + 3)) > 0.5) { photoOn = true; PhotoOff(); throw new Exception(PhotoCant + "."); }
    PhotoView(); photoOn = true; PhotoHudHide(); photoThread = new Thread(PhotoLoop) { IsBackground = true }; photoThread.Start(); return PhotoInfo();
  }
  System.IO.MemoryMappedFiles.MemoryMappedViewAccessor photoKeys; static readonly int[] PhotoVk = { 0x57, 0x53, 0x41, 0x44, 0x45, 0x51, 0x20, 0x11, 0x10, 0x25, 0x27, 0x26, 0x28, 0xDB, 0xDD, 0x48 }; uint photoMask; bool photoShared;
  void PhotoKeysRead() { photoShared = false; try { if (photoKeys == null && process != null) { var map = System.IO.MemoryMappedFiles.MemoryMappedFile.OpenExisting("Local\\CheeseDigg.PhotoKeys." + process.Id); photoKeys = map.CreateViewAccessor(); } if (photoKeys != null && photoKeys.ReadUInt32(0) == 0x48504443u && photoKeys.ReadUInt32(16) == 1) { photoMask = photoKeys.ReadUInt32(4); photoShared = true; } } catch { photoKeys = null; } }
  bool PhotoKey(int vk) { if (photoShared) { if (vk == 0x02) return (photoMask & (1u << 16)) != 0; for (int i = 0; i < PhotoVk.Length; i++) if (PhotoVk[i] == vk) return (photoMask & (1u << i)) != 0; return false; } return (GetAsyncKeyState(vk) & 0x8000) != 0; }
  void PhotoLoop() {
    var clock = Stopwatch.StartNew(); double last = 0; CursorPoint prev; GetCursorPos(out prev); bool looking = false; var fixedName = new byte[8]; BitConverter.GetBytes(photoFixed).CopyTo(fixedName, 0);
    while (photoOn) {
      Thread.Sleep(8); double now = clock.Elapsed.TotalSeconds, dt = Math.Min(0.1, now - last); last = now; uint pid; GetWindowThreadProcessId(GetForegroundWindow(), out pid); Process pr = process; bool front = pr != null && pid == (uint)pr.Id; PhotoKeysRead();
      double f = 0, r = 0, u = 0;
      if (front) {
        double speed = (PhotoKey(0x10) ? 2400 : 600) * dt; if (PhotoKey('W')) f += speed; if (PhotoKey('S')) f -= speed; if (PhotoKey('D')) r += speed; if (PhotoKey('A')) r -= speed; if (PhotoKey('E') || PhotoKey(0x20)) u += speed; if (PhotoKey('Q') || PhotoKey(0x11)) u -= speed;
        double turn = 90 * dt; if (PhotoKey(0x25)) photoYaw -= turn; if (PhotoKey(0x27)) photoYaw += turn; if (PhotoKey(0x26)) photoPitch += turn; if (PhotoKey(0x28)) photoPitch -= turn;
        CursorPoint pt; bool have = true; if (photoShared) { pt.X = photoKeys.ReadInt32(8); pt.Y = photoKeys.ReadInt32(12); } else have = GetCursorPos(out pt);
        if (have) { if (PhotoKey(0x02)) { if (looking) { photoYaw += (pt.X - prev.X) * 0.15; photoPitch -= (pt.Y - prev.Y) * 0.15; } looking = true; } else looking = false; prev = pt; }
        bool hk = PhotoKey(0x48); if (hk && !photoHudKey) { lock (gate) { if (photoHudHidden) PhotoHudShow(); else PhotoHudHide(); } } photoHudKey = hk;
        if (PhotoKey(0xDB)) photoFovNow += 30 * dt; if (PhotoKey(0xDD)) photoFovNow -= 30 * dt;
      } else looking = false;
      photoPitch = Math.Max(-89, Math.Min(89, photoPitch)); photoYaw %= 360; if (photoYaw < 0) photoYaw += 360; photoFovNow = Math.Max(8, Math.Min(140, photoFovNow));
      double py = photoYaw * Math.PI / 180, pp = photoPitch * Math.PI / 180;
      photoPos[0] += f * Math.Cos(pp) * Math.Cos(py) - r * Math.Sin(py); photoPos[1] += f * Math.Cos(pp) * Math.Sin(py) + r * Math.Cos(py); photoPos[2] += f * Math.Sin(pp) + u;
      lock (gate) { if (!photoOn) break; try { if (h == IntPtr.Zero || pr == null || pr.HasExited || !Alive(photoCam)) { PhotoOff(); break; } PhotoView(); if (photoStyleAt != 0 && I(photoStyleAt) != photoFixed) Write(photoStyleAt, fixedName);
          // some games switch their HUD back on by themselves (Borderlands GOTY): keep it hidden while it is meant to be
          if (photoHudHidden && photoHudAt != 0) { uint hb = (uint)I(photoHudAt); if ((hb & photoHudMask) != 0) Write(photoHudAt, BitConverter.GetBytes(hb & ~photoHudMask)); } } catch { PhotoOff(); break; } }
    }
  }

  public void Dispose() { try { if (timer != null) timer.Dispose(); } catch { } timer = null; if (h != IntPtr.Zero) { try { PhotoOff(); Unpause(); RestoreFocusPause(); foreach (var s in slots) Restore(s); } catch { } CloseHandle(h); } h = IntPtr.Zero; slots = new Slot[0]; }
}
