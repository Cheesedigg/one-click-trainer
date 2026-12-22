// CheeseDigg bridge plugin for YYToolkit Legacy (0BSD). Offline/single-player use only.
// Listens on 127.0.0.1 (port 47913 + n) and runs requests on the game thread.
// Every request line starts with the secret token from <game>\autoexec\CheeseDigg.token (written by CheeseDigg
// before the game starts). Without that file the bridge answers nothing, so other programs cannot drive it.
// Protocol: "<token> <command>", one line per connection, reply is text ending when the connection closes.
//   ping | globals | instances | objs | inst <id> | find <object_name> | fn <builtin>
//   getg <name> | get <id> <name> | setg <name> <value> | seti <id> <name> <value>
//   read <target>... -> one line per target: "<target>\t<kind>\t<value>" or "<target>\t-"
//   write <target> <value> -> OK | ERR ...   (only changes variables that already exist)
//   <target>: g:<global> or o:<Object>.<variable> (the first instance of that object)
//   <value>: number, true/false, or "text"
// The YYToolkit log console is hidden unless <game>\autoexec\CheeseDigg.debug exists.
#if defined(CHEESEDIGG_OWN)
#define CD_NO_LEGACY_SDK
#endif
#ifdef CHEESEDIGG_OWN
#include "../own/own-shim.hpp"   // CheeseDigg's own runtime layer (v0.10.725): no third-party toolkit
#else
#define YYSDK_PLUGIN
#include <winsock2.h>
#include <ws2tcpip.h>
#include "SDK/SDK.hpp"
#include <windows.h>
#endif
#include <cstdio>
#include <string>
#include <vector>
#include <memory>
#include <deque>
#include <mutex>
#include <condition_variable>
#include <sstream>
#include <map>
#include <cmath>

#ifndef CD_NO_LEGACY_SDK
static CallbackAttributes_t* g_cb = nullptr;
#endif
static int g_port = 0;
static std::string g_token;

struct Job { std::string req, res; bool done = false; };
// audit 2026-12-04: a request is owned by BOTH the bridge thread and the game thread (shared_ptr). Before, it lived on the bridge
// thread's stack: when the 3 s wait ran out while the game thread was still working on it, the game thread wrote into freed memory.
static std::mutex g_mx; static std::condition_variable g_cv; static std::deque<std::shared_ptr<Job>> g_q;
// Held values (protocol 3): re-applied on the game thread every frame, so per-frame countdowns (invincibility frames,
// attack/dodge cooldowns) stay where the player wants them. CheeseDigg renews each hold several times a second;
// a hold that is not renewed for 5 s ends by itself, so nothing stays switched on if the app stops.
struct Hold { YYRValue value; ULONGLONG until; int frames = 0, fights = 0; double seen = 0; }; // fights: frames where the game had changed it
static std::map<std::string, Hold> g_holds; // touched only on the game thread (frame callback)
static const ULONGLONG HOLD_MS = 5000; static const size_t MAX_HOLDS = 64;

static bool Call(YYRValue& out, const char* fn, const std::vector<YYRValue>& args) { return CallBuiltin(out, fn, nullptr, nullptr, args); }
static int KindOf(const YYRValue& v) { return v.As<RValue>().Kind & 0x00FFFFFF; }
static double Num(const char* fn, const std::vector<YYRValue>& a) { YYRValue r; return Call(r, fn, a) ? static_cast<double>(r) : -1e300; }

static std::string Str(const YYRValue& v) { return v.operator std::string(); }
static bool HasFn(const char* fn) { TRoutine r = nullptr; return GetFunctionByName(fn, r) && r; }
// GM 2.3+ uses array_length; older runners (GMS 2.2) only have array_length_1d.
static bool ArrLen(const YYRValue& a, int& n) {
  YYRValue r;
  if (Call(r, "array_length", { a }) || Call(r, "array_length_1d", { a })) { n = static_cast<int>(static_cast<double>(r)); return true; }
  return false;
}
static bool IsNum(int k) { return k == 0 || k == 7 || k == 10 || k == 13; }
static std::string Clean(std::string s) { for (auto& c : s) if (c == '\t' || c == '\n' || c == '\r') c = ' '; if (s.size() > 80) s.resize(80); return s; }
static std::string Fmt(const YYRValue& v) {
  int k = KindOf(v); char b[64];
  if (IsNum(k)) { snprintf(b, sizeof b, "%.17g", static_cast<double>(v)); return std::to_string(k) + "\t" + b; }
  if (k == 1) return "1\t\"" + Clean(Str(v)) + "\"";
  if (k == 2) { int n = 0; if (ArrLen(v, n)) { snprintf(b, sizeof b, "array(%d)", n); return std::string("2\t") + b; } }
  return std::to_string(k) + "\t-";
}
static bool Parse(const std::string& s, YYRValue& out) {
  if (s.empty()) return false;
  if (s.front() == '"') { out = YYRValue(s.substr(1, s.size() >= 2 && s.back() == '"' ? s.size() - 2 : s.size() - 1)); return true; }
  if (s == "true") { out = YYRValue(1.0); return true; }
  if (s == "false") { out = YYRValue(0.0); return true; }
  char* e = nullptr; double d = strtod(s.c_str(), &e); if (e == s.c_str()) return false; out = YYRValue(d); return true;
}
static void ListNames(std::ostringstream& o, double who, bool global) {
  YYRValue names; if (!Call(names, "variable_instance_get_names", { YYRValue(who) })) { o << "ERR names\n"; return; }
  int n = 0; if (!ArrLen(names, n)) { o << "ERR length (names kind " << KindOf(names) << ")\n"; return; }
  for (int i = 0; i < n; i++) {
    YYRValue nm; if (!Call(nm, "array_get", { names, YYRValue(static_cast<double>(i)) })) continue;
    std::string name = Str(nm); YYRValue v;
    bool ok = global ? Call(v, "variable_global_get", { YYRValue(name) }) : Call(v, "variable_instance_get", { YYRValue(who), YYRValue(name) });
    if (ok) o << name << "\t" << Fmt(v) << "\n";
  }
}
static std::string ObjName(double inst) {
  YYRValue oi; if (!Call(oi, "variable_instance_get", { YYRValue(inst), YYRValue("object_index") })) return "?";
  YYRValue nm; if (!Call(nm, "object_get_name", { oi })) return "?"; return Str(nm);
}
static void ListInstances(std::ostringstream& o, double obj) {
  int n = static_cast<int>(Num("instance_number", { YYRValue(obj) }));
  for (int i = 0; i < n && i < 20000; i++) {
    YYRValue id; if (!Call(id, "instance_find", { YYRValue(obj), YYRValue(static_cast<double>(i)) })) continue;
    double d = static_cast<double>(id); char b[32]; snprintf(b, sizeof b, "%.0f", d);
    o << b << "\t" << ObjName(d) << "\n";
  }
}
// Object name -> count of live instances, plus the first instance id
static void ListObjects(std::ostringstream& o) {
  std::map<std::string, std::pair<int, double>> seen;
  int n = static_cast<int>(Num("instance_number", { YYRValue(-3.0) }));
  for (int i = 0; i < n && i < 20000; i++) {
    YYRValue id; if (!Call(id, "instance_find", { YYRValue(-3.0), YYRValue(static_cast<double>(i)) })) continue;
    double d = static_cast<double>(id); auto& e = seen[ObjName(d)]; if (e.first++ == 0) e.second = d;
  }
  for (auto& [name, e] : seen) { char b[32]; snprintf(b, sizeof b, "%.0f", e.second); o << name << "\t" << e.first << "\t" << b << "\n"; }
}
static bool ValidName(const std::string& s) {
  if (s.empty() || s.size() > 64) return false;
  for (char c : s) if (!(isalnum(static_cast<unsigned char>(c)) || c == '_')) return false;
  return !isdigit(static_cast<unsigned char>(s[0]));
}
// Resolves "g:name" / "o:Object.var" -> instance id (or -5 for global) + variable name. Fails if it does not exist.
static bool Resolve(const std::string& t, double& who, std::string& var) {
  if (t.size() > 2 && t[0] == 'g' && t[1] == ':') {
    var = t.substr(2); if (!ValidName(var)) return false; who = -5.0;
    YYRValue r; return Call(r, "variable_global_exists", { YYRValue(var) }) && static_cast<double>(r) > 0.5;
  }
  if (t.size() > 2 && t[0] == 'o' && t[1] == ':') {
    size_t dot = t.find('.', 2); if (dot == std::string::npos) return false;
    std::string obj = t.substr(2, dot - 2); var = t.substr(dot + 1); if (!ValidName(obj) || !ValidName(var)) return false;
    double idx = Num("asset_get_index", { YYRValue(obj) }); if (idx < 0) return false;
    if (Num("instance_number", { YYRValue(idx) }) < 1) return false;
    YYRValue id; if (!Call(id, "instance_find", { YYRValue(idx), YYRValue(0.0) })) return false; who = static_cast<double>(id);
    YYRValue r; return Call(r, "variable_instance_exists", { YYRValue(who), YYRValue(var) }) && static_cast<double>(r) > 0.5;
  }
  return false;
}
static bool GetTarget(double who, const std::string& var, YYRValue& v) {
  return who == -5.0 ? Call(v, "variable_global_get", { YYRValue(var) }) : Call(v, "variable_instance_get", { YYRValue(who), YYRValue(var) });
}

// Game Speed (protocol 4): the game's frame rate (game_set_speed, gamespeed_fps = 0) times a factor. GameMaker games run
// their logic once per frame, so more frames = faster game. Each room can set its own speed: a change the game makes is
// taken as the new normal speed and the factor is applied again. Like holds, it lasts 5 s unless renewed, so the game
// goes back to normal speed by itself if CheeseDigg stops.
static double g_speedFactor = 1.0, g_speedBase = 0, g_speedSet = 0; static ULONGLONG g_speedUntil = 0;
static bool SpeedOk() { return HasFn("game_set_speed") && HasFn("game_get_speed"); }
static double GameFps() { return Num("game_get_speed", { YYRValue(0.0) }); }
static void SetFps(double fps) { YYRValue r; if (fps < 1) fps = 1; if (fps > 1000) fps = 1000; Call(r, "game_set_speed", { YYRValue(fps), YYRValue(0.0) }); g_speedSet = fps; }
static void SpeedNormal() { if (g_speedBase > 0) SetFps(g_speedBase); g_speedFactor = 1.0; g_speedBase = 0; g_speedSet = 0; }
static void ApplySpeed() {
  if (g_speedBase <= 0) return;
  if (GetTickCount64() > g_speedUntil) { SpeedNormal(); return; }
  double cur = GameFps(); if (cur <= 0) return;
  if (std::fabs(cur - g_speedSet) > 0.5) { g_speedBase = cur; SetFps(cur * g_speedFactor); } // the game changed its speed (new room)
}

// Pause (protocol 5): GameMaker has no engine pause, so the game thread simply waits inside the frame callback. Nothing
// in the game runs (no steps, no drawing: the last picture stays on screen). While it waits, the plugin still answers
// CheeseDigg, keeps the window alive (moving, minimizing, closing work) and throws away key presses and mouse clicks so
// the game does not react to them later. Sound is paused when the game supports it. Like holds, the pause ends by itself
// 5 s after the last "pause on" (CheeseDigg renews it), so a game is never left frozen if CheeseDigg closes.
static bool g_paused = false; static ULONGLONG g_pauseUntil = 0;
static void ProcessJobs();
static void PauseLoop() {
  if (!g_paused) return;
  bool audio = HasFn("audio_pause_all") && HasFn("audio_resume_all");
  if (audio) { YYRValue r; Call(r, "audio_pause_all", {}); }
  while (g_paused && GetTickCount64() <= g_pauseUntil) {
    ProcessJobs();                                   // "pause off", renewals and every other request keep working
    MSG m;
    while (PeekMessageW(&m, nullptr, 0, 0, PM_REMOVE)) {
      if (m.message == WM_QUIT) { PostQuitMessage(static_cast<int>(m.wParam)); g_paused = false; break; }
      // closing the game ends the pause, so the game can save and exit normally
      if ((m.message == WM_NCLBUTTONDOWN && m.wParam == HTCLOSE) || (m.message == WM_SYSKEYDOWN && m.wParam == VK_F4) || (m.message == WM_SYSCOMMAND && (m.wParam & 0xFFF0) == SC_CLOSE) || m.message == WM_CLOSE) g_paused = false;
      else if (m.message == WM_KEYDOWN || m.message == WM_SYSKEYDOWN || m.message == WM_CHAR || m.message == WM_SYSCHAR || m.message == WM_LBUTTONDOWN || m.message == WM_RBUTTONDOWN || m.message == WM_MBUTTONDOWN || m.message == WM_XBUTTONDOWN || m.message == WM_LBUTTONDBLCLK || m.message == WM_RBUTTONDBLCLK || m.message == WM_MBUTTONDBLCLK || m.message == WM_MOUSEWHEEL) continue; // presses are dropped; releases still reach the game (no stuck keys)
      TranslateMessage(&m); DispatchMessageW(&m);
    }
    Sleep(8);
  }
  g_paused = false;
  if (audio) { YYRValue r; Call(r, "audio_resume_all", {}); }
}

static std::string Run(const std::string& line) {
  std::istringstream in(line); std::string tok, cmd; in >> tok >> cmd; std::ostringstream o;
  if (g_token.size() < 32 || tok != g_token) return "ERR auth\n";
  auto rest = [&]() { std::string r; std::getline(in, r); size_t p = r.find_first_not_of(' '); return p == std::string::npos ? std::string() : r.substr(p); };
  if (cmd == "ping") o << "OK CheeseDigg-Legacy 6 " << (IsGameYYC() ? "YYC" : "VM") << " " << GetCurrentProcessId() << "\n";
  else if (cmd == "globals") ListNames(o, -5.0, true);
  // protocol 6: the game's own scripts (Give items). "scripts" lists them (read only); "script <name> <args>" runs one
  // script on the game thread and answers its result. Names must be plain identifiers; scripts named like delete / save /
  // quit / reset are refused so a request can never wipe or save anything.
  else if (cmd == "scripts") { int miss = 0; for (int i = 0; i < 100000 && miss < 400; i++) { if (Num("script_exists", { YYRValue(static_cast<double>(i)) }) <= 0) { miss++; continue; } miss = 0; YYRValue nm; if (Call(nm, "script_get_name", { YYRValue(static_cast<double>(i)) })) o << i << "\t" << Fmt(nm) << "\n"; } }
  else if (cmd == "script") {
    std::string nm; in >> nm; bool okName = !nm.empty() && nm.size() <= 64 && (isalpha(static_cast<unsigned char>(nm[0])) || nm[0] == '_');
    for (char ch : nm) if (!(isalnum(static_cast<unsigned char>(ch)) || ch == '_')) okName = false;
    std::string low = nm; for (auto& ch : low) ch = static_cast<char>(tolower(static_cast<unsigned char>(ch)));
    const char* bad[] = { "delete", "erase", "save", "quit", "exit", "reset", "wipe", "destroy", "clear", "remove", "load", "restart", "end" };
    for (const char* b : bad) if (low.find(b) != std::string::npos) okName = false;
    double idx = okName ? Num("asset_get_index", { YYRValue(nm) }) : -1;
    if (!okName || idx < 0 || Num("script_exists", { YYRValue(idx) }) <= 0) o << "ERR script\n";
    else { std::vector<YYRValue> args{ YYRValue(idx) }; std::string a; bool okArgs = true; while (in >> a) { YYRValue v; if (args.size() > 6 || !Parse(a, v)) { okArgs = false; break; } args.push_back(v); }
      YYRValue r; if (!okArgs) o << "ERR value\n"; else if (!Call(r, "script_execute", args)) o << "ERR run\n"; else o << "OK\t" << Fmt(r) << "\n"; } }
  else if (cmd == "instances") ListInstances(o, -3.0);
  else if (cmd == "objs") ListObjects(o);
  else if (cmd == "inst") { double id = 0; in >> id; o << "#object\t" << ObjName(id) << "\n"; ListNames(o, id, false); }
  else if (cmd == "find") { std::string nm = rest(); double obj = Num("asset_get_index", { YYRValue(nm) }); if (obj < 0) o << "ERR no object " << nm << "\n"; else ListInstances(o, obj); }
  else if (cmd == "fn") { std::string nm = rest(); o << nm << "\t" << (HasFn(nm.c_str()) ? "yes" : "no") << "\n"; }
  else if (cmd == "getg") { std::string nm = rest(); YYRValue v; if (Call(v, "variable_global_get", { YYRValue(nm) })) o << nm << "\t" << Fmt(v) << "\n"; else o << "ERR get\n"; }
  else if (cmd == "get") { double id = 0; std::string nm; in >> id >> nm; YYRValue v; if (Call(v, "variable_instance_get", { YYRValue(id), YYRValue(nm) })) o << nm << "\t" << Fmt(v) << "\n"; else o << "ERR get\n"; }
  else if (cmd == "read") {
    std::string t; int n = 0;
    while (in >> t && n++ < 128) { double who; std::string var; YYRValue v; if (Resolve(t, who, var) && GetTarget(who, var, v)) o << t << "\t" << Fmt(v) << "\n"; else o << t << "\t-\n"; }
  }
  else if (cmd == "write") {
    std::string t; in >> t; double who; std::string var; YYRValue v, cur, r;
    if (!Resolve(t, who, var)) o << "ERR missing\n";
    else if (!Parse(rest(), v)) o << "ERR value\n";
    else if (!GetTarget(who, var, cur) || !IsNum(KindOf(cur)) || !IsNum(KindOf(v))) o << "ERR not a number\n";
    else { bool ok = who == -5.0 ? Call(r, "variable_global_set", { YYRValue(var), v }) : Call(r, "variable_instance_set", { YYRValue(who), YYRValue(var), v }); o << (ok ? "OK\n" : "ERR set\n"); }
  }
  // hold <target> <number>: write now and keep it every frame (renew to keep it); same checks as write
  else if (cmd == "hold") {
    std::string t; in >> t; double who; std::string var; YYRValue v, cur, r;
    if (!Resolve(t, who, var)) o << "ERR missing\n";
    else if (!Parse(rest(), v)) o << "ERR value\n";
    else if (!GetTarget(who, var, cur) || !IsNum(KindOf(cur)) || !IsNum(KindOf(v))) o << "ERR not a number\n";
    else if (!g_holds.count(t) && g_holds.size() >= MAX_HOLDS) o << "ERR too many\n";
    else { bool ok = who == -5.0 ? Call(r, "variable_global_set", { YYRValue(var), v }) : Call(r, "variable_instance_set", { YYRValue(who), YYRValue(var), v }); if (ok) { auto it = g_holds.find(t); if (it == g_holds.end()) g_holds[t] = Hold{ v, GetTickCount64() + HOLD_MS }; else { it->second.value = v; it->second.until = GetTickCount64() + HOLD_MS; } } o << (ok ? "OK\n" : "ERR set\n"); }
  }
  else if (cmd == "unhold") { std::string t; while (in >> t) g_holds.erase(t); o << "OK\n"; }
  else if (cmd == "unholdall") { g_holds.clear(); SpeedNormal(); o << "OK\n"; }
  // pause           -> "pause <0|1>"
  // pause on|off    -> freeze / resume the game (see PauseLoop); "on" again renews it
  else if (cmd == "pause") { std::string a = rest(); if (a == "on") { g_paused = true; g_pauseUntil = GetTickCount64() + HOLD_MS; } else if (a == "off") g_paused = false; else if (!a.empty()) { o << "ERR value\n"; return o.str(); } o << "pause\t" << (g_paused ? 1 : 0) << "\n"; }
  // speed            -> "speed <factor> <fps now> <normal fps>"
  // speed <factor>   -> 0.1..10; 1 = normal speed again
  else if (cmd == "speed") {
    if (!SpeedOk()) o << "ERR no speed\n";
    else { std::string a = rest();
      if (a.empty()) { char b[96]; snprintf(b, sizeof b, "speed\t%.4g\t%.4g\t%.4g\n", g_speedFactor, GameFps(), g_speedBase > 0 ? g_speedBase : GameFps()); o << b; }
      else { char* e = nullptr; double f = strtod(a.c_str(), &e);
        if (e == a.c_str() || !(f >= 0.1 && f <= 10)) o << "ERR value\n";
        else if (std::fabs(f - 1.0) < 1e-6) { SpeedNormal(); o << "OK\n"; }
        else { g_speedUntil = GetTickCount64() + HOLD_MS;
          // renewing the same speed only extends it: calling game_set_speed again every 250 ms resets the game's frame timer
          if (g_speedBase > 0 && std::fabs(f - g_speedFactor) < 1e-6) { o << "OK\n"; }
          else { if (g_speedBase <= 0) { g_speedBase = GameFps(); if (g_speedBase <= 0) g_speedBase = 60; }
            g_speedFactor = f; SetFps(g_speedBase * f); o << "OK\n"; } } } }
  }
  // holds: per hold, frames applied / frames the game had changed it / the game's last value, since the last report
  else if (cmd == "holds") { for (auto& h : g_holds) { o << h.first << "\t" << h.second.frames << "\t" << h.second.fights << "\t" << h.second.seen << "\n"; h.second.frames = 0; h.second.fights = 0; } }
  else if (cmd == "setg") { std::string nm; in >> nm; YYRValue v, r; if (!Parse(rest(), v)) o << "ERR value\n"; else o << (Call(r, "variable_global_set", { YYRValue(nm), v }) ? "OK\n" : "ERR set\n"); }
  else if (cmd == "seti") { double id = 0; std::string nm; in >> id >> nm; YYRValue v, r; if (!Parse(rest(), v)) o << "ERR value\n"; else o << (Call(r, "variable_instance_set", { YYRValue(id), YYRValue(nm), v }) ? "OK\n" : "ERR set\n"); }
  else o << "ERR unknown command\n";
  return o.str();
}

// Applies every live hold. A target that is gone (room change, player destroyed) is skipped this frame and picked up
// again when it exists; only numbers are written, never a variable that became something else.
static void ApplyHolds() {
  if (g_holds.empty()) return; ULONGLONG now = GetTickCount64();
  for (auto it = g_holds.begin(); it != g_holds.end();) {
    if (now > it->second.until) { it = g_holds.erase(it); continue; }
    double who; std::string var; YYRValue cur, r;
    if (Resolve(it->first, who, var) && GetTarget(who, var, cur) && IsNum(KindOf(cur))) it->second.frames++; else { ++it; continue; }
    if (static_cast<double>(cur) != static_cast<double>(it->second.value)) {
      it->second.fights++; it->second.seen = static_cast<double>(cur);
      if (who == -5.0) Call(r, "variable_global_set", { YYRValue(var), it->second.value }); else Call(r, "variable_instance_set", { YYRValue(who), YYRValue(var), it->second.value });
    }
    ++it;
  }
}

static void ProcessJobs() {
  for (int i = 0; i < 16; i++) {
    std::shared_ptr<Job> j;
    { std::lock_guard<std::mutex> l(g_mx); if (g_q.empty()) break; j = g_q.front(); g_q.pop_front(); }
    std::string res = Run(j->req);                   // the request text is never changed after it was queued
    { std::lock_guard<std::mutex> l(g_mx); j->res.swap(res); j->done = true; } g_cv.notify_all();
  }
}

static void Frame() {
  static bool inside = false; if (inside) return; // a window message handled while paused can draw: never nest
  inside = true;
  ApplyHolds();
  ApplySpeed();
  ProcessJobs();
  PauseLoop();
  inside = false;
}
#ifndef CD_NO_LEGACY_SDK
YYTKStatus FrameCallback(YYTKEventBase*, void*) { Frame(); return YYTK_OK; }
#endif

static DWORD WINAPI Server(LPVOID) {
  WSADATA w; WSAStartup(MAKEWORD(2, 2), &w);
  SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP); sockaddr_in a = {}; a.sin_family = AF_INET; inet_pton(AF_INET, "127.0.0.1", &a.sin_addr);
  for (int p = 47913; p < 47923; p++) { a.sin_port = htons(static_cast<u_short>(p)); if (bind(s, (sockaddr*)&a, sizeof a) == 0) { g_port = p; break; } }
  if (!g_port || listen(s, 4) != 0) { PrintError(__FILE__, __LINE__, "[CheeseDigg] Could not open the local bridge port"); return 1; }
  PrintMessage(CLR_GREEN, "[CheeseDigg] Bridge ready on 127.0.0.1:%d", g_port);
  { char tmp[MAX_PATH]; GetTempPathA(MAX_PATH, tmp); std::string f = std::string(tmp) + "cheesedigg-bridge-" + std::to_string(GetCurrentProcessId()) + ".port"; FILE* fp = nullptr; fopen_s(&fp, f.c_str(), "w"); if (fp) { fprintf(fp, "%d\n", g_port); fclose(fp); } }
  for (;;) {
    SOCKET c = accept(s, nullptr, nullptr); if (c == INVALID_SOCKET) continue;
    DWORD to = 5000; setsockopt(c, SOL_SOCKET, SO_RCVTIMEO, (const char*)&to, sizeof to);
    std::string line; char ch;
    while (line.size() < 8192 && recv(c, &ch, 1, 0) == 1 && ch != '\n') if (ch != '\r') line += ch;
    auto j = std::make_shared<Job>(); j->req = line; std::string out;
    { std::unique_lock<std::mutex> l(g_mx); g_q.push_back(j);
      if (g_cv.wait_for(l, std::chrono::seconds(3), [&] { return j->done; })) out = j->res;   // read under the lock, after the game thread finished
      else { for (auto it = g_q.begin(); it != g_q.end(); ++it) if (*it == j) { g_q.erase(it); break; } out = "ERR game busy (paused or loading?)\n"; } } // a request the game thread already took stays alive through its own shared_ptr
    send(c, out.c_str(), static_cast<int>(out.size()), 0); closesocket(c);
  }
}

// The folder this DLL was loaded from (<game>\autoexec)
static std::string PluginDir() {
  HMODULE self = nullptr; char p[MAX_PATH] = {};
  GetModuleHandleExA(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, (LPCSTR)&PluginDir, &self);
  GetModuleFileNameA(self, p, MAX_PATH); std::string s = p; size_t i = s.find_last_of("\\/"); return i == std::string::npos ? "." : s.substr(0, i);
}

#ifdef CHEESEDIGG_OWN
// ---- CheeseDigg's own entry (v0.10.725). Loaded into the running game by CheeseDiggInject.exe; no game files.
// The token comes from %TEMP%\cheesedigg-gm-<pid>.token (written by the app just before loading this DLL); the port,
// or "ERR <reason>", goes to %TEMP%\cheesedigg-bridge-<pid>.port like the other GameMaker bridges.
static std::string GmTemp(const char* ext) { char t[MAX_PATH]; GetTempPathA(MAX_PATH, t); return std::string(t) + "cheesedigg-gm-" + std::to_string(GetCurrentProcessId()) + ext; }
static void OwnStatus(const std::string& s) { char t[MAX_PATH]; GetTempPathA(MAX_PATH, t); std::string f = std::string(t) + "cheesedigg-bridge-" + std::to_string(GetCurrentProcessId()) + ".port"; FILE* fp = nullptr; fopen_s(&fp, f.c_str(), "w"); if (fp) { fprintf(fp, "%s\n", s.c_str()); fclose(fp); } }
static void OwnToken() { FILE* fp = nullptr; fopen_s(&fp, GmTemp(".token").c_str(), "r"); if (fp) { char b[129] = {}; if (fscanf_s(fp, "%128s", b, (unsigned)sizeof b) == 1) g_token = b; fclose(fp); } }
static UINT_PTR g_timer = 0; static volatile ULONGLONG g_lastTick = 0; static HHOOK g_hook = nullptr;
// Runs on the game's window thread whenever it handles its messages (GameMaker does that every frame).
static VOID CALLBACK OwnTick(HWND, UINT, UINT_PTR, DWORD) { g_lastTick = GetTickCount64(); Frame(); }
static LRESULT CALLBACK OwnHook(int code, WPARAM w, LPARAM l) { if (!g_timer) g_timer = SetTimer(nullptr, 0, 15, OwnTick); return CallNextHookEx(nullptr, code, w, l); }
static HMODULE OwnModule() { HMODULE m = nullptr; GetModuleHandleExA(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, (LPCSTR)&OwnModule, &m); return m; }
// The game's window thread: the thread of its biggest visible top-level window.
static DWORD OwnWindowThread() {
  struct F { DWORD pid, tid; long long area; } f = { GetCurrentProcessId(), 0, 0 };
  EnumWindows([](HWND h, LPARAM p) -> BOOL { auto* f = (F*)p; DWORD pid = 0; DWORD tid = GetWindowThreadProcessId(h, &pid);
    if (pid != f->pid || !IsWindowVisible(h) || GetWindow(h, GW_OWNER)) return TRUE; RECT r; if (!GetWindowRect(h, &r)) return TRUE;
    long long a = (long long)(r.right - r.left) * (r.bottom - r.top); if (a > f->area) { f->area = a; f->tid = tid; } return TRUE; }, (LPARAM)&f);
  return f.tid;
}
// A short step log in %TEMP%\cheesedigg-gm-<pid>.log (what was found and how long it took), for support questions.
static void OwnLog(const std::string& s) { FILE* fp = nullptr; fopen_s(&fp, GmTemp(".log").c_str(), "a"); if (fp) { fprintf(fp, "%llu %s\n", GetTickCount64(), s.c_str()); fclose(fp); } }
static DWORD WINAPI OwnStart(LPVOID) {
  OwnToken(); OwnLog("start, token " + std::string(g_token.size() >= 32 ? "set" : "missing"));
  ULONGLONG until = GetTickCount64() + 90000, t0 = GetTickCount64(); bool found = false; int tries = 0;
  while (!(found = FindBuiltins()) && GetTickCount64() < until) { tries++; Sleep(1000); }   // the game may still be starting
  OwnLog("built-ins " + std::string(found ? "found: " + g_fnLayout : "not found") + " after " + std::to_string(GetTickCount64() - t0) + " ms, " + std::to_string(tries + 1) + " tries");
  if (!found) { OwnStatus("ERR no-builtins"); return 1; }
  DWORD tid = 0; while (!(tid = OwnWindowThread()) && GetTickCount64() < until) Sleep(500);
  if (!tid) { OwnStatus("ERR no-window"); OwnLog("no window"); return 1; }
  g_hook = SetWindowsHookExW(WH_GETMESSAGE, OwnHook, OwnModule(), tid);
  if (!g_hook) { OwnStatus("ERR hook " + std::to_string(GetLastError())); OwnLog("hook failed " + std::to_string(GetLastError())); return 1; }
  PostThreadMessageW(tid, WM_NULL, 0, 0); OwnLog("hooked window thread " + std::to_string(tid));
  // keep ticking: if the window is made again on another thread (video mode change), hook that thread instead
  CloseHandle(CreateThread(nullptr, 0, [](LPVOID) -> DWORD { for (;;) { Sleep(3000);
    if (GetTickCount64() - g_lastTick < 3000) continue; DWORD t = OwnWindowThread(); if (!t) continue;
    if (g_hook) UnhookWindowsHookEx(g_hook); g_timer = 0; g_hook = SetWindowsHookExW(WH_GETMESSAGE, OwnHook, OwnModule(), t); PostThreadMessageW(t, WM_NULL, 0, 0); } }, nullptr, 0, nullptr));
  PrintMessage(CLR_GREEN, "[CheeseDigg] GameMaker bridge ready: built-ins %s", g_fnLayout.c_str());
  return Server(nullptr);
}
BOOL APIENTRY DllMain(HMODULE h, DWORD why, LPVOID) {
  if (why == DLL_PROCESS_ATTACH) { DisableThreadLibraryCalls(h); CloseHandle(CreateThread(nullptr, 0, OwnStart, nullptr, 0, nullptr)); }
  return TRUE;
}
#else
YYTKStatus PluginUnload() { if (g_cb) PmRemoveCallback(g_cb); return YYTK_OK; }

DllExport YYTKStatus PluginEntry(YYTKPlugin* PluginObject) {
  PluginObject->PluginUnload = PluginUnload;
  std::string dir = PluginDir();
  { FILE* fp = nullptr; fopen_s(&fp, (dir + "\\CheeseDigg.token").c_str(), "r"); if (fp) { char b[129] = {}; if (fscanf_s(fp, "%128s", b, (unsigned)sizeof b) == 1) g_token = b; fclose(fp); } }
  if (GetFileAttributesA((dir + "\\CheeseDigg.debug").c_str()) == INVALID_FILE_ATTRIBUTES) ShowWindow(GetConsoleWindow(), SW_HIDE);
  PluginAttributes_t* attr = nullptr;
  if (PmGetPluginAttributes(PluginObject, attr)) return YYTK_FAIL;
  if (PmCreateCallback(attr, g_cb, FrameCallback, static_cast<EventType>(EVT_PRESENT | EVT_ENDSCENE), nullptr)) return YYTK_FAIL;
  CloseHandle(CreateThread(nullptr, 0, Server, nullptr, 0, nullptr));
  PrintMessage(CLR_GREEN, "[CheeseDigg] Bridge plugin loaded (YYToolkit Legacy, %s, token %s).", IsGameYYC() ? "YYC" : "VM", g_token.size() >= 32 ? "set" : "MISSING");
  return YYTK_OK;
}

BOOL APIENTRY DllMain(HMODULE, DWORD, LPVOID) { return TRUE; }
#endif
