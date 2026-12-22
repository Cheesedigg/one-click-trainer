// CheeseDigg bridge for Adventure Game Studio games (AGS 3.x engine, 32- and 64-bit). First-party code.
// Loaded into the RUNNING game with CheeseDiggInject.exe. It finds the engine's own list of named script symbols
// (SystemImports "simp": every exported game variable, every script API function) in the game's memory and uses it:
//  - the game's own exported variables (hp, gold, score ...) are read and written by name,
//  - a few fixed engine functions are called by name on the game's own thread (inventory, position, room, pause, speed).
// Requests come over 127.0.0.1 (ports 48013..48022); each line starts with the token from %TEMP%\cheesedigg-ags-<pid>.token.
// Nothing received is ever run as code; only the fixed commands below exist. No game files are changed.
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <psapi.h>
#include <string>
#include <vector>
#include <deque>
#include <memory>
#include <mutex>
#include <map>
#include <algorithm>
#include <condition_variable>
#include <cstdio>
#include <cstring>
#include <cmath>
#pragma comment(lib, "ws2_32.lib")
#pragma comment(lib, "psapi.lib")
#pragma comment(lib, "user32.lib")

// ---- engine layouts (AGS 3.4+: Common/util/string.h, Engine/script/runtimescriptvalue.h, systemimports.h) ----
struct AgsString { char* cstr; size_t len; void* buf; };
struct RSV { int Type; int IValue; void* Ptr; void* MgrPtr; int Size; };
struct ScriptImport { AgsString Name; RSV Value; void* Inst; };
enum { kInt = 1, kFloat = 2, kData = 5, kGlobalVar = 6, kStaticArray = 8, kScriptObject = 9, kStaticFunction = 11, kObjectFunction = 13 };
typedef RSV (*StaticFn)(const RSV* params, int count);
typedef RSV (*ObjectFn)(void* self, const RSV* params, int count);
struct Vec { ScriptImport* b; ScriptImport* e; ScriptImport* c; };

static std::string g_token; static int g_port = 0; static Vec* g_simp = nullptr;

static std::string Temp(const char* ext) { char t[MAX_PATH]; GetTempPathA(MAX_PATH, t); return std::string(t) + "cheesedigg-ags-" + std::to_string(GetCurrentProcessId()) + ext; }
static void Status(const std::string& s) { FILE* f = nullptr; fopen_s(&f, Temp(".port").c_str(), "w"); if (f) { fprintf(f, "%s\n", s.c_str()); fclose(f); } }
static void Log(const std::string& s) { FILE* f = nullptr; fopen_s(&f, Temp(".log").c_str(), "a"); if (f) { fprintf(f, "%llu %s\n", GetTickCount64(), s.c_str()); fclose(f); } }

static bool Readable(const void* p, size_t n) {
  MEMORY_BASIC_INFORMATION m; if (!p || !VirtualQuery(p, &m, sizeof m) || m.State != MEM_COMMIT) return false;
  if (m.Protect & (PAGE_NOACCESS | PAGE_GUARD)) return false;
  if (!(m.Protect & (PAGE_READONLY | PAGE_READWRITE | PAGE_WRITECOPY | PAGE_EXECUTE_READ | PAGE_EXECUTE_READWRITE))) return false;
  return (const char*)p + n <= (const char*)m.BaseAddress + m.RegionSize;
}
static bool Writable(const void* p, size_t n) {
  MEMORY_BASIC_INFORMATION m; if (!p || !VirtualQuery(p, &m, sizeof m) || m.State != MEM_COMMIT) return false;
  if (!(m.Protect & (PAGE_READWRITE | PAGE_EXECUTE_READWRITE)) || (m.Protect & PAGE_GUARD)) return false;
  return (const char*)p + n <= (const char*)m.BaseAddress + m.RegionSize;
}
static bool NameOk(const AgsString& s) {
  if (s.len == 0 || s.len > 200 || !Readable(s.cstr, s.len + 1) || s.cstr[s.len] != 0) return false;
  for (size_t i = 0; i < s.len; i++) { unsigned char c = (unsigned char)s.cstr[i]; if (c < 32 || c > 126) return false; }
  return true;
}

// ---- finding the symbol list: a std::vector<ScriptImport> in the game program's own data ----
static size_t CountFns(const Vec* v) {
  // the first entries must be sane names; functions are counted over the whole list (it may start with game objects)
  size_t n = (size_t)(v->e - v->b), fns = 0, good = 0;
  for (size_t i = 0; i < n && i < 64; i++) { const ScriptImport& s = v->b[i]; if (s.Name.len == 0) continue; if (!NameOk(s.Name)) return 0; good++; }
  if (good < 16) return 0;
  for (size_t i = 0; i < n; i++) { int t = v->b[i].Value.Type; if (t >= 10 && t <= 15) fns++; }
  return fns;
}
// type numbers differ between engine versions (3.6.0 has more value kinds than 3.6.1), so they are learned from known names
static int tObj = -1, tStatic = -1; static bool g_debugFind = false;
static int TypeOf(Vec* v, const char* name) { size_t n = (size_t)(v->e - v->b), want = strlen(name);
  for (size_t i = 0; i < n; i++) { const ScriptImport& s = v->b[i]; if (s.Name.len == want && NameOk(s.Name) && _stricmp(s.Name.cstr, name) == 0) return s.Value.Type; } return -1; }
static Vec* FindSimp() {
  HMODULE exe = GetModuleHandleW(nullptr); auto* dos = (IMAGE_DOS_HEADER*)exe; auto* nt = (IMAGE_NT_HEADERS*)((char*)exe + dos->e_lfanew);
  auto* sec = IMAGE_FIRST_SECTION(nt); Vec* best = nullptr; int bestKinds = 0;
  for (int si = 0; si < nt->FileHeader.NumberOfSections; si++, sec++) {
    if (!(sec->Characteristics & IMAGE_SCN_MEM_WRITE)) continue;
    char* a = (char*)exe + sec->VirtualAddress; size_t sz = sec->Misc.VirtualSize;
    for (size_t o = 0; o + sizeof(Vec) <= sz; o += sizeof(void*)) {
      Vec* v = (Vec*)(a + o);
      if (!v->b || v->e < v->b || v->c < v->e) continue;
      size_t bytes = (size_t)((char*)v->e - (char*)v->b); if (bytes % sizeof(ScriptImport)) continue;
      size_t n = bytes / sizeof(ScriptImport); if (n < 300 || n > 200000 || !Readable(v->b, bytes)) continue;
      if (g_debugFind && n >= 1000) { const ScriptImport& s0 = v->b[0]; char nm[48] = {}; if (Readable(s0.Name.cstr, 1)) for (int k = 0; k < 40 && Readable(s0.Name.cstr + k, 1) && s0.Name.cstr[k]; k++) nm[k] = (s0.Name.cstr[k] >= 32 && s0.Name.cstr[k] < 127) ? s0.Name.cstr[k] : '?';
        Log("cand +" + std::to_string(o) + " n " + std::to_string(n) + " fns " + std::to_string(CountFns(v)) + " len " + std::to_string(s0.Name.len) + " type " + std::to_string(s0.Value.Type) + " first " + nm); }
      if (CountFns(v) < 8 || TypeOf(v, "Character::AddInventory^2") < 0) continue;
      // the script list mixes functions, objects and variables; the plugin list (simp_for_plugin) has functions only
      bool seen[64] = {}; int kinds = 0; for (size_t i = 0; i < n; i++) { int t = v->b[i].Value.Type; if (t >= 0 && t < 64 && !seen[t]) { seen[t] = true; kinds++; } }
      if (kinds > bestKinds) { bestKinds = kinds; best = v; }
    }
  }
  if (best && bestKinds >= 3) { tObj = TypeOf(best, "Character::AddInventory^2"); tStatic = TypeOf(best, "GetGameSpeed"); return best; }
  return nullptr;
}
static const ScriptImport* Sym(const char* name, int type = -1) {
  if (!g_simp) return nullptr; size_t n = (size_t)(g_simp->e - g_simp->b), want = strlen(name);
  for (size_t i = 0; i < n; i++) { const ScriptImport& s = g_simp->b[i];
    if (type >= 0 && s.Value.Type != type) continue; if (s.Name.len < want || !s.Name.cstr) continue;
    if (_strnicmp(s.Name.cstr, name, want) != 0) continue;
    if (s.Name.len == want || s.Name.cstr[want] == '^') return &s; }
  return nullptr;
}
// ---- calling engine functions (game thread only) ----
static RSV Int(int v) { RSV r{}; r.Type = kInt; r.IValue = v; r.Size = 4; return r; }
static RSV Obj(void* p) { RSV r{}; r.Type = kScriptObject; r.Ptr = p; r.Size = 4; return r; }
static bool CallObj(const char* name, void* self, const RSV* p, int n, RSV* out) {
  const ScriptImport* s = Sym(name, tObj); if (!s || !s->Value.Ptr) return false;
  __try { RSV r = ((ObjectFn)s->Value.Ptr)(self, p, n); if (out) *out = r; return true; } __except (EXCEPTION_EXECUTE_HANDLER) { return false; }
}
static bool CallStatic(const char* name, const RSV* p, int n, RSV* out) {
  const ScriptImport* s = Sym(name, tStatic); if (!s || !s->Value.Ptr) return false;
  __try { RSV r = ((StaticFn)s->Value.Ptr)(p, n); if (out) *out = r; return true; } __except (EXCEPTION_EXECUTE_HANDLER) { return false; }
}
static bool IsChar(void* p, int* id = nullptr) { RSV r{}; if (!p || !Readable(p, 64) || !CallObj("Character::get_ID", p, nullptr, 0, &r) || r.IValue < 0 || r.IValue > 10000) return false; if (id) *id = r.IValue; return true; }
// The characters sit one after another in "character"; the distance between two of them comes from the script names
// (cEgo, cGuard ...) that point into that list. A pointer only counts as a character when it lands exactly on one.
static char* g_chars = nullptr; static size_t g_stride = 0;
static bool CharList() {
  const ScriptImport* chars = Sym("character"); if (!chars || !chars->Value.Ptr) return false;
  char* lo = (char*)chars->Value.Ptr; if (lo == g_chars && g_stride) return true;
  // a character's own id tells its place: distance = (pointer - list start) / id; two characters must agree on it
  size_t n = (size_t)(g_simp->e - g_simp->b), stride = 0; int agree = 0;
  for (size_t i = 0; i < n && agree < 2; i++) { const ScriptImport& c = g_simp->b[i]; if (c.Value.Type == tObj || c.Value.Type == tStatic) continue;
    char* p = (char*)c.Value.Ptr; if (p <= lo || p >= lo + (64 << 20) || (size_t)(p - lo) % 4) continue;
    int id = -1; if (!IsChar(p, &id) || id < 1 || (size_t)(p - lo) % (size_t)id) continue;
    size_t s = (size_t)(p - lo) / (size_t)id; if (s < 64 || s > 65536) continue;
    if (!stride) { stride = s; agree = 1; } else if (s == stride) agree++; else return false; }
  if (!stride) return false;
  { int id = -1; if (!IsChar(lo, &id) || id != 0) return false; }
  g_chars = lo; g_stride = stride; return true;
}
static void* Player() {
  if (!CharList()) return nullptr;
  RSV pid{}; if (!CallStatic("GetPlayerCharacter", nullptr, 0, &pid) || pid.IValue < 0 || pid.IValue > 10000) return nullptr;
  char* p = g_chars + (size_t)pid.IValue * g_stride; int id = -1;
  return IsChar(p, &id) && id == pid.IValue ? p : nullptr;
}
// ---- the game's exported variables ----
struct Var { std::string name; char* addr; size_t size; };
static std::vector<Var> Vars() {
  std::vector<Var> v; if (!g_simp) return v; size_t n = (size_t)(g_simp->e - g_simp->b);
  std::map<void*, std::vector<size_t>> byInst;
  for (size_t i = 0; i < n; i++) { const ScriptImport& s = g_simp->b[i];
    if (s.Value.Type != kGlobalVar || !NameOk(s.Name) || !Readable(s.Value.Ptr, sizeof(RSV))) continue;
    const RSV* in = (const RSV*)s.Value.Ptr; if (in->Type != kData || !Writable(in->Ptr, 4)) continue;
    bool word = true; for (size_t k = 0; k < s.Name.len; k++) { char c = s.Name.cstr[k]; if (!(isalnum((unsigned char)c) || c == '_')) word = false; }
    if (!word || s.Name.len > 63) continue;
    byInst[s.Inst].push_back(v.size()); v.push_back({ std::string(s.Name.cstr, s.Name.len), (char*)in->Ptr, 4 }); }
  // a variable's size = up to the next exported variable of the same script (arrays); the last one counts as one value
  for (auto& kv : byInst) { auto& ix = kv.second; std::sort(ix.begin(), ix.end(), [&](size_t a, size_t b) { return v[a].addr < v[b].addr; });
    for (size_t k = 0; k + 1 < ix.size(); k++) { size_t gap = (size_t)(v[ix[k + 1]].addr - v[ix[k]].addr); v[ix[k]].size = gap >= 4 ? std::min<size_t>(gap, 1 << 20) : 4; } }
  return v;
}
// a path: "v:<name>" / "v:<name>[i]" (int), "f:<name>" / "f:<name>[i]" (float), "score"
struct Place { char* addr = nullptr; bool flt = false; };
static bool ParsePath(const std::string& p, Place& out) {
  if (p == "score") { const ScriptImport* g = Sym("game"); if (!g || !Writable(g->Value.Ptr, 4)) return false; out.addr = (char*)g->Value.Ptr; return true; }
  if (p.size() < 3 || (p[0] != 'v' && p[0] != 'f') || p[1] != ':') return false;
  out.flt = p[0] == 'f'; std::string name = p.substr(2); size_t idx = 0; size_t br = name.find('[');
  if (br != std::string::npos) { if (name.back() != ']') return false; idx = (size_t)atoi(name.c_str() + br + 1); name = name.substr(0, br); }
  for (auto& v : Vars()) if (v.name == name) { if (idx * 4 + 4 > v.size) return false; out.addr = v.addr + idx * 4; return Writable(out.addr, 4); }
  return false;
}
static bool ReadPlace(const Place& p, double& v) { __try { if (p.flt) v = *(float*)p.addr; else v = *(int*)p.addr; return true; } __except (EXCEPTION_EXECUTE_HANDLER) { return false; } }
static bool WritePlace(const Place& p, double v) { __try { if (p.flt) *(float*)p.addr = (float)v; else *(int*)p.addr = (int)llround(v); return true; } __except (EXCEPTION_EXECUTE_HANDLER) { return false; } }
static std::string Num(double v) { char b[64]; if (v == floor(v) && fabs(v) < 1e15) snprintf(b, sizeof b, "%.0f", v); else snprintf(b, sizeof b, "%.4f", v); return b; }
// an int value whose bits look like an ordinary float (e.g. 1.5f = 1069547520) is reported as a float
static bool LooksFloat(int i) { if (i > -1000000 && i < 1000000) return false; float f; memcpy(&f, &i, 4); if (!std::isfinite(f)) return false; float a = fabsf(f); return a >= 0.001f && a <= 1e6f; }
static bool ReadInt(const char* p, int& v) { __try { v = *(const int*)p; return true; } __except (EXCEPTION_EXECUTE_HANDLER) { return false; } }
static bool LooksText(const char* p) { if (!Readable(p, 4)) return false; int run = 0; for (int k = 0; k < 4; k++) { unsigned char c = (unsigned char)p[k]; if (c >= 32 && c < 127) run++; } return run == 4; }

// ---- holds: re-applied every tick on the game thread; each one ends 5 s after its last renewal ----
struct Hold { std::string path; double value; ULONGLONG until; };
static std::vector<Hold> g_holds;
static int g_pausedByUs = 0, g_speedOrig = 0;

static std::string Scan() {
  std::string out; for (auto& v : Vars()) {
    size_t count = std::min<size_t>(v.size / 4, 256);
    for (size_t i = 0; i < count; i++) {
      int iv = 0; if (!ReadInt(v.addr + i * 4, iv)) break;
      if (count > 1 && i > 0 && iv == 0) continue;
      if (LooksText(v.addr + i * 4)) { if (count > 1) break; continue; }
      bool f = LooksFloat(iv); float fv; memcpy(&fv, &iv, 4);
      std::string path = std::string(f ? "f:" : "v:") + v.name + (count > 1 ? "[" + std::to_string(i) + "]" : "");
      out += path + "\t" + (f ? "f" : "n") + "\t" + (f ? Num(fv) : std::to_string(iv)) + "\t" + std::to_string(count) + "\n";
    }
  }
  const ScriptImport* g = Sym("game"); if (g && Readable(g->Value.Ptr, 4)) out += "score\tn\t" + std::to_string(*(int*)g->Value.Ptr) + "\t1\n";
  return out;
}
static std::string Items() {
  const ScriptImport* inv = Sym("inventory"); void* pl = Player(); if (!inv || !pl) return "ERR missing";
  struct It { int id, reserved; }; It* arr = (It*)inv->Value.Ptr; std::string out;
  // script names: iKey, iSword ... are ScriptObjects pointing into the inventory array
  std::map<int, std::string> names; size_t n = (size_t)(g_simp->e - g_simp->b);
  for (size_t i = 0; i < n; i++) { const ScriptImport& s = g_simp->b[i]; if (s.Value.Type == tObj || s.Value.Type == tStatic || !NameOk(s.Name)) continue;
    if ((char*)s.Value.Ptr >= (char*)arr && (char*)s.Value.Ptr < (char*)(arr + 1000)) { size_t k = (size_t)((It*)s.Value.Ptr - arr); names[(int)k] = std::string(s.Name.cstr, s.Name.len); } }
  // only real items: asking the engine about a number past the last item stops the game with a script error
  RSV cnt{}; if (!CallStatic("Game::get_InventoryItemCount", nullptr, 0, &cnt) || cnt.IValue < 1 || cnt.IValue > 999) return "ERR missing";
  for (int i = 1; i <= cnt.IValue; i++) {
    if (!Readable(&arr[i], sizeof(It)) || arr[i].id != i) break;
    RSV nm{}, q{}; std::string label; RSV a = Int(i);
    if (CallObj("InventoryItem::get_Name", &arr[i], nullptr, 0, &nm) && nm.Ptr && Readable(nm.Ptr, 1)) { const char* c = (const char*)nm.Ptr; for (int k = 0; k < 120 && Readable(c + k, 1) && c[k]; k++) { unsigned char ch = (unsigned char)c[k]; label += (ch == '\t' || ch == '\n' || ch == '\r') ? ' ' : (char)ch; } }
    if (!CallObj("Character::geti_InventoryQuantity", pl, &a, 1, &q)) q.IValue = 0;
    out += std::to_string(i) + "\t" + names[i] + "\t" + label + "\t" + std::to_string(q.IValue) + "\n";
  }
  return out;
}
static std::string Give(int id, int n) {
  const ScriptImport* inv = Sym("inventory"); void* pl = Player(); if (!inv || !pl) return "ERR missing";
  struct It { int id, reserved; }; It* arr = (It*)inv->Value.Ptr; RSV cnt{}; if (!CallStatic("Game::get_InventoryItemCount", nullptr, 0, &cnt)) return "ERR missing";
  if (id < 1 || id > cnt.IValue || !Readable(&arr[id], sizeof(It)) || arr[id].id != id) return "ERR item";
  RSV a = Int(id), before{}, after{}; CallObj("Character::geti_InventoryQuantity", pl, &a, 1, &before);
  // the engine's own AddInventory puts a new item into the inventory window; a larger amount is then set as the item's count
  n = std::max(-9999, std::min(9999, n)); int want = std::max(0, before.IValue + n);
  if (before.IValue <= 0 && want > 0) { RSV p[2] = { Obj(&arr[id]), Int(31998) }; if (!CallObj("Character::AddInventory", pl, p, 2, nullptr)) return "ERR call"; }
  if (want <= 0 && before.IValue > 0) { for (int guard = 0; guard < 10000; guard++) { RSV q{}; if (!CallObj("Character::geti_InventoryQuantity", pl, &a, 1, &q) || q.IValue <= 0) break; RSV p[1] = { Obj(&arr[id]) }; if (!CallObj("Character::LoseInventory", pl, p, 1, nullptr)) return "ERR call"; } }
  else if (want > 0) { RSV p[2] = { Int(id), Int(want) }; if (!CallObj("Character::seti_InventoryQuantity", pl, p, 2, nullptr)) return "ERR call"; }
  CallObj("Character::geti_InventoryQuantity", pl, &a, 1, &after);
  return "OK\t" + std::to_string(before.IValue) + "\t" + std::to_string(after.IValue);
}
static std::string Pos() {
  void* pl = Player(); if (!pl) return "ERR missing"; RSV x{}, y{}, r{};
  if (!CallObj("Character::get_x", pl, nullptr, 0, &x) || !CallObj("Character::get_y", pl, nullptr, 0, &y) || !CallObj("Character::get_Room", pl, nullptr, 0, &r)) return "ERR call";
  return "OK\t" + std::to_string(x.IValue) + "\t" + std::to_string(y.IValue) + "\t" + std::to_string(r.IValue) + "\t" + std::to_string(x.Type) + "\t" + std::to_string(y.Type) + "\t" + std::to_string(r.Type);
}
static std::string Teleport(int x, int y, int room) {
  void* pl = Player(); if (!pl) return "ERR missing"; RSV r{};
  if (!CallObj("Character::get_Room", pl, nullptr, 0, &r)) return "ERR call";
  if (room < 0 || room == r.IValue) { RSV px = Int(x), py = Int(y); if (!CallObj("Character::set_x", pl, &px, 1, nullptr) || !CallObj("Character::set_y", pl, &py, 1, nullptr)) return "ERR call"; return "OK same"; }
  RSV p[3] = { Int(room), Int(x), Int(y) }; if (!CallObj("Character::ChangeRoom^3", pl, p, 3, nullptr)) return "ERR call"; return "OK room";
}
static std::string Pause(const std::string& how) {
  RSV r{}; CallStatic("IsGamePaused", nullptr, 0, &r);
  if (how == "on") { if (!g_pausedByUs && !r.IValue) { if (!CallStatic("PauseGame", nullptr, 0, nullptr)) return "ERR call"; g_pausedByUs = 1; } }
  else if (how == "off") { if (g_pausedByUs) { CallStatic("UnPauseGame", nullptr, 0, nullptr); g_pausedByUs = 0; } }
  CallStatic("IsGamePaused", nullptr, 0, &r); return "OK\t" + std::to_string(r.IValue ? 1 : 0) + "\t" + std::to_string(g_pausedByUs);
}
static std::string Speed(double factor) {
  RSV cur{}; if (!CallStatic("GetGameSpeed", nullptr, 0, &cur)) return "ERR call";
  if (factor <= 0) { if (g_speedOrig) { RSV p = Int(g_speedOrig); CallStatic("SetGameSpeed", &p, 1, nullptr); g_speedOrig = 0; } }
  else { if (!g_speedOrig) g_speedOrig = cur.IValue; int fps = (int)llround(g_speedOrig * std::max(0.1, std::min(10.0, factor))); fps = std::max(10, std::min(1000, fps));
    RSV p = Int(fps); if (!CallStatic("SetGameSpeed", &p, 1, nullptr)) return "ERR call"; }
  CallStatic("GetGameSpeed", nullptr, 0, &cur); return "OK\t" + std::to_string(cur.IValue) + "\t" + std::to_string(g_speedOrig);
}

static std::vector<std::string> Split(const std::string& s) { std::vector<std::string> w; size_t i = 0; while (i < s.size()) { size_t j = s.find(' ', i); if (j == std::string::npos) j = s.size(); if (j > i) w.push_back(s.substr(i, j - i)); i = j + 1; } return w; }
static std::string Run(const std::string& line) {
  auto w = Split(line); if (w.empty()) return "ERR empty"; const std::string& c = w[0];
  if (c == "ping") return "OK CheeseDigg-AGS 1";
  if (c == "scan") return Scan();
  if (c == "chars") { const ScriptImport* ch = Sym("character"); RSV pid{}; bool ok = CallStatic("GetPlayerCharacter", nullptr, 0, &pid); std::string o = "list " + std::to_string(CharList()) + " stride " + std::to_string(g_stride) + " pid " + std::to_string(ok ? pid.IValue : -99) + " chartype " + std::to_string(ch ? ch->Value.Type : -1) + "\n";
    if (ch) { char* lo = (char*)ch->Value.Ptr; size_t n = (size_t)(g_simp->e - g_simp->b), k = 0; for (size_t i = 0; i < n && k < 12; i++) { const ScriptImport& c2 = g_simp->b[i]; if (c2.Value.Type == tObj || c2.Value.Type == tStatic) continue; char* p = (char*)c2.Value.Ptr; if (NameOk(c2.Name) && c2.Name.cstr[0] == 'c' && c2.Name.len > 1 && isupper((unsigned char)c2.Name.cstr[1])) { k++; int id = -1; IsChar(p, &id); o += std::string(c2.Name.cstr) + " +" + std::to_string(p - lo) + " t" + std::to_string(c2.Value.Type) + " id " + std::to_string(id) + "\n"; } } }
    return o; }
  if (c == "syms" && w.size() == 2) { std::string out; size_t n = (size_t)(g_simp->e - g_simp->b), k = 0; int types[16] = {};
    for (size_t i = 0; i < n; i++) { const ScriptImport& s = g_simp->b[i]; if (s.Value.Type >= 0 && s.Value.Type < 16) types[s.Value.Type]++;
      if (NameOk(s.Name) && _strnicmp(s.Name.cstr, w[1].c_str(), w[1].size()) == 0 && k++ < 60) out += std::string(s.Name.cstr, s.Name.len) + "\t" + std::to_string(s.Value.Type) + "\n"; }
    out += "total " + std::to_string(n) + " types"; for (int t = 0; t < 16; t++) out += " " + std::to_string(types[t]); return out; }
  if (c == "read") { std::string out; for (size_t i = 1; i < w.size(); i++) { Place p; double v; if (ParsePath(w[i], p) && ReadPlace(p, v)) out += w[i] + "\t" + (p.flt ? "f" : "n") + "\t" + Num(v) + "\n"; else out += w[i] + "\tx\t\n"; } return out; }
  if ((c == "write" || c == "hold") && w.size() == 3) { Place p; if (!ParsePath(w[1], p)) return "ERR missing"; double v = atof(w[2].c_str()); if (!WritePlace(p, v)) return "ERR write";
    if (c == "hold") { bool found = false; for (auto& h : g_holds) if (h.path == w[1]) { h.value = v; h.until = GetTickCount64() + 5000; found = true; } if (!found && g_holds.size() < 128) g_holds.push_back({ w[1], v, GetTickCount64() + 5000 }); }
    return "OK"; }
  if (c == "unhold" && w.size() == 2) { g_holds.erase(std::remove_if(g_holds.begin(), g_holds.end(), [&](const Hold& h) { return h.path == w[1]; }), g_holds.end()); return "OK"; }
  if (c == "unholdall") { g_holds.clear(); if (g_pausedByUs) Pause("off"); if (g_speedOrig) Speed(0); return "OK"; }
  if (c == "holds") return "OK\t" + std::to_string(g_holds.size());
  if (c == "items") return Items();
  if (c == "give" && w.size() == 3) return Give(atoi(w[1].c_str()), atoi(w[2].c_str()));
  if (c == "pos") return Pos();
  if (c == "tp" && w.size() >= 3) return Teleport(atoi(w[1].c_str()), atoi(w[2].c_str()), w.size() > 3 ? atoi(w[3].c_str()) : -1);
  if (c == "pause") return Pause(w.size() > 1 ? w[1] : "");
  if (c == "speed" && w.size() == 2) return Speed(atof(w[1].c_str()));
  return "ERR unknown";
}

// ---- requests run on the game's own thread ----
struct Job { std::string line, reply; bool done = false; };
static std::mutex g_mx; static std::condition_variable g_cv; static std::deque<std::shared_ptr<Job>> g_jobs;
static bool SafeLine(const std::string& s) {
  if (s.empty() || s.size() > 6000) return false;
  for (char c : s) if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == ':' || c == '.' || c == '[' || c == ']' || c == ' ' || c == '-')) return false;
  return true;
}
static volatile LONG g_inTick = 0; static ULONGLONG g_pauseUntil = 0;
static void Tick() {
  if (InterlockedExchange(&g_inTick, 1)) return;
  std::deque<std::shared_ptr<Job>> todo; { std::lock_guard<std::mutex> l(g_mx); todo.swap(g_jobs); }
  for (auto& j : todo) {
    std::string r = Run(j->line);
    if (j->line == "pause on") g_pauseUntil = GetTickCount64() + 5000;
    { std::lock_guard<std::mutex> l(g_mx); j->reply = r; j->done = true; } g_cv.notify_all();
  }
  ULONGLONG now = GetTickCount64();
  g_holds.erase(std::remove_if(g_holds.begin(), g_holds.end(), [&](const Hold& h) { return h.until < now; }), g_holds.end());
  for (auto& h : g_holds) { Place p; if (ParsePath(h.path, p)) WritePlace(p, h.value); }
  if (g_pausedByUs && g_pauseUntil && now > g_pauseUntil) { Pause("off"); g_pauseUntil = 0; }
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
  std::string buf; char tmp[4096]; int got; DWORD to = 5000; setsockopt(c, SOL_SOCKET, SO_RCVTIMEO, (const char*)&to, sizeof to);
  while (buf.size() < 8192 && (got = recv(c, tmp, sizeof tmp, 0)) > 0) { buf.append(tmp, got); if (buf.find('\n') != std::string::npos) break; }
  size_t e = buf.find_first_of("\r\n"); if (e != std::string::npos) buf.resize(e);
  std::string out; size_t sp = buf.find(' ');
  if (g_token.size() < 32 || sp == std::string::npos || buf.compare(0, sp, g_token) != 0) out = "ERR auth";
  else { std::string req = buf.substr(sp + 1);
    if (!SafeLine(req)) out = "ERR value";
    else { auto j = std::make_shared<Job>(); j->line = req; { std::lock_guard<std::mutex> l(g_mx); g_jobs.push_back(j); }
      std::unique_lock<std::mutex> l(g_mx);
      if (g_cv.wait_for(l, std::chrono::milliseconds(req == "scan" || req == "items" ? 20000 : 4000), [&] { return j->done; })) out = j->reply; else out = "ERR game busy"; } }
  out += "\n"; send(c, out.data(), (int)out.size(), 0); shutdown(c, SD_SEND); closesocket(c);
}
static DWORD WINAPI Start(LPVOID) {
  { FILE* f = nullptr; fopen_s(&f, Temp(".token").c_str(), "r"); if (f) { char b[129] = {}; if (fscanf_s(f, "%128s", b, (unsigned)sizeof b) == 1) g_token = b; fclose(f); } }
  Log("start, token " + std::string(g_token.size() >= 32 ? "set" : "missing"));
  ULONGLONG until = GetTickCount64() + 90000;
  while (!(g_simp = FindSimp()) && GetTickCount64() < until) Sleep(700);
  if (!g_simp) { g_debugFind = true; FindSimp(); Status("ERR no-ags"); Log("no symbol list"); return 1; }
  Log("types obj " + std::to_string(tObj) + " static " + std::to_string(tStatic));
  Log("symbols " + std::to_string((size_t)(g_simp->e - g_simp->b)));
  DWORD tid = 0; while (!(tid = WindowThread()) && GetTickCount64() < until) Sleep(500);
  if (!tid) { Status("ERR no-window"); return 1; }
  WSADATA w; WSAStartup(MAKEWORD(2, 2), &w);
  SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP); sockaddr_in a = {}; a.sin_family = AF_INET; inet_pton(AF_INET, "127.0.0.1", &a.sin_addr);
  for (int p = 48013; p < 48023; p++) { a.sin_port = htons((u_short)p); if (bind(s, (sockaddr*)&a, sizeof a) == 0) { g_port = p; break; } }
  if (!g_port || listen(s, 4) != 0) { Status("ERR port"); return 1; }
  g_hook = SetWindowsHookExW(WH_GETMESSAGE, OnHook, Self(), tid); if (!g_hook) { Status("ERR hook"); return 1; }
  PostThreadMessageW(tid, WM_NULL, 0, 0); Log("hooked window thread " + std::to_string(tid) + ", port " + std::to_string(g_port));
  Status(std::to_string(g_port));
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
