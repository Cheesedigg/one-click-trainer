// CheeseDigg launcher: starts a 32-bit game suspended and loads the given DLL (YYToolkit Legacy) into it.
// YYToolkit resumes the game itself once it is ready. No game files are changed.
#include <windows.h>
#pragma comment(lib, "user32.lib")
#include <stdio.h>
#include <string>

static std::wstring dirOf(const std::wstring& p) { size_t i = p.find_last_of(L"\\/"); return i == std::wstring::npos ? L"." : p.substr(0, i); }

int wmain(int argc, wchar_t** argv) {
  if (argc < 3) { wprintf(L"Usage: CheeseDiggLauncher.exe <game.exe> <YYToolkit.dll> [steam app id]\n"); return 87; }
  std::wstring exe = argv[1], dll = argv[2];
  if (argc > 3) { SetEnvironmentVariableW(L"SteamAppId", argv[3]); SetEnvironmentVariableW(L"SteamGameId", argv[3]); }
  if (GetFileAttributesW(dll.c_str()) == INVALID_FILE_ATTRIBUTES) { wprintf(L"DLL not found: %s\n", dll.c_str()); return 2; }
  std::wstring cmd = L"\"" + exe + L"\"";
  STARTUPINFOW si = { sizeof(si) }; PROCESS_INFORMATION pi = {};
  std::wstring cwd = dirOf(exe);
  if (!CreateProcessW(exe.c_str(), &cmd[0], 0, 0, FALSE, CREATE_SUSPENDED, 0, cwd.c_str(), &si, &pi)) { wprintf(L"Could not start the game (error %lu).\n", GetLastError()); return 3; }
  BOOL wow = FALSE; IsWow64Process(pi.hProcess, &wow);
  SIZE_T bytes = (dll.size() + 1) * sizeof(wchar_t);
  void* mem = VirtualAllocEx(pi.hProcess, 0, bytes, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
  if (!mem || !WriteProcessMemory(pi.hProcess, mem, dll.c_str(), bytes, 0)) { wprintf(L"Could not prepare the game (error %lu).\n", GetLastError()); TerminateProcess(pi.hProcess, 1); return 4; }
  auto loadLib = (LPTHREAD_START_ROUTINE)GetProcAddress(GetModuleHandleW(L"kernel32.dll"), "LoadLibraryW");
  HANDLE t = CreateRemoteThread(pi.hProcess, 0, 0, loadLib, mem, 0, 0);
  if (!t) { wprintf(L"Could not load the mod loader (error %lu). Is the game 64-bit?\n", GetLastError()); TerminateProcess(pi.hProcess, 1); return 5; }
  WaitForSingleObject(t, 30000);
  DWORD mod = 0; GetExitCodeThread(t, &mod); CloseHandle(t);
  VirtualFreeEx(pi.hProcess, mem, 0, MEM_RELEASE);
  if (!mod) { wprintf(L"The mod loader did not load. Starting the game without mods.\n"); ResumeThread(pi.hThread); return 6; }
  wprintf(L"Mod loader loaded. Watching the game for 60 seconds...\n");
  bool resumed = false;
  for (int i = 0; i < 120; i++) {
    DWORD code = 0;
    if (WaitForSingleObject(pi.hProcess, 500) == WAIT_OBJECT_0) { GetExitCodeProcess(pi.hProcess, &code); wprintf(L"Game closed after %.1f s with code 0x%08lX.\n", i * 0.5, code); return 7; }
    DWORD prev = SuspendThread(pi.hThread);
    if (prev != (DWORD)-1) ResumeThread(pi.hThread);
    if (i == 20 && prev > 0 && !resumed) { wprintf(L"Game still paused after 10 s (count %lu), resuming it.\n", prev); while (ResumeThread(pi.hThread) > 1) {} resumed = true; }
    struct F { DWORD pid; bool vis; } f = { pi.dwProcessId, false };
    EnumWindows([](HWND h, LPARAM p) -> BOOL { auto* f = (F*)p; DWORD pid = 0; GetWindowThreadProcessId(h, &pid); if (pid == f->pid && IsWindowVisible(h)) { wchar_t t[256]; GetWindowTextW(h, t, 256); if (t[0]) { wprintf(L"Window: %s\n", t); f->vis = true; } } return TRUE; }, (LPARAM)&f);
    if (f.vis && i > 4) { wprintf(L"Game started with CheeseDigg (process %lu).\n", pi.dwProcessId); return 0; }
    if (i % 10 == 0) wprintf(L"  %.0f s: running, paused count %lu\n", i * 0.5, prev == (DWORD)-1 ? 99 : prev);
  }
  wprintf(L"Game is running but no window appeared after 60 s.\n");
  CloseHandle(pi.hThread); CloseHandle(pi.hProcess);
  return 0;
}
