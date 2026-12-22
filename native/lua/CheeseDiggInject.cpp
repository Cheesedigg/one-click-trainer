// CheeseDiggInject: loads one CheeseDigg DLL into a running game process (same bitness as this program).
// Usage: CheeseDiggInject.exe <pid> <full path of dll>
// Exit codes: 0 loaded (or already loaded), 2 bad arguments / dll missing, 3 cannot open the game, 4 other bitness,
//             5 cannot prepare, 6 the DLL did not load. No game files are changed.
#include <windows.h>
#include <tlhelp32.h>
#include <cstdio>
#include <cwchar>
#include <string>

static bool AlreadyLoaded(DWORD pid, const std::wstring& dll) {
  HANDLE s = CreateToolhelp32Snapshot(TH32CS_SNAPMODULE | TH32CS_SNAPMODULE32, pid); if (s == INVALID_HANDLE_VALUE) return false;
  MODULEENTRY32W me = { sizeof me }; bool found = false;
  for (BOOL ok = Module32FirstW(s, &me); ok; ok = Module32NextW(s, &me)) if (_wcsicmp(me.szExePath, dll.c_str()) == 0) { found = true; break; }
  CloseHandle(s); return found;
}

int wmain(int argc, wchar_t** argv) {
  if (argc < 3) { wprintf(L"Usage: CheeseDiggInject.exe <pid> <dll>\n"); return 2; }
  DWORD pid = wcstoul(argv[1], nullptr, 10); wchar_t full[MAX_PATH]; if (!GetFullPathNameW(argv[2], MAX_PATH, full, nullptr)) return 2;
  std::wstring dll = full;
  if (!pid || GetFileAttributesW(dll.c_str()) == INVALID_FILE_ATTRIBUTES) { wprintf(L"DLL not found\n"); return 2; }
  HANDLE p = OpenProcess(PROCESS_CREATE_THREAD | PROCESS_VM_OPERATION | PROCESS_VM_WRITE | PROCESS_VM_READ | PROCESS_QUERY_INFORMATION, FALSE, pid);
  if (!p) { wprintf(L"Cannot open the game (error %lu)\n", GetLastError()); return 3; }
  BOOL me = FALSE, it = FALSE; IsWow64Process(GetCurrentProcess(), &me); IsWow64Process(p, &it);
  if (me != it) { wprintf(L"The game has another bitness\n"); CloseHandle(p); return 4; }
  if (AlreadyLoaded(pid, dll)) { wprintf(L"Already loaded\n"); CloseHandle(p); return 0; }
  SIZE_T bytes = (dll.size() + 1) * sizeof(wchar_t);
  void* mem = VirtualAllocEx(p, nullptr, bytes, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
  if (!mem || !WriteProcessMemory(p, mem, dll.c_str(), bytes, nullptr)) { wprintf(L"Cannot prepare (error %lu)\n", GetLastError()); CloseHandle(p); return 5; }
  auto loadLib = (LPTHREAD_START_ROUTINE)GetProcAddress(GetModuleHandleW(L"kernel32.dll"), "LoadLibraryW");
  HANDLE t = CreateRemoteThread(p, nullptr, 0, loadLib, mem, 0, nullptr);
  if (!t) { wprintf(L"Cannot start the loader (error %lu)\n", GetLastError()); VirtualFreeEx(p, mem, 0, MEM_RELEASE); CloseHandle(p); return 5; }
  WaitForSingleObject(t, 15000); CloseHandle(t);
  VirtualFreeEx(p, mem, 0, MEM_RELEASE);
  bool ok = AlreadyLoaded(pid, dll); CloseHandle(p);
  wprintf(ok ? L"Loaded\n" : L"The DLL did not load\n");
  return ok ? 0 : 6;
}
