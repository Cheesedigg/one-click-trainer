// CheeseDigg Source engine bridge (first-party, 0.10.736).
// Hands console commands to a running Source engine game (Half-Life 2, Portal, ...): finds the engine's own
// Cbuf_AddText (the function behind the console, guarded by the engine's command-buffer lock) from the text
// "Cbuf_AddText: buffer overflow" in engine.dll, and calls it once per request through a tiny remote thread.
// The game runs the command on its own game thread at the next frame, exactly as if it was typed in its console.
// No game files are changed, no code in the game is patched.
// stdin lines:  attach <pid> <full path of engine.dll>  |  cmd <text>  |  quit
// stdout lines: ok [...] | err <message>
using System;
using System.IO;
using System.Text;
using System.Runtime.InteropServices;
using System.Diagnostics;

static class SourceBridge {
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint a, bool i, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr VirtualAllocEx(IntPtr p, IntPtr a, UIntPtr s, uint t, uint pr);
  [DllImport("kernel32.dll")] static extern bool VirtualFreeEx(IntPtr p, IntPtr a, UIntPtr s, uint t);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool WriteProcessMemory(IntPtr p, IntPtr a, byte[] b, UIntPtr n, out UIntPtr w);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool ReadProcessMemory(IntPtr p, IntPtr a, byte[] b, UIntPtr n, out UIntPtr r);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateRemoteThread(IntPtr p, IntPtr a, UIntPtr s, IntPtr start, IntPtr param, uint f, IntPtr id);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr h, out uint c);
  [DllImport("kernel32.dll")] static extern bool IsWow64Process(IntPtr h, out bool w);
  [DllImport("psapi.dll", SetLastError = true)] static extern bool EnumProcessModulesEx(IntPtr p, [Out] IntPtr[] m, int cb, out int need, uint filter);
  [DllImport("psapi.dll", CharSet = CharSet.Unicode)] static extern uint GetModuleFileNameExW(IntPtr p, IntPtr m, StringBuilder s, int n);

  static IntPtr proc = IntPtr.Zero, stub = IntPtr.Zero, textBuf = IntPtr.Zero;
  static int gamePid;
  const int TEXT_MAX = 1024;

  static void Main() {
    Console.OutputEncoding = new UTF8Encoding(false);
    string line;
    while ((line = Console.ReadLine()) != null) {
      line = line.TrimStart('﻿').Trim();
      if (line.Length == 0) continue;
      try {
        if (line == "quit") break;
        if (line.StartsWith("attach ")) { Console.WriteLine(Attach(line.Substring(7))); }
        else if (line.StartsWith("cmd ")) { Console.WriteLine(Cmd(line.Substring(4))); }
        else if (line == "alive") { uint c; Console.WriteLine(proc != IntPtr.Zero && GetExitCodeProcess(proc, out c) && c == 259 ? "ok" : "err closed"); }
        else Console.WriteLine("err unknown request");
      } catch (Exception e) { Console.WriteLine("err " + e.Message.Replace('\n', ' ')); }
      Console.Out.Flush();
    }
    Free();
  }

  static void Free() {
    if (proc != IntPtr.Zero) { if (stub != IntPtr.Zero) VirtualFreeEx(proc, stub, UIntPtr.Zero, 0x8000); CloseHandle(proc); }
    proc = stub = textBuf = IntPtr.Zero;
  }

  // ---- finding Cbuf_AddText in engine.dll (file on disk) ----
  class Pe { public byte[] b; public bool x64; public ulong imageBase; public int[] va, vs, raw, rs; public string[] name; }
  static Pe ReadPe(string file) {
    var p = new Pe { b = File.ReadAllBytes(file) }; var b = p.b;
    if (BitConverter.ToUInt16(b, 0) != 0x5a4d) throw new Exception("engine.dll is not a Windows library");
    int pe = BitConverter.ToInt32(b, 0x3c); int ns = BitConverter.ToUInt16(b, pe + 6); int opt = pe + 24;
    ushort magic = BitConverter.ToUInt16(b, opt); p.x64 = magic == 0x20b;
    p.imageBase = p.x64 ? BitConverter.ToUInt64(b, opt + 24) : BitConverter.ToUInt32(b, opt + 28);
    int sh = opt + BitConverter.ToUInt16(b, pe + 20);
    p.va = new int[ns]; p.vs = new int[ns]; p.raw = new int[ns]; p.rs = new int[ns]; p.name = new string[ns];
    for (int i = 0; i < ns; i++) { int o = sh + i * 40; p.name[i] = Encoding.ASCII.GetString(b, o, 8).TrimEnd('\0'); p.vs[i] = BitConverter.ToInt32(b, o + 8); p.va[i] = BitConverter.ToInt32(b, o + 12); p.rs[i] = BitConverter.ToInt32(b, o + 16); p.raw[i] = BitConverter.ToInt32(b, o + 20); }
    return p;
  }
  static long RvaOf(Pe p, int off) { for (int i = 0; i < p.va.Length; i++) if (off >= p.raw[i] && off < p.raw[i] + p.rs[i]) return p.va[i] + off - p.raw[i]; return -1; }
  static bool threeArgs;
  static byte[] Slice(byte[] b, int a, int e) { var r = new byte[Math.Max(0, e - a)]; Array.Copy(b, a, r, 0, r.Length); return r; }
  static int Find(byte[] b, byte[] pat, int from) { for (int i = from; i <= b.Length - pat.Length; i++) { int k = 0; while (k < pat.Length && b[i + k] == pat[k]) k++; if (k == pat.Length) return i; } return -1; }

  // returns the RVA of Cbuf_AddText
  static long FindAddText(Pe p) {
    var b = p.b;
    int s =Find(b, Encoding.ASCII.GetBytes("Cbuf_AddText: buffer overflow\n\0"), 0);
    if (s < 0) throw new Exception("This game's engine has no console command buffer CheeseDigg knows");
    long srva = RvaOf(p, s); if (srva < 0) throw new Exception("Damaged engine.dll");
    int refAt = -1;
    for (int t = 0; t < p.va.Length; t++) {
      if (p.rs[t] == 0) continue;
      int a = p.raw[t], e = p.raw[t] + p.rs[t];
      for (int i = a; i < e - 8; i++) {
        if (!p.x64) {
          if (b[i] == 0x68 && (long)BitConverter.ToUInt32(b, i + 1) == (long)p.imageBase + srva) { if (refAt >= 0) throw new Exception("Command buffer is not unique"); refAt = i; }
        } else {
          // lea rcx/rdx/r8,[rip+disp32]
          if ((b[i] == 0x48 || b[i] == 0x4c) && b[i + 1] == 0x8d && (b[i + 2] & 0xc7) == 0x05) { long r = RvaOf(p, i); if (r >= 0 && r + 7 + BitConverter.ToInt32(b, i + 3) == srva) { if (refAt >= 0) throw new Exception("Command buffer is not unique"); refAt = i; } }
        }
      }
    }
    if (refAt < 0) throw new Exception("Command buffer function not found");
    // walk back to the start of the function: the byte after the padding (CC) that precedes it
    for (int k = refAt - 1; k > refAt - 0x200 && k > 0; k--) {
      if (b[k] == 0xcc && b[k + 1] != 0xcc) {
        if (!p.x64 && !(b[k + 1] == 0x55 && b[k + 2] == 0x8b && b[k + 3] == 0xec)) throw new Exception("Unexpected command buffer code");
        // 0.10.739: which shape? Source 2013 = Cbuf_AddText(text): pushes [ebp+8] as the text.
        // Portal 2 / Left 4 Dead branch = Cbuf_AddText(target, text, delay): [ebp+8] picks a command buffer (imul), [ebp+0C] is the text.
        threeArgs = false;
        if (!p.x64) {
          int st = k + 1, en = refAt;
          bool threeShape = Find(Slice(b, st, en), new byte[] { 0x8b, 0x4d, 0x08, 0x69, 0xc9 }, 0) >= 0 && Find(Slice(b, st, en), new byte[] { 0x8b, 0x4d, 0x0c }, 0) >= 0;
          bool oneShape = Find(Slice(b, st, en), new byte[] { 0xff, 0x75, 0x08 }, 0) >= 0;
          if (threeShape) threeArgs = true; else if (!oneShape) throw new Exception("This Source engine version is not supported yet");
        }
        return RvaOf(p, k + 1);
      }
    }
    throw new Exception("Command buffer function start not found");
  }

  static IntPtr ModuleBase(IntPtr h, string want, bool wow) {
    var mods = new IntPtr[2048]; int need;
    if (!EnumProcessModulesEx(h, mods, mods.Length * IntPtr.Size, out need, wow ? 1u : 2u)) throw new Exception("Could not list the game's modules");
    int n = Math.Min(need / IntPtr.Size, mods.Length); var sb = new StringBuilder(1024);
    for (int i = 0; i < n; i++) { sb.Length = 0; GetModuleFileNameExW(h, mods[i], sb, 1024); if (string.Equals(Path.GetFullPath(sb.ToString()), Path.GetFullPath(want), StringComparison.OrdinalIgnoreCase)) return mods[i]; }
    throw new Exception("The game has not loaded its engine yet");
  }

  static string Attach(string args) {
    Free();
    int sp = args.IndexOf(' '); if (sp < 0) return "err bad attach";
    gamePid = int.Parse(args.Substring(0, sp)); string engine = args.Substring(sp + 1).Trim();
    var p = ReadPe(engine); long rva = FindAddText(p);
    proc = OpenProcess(0x0002 | 0x0008 | 0x0010 | 0x0020 | 0x0400 | 0x1000, false, gamePid); // create thread, vm op/read/write, query
    if (proc == IntPtr.Zero) return "err Could not open the game (" + Marshal.GetLastWin32Error() + ")";
    bool wow; IsWow64Process(proc, out wow);
    if (wow == p.x64) { Free(); return "err engine.dll does not match the running game"; }
    IntPtr mbase = ModuleBase(proc, engine, wow);
    long fn = mbase.ToInt64() + rva;
    // check the function bytes in memory match the file (the right engine.dll, not patched)
    int fo = -1; for (int i = 0; i < p.va.Length; i++) if (rva >= p.va[i] && rva < p.va[i] + p.rs[i]) fo = (int)(rva - p.va[i] + p.raw[i]);
    var mem = new byte[16]; UIntPtr got; if (!ReadProcessMemory(proc, new IntPtr(fn), mem, (UIntPtr)16, out got)) { Free(); return "err Could not read the engine"; }
    // (only the prologue: later bytes can hold addresses the loader moved)
    for (int i = 0; i < 6; i++) if (mem[i] != p.b[fo + i]) { Free(); return "err The engine in memory differs from engine.dll"; }
    // stub + text buffer in one allocation
    stub = VirtualAllocEx(proc, IntPtr.Zero, (UIntPtr)4096, 0x3000, 0x40);
    if (stub == IntPtr.Zero) { Free(); return "err Could not prepare the game"; }
    textBuf = new IntPtr(stub.ToInt64() + 256);
    byte[] code;
    if (!p.x64 && threeArgs) {
      // push ebp; mov ebp,esp; push 0 (delay); push [ebp+8] (text); push 0 (first player's console); mov eax,fn; call eax; add esp,0C; pop ebp; ret 4
      code = new byte[] { 0x55, 0x8b, 0xec, 0x6a, 0x00, 0xff, 0x75, 0x08, 0x6a, 0x00, 0xb8, 0, 0, 0, 0, 0xff, 0xd0, 0x83, 0xc4, 0x0c, 0x5d, 0xc2, 0x04, 0x00 };
      BitConverter.GetBytes((uint)fn).CopyTo(code, 11);
    } else if (!p.x64) {
      // push ebp; mov ebp,esp; push [ebp+8]; mov eax,fn; call eax; add esp,4; pop ebp; ret 4
      code = new byte[] { 0x55, 0x8b, 0xec, 0xff, 0x75, 0x08, 0xb8, 0, 0, 0, 0, 0xff, 0xd0, 0x83, 0xc4, 0x04, 0x5d, 0xc2, 0x04, 0x00 };
      BitConverter.GetBytes((uint)fn).CopyTo(code, 7);
    } else {
      // sub rsp,28h; mov rax,fn; call rax; add rsp,28h; ret   (rcx = text already)
      code = new byte[] { 0x48, 0x83, 0xec, 0x28, 0x48, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xd0, 0x48, 0x83, 0xc4, 0x28, 0xc3 };
      BitConverter.GetBytes((ulong)fn).CopyTo(code, 6);
    }
    UIntPtr w; if (!WriteProcessMemory(proc, stub, code, (UIntPtr)code.Length, out w)) { Free(); return "err Could not prepare the game"; }
    return "ok " + rva.ToString("x") + " " + (p.x64 ? "x64" : "x86") + (threeArgs ? " 3" : " 1");
  }

  static string Cmd(string text) {
    if (proc == IntPtr.Zero) return "err not attached";
    uint code; if (!GetExitCodeProcess(proc, out code) || code != 259) return "err closed";
    foreach (char c in text) if (c < 0x20 || c > 0x7e) return "err bad command text";
    var bytes = Encoding.ASCII.GetBytes(text + "\n\0");
    if (bytes.Length > TEXT_MAX) return "err command too long";
    UIntPtr w; if (!WriteProcessMemory(proc, textBuf, bytes, (UIntPtr)bytes.Length, out w)) return "err Could not write the command";
    IntPtr th = CreateRemoteThread(proc, IntPtr.Zero, UIntPtr.Zero, stub, textBuf, 0, IntPtr.Zero);
    if (th == IntPtr.Zero) return "err Could not send the command (" + Marshal.GetLastWin32Error() + ")";
    uint r = WaitForSingleObject(th, 5000); CloseHandle(th);
    return r == 0 ? "ok" : "err The game did not take the command in time";
  }
}
