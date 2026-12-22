// CheeseDigg's own GameMaker runtime layer (64-bit and 32-bit runners). First-party code, no third-party toolkit.
//
// The bridge (commands, holds, game speed, pause, local server) is the SAME source as before:
// ../legacy-plugin/CheeseDiggLegacy.cpp compiled with CHEESEDIGG_OWN. This header gives it the few things it needs:
//   - a GameMaker value (RValue: 16 bytes, value / flags / kind) and text values the runner can read;
//   - the runner's built-in functions by name, found in the running game from data shapes only: the table entry
//     whose name is "variable_instance_get" and whose routine lies in the program's code, then its neighbours;
//   - calls to those built-ins: routine(result, self, other, argc, args), the runner's own convention.
// It is loaded into a game CheeseDigg started or that is already running (no game files are changed) and runs every
// request on the game's window thread through a thread timer, between frames.
#pragma once
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <cmath>
#include <string>
#include <vector>
#include <map>
#include <deque>
#include <mutex>
#include <unordered_map>

// ---- GameMaker values ----
enum { GM_REAL = 0, GM_STRING = 1, GM_ARRAY = 2, GM_PTR = 3, GM_UNDEFINED = 5, GM_OBJECT = 6, GM_INT32 = 7, GM_INT64 = 10, GM_BOOL = 13, GM_REF = 15 };
struct GmRefString { const char* text; int refs; int size; };
#pragma pack(push, 4)
struct GmValue { union { double real; long long i64; int i32; void* ptr; }; unsigned flags; unsigned kind; };
#pragma pack(pop)
static_assert(sizeof(GmValue) == 16 || sizeof(void*) == 4, "GameMaker values are 16 bytes on 64-bit runners");

// Text handed to the runner lives here for the whole session (never freed, refcount kept high, so the runner never
// frees or changes it). Variable names repeat, so each text is stored once.
static std::mutex g_textMx;
static std::map<std::string, GmRefString*> g_texts;
static GmRefString* TextRef(const std::string& s) {
  std::lock_guard<std::mutex> l(g_textMx);
  auto it = g_texts.find(s); if (it != g_texts.end()) return it->second;
  if (g_texts.size() > 20000) g_texts.clear(); // bounded; the old ones are simply left alone
  char* copy = new char[s.size() + 1]; memcpy(copy, s.c_str(), s.size() + 1);
  auto* r = new GmRefString{ copy, 0x10000000, (int)s.size() };
  g_texts[s] = r; return r;
}
static const char* SafeText(const GmRefString* r);

struct CdKind { int Kind; };
struct YYRValue {
  GmValue v;
  YYRValue() { v.i64 = 0; v.flags = 0; v.kind = GM_UNDEFINED; }
  YYRValue(double d) { v.real = d; v.flags = 0; v.kind = GM_REAL; }
  YYRValue(const std::string& s) { v.ptr = TextRef(s); v.flags = 0; v.kind = GM_STRING; }
  YYRValue(const char* s) : YYRValue(std::string(s ? s : "")) {}
  explicit operator double() const {
    switch (v.kind & 0x00FFFFFF) {
      case GM_REAL: case GM_BOOL: return v.real;
      case GM_INT32: return v.i32;
      case GM_INT64: return (double)v.i64;
      // GameMaker 2023+ hands out instances, objects and other assets as references: the low 32 bits are the plain id,
      // which every function still accepts as a number
      case GM_REF: return (double)(int)(unsigned)(v.i64 & 0xFFFFFFFFull);
      default: return 0;
    }
  }
  operator std::string() const { if ((v.kind & 0x00FFFFFF) != GM_STRING) return std::string(); const char* t = SafeText((const GmRefString*)v.ptr); return t ? std::string(t) : std::string(); }
  template <class T> CdKind As() const { return CdKind{ (int)v.kind }; }
};
struct RValue {}; // only the type argument of As<RValue>() in the shared source

// ---- safe reads (the scan touches memory that may change while the game runs) ----
static bool SafeRead(const void* at, void* out, size_t n) { __try { memcpy(out, at, n); return true; } __except (EXCEPTION_EXECUTE_HANDLER) { return false; } }
static const char* SafeText(const GmRefString* r) { if (!r) return nullptr; GmRefString c; if (!SafeRead(r, &c, sizeof c) || !c.text) return nullptr; char probe; if (!SafeRead(c.text, &probe, 1)) return nullptr; return c.text; }

// ---- the program's code range ----
static unsigned char* g_codeLo = nullptr; static unsigned char* g_codeHi = nullptr; static unsigned char* g_imgLo = nullptr; static unsigned char* g_imgHi = nullptr;
static void FindCode() {
  auto* base = (unsigned char*)GetModuleHandleW(nullptr);
  auto* dos = (IMAGE_DOS_HEADER*)base; auto* nt = (IMAGE_NT_HEADERS*)(base + dos->e_lfanew);
  g_imgLo = base; g_imgHi = base + nt->OptionalHeader.SizeOfImage;
  auto* sec = IMAGE_FIRST_SECTION(nt);
  for (int i = 0; i < nt->FileHeader.NumberOfSections; i++) {
    if (!(sec[i].Characteristics & IMAGE_SCN_MEM_EXECUTE)) continue;
    unsigned char* lo = base + sec[i].VirtualAddress; unsigned char* hi = lo + sec[i].Misc.VirtualSize;
    if (!g_codeLo || lo < g_codeLo) g_codeLo = lo; if (hi > g_codeHi) g_codeHi = hi;
  }
}
static bool InCode(const void* p) { return p >= g_codeLo && p < g_codeHi; }

// A built-in's name: a short ASCII identifier (GameMaker also has names like "@@GlobalScope@@" and "$FMOD").
static bool IdentAt(const char* s, size_t max = 64) {
  char b[64]; size_t n = max < 64 ? max : 64; if (!SafeRead(s, b, n)) { n = 0; for (; n < 64; n++) if (!SafeRead(s + n, b + n, 1)) break; if (!n) return false; }
  size_t i = 0; for (; i < n && b[i]; i++) { char c = b[i]; if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '@' || c == '$')) return false; }
  return i >= 2 && i < n;
}

// ---- the built-in function table ----
typedef void (*GmRoutine)(GmValue* result, void* self, void* other, int argc, GmValue* args);
typedef void* TRoutine;
static std::unordered_map<std::string, GmRoutine> g_fns;
static std::string g_fnLayout = "none";

static bool EntryAt(const unsigned char* e, bool inlineName, std::string& name, GmRoutine& fn) {
  if (inlineName) {
    if (!IdentAt((const char*)e)) return false;
    void* r; if (!SafeRead(e + 64, &r, sizeof r) || !InCode(r)) return false;
    name = (const char*)e; fn = (GmRoutine)r; return true;
  }
  const char* np; void* r; if (!SafeRead(e, &np, sizeof np) || !SafeRead(e + sizeof(void*), &r, sizeof r)) return false;
  if (!InCode(r) || !IdentAt(np)) return false;
  name = np; fn = (GmRoutine)r; return true;
}

// Walks the table both ways from one known entry, with the step that gives the longest run of valid entries.
static bool CollectFrom(const unsigned char* hit, bool inlineName) {
  int best = 0, bestStep = 0;
  for (int step = (int)(2 * sizeof(void*)); step <= 0x60; step += (int)sizeof(void*)) {
    int run = 0; std::string n; GmRoutine f;
    for (int k = 1; k <= 8; k++) { if (EntryAt(hit + (long long)step * k, inlineName, n, f)) run++; else break; }
    for (int k = 1; k <= 8; k++) { if (EntryAt(hit - (long long)step * k, inlineName, n, f)) run++; else break; }
    if (run > best) { best = run; bestStep = step; }
  }
  if (best < 4) return false;
  const unsigned char* first = hit; std::string n; GmRoutine f;
  while (EntryAt(first - bestStep, inlineName, n, f)) first -= bestStep;
  std::unordered_map<std::string, GmRoutine> m;
  for (const unsigned char* e = first; m.size() < 20000 && EntryAt(e, inlineName, n, f); e += bestStep) m.emplace(n, f);
  if (m.size() < 200 || !m.count("variable_instance_get")) return false;
  g_fns.swap(m); g_fnLayout = std::string(inlineName ? "inline" : "pointer") + " step " + std::to_string(bestStep) + " count " + std::to_string(g_fns.size());
  return true;
}

// Raw scans of one memory region, kept free of C++ objects so a page that disappears mid-scan is simply skipped.
static int ScanText(const unsigned char* lo, size_t n, const char* want, size_t wn, const unsigned char** out, int room) {
  int got = 0; __try { for (size_t i = 0; i + wn <= n && got < room; i++) if (lo[i] == (unsigned char)want[0] && memcmp(lo + i, want, wn) == 0) out[got++] = lo + i; } __except (EXCEPTION_EXECUTE_HANDLER) {}
  return got;
}
static int ScanPtr(const unsigned char* lo, size_t n, const void* target, const unsigned char** out, int room) {
  int got = 0; __try { for (size_t i = 0; i + 2 * sizeof(void*) <= n && got < room; i += sizeof(void*)) if (*(const void* const*)(lo + i) == target) out[got++] = lo + i; } __except (EXCEPTION_EXECUTE_HANDLER) {}
  return got;
}
static bool Readable(const MEMORY_BASIC_INFORMATION& m, bool exec) {
  // graphics memory mapped for the GPU (write-combined / uncached) reads at a crawl: a scan over it never finishes
  if (m.State != MEM_COMMIT || (m.Protect & (PAGE_GUARD | PAGE_NOACCESS | PAGE_NOCACHE | PAGE_WRITECOMBINE))) return false;
  DWORD ok = PAGE_READONLY | PAGE_READWRITE | PAGE_WRITECOPY; if (exec) ok |= PAGE_EXECUTE_READ | PAGE_EXECUTE_READWRITE;
  return (m.Protect & ok) != 0;
}

// Finds "variable_instance_get" text in the program, then the table entry that names it.
static bool FindBuiltins() {
  if (!g_codeLo) FindCode();
  static const char want[] = "variable_instance_get";
  const size_t wn = sizeof want; // includes the closing 0, so "variable_instance_get_names" never matches
  const unsigned char* hits[64]; int nh = 0;
  MEMORY_BASIC_INFORMATION mbi;
  for (unsigned char* p = g_imgLo; p < g_imgHi && nh < 64 && VirtualQuery(p, &mbi, sizeof mbi); p = (unsigned char*)mbi.BaseAddress + mbi.RegionSize)
    if (Readable(mbi, true)) nh += ScanText((const unsigned char*)mbi.BaseAddress, mbi.RegionSize, want, wn, hits + nh, 64 - nh);
  // the name kept inside the entry: the runner copies each name into its table when it starts, so the table is in the
  // game's own memory, not the program file (Pizza Tower: 64-byte name, then the routine, 0x50 per entry)
  const unsigned char* heap[64]; int nheap = 0;
  for (unsigned char* p = nullptr; nheap < 64 && VirtualQuery(p, &mbi, sizeof mbi); p = (unsigned char*)mbi.BaseAddress + mbi.RegionSize) {
    if (sizeof(void*) == 8 && (unsigned long long)(size_t)p >= (1ull << 47)) break;
    if (mbi.Type == MEM_PRIVATE && Readable(mbi, false)) nheap += ScanText((const unsigned char*)mbi.BaseAddress, mbi.RegionSize, want, wn, heap + nheap, 64 - nheap);
    if ((size_t)mbi.BaseAddress + mbi.RegionSize < (size_t)mbi.BaseAddress) break;
  }
  for (int i = 0; i < nheap; i++) if (CollectFrom(heap[i], true)) return true;
  for (int i = 0; i < nh; i++) if (CollectFrom(hits[i], true)) return true;
  // the name pointed at by the entry: look for a pointer to the text wherever the game keeps its data
  for (int i = 0; i < nh; i++) {
    for (unsigned char* p = nullptr; VirtualQuery(p, &mbi, sizeof mbi); p = (unsigned char*)mbi.BaseAddress + mbi.RegionSize) {
      if (sizeof(void*) == 8 && (unsigned long long)(size_t)p >= (1ull << 47)) break;
      if (!Readable(mbi, false) || (mbi.Type != MEM_PRIVATE && mbi.Type != MEM_IMAGE)) continue;
      const unsigned char* refs[16]; int nr = ScanPtr((const unsigned char*)mbi.BaseAddress, mbi.RegionSize, hits[i], refs, 16);
      for (int k = 0; k < nr; k++) if (CollectFrom(refs[k], false)) return true;
      if ((size_t)mbi.BaseAddress + mbi.RegionSize < (size_t)mbi.BaseAddress) break;
    }
  }
  return false;
}

static bool GetFunctionByName(const char* fn, TRoutine& r) { auto it = g_fns.find(fn); if (it == g_fns.end()) return false; r = (TRoutine)it->second; return true; }
static bool CallRoutine(GmRoutine f, GmValue* out, int argc, GmValue* args) { __try { f(out, nullptr, nullptr, argc, args); return true; } __except (EXCEPTION_EXECUTE_HANDLER) { return false; } }
// A built-in the runner does not have is never called (same as the toolkit did).
static bool CallBuiltin(YYRValue& out, const char* fn, void*, void*, const std::vector<YYRValue>& args) {
  auto it = g_fns.find(fn); if (it == g_fns.end()) return false;
  std::vector<GmValue> a; a.reserve(args.size()); for (auto& x : args) a.push_back(x.v);
  out = YYRValue();
  return CallRoutine(it->second, &out.v, (int)a.size(), a.empty() ? nullptr : a.data());
}
static bool IsGameYYC() { return false; }
enum { CLR_GREEN = 0 };
static void PrintMessage(int, const char* fmt, ...) { char b[512]; va_list ap; va_start(ap, fmt); vsnprintf(b, sizeof b, fmt, ap); va_end(ap); OutputDebugStringA(b); }
static void PrintError(const char*, int, const char* fmt, ...) { char b[512]; va_list ap; va_start(ap, fmt); vsnprintf(b, sizeof b, fmt, ap); va_end(ap); OutputDebugStringA(b); }
