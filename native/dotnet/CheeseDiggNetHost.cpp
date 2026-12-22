// CheeseDigg .NET Framework loader (2026-12-03). First-party. Loaded into a running .NET Framework 4 game with
// CheeseDiggInject.exe (LoadLibraryW). It starts one thread (never work inside DllMain) that asks the game's own CLR,
// through the official hosting API (ICLRMetaHost / ICLRRuntimeHost), to run CheeseDiggNet.Bridge.Start in the game's
// default AppDomain. The managed bridge (CheeseDiggNet.dll, .NET Framework build) lies next to this DLL in the "fx" folder.
// Nothing else is loaded, no game code is changed. Errors are written to %TEMP%\cheesedigg-net-<pid>.port as "ERR <reason>".
#include <windows.h>
#include <metahost.h>
#pragma comment(lib, "mscoree.lib")

static HMODULE self;

static void report(const wchar_t* text) {
  wchar_t tmp[MAX_PATH], file[MAX_PATH];
  if (!GetTempPathW(MAX_PATH, tmp)) return;
  wsprintfW(file, L"%scheesedigg-net-%lu.port", tmp, GetCurrentProcessId());
  HANDLE h = CreateFileW(file, GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (h == INVALID_HANDLE_VALUE) return;
  char buf[128]; int n = WideCharToMultiByte(CP_UTF8, 0, text, -1, buf, sizeof buf, nullptr, nullptr);
  DWORD w; if (n > 1) WriteFile(h, buf, n - 1, &w, nullptr);
  CloseHandle(h);
}

static DWORD WINAPI start(void*) {
  wchar_t dll[MAX_PATH];
  DWORD len = GetModuleFileNameW(self, dll, MAX_PATH);
  if (!len || len >= MAX_PATH) { report(L"ERR path"); return 1; }
  wchar_t* slash = wcsrchr(dll, L'\\'); if (!slash) { report(L"ERR path"); return 1; }
  *(slash + 1) = 0;
  // ..\fx\current.txt names the bridge file of this CheeseDigg version (CheeseDiggNet-<hash>.dll), so a newer version
  // can be loaded into a game that still holds an older one
  wchar_t cur[MAX_PATH]; lstrcpyW(cur, dll); if (wcslen(cur) + 20 >= MAX_PATH) { report(L"ERR path"); return 1; }
  lstrcatW(cur, L"..\\fx\\current.txt");
  char name[80] = {0}; DWORD got = 0;
  HANDLE h = CreateFileW(cur, GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, 0, nullptr);
  if (h == INVALID_HANDLE_VALUE) { report(L"ERR no-bridge"); return 1; }
  ReadFile(h, name, sizeof name - 1, &got, nullptr); CloseHandle(h);
  while (got && (name[got - 1] == '\r' || name[got - 1] == '\n' || name[got - 1] == ' ')) name[--got] = 0;
  // only CheeseDiggNet-<hex>.dll
  if (got < 19 || got > 40 || memcmp(name, "CheeseDiggNet-", 14) != 0 || lstrcmpiA(name + got - 4, ".dll") != 0) { report(L"ERR no-bridge"); return 1; }
  for (DWORD i = 14; i < got - 4; i++) { char ch = name[i]; if (!((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f'))) { report(L"ERR no-bridge"); return 1; } }
  wchar_t wname[80]; MultiByteToWideChar(CP_ACP, 0, name, -1, wname, 80);
  if (wcslen(dll) + 8 + wcslen(wname) >= MAX_PATH) { report(L"ERR path"); return 1; }
  lstrcatW(dll, L"..\\fx\\"); lstrcatW(dll, wname);

  ICLRMetaHost* meta = nullptr; ICLRRuntimeInfo* info = nullptr; ICLRRuntimeHost* host = nullptr;
  if (FAILED(CLRCreateInstance(CLSID_CLRMetaHost, IID_PPV_ARGS(&meta)))) { report(L"ERR no-clr"); return 1; }
  // the game's own (already loaded) runtime: never start a second one. Right after the game starts its runtime may
  // not be up yet: look again every half second for up to a minute.
  HRESULT hr = S_OK;
  for (int tries = 0; tries < 120 && !info; tries++) {
  if (tries) Sleep(500);
  IEnumUnknown* loaded = nullptr; hr = meta->EnumerateLoadedRuntimes(GetCurrentProcess(), &loaded);
  if (SUCCEEDED(hr) && loaded) {
    IUnknown* u = nullptr; ULONG got = 0;
    while (loaded->Next(1, &u, &got) == S_OK && got == 1) {
      ICLRRuntimeInfo* ri = nullptr;
      if (SUCCEEDED(u->QueryInterface(IID_PPV_ARGS(&ri)))) {
        wchar_t ver[64]; DWORD vl = 64;
        if (SUCCEEDED(ri->GetVersionString(ver, &vl)) && ver[0] == L'v' && ver[1] == L'4') { info = ri; u->Release(); break; }
        ri->Release();
      }
      u->Release();
    }
    loaded->Release();
  }
  }
  if (!info) { meta->Release(); report(L"ERR no-clr4"); return 1; }
  hr = info->GetInterface(CLSID_CLRRuntimeHost, IID_PPV_ARGS(&host));
  if (FAILED(hr) || !host) { info->Release(); meta->Release(); report(L"ERR no-host"); return 1; }
  DWORD ret = 0;
  hr = host->ExecuteInDefaultAppDomain(dll, L"CheeseDiggNet.Bridge", L"Start", L"fx", &ret);
  if (FAILED(hr)) { wchar_t m[48]; wsprintfW(m, L"ERR load-%08lx", (unsigned long)hr); report(m); }
  host->Release(); info->Release(); meta->Release();
  return 0;
}

BOOL WINAPI DllMain(HINSTANCE h, DWORD reason, LPVOID) {
  if (reason == DLL_PROCESS_ATTACH) {
    self = h; DisableThreadLibraryCalls(h);
    HANDLE t = CreateThread(nullptr, 0, start, nullptr, 0, nullptr);
    if (t) CloseHandle(t);
  }
  return TRUE;
}
