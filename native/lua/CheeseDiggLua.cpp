// CheeseDigg Lua bridge (CheeseDiggLua.dll) for games whose Lua runtime is its own DLL (lua51.dll / LuaJIT, lua5x.dll):
// LÖVE games (Kingdom Rush, Balatro...), Noita and others. Offline / single-player use only.
// CheeseDigg loads this DLL into the running game (CheeseDiggInject.exe). It never changes game files.
//  - It finds the game's Lua DLL and redirects a few Lua calls the game makes all the time (luaL_checknumber,
//    luaL_optnumber, lua_pushnumber) in the import tables of the game's other modules (memory only), so it gets control
//    on the game's main thread, inside Lua, many times per frame.
//  - There it loads bridge.lua (built into this DLL) into the game's Lua once and runs queued requests + held values.
//  - A local-only server (127.0.0.1:47933+n) takes one request line per connection, starting with a secret token that
//    CheeseDigg writes to %TEMP%\cheesedigg-lua-<pid>.token before loading the DLL. The port (or "ERR <reason>") is
//    written to %TEMP%\cheesedigg-lua-<pid>.port.
// Nothing received is run as code: bridge.lua only has fixed commands (scan / read / write / hold / speed).
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <tlhelp32.h>
#include <cstdio>
#include <cstring>
#include <string>
#include <deque>
#include <mutex>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include "bridge_lua.h" // generated from bridge.lua: static const unsigned char kBridge[]; kBridgeLen

#define LC __cdecl
typedef struct lua_State lua_State;
typedef double lua_Number;
typedef int (LC* f_gettop)(lua_State*);
typedef void (LC* f_settop)(lua_State*, int);
typedef void (LC* f_pushvalue)(lua_State*, int);
typedef void (LC* f_getfield)(lua_State*, int, const char*);
typedef void (LC* f_setfield)(lua_State*, int, const char*);
typedef const char* (LC* f_tolstring)(lua_State*, int, size_t*);
typedef void (LC* f_pushlstring)(lua_State*, const char*, size_t);
typedef void (LC* f_pushnumber)(lua_State*, lua_Number);
typedef int (LC* f_type)(lua_State*, int);
typedef int (LC* f_toboolean)(lua_State*, int);
typedef int (LC* f_pcall)(lua_State*, int, int, int);
typedef int (LC* f_pcallk)(lua_State*, int, int, int, intptr_t, void*);
typedef int (LC* f_loadbuffer)(lua_State*, const char*, size_t, const char*);
typedef int (LC* f_loadbufferx)(lua_State*, const char*, size_t, const char*, const char*);
typedef lua_Number (LC* f_checknumber)(lua_State*, int);
typedef lua_Number (LC* f_optnumber)(lua_State*, int, lua_Number);

static struct Api {
  HMODULE mod = nullptr; char name[MAX_PATH] = {};
  f_gettop gettop; f_settop settop; f_pushvalue pushvalue; f_getfield getfield; f_setfield setfield; f_tolstring tolstring;
  f_pushlstring pushlstring; f_pushnumber pushnumber; f_type type; f_toboolean toboolean;
  f_pcall pcall; f_pcallk pcallk; f_loadbuffer loadbuffer; f_loadbufferx loadbufferx;
  f_checknumber checknumber; f_optnumber optnumber;
  int registry = -10000; // LUA_REGISTRYINDEX: Lua 5.1 / LuaJIT; 5.2-5.4 use -LUAI_MAXSTACK - 1000
} api;

static std::string g_token, g_status = "starting";
static int g_port = 0, g_hooks = 0;
static std::atomic<DWORD> g_gameTid{ 0 };
static std::atomic<bool> g_pending{ false };
static std::atomic<bool> g_loaded{ false };
static std::string g_loadErr;
struct Job { std::string req, res; bool done = false; };
static std::mutex g_mx; static std::condition_variable g_cv; static std::deque<Job*> g_q;

static std::string TempFile(const char* ext) {
  char tmp[MAX_PATH] = {}; GetTempPathA(MAX_PATH, tmp);
  return std::string(tmp) + "cheesedigg-lua-" + std::to_string(GetCurrentProcessId()) + ext;
}
static void WriteStatus(const std::string& s) { FILE* f = nullptr; fopen_s(&f, TempFile(".port").c_str(), "w"); if (f) { fprintf(f, "%s\n", s.c_str()); fclose(f); } }
static void ReadToken() {
  FILE* f = nullptr; fopen_s(&f, TempFile(".token").c_str(), "r"); if (!f) return;
  char b[129] = {}; if (fscanf_s(f, "%128s", b, (unsigned)sizeof b) == 1) g_token = b; fclose(f);
}

// ---------- On the game thread ----------
static int Call(lua_State* L, int nargs, int nres) { return api.pcall ? api.pcall(L, nargs, nres, 0) : api.pcallk(L, nargs, nres, 0, 0, nullptr); }
static int Load(lua_State* L, const char* buf, size_t len, const char* name) { return api.loadbuffer ? api.loadbuffer(L, buf, len, name) : api.loadbufferx(L, buf, len, name, "t"); }
static std::string TopString(lua_State* L) { size_t n = 0; const char* s = api.tolstring(L, -1, &n); return s ? std::string(s, n) : std::string(); }

static ULONGLONG g_retryLoad = 0;
// Leaves the bridge table on the stack (true), or nothing (false)
static bool Ensure(lua_State* L, ULONGLONG now) {
  api.getfield(L, api.registry, kBridgeKey);
  if (api.type(L, -1) == 5 /* LUA_TTABLE */) return true;
  api.settop(L, -2);
  if (now < g_retryLoad) return false;
  if (Load(L, (const char*)kBridge, kBridgeLen, "=CheeseDigg") != 0) { g_loadErr = TopString(L); api.settop(L, -2); g_retryLoad = now + 5000; return false; }
  api.pushnumber(L, (lua_Number)GetCurrentProcessId());
  if (Call(L, 1, 1) != 0 || api.type(L, -1) != 5) { g_loadErr = TopString(L); api.settop(L, -2); g_retryLoad = now + 5000; return false; }
  api.pushvalue(L, -1); api.setfield(L, api.registry, kBridgeKey);
  g_loaded = true; g_loadErr.clear();
  return true;
}

static thread_local int t_depth = 0;
static ULONGLONG g_nextTick = 0; static bool g_active = false; // game thread only

static void Pump(lua_State* L) {
  if (t_depth || !L) return;
  if (GetCurrentThreadId() != g_gameTid.load(std::memory_order_relaxed)) return;
  ULONGLONG now = GetTickCount64();
  if (!g_pending.load(std::memory_order_relaxed) && now < g_nextTick) return;
  t_depth++;
  int top = api.gettop(L);
  if (Ensure(L, now)) {
    int b = api.gettop(L);
    api.getfield(L, b, "tick"); api.pushnumber(L, (lua_Number)now);
    if (Call(L, 1, 1) == 0) g_active = api.toboolean(L, -1) != 0;
    api.settop(L, b);
    for (int i = 0; i < 8; i++) {
      Job* j = nullptr;
      { std::lock_guard<std::mutex> l(g_mx); if (g_q.empty()) { g_pending = false; break; } j = g_q.front(); g_q.pop_front(); if (g_q.empty()) g_pending = false; }
      api.getfield(L, b, "handle"); api.pushlstring(L, j->req.data(), j->req.size()); api.pushnumber(L, (lua_Number)now);
      std::string r = Call(L, 2, 1) == 0 ? TopString(L) : "ERR lua " + TopString(L) + "\n";
      api.settop(L, b);
      { std::lock_guard<std::mutex> l(g_mx); j->res = r; j->done = true; } g_cv.notify_all();
    }
  }
  api.settop(L, top);
  g_nextTick = now + (g_active ? 4 : 100);
  t_depth--;
}

static f_checknumber o_checknumber; static f_optnumber o_optnumber; static f_pushnumber o_pushnumber;
// Exported by name so a newer bridge loaded later (app updated while the game kept running) can find and replace them
extern "C" __declspec(dllexport) lua_Number LC CDL_checknumber(lua_State* L, int i) { Pump(L); return o_checknumber(L, i); }
extern "C" __declspec(dllexport) lua_Number LC CDL_optnumber(lua_State* L, int i, lua_Number d) { Pump(L); return o_optnumber(L, i, d); }
extern "C" __declspec(dllexport) void LC CDL_pushnumber(lua_State* L, lua_Number n) { Pump(L); o_pushnumber(L, n); }

// ---------- Setup ----------
template <class T> static T Fn(HMODULE m, const char* n) { return reinterpret_cast<T>(GetProcAddress(m, n)); }
static HMODULE Self() { HMODULE h = nullptr; GetModuleHandleExA(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, (LPCSTR)&Self, &h); return h; }

static bool FindLua() {
  HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPMODULE | TH32CS_SNAPMODULE32, GetCurrentProcessId());
  if (snap == INVALID_HANDLE_VALUE) return false;
  MODULEENTRY32 me = { sizeof me }; HMODULE best = nullptr; HMODULE self = Self(); char bestName[MAX_PATH] = {};
  for (BOOL ok = Module32First(snap, &me); ok; ok = Module32Next(snap, &me)) {
    HMODULE m = me.hModule; if (m == self) continue;
    if (!GetProcAddress(m, "lua_gettop") || !GetProcAddress(m, "lua_settop") || !GetProcAddress(m, "luaL_checknumber")) continue;
    if (!GetProcAddress(m, "lua_pcall") && !GetProcAddress(m, "lua_pcallk")) continue;
    if (!GetProcAddress(m, "luaL_loadbuffer") && !GetProcAddress(m, "luaL_loadbufferx")) continue;
    bool named = _strnicmp(me.szModule, "lua", 3) == 0;
    if (!best || named) { best = m; strcpy_s(bestName, me.szModule); if (named) break; }
  }
  CloseHandle(snap);
  if (!best) return false;
  api.mod = best; strcpy_s(api.name, bestName);
  api.gettop = Fn<f_gettop>(best, "lua_gettop"); api.settop = Fn<f_settop>(best, "lua_settop"); api.pushvalue = Fn<f_pushvalue>(best, "lua_pushvalue");
  api.getfield = Fn<f_getfield>(best, "lua_getfield"); api.setfield = Fn<f_setfield>(best, "lua_setfield"); api.tolstring = Fn<f_tolstring>(best, "lua_tolstring");
  api.pushlstring = Fn<f_pushlstring>(best, "lua_pushlstring"); api.pushnumber = Fn<f_pushnumber>(best, "lua_pushnumber"); api.type = Fn<f_type>(best, "lua_type");
  api.toboolean = Fn<f_toboolean>(best, "lua_toboolean"); api.pcall = Fn<f_pcall>(best, "lua_pcall"); api.pcallk = Fn<f_pcallk>(best, "lua_pcallk");
  api.loadbuffer = Fn<f_loadbuffer>(best, "luaL_loadbuffer"); api.loadbufferx = Fn<f_loadbufferx>(best, "luaL_loadbufferx");
  api.checknumber = Fn<f_checknumber>(best, "luaL_checknumber"); api.optnumber = Fn<f_optnumber>(best, "luaL_optnumber");
  if (!api.pcall) api.registry = -1001000; // Lua 5.2+
  return api.gettop && api.settop && api.pushvalue && api.getfield && api.setfield && api.tolstring && api.pushlstring && api.pushnumber && api.type && api.toboolean;
}

// Points matching import-table slots of every other loaded module at our hooks (memory only, never the files)
static int HookImports() {
  struct H { void* real; void* hook; const char* name; void* older[8]; } hooks[] = {
    { (void*)api.checknumber, (void*)&CDL_checknumber, "CDL_checknumber" }, { (void*)api.optnumber, (void*)&CDL_optnumber, "CDL_optnumber" }, { (void*)api.pushnumber, (void*)&CDL_pushnumber, "CDL_pushnumber" } };
  o_checknumber = api.checknumber; o_optnumber = api.optnumber; o_pushnumber = api.pushnumber;
  int n = 0; HMODULE self = Self();
  HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPMODULE | TH32CS_SNAPMODULE32, GetCurrentProcessId());
  if (snap == INVALID_HANDLE_VALUE) return 0;
  MODULEENTRY32 me = { sizeof me };
  // hooks of older CheeseDigg bridges in this game: taken over (they call the real Lua functions too)
  int olderCount = 0;
  for (BOOL ok = Module32First(snap, &me); ok; ok = Module32Next(snap, &me))
    if (me.hModule != self && _strnicmp(me.szModule, "CheeseDiggLua", 13) == 0 && olderCount < 8) { for (auto& h : hooks) h.older[olderCount] = (void*)GetProcAddress(me.hModule, h.name); olderCount++; }
  for (BOOL ok = Module32First(snap, &me); ok; ok = Module32Next(snap, &me)) {
    BYTE* base = (BYTE*)me.hModule; if (me.hModule == self || me.hModule == api.mod || _strnicmp(me.szModule, "CheeseDiggLua", 13) == 0) continue;
    auto dos = (IMAGE_DOS_HEADER*)base; if (dos->e_magic != IMAGE_DOS_SIGNATURE) continue;
    auto nt = (IMAGE_NT_HEADERS*)(base + dos->e_lfanew); if (nt->Signature != IMAGE_NT_SIGNATURE) continue;
    auto& dir = nt->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_IMPORT]; if (!dir.VirtualAddress || !dir.Size) continue;
    for (auto d = (IMAGE_IMPORT_DESCRIPTOR*)(base + dir.VirtualAddress); d->Name; d++) {
      for (auto th = (IMAGE_THUNK_DATA*)(base + d->FirstThunk); th->u1.Function; th++) {
        for (auto& h : hooks) {
          void* cur = (void*)th->u1.Function; bool match = h.real && cur == h.real;
          for (int k = 0; k < olderCount && !match; k++) match = h.older[k] && cur == h.older[k];
          if (!match) continue;
          DWORD old = 0; if (!VirtualProtect(&th->u1.Function, sizeof(void*), PAGE_READWRITE, &old)) continue;
          th->u1.Function = (ULONG_PTR)h.hook; VirtualProtect(&th->u1.Function, sizeof(void*), old, &old); n++;
        }
      }
    }
  }
  CloseHandle(snap);
  return n;
}

// The game's main thread = the thread of its biggest visible top-level window (LÖVE/SDL games run Lua there)
static DWORD WindowThread() {
  struct F { DWORD pid, tid; long long area; } f = { GetCurrentProcessId(), 0, 0 };
  EnumWindows([](HWND h, LPARAM p) -> BOOL {
    auto* f = (F*)p; DWORD pid = 0; DWORD tid = GetWindowThreadProcessId(h, &pid);
    if (pid != f->pid || !IsWindowVisible(h) || GetWindow(h, GW_OWNER)) return TRUE;
    RECT r; if (!GetWindowRect(h, &r)) return TRUE; long long a = (long long)(r.right - r.left) * (r.bottom - r.top);
    if (a > f->area) { f->area = a; f->tid = tid; } return TRUE; }, (LPARAM)&f);
  return f.tid;
}

static std::string Native(const std::string& cmd) {
  char b[512];
  snprintf(b, sizeof b, "OK CheeseDigg-Lua-native 1 %lu lua=%s hooks=%d loaded=%d thread=%lu%s%s\n", GetCurrentProcessId(), api.name, g_hooks, g_loaded ? 1 : 0, g_gameTid.load(), g_loadErr.empty() ? "" : " error=", g_loadErr.substr(0, 200).c_str());
  return cmd == "hello" ? std::string(b) : "ERR unknown command\n";
}

static DWORD WINAPI Server(LPVOID) {
  ReadToken();
  ULONGLONG until = GetTickCount64() + 60000;
  while (!FindLua()) { if (GetTickCount64() > until) { WriteStatus("ERR no-lua"); return 1; } Sleep(500); }
  g_hooks = HookImports();
  if (!g_hooks) { Sleep(3000); g_hooks = HookImports(); }
  if (!g_hooks) {
    // An older CheeseDigg bridge already took these calls (the app was updated while the game kept running): leave its
    // port file alone so CheeseDigg keeps talking to it; it asks the player to restart the game if a command is missing.
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPMODULE | TH32CS_SNAPMODULE32, GetCurrentProcessId()); bool other = false;
    MODULEENTRY32 me = { sizeof me };
    if (snap != INVALID_HANDLE_VALUE) { for (BOOL ok = Module32First(snap, &me); ok; ok = Module32Next(snap, &me)) if (me.hModule != Self() && _strnicmp(me.szModule, "CheeseDiggLua", 13) == 0) other = true; CloseHandle(snap); }
    if (!other) WriteStatus("ERR no-hooks");
    return 1;
  }
  WSADATA w; WSAStartup(MAKEWORD(2, 2), &w);
  SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP); sockaddr_in a = {}; a.sin_family = AF_INET; inet_pton(AF_INET, "127.0.0.1", &a.sin_addr);
  for (int p = 47933; p < 47943; p++) { a.sin_port = htons((u_short)p); if (bind(s, (sockaddr*)&a, sizeof a) == 0) { g_port = p; break; } }
  if (!g_port || listen(s, 4) != 0) { WriteStatus("ERR no-port"); return 1; }
  WriteStatus(std::to_string(g_port));
  // keep the game-thread id current (the window can be re-created when the game changes video mode)
  CloseHandle(CreateThread(nullptr, 0, [](LPVOID) -> DWORD { for (;;) { DWORD t = WindowThread(); if (t) g_gameTid = t; Sleep(1000); } }, nullptr, 0, nullptr));
  for (;;) {
    SOCKET c = accept(s, nullptr, nullptr); if (c == INVALID_SOCKET) continue;
    DWORD to = 5000; setsockopt(c, SOL_SOCKET, SO_RCVTIMEO, (const char*)&to, sizeof to);
    std::string line; char ch;
    while (line.size() < 8192 && recv(c, &ch, 1, 0) == 1 && ch != '\n') if (ch != '\r') line += ch;
    std::string res;
    size_t sp = line.find(' '); std::string tok = line.substr(0, sp), req = sp == std::string::npos ? "" : line.substr(sp + 1);
    if (g_token.size() < 32 || tok != g_token) { ReadToken(); }
    if (g_token.size() < 32 || tok != g_token) res = "ERR auth\n";
    else if (req == "hello") res = Native(req);
    else {
      Job j; j.req = req; int secs = req.rfind("scan", 0) == 0 ? 25 : 4;
      std::unique_lock<std::mutex> l(g_mx); g_q.push_back(&j); g_pending = true;
      if (!g_cv.wait_for(l, std::chrono::seconds(secs), [&] { return j.done; })) {
        bool removed = false;
        for (auto it = g_q.begin(); it != g_q.end(); ++it) if (*it == &j) { g_q.erase(it); removed = true; break; }
        if (!removed) g_cv.wait(l, [&] { return j.done; }); // the game thread already took it: never leave while it can still write
        if (!j.done) res = g_loadErr.empty() ? "ERR game busy (paused or loading?)\n" : "ERR lua " + g_loadErr + "\n"; else res = j.res;
      } else res = j.res;
    }
    send(c, res.c_str(), (int)res.size(), 0); closesocket(c);
  }
}

BOOL APIENTRY DllMain(HMODULE h, DWORD why, LPVOID) {
  if (why == DLL_PROCESS_ATTACH) { DisableThreadLibraryCalls(h); CloseHandle(CreateThread(nullptr, 0, Server, nullptr, 0, nullptr)); }
  return TRUE;
}
