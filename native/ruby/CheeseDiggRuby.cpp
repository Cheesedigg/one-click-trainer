// CheeseDigg bridge for RPG Maker XP / VX / VX Ace games (RGSS1/2/3, always 32-bit). First-party code.
// Loaded into the RUNNING game (CheeseDiggInject.exe). It finds the RGSS runtime's RGSSEval export, loads the fixed bridge.rb
// (built in) once, and runs requests on the game's own thread (WH_GETMESSAGE hook + SetTimer on the game window thread).
// Requests come over 127.0.0.1 (ports 47973..47982), each line starts with the token from %TEMP%\cheesedigg-rb-<pid>.token.
// A request is only ever passed to bridge.rb as a plain quoted word list made of a few safe characters, never as code.
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <psapi.h>
#include <string>
#include <deque>
#include <memory>
#include <mutex>
#include <condition_variable>
#include <cstdio>
#include "bridge_rb.h"
#pragma comment(lib, "ws2_32.lib")
#pragma comment(lib, "psapi.lib")
#pragma comment(lib, "user32.lib")
#pragma comment(linker, "/EXPORT:CD_Reply=_CD_Reply@4")

typedef int(__cdecl* EvalFn)(const char*);
static EvalFn g_eval = nullptr;
static std::string g_token, g_reply, g_dllName;
static bool g_replied = false, g_ready = false, g_holding = false;
static int g_port = 0;

extern "C" void __stdcall CD_Reply(const char* s) { g_reply = s ? s : ""; g_replied = true; }

static std::string Temp(const char* ext) { char t[MAX_PATH]; GetTempPathA(MAX_PATH, t); return std::string(t) + "cheesedigg-rb-" + std::to_string(GetCurrentProcessId()) + ext; }
static void Status(const std::string& s) { FILE* f = nullptr; fopen_s(&f, Temp(".port").c_str(), "w"); if (f) { fprintf(f, "%s\n", s.c_str()); fclose(f); } }
static void Log(const std::string& s) { FILE* f = nullptr; fopen_s(&f, Temp(".log").c_str(), "a"); if (f) { fprintf(f, "%llu %s\n", GetTickCount64(), s.c_str()); fclose(f); } }

static bool EvalC(const char* code) { __try { g_eval(code); return true; } __except (EXCEPTION_EXECUTE_HANDLER) { return false; } }
static bool EvalText(const std::string& code) { return EvalC(code.c_str()); }

static EvalFn FindEval() {
  HMODULE mods[512]; DWORD need = 0;
  if (!EnumProcessModules(GetCurrentProcess(), mods, sizeof mods, &need)) return nullptr;
  for (DWORD i = 0; i < need / sizeof(HMODULE) && i < 512; i++) { FARPROC p = GetProcAddress(mods[i], "RGSSEval"); if (p) return (EvalFn)p; }
  return nullptr;
}

// ---- requests: owned by the queue and the waiting connection together (a late answer never touches a gone request) ----
struct Job { std::string line, reply; bool done = false; };
static std::mutex g_mx; static std::condition_variable g_cv; static std::deque<std::shared_ptr<Job>> g_jobs;

static bool SafeLine(const std::string& s) {
  if (s.empty() || s.size() > 6000) return false;
  for (char c : s) if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '@' || c == '$' || c == '.' || c == '[' || c == ']' || c == ' ' || c == '-')) return false;
  return true;
}

static void Bootstrap() {
  std::string code = "$cheesedigg_dll = '" + g_dllName + "'\n";
  code.append((const char*)kBridge, kBridgeLen);
  code += "\nCheeseDigg.reply('ready')\n";
  g_replied = false;
  bool ok = EvalText("begin\n" + code + "\nrescue Exception\nend\n");
  g_ready = ok && g_replied && g_reply == "ready";
  Log(std::string("bridge ") + (g_ready ? "loaded" : "failed") + " ruby " + (ok ? "ran" : "crashed"));
  if (g_ready) {
    // the port file is written only now: CheeseDigg connects once the game can really answer
    Status(std::to_string(g_port));
  } else Status("ERR no-ruby");
}

static volatile LONG g_inTick = 0;
static void Tick() {
  if (InterlockedExchange(&g_inTick, 1)) return;
  static bool tried = false;
  if (!tried) { tried = true; Bootstrap(); }
  if (g_ready) {
    std::deque<std::shared_ptr<Job>> todo;
    { std::lock_guard<std::mutex> l(g_mx); todo.swap(g_jobs); }
    for (auto& j : todo) {
      g_replied = false; g_reply.clear();
      bool ok = EvalText("begin; CheeseDigg.run('" + j->line + "'); rescue Exception; end");
      std::string r = ok && g_replied ? g_reply : "ERR ruby";
      if (j->line.compare(0, 5, "hold ") == 0 && r.compare(0, 2, "OK") == 0) g_holding = true;
      if (j->line == "unholdall") g_holding = false;
      { std::lock_guard<std::mutex> l(g_mx); j->reply = r; j->done = true; }
      g_cv.notify_all();
    }
    if (g_holding) EvalText("begin; CheeseDigg.tick; rescue Exception; end");
  }
  InterlockedExchange(&g_inTick, 0);
}

static UINT_PTR g_timer = 0; static volatile ULONGLONG g_lastTick = 0; static HHOOK g_hook = nullptr;
static VOID CALLBACK OnTimer(HWND, UINT, UINT_PTR, DWORD) { g_lastTick = GetTickCount64(); Tick(); }
static LRESULT CALLBACK OnHook(int code, WPARAM w, LPARAM l) { if (!g_timer) g_timer = SetTimer(nullptr, 0, 15, OnTimer); return CallNextHookEx(nullptr, code, w, l); }
static HMODULE Self() { HMODULE m = nullptr; GetModuleHandleExA(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, (LPCSTR)&Self, &m); return m; }
static DWORD WindowThread() {
  struct F { DWORD pid, tid; long long area; } f = { GetCurrentProcessId(), 0, 0 };
  EnumWindows([](HWND h, LPARAM p) -> BOOL { auto* f = (F*)p; DWORD pid = 0; DWORD tid = GetWindowThreadProcessId(h, &pid);
    if (pid != f->pid || !IsWindowVisible(h) || GetWindow(h, GW_OWNER)) return TRUE; RECT r; if (!GetWindowRect(h, &r)) return TRUE;
    long long a = (long long)(r.right - r.left) * (r.bottom - r.top); if (a > f->area) { f->area = a; f->tid = tid; } return TRUE; }, (LPARAM)&f);
  return f.tid;
}

static void Serve(SOCKET c) {
  char buf[8192]; int n = 0, got;
  DWORD to = 5000; setsockopt(c, SOL_SOCKET, SO_RCVTIMEO, (const char*)&to, sizeof to);
  while (n < (int)sizeof buf - 1 && (got = recv(c, buf + n, (int)sizeof buf - 1 - n, 0)) > 0) { n += got; if (memchr(buf, '\n', n)) break; }
  buf[n] = 0; std::string line(buf); size_t e = line.find_first_of("\r\n"); if (e != std::string::npos) line.resize(e);
  std::string out;
  size_t sp = line.find(' ');
  if (g_token.size() < 32 || sp == std::string::npos || line.compare(0, sp, g_token) != 0) out = "ERR auth";
  else {
    std::string req = line.substr(sp + 1);
    if (!SafeLine(req)) out = "ERR value";
    else {
      auto j = std::make_shared<Job>(); j->line = req;
      { std::lock_guard<std::mutex> l(g_mx); g_jobs.push_back(j); }
      std::unique_lock<std::mutex> l(g_mx);
      if (g_cv.wait_for(l, std::chrono::milliseconds(req == "scan" ? 15000 : 3000), [&] { return j->done; })) out = j->reply;
      else out = "ERR game busy";
    }
  }
  out += "\n"; send(c, out.data(), (int)out.size(), 0); shutdown(c, SD_SEND); closesocket(c);
}

static DWORD WINAPI Start(LPVOID) {
  { FILE* f = nullptr; fopen_s(&f, Temp(".token").c_str(), "r"); if (f) { char b[129] = {}; if (fscanf_s(f, "%128s", b, (unsigned)sizeof b) == 1) g_token = b; fclose(f); } }
  { char p[MAX_PATH] = {}; GetModuleFileNameA(Self(), p, MAX_PATH); const char* b = strrchr(p, '\\'); g_dllName = b ? b + 1 : p;
    for (char c : g_dllName) if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '.' || c == '_')) { Status("ERR name"); return 1; } }
  Log("start, token " + std::string(g_token.size() >= 32 ? "set" : "missing"));
  ULONGLONG until = GetTickCount64() + 90000;
  while (!(g_eval = FindEval()) && GetTickCount64() < until) Sleep(500);
  if (!g_eval) { Status("ERR no-rgss"); Log("no RGSSEval"); return 1; }
  DWORD tid = 0; while (!(tid = WindowThread()) && GetTickCount64() < until) Sleep(500);
  if (!tid) { Status("ERR no-window"); return 1; }
  WSADATA w; WSAStartup(MAKEWORD(2, 2), &w);
  SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP); sockaddr_in a = {}; a.sin_family = AF_INET; inet_pton(AF_INET, "127.0.0.1", &a.sin_addr);
  for (int p = 47973; p < 47983; p++) { a.sin_port = htons((u_short)p); if (bind(s, (sockaddr*)&a, sizeof a) == 0) { g_port = p; break; } }
  if (!g_port || listen(s, 4) != 0) { Status("ERR port"); return 1; }
  g_hook = SetWindowsHookExW(WH_GETMESSAGE, OnHook, Self(), tid);
  if (!g_hook) { Status("ERR hook"); return 1; }
  PostThreadMessageW(tid, WM_NULL, 0, 0); Log("hooked window thread " + std::to_string(tid) + ", port " + std::to_string(g_port));
  CloseHandle(CreateThread(nullptr, 0, [](LPVOID) -> DWORD { for (;;) { Sleep(3000);
    if (GetTickCount64() - g_lastTick < 3000) continue; DWORD t = WindowThread(); if (!t) continue;
    if (g_hook) UnhookWindowsHookEx(g_hook); g_timer = 0; g_hook = SetWindowsHookExW(WH_GETMESSAGE, OnHook, Self(), t); PostThreadMessageW(t, WM_NULL, 0, 0); } }, nullptr, 0, nullptr));
  for (;;) { SOCKET c = accept(s, nullptr, nullptr); if (c == INVALID_SOCKET) { Sleep(50); continue; }
    CloseHandle(CreateThread(nullptr, 0, [](LPVOID p) -> DWORD { Serve((SOCKET)(UINT_PTR)p); return 0; }, (LPVOID)(UINT_PTR)c, 0, nullptr)); }
}

BOOL APIENTRY DllMain(HMODULE h, DWORD why, LPVOID) {
  if (why == DLL_PROCESS_ATTACH) { DisableThreadLibraryCalls(h); CloseHandle(CreateThread(nullptr, 0, Start, nullptr, 0, nullptr)); }
  return TRUE;
}
