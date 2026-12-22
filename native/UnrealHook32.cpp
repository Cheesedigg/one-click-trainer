// CheeseDigg 32-bit game action helper (v0.10.693). The Unreal bridge is a 64-bit program and Windows only lets a program
// connect a hook DLL of its own size, so for 32-bit games the bridge starts this tiny 32-bit program. It loads the 32-bit
// UnrealGameThread.dll from its own folder, connects its message hook to ONE thread (the game window's thread, given by the
// bridge), prints "ready", and disconnects as soon as the bridge closes its input. It does nothing else.
// Usage: UnrealHook32.exe <thread id>
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
int wmain(int argc, wchar_t** argv) {
  if (argc != 2) { printf("error usage\n"); return 2; }
  DWORD thread = (DWORD)wcstoul(argv[1], 0, 10); if (!thread) { printf("error thread\n"); return 2; }
  wchar_t path[MAX_PATH]; DWORD n = GetModuleFileNameW(0, path, MAX_PATH); if (!n || n >= MAX_PATH) { printf("error path\n"); return 3; }
  wchar_t* slash = wcsrchr(path, L'\\'); if (!slash) { printf("error path\n"); return 3; }
  wcscpy_s(slash + 1, MAX_PATH - (slash + 1 - path), L"x86\\UnrealGameThread.dll");
  HMODULE dll = LoadLibraryW(path); if (!dll) { printf("error load %lu\n", GetLastError()); return 4; }
  HOOKPROC proc = (HOOKPROC)GetProcAddress(dll, "CheeseDiggUnrealHook"); if (!proc) { printf("error damaged\n"); return 5; }
  HHOOK hook = SetWindowsHookExW(WH_GETMESSAGE, proc, dll, thread); if (!hook) { printf("error hook %lu\n", GetLastError()); return 6; }
  printf("ready\n"); fflush(stdout);
  char line[64]; while (fgets(line, sizeof line, stdin)) { }
  UnhookWindowsHookEx(hook); FreeLibrary(dll); return 0;
}
