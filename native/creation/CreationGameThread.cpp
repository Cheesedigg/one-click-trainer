// CheeseDigg Bethesda console, game-thread runner (first-party, 0.10.758).
// Fallout 4's console runs a command at once inside its menu function (Skyrim queues it instead), so the bridge must
// call it on the game's own window thread. Same model as UnrealGameThread.cpp: the bridge loads this DLL into the game
// with a message hook on the game window's thread, fills a shared page and posts one message. On that message only, the
// hook runs the bridge's prepared batch once (a short routine the bridge wrote into the game, which calls the console's
// own handler for each line). Every other message is passed on untouched.
typedef unsigned long long PTRSZ; typedef long long SPTR;
typedef unsigned long DWORD; typedef unsigned int UINT; typedef PTRSZ WPARAM; typedef SPTR LPARAM; typedef SPTR LRESULT; typedef PTRSZ SIZE_T;
typedef void* HANDLE; typedef void* HINSTANCE; typedef unsigned char BYTE;
struct POINT {long x,y;}; struct MSG {void* hwnd;UINT message;WPARAM wParam;LPARAM lParam;DWORD time;POINT pt;DWORD lPrivate;};
struct MBI {void* BaseAddress;void* AllocationBase;DWORD AllocationProtect;unsigned short PartitionId;SIZE_T RegionSize;DWORD State;DWORD Protect;DWORD Type;};
#define API extern "C" __declspec(dllimport)
API UINT __stdcall RegisterWindowMessageW(const wchar_t*); API DWORD __stdcall GetCurrentProcessId(); API DWORD __stdcall GetCurrentThreadId(); API HANDLE __stdcall OpenFileMappingW(DWORD,int,const wchar_t*); API void* __stdcall MapViewOfFile(HANDLE,DWORD,DWORD,DWORD,SIZE_T); API int __stdcall UnmapViewOfFile(const void*); API int __stdcall CloseHandle(HANDLE); API LRESULT __stdcall CallNextHookEx(HANDLE,int,WPARAM,LPARAM); API int __stdcall DisableThreadLibraryCalls(HINSTANCE);
API HANDLE __stdcall GetModuleHandleW(const wchar_t*); API unsigned long long __stdcall GetTickCount64(); API SIZE_T __stdcall VirtualQuery(const void*,MBI*,SIZE_T);
extern "C" long _InterlockedCompareExchange(long volatile*,long,long); extern "C" long _InterlockedExchange(long volatile*,long);
#pragma intrinsic(_InterlockedCompareExchange)
#pragma intrinsic(_InterlockedExchange)
typedef unsigned long long U64;
// page layout: 0 magic 'CDCC', 4 nonce, 8 state (1 armed, 2 running, 3 done), 12 version 1, 16 thread id,
// 24 game base, 32 routine, 40 routine data, 48 deadline (GetTickCount64), 56 result (1 ran, 250 other game, 251 late, 252 bad routine)
static bool Private(U64 a,DWORD want){MBI m;if(!VirtualQuery((void*)(PTRSZ)a,&m,sizeof(m)))return false;return m.State==0x1000&&m.Type==0x20000&&(m.Protect&want)!=0;}
static void Dispatch(BYTE* b){
 U64 base=*(U64*)(b+24),routine=*(U64*)(b+32),data=*(U64*)(b+40),deadline=*(U64*)(b+48);
 if(*(DWORD*)(b+12)!=1||base!=(U64)(PTRSZ)GetModuleHandleW(0)){b[56]=250;return;}
 if(GetTickCount64()>deadline){b[56]=251;return;}
 // the routine and its data are the bridge's own private allocations in the game (never game code or a file)
 if(!Private(routine,0x10|0x20|0x40)||!Private(data,0x04)){b[56]=252;return;}
 typedef int (*Routine)(void*);((Routine)(PTRSZ)routine)((void*)(PTRSZ)data);b[56]=1;
}
extern "C" __declspec(dllexport) LRESULT __stdcall CheeseDiggCreationHook(int code,WPARAM w,LPARAM l){
 static UINT callMsg=0;if(code>=0&&w==1){if(!callMsg)callMsg=RegisterWindowMessageW(L"CheeseDigg.CreationCall.v1");MSG* msg=(MSG*)l;if(msg&&callMsg&&msg->message==callMsg){
 wchar_t name[96];const wchar_t* prefix=L"Local\\CheeseDigg.CreationCall.";int p=0;do{name[p]=prefix[p];}while(prefix[p++]);DWORD pid=GetCurrentProcessId();wchar_t digits[12];int n=0;do{digits[n++]=L'0'+pid%10;pid/=10;}while(pid);int k=0;while(name[k])k++;while(n)name[k++]=digits[--n];name[k]=0;
 HANDLE map=OpenFileMappingW(0xf001f,0,name);if(map){BYTE* bytes=(BYTE*)MapViewOfFile(map,0xf001f,0,0,4096);if(bytes){if(*(DWORD*)bytes==0x43434443&&*(DWORD*)(bytes+4)==(DWORD)msg->wParam&&_InterlockedCompareExchange((long*)(bytes+8),2,1)==1){*(DWORD*)(bytes+16)=GetCurrentThreadId();Dispatch(bytes);_InterlockedExchange((long*)(bytes+8),3);}UnmapViewOfFile(bytes);}CloseHandle(map);}
 }}return CallNextHookEx(0,code,w,l);
}
extern "C" int __stdcall DllMain(HINSTANCE h,DWORD reason,void*){if(reason==1)DisableThreadLibraryCalls(h);return 1;}
extern "C" { int _fltused = 0; }
