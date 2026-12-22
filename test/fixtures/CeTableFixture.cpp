// Tiny controlled test process for the CE table runtime (no CRT). Keeps known values behind a pointer chain like a game:
//   g_root (global in the exe) -> Holder (+0x10) -> Stats { int gold @0; float health @4; double speed @8;
//                                                          long long big @16; unsigned char level @24 }
// The "game" spends 1 gold every 100 ms (to test freeze), prints "pid=<hex> root=<hex module offset>" and runs 120 s.
#include <windows.h>
extern "C" int _fltused = 0; // no CRT: floating point marker
struct Stats { int gold; float health; double speed; long long big; unsigned char level; };
struct Holder { char pad[0x10]; Stats* stats; };
Holder* volatile g_root = 0;
// 0.10.530 code-patch test: g_ammo is spent by its own function (sub 7); a script cheat NOPs that instruction.
volatile int g_ammo = 1000000;
__declspec(noinline) void spend(volatile int* p) { *p -= 7; }
// 0.10.531: an exported C++ function (mangled name ?Heal@Character@GAME@@...) like Grim Dawn's Game.dll exports, so tables can
// name it ("CeTableFixture64.GAME::Character::Heal+N"). It spends 3 "mana" per call.
volatile int g_mana = 1000000;
namespace GAME { struct Character { static __declspec(dllexport) __declspec(noinline) void Heal(volatile int* p); }; }
void GAME::Character::Heal(volatile int* p) { *p -= 3; }
// 0.10.542 auto-repair test: a named function that reads a field of a big object. In this "game version" speed is at
// +0x5018 and maxSpeed right after it (+0x501C); a table written for the "old version" expects +0x4708 / +0x470C.
struct PlayerData { char pad[0x5018]; int speed; int maxSpeed; };
PlayerData* volatile g_player = 0;
volatile int g_seenSpeed = 0;
// 0.10.544: CapAttackSpeed exists in the "game" but nothing ever calls it (like Grim Dawn's old run-speed function after
// the game switched to a new one): a script hooked there is switched on but never used.
namespace GAME { struct Player { static __declspec(dllexport) __declspec(noinline) int CapRunSpeed(PlayerData* p); static __declspec(dllexport) __declspec(noinline) int CapAttackSpeed(PlayerData* p); }; }
int GAME::Player::CapRunSpeed(PlayerData* p) { return p->speed; }
int GAME::Player::CapAttackSpeed(PlayerData* p) { return p->speed; }
static void out(const char* s) { DWORD w; WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), s, lstrlenA(s), &w, 0); }
static void hex(SIZE_T v) { char b[20]; int i = 19; b[i] = 0; do { int d = (int)(v & 15); b[--i] = (char)(d < 10 ? '0' + d : 'a' + d - 10); v >>= 4; } while (v && i > 0); out(b + i); }
int mainCRTStartup() {
  Holder* h = (Holder*)VirtualAlloc(0, 4096, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
  Stats* s = (Stats*)VirtualAlloc(0, 4096, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
  s->gold = 100000; s->health = 50.5f; s->speed = 1.25; s->big = 123456789012LL; s->level = 7;
  h->stats = s; g_root = h;
  PlayerData* pl = (PlayerData*)VirtualAlloc(0, 0x6000, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE); pl->speed = 300; pl->maxSpeed = 600; g_player = pl;
  out("pid="); hex(GetCurrentProcessId()); out(" root="); hex((SIZE_T)((char*)&g_root - (char*)GetModuleHandleW(0))); out(" ammo="); hex((SIZE_T)((char*)&g_ammo - (char*)GetModuleHandleW(0))); out(" mana="); hex((SIZE_T)((char*)&g_mana - (char*)GetModuleHandleW(0))); out(" player="); hex((SIZE_T)((char*)&g_player - (char*)GetModuleHandleW(0))); out("\n");
  for (int i = 0; i < 1200; i++) { Sleep(100); if (s->gold > 0) s->gold -= 1; spend(&g_ammo); GAME::Character::Heal(&g_mana); g_seenSpeed = GAME::Player::CapRunSpeed(pl); }
  ExitProcess(0);
}
