// Generic Unreal game actions (v0.10.612): runs ONE game function that takes no arguments, on the game's own thread.
// The bridge loads this DLL into the game with a message hook on the game window's
// thread, fills a shared page, and posts one message. The hook only acts on that message, only on the thread named
// "GameThread", and only when every value the bridge checked (object class, function, no parameters, ProcessEvent in the
// object's own vtable) is still the same. Nothing else is read or changed; the hook does nothing for every other message.
#ifdef _WIN64
typedef unsigned long long PTRSZ; typedef long long SPTR;
#else
typedef unsigned long PTRSZ; typedef long SPTR; /* v0.10.693: the same helper built for 32-bit games */
#endif
typedef unsigned long DWORD; typedef unsigned int UINT; typedef PTRSZ WPARAM; typedef SPTR LPARAM; typedef SPTR LRESULT; typedef PTRSZ SIZE_T;
typedef void* HANDLE; typedef void* HINSTANCE; typedef unsigned char BYTE; typedef wchar_t* PWSTR;
struct POINT {long x,y;}; struct MSG {void* hwnd;UINT message;WPARAM wParam;LPARAM lParam;DWORD time;POINT pt;DWORD lPrivate;};
#define API extern "C" __declspec(dllimport)
API UINT __stdcall RegisterWindowMessageW(const wchar_t*); API DWORD __stdcall GetCurrentProcessId(); API DWORD __stdcall GetCurrentThreadId(); API HANDLE __stdcall GetCurrentThread(); API long __stdcall GetThreadDescription(HANDLE,PWSTR*); API HANDLE __stdcall LocalFree(HANDLE); API HANDLE __stdcall OpenFileMappingW(DWORD,int,const wchar_t*); API void* __stdcall MapViewOfFile(HANDLE,DWORD,DWORD,DWORD,SIZE_T); API int __stdcall UnmapViewOfFile(const void*); API int __stdcall CloseHandle(HANDLE); API LRESULT __stdcall CallNextHookEx(HANDLE,int,WPARAM,LPARAM); API int __stdcall DisableThreadLibraryCalls(HINSTANCE);
API HANDLE __stdcall GetCurrentProcess(); API int __stdcall ReadProcessMemory(HANDLE,const void*,void*,SIZE_T,SIZE_T*); API HANDLE __stdcall GetModuleHandleW(const wchar_t*); API unsigned long long __stdcall GetTickCount64();
extern "C" long _InterlockedCompareExchange(long volatile*,long,long); extern "C" long _InterlockedExchange(long volatile*,long);
#pragma intrinsic(_InterlockedCompareExchange)
#pragma intrinsic(_InterlockedExchange)
typedef unsigned long long U64;
static bool Read(U64 address,void* data,SIZE_T size){SIZE_T got=0;return address>65536&&ReadProcessMemory(GetCurrentProcess(),(void*)(PTRSZ)address,data,size,&got)&&got==size;}
// pointers and guard values are pointer-sized (4 bytes in 32-bit games)
static bool Equal(U64 address,U64 expected){PTRSZ v=0;return Read(address,&v,sizeof(PTRSZ))&&(U64)v==expected;}
// page layout: 0 magic 'CDUC', 4 nonce, 8 state (1 armed, 2 running, 3 done), 12 version 1, 16 thread id,
// 24 object, 32 function, 40 game base, 48 ProcessEvent (absolute), 56 vtable index, 60 result, 61 failed guard,
// 64 deadline (GetTickCount64), 72 guard count, 80.. guards {address, expected} x 8, 256..511 parameters (zero),
// 512.. thread description (diagnostics, 32 wide chars)
static void Dispatch(BYTE* b){
 U64 obj=*(U64*)(b+24),fn=*(U64*)(b+32),base=*(U64*)(b+40),pe=*(U64*)(b+48),deadline=*(U64*)(b+64);DWORD idx=*(DWORD*)(b+56),count=*(DWORD*)(b+72);
 DWORD version=*(DWORD*)(b+12);
#ifndef _WIN64
 if(version!=3){b[60]=250;return;} /* 32-bit: only Unreal Engine 3 games */
#endif
 if((version<1||version>3)||base!=(U64)(PTRSZ)GetModuleHandleW(0)){b[60]=250;return;}
 if(GetTickCount64()>deadline){b[60]=251;return;}
 // The hook only runs on the thread that owns the game window. Unreal 5 names it "GameThread"; Unreal 4 games often leave
 // the main (window = game) thread unnamed. Any other name (render or worker threads) is refused.
 PWSTR desc=0;bool gameThread=false;if(GetThreadDescription(GetCurrentThread(),&desc)>=0&&desc){const wchar_t* expected=L"GameThread";int i=0;while(expected[i]&&desc[i]==expected[i])i++;gameThread=(expected[i]==0&&desc[i]==0)||desc[0]==0;for(int k=0;k<31&&desc[k];k++)*(wchar_t*)(b+512+k*2)=desc[k];LocalFree(desc);}
 if(!gameThread){b[60]=252;return;}
 if(count>8){b[60]=253;return;}
 for(DWORD i=0;i<count;i++)if(!Equal(*(U64*)(b+80+i*16),*(U64*)(b+88+i*16))){b[60]=253;b[61]=(BYTE)i;return;}
 PTRSZ vt=0;if(idx>400||pe<base||!Read(obj,&vt,sizeof(PTRSZ))||!Equal((U64)vt+(U64)(idx*(DWORD)sizeof(PTRSZ)),pe)){b[60]=254;return;}
 /* v0.10.636 version 2: inputs prepared by the bridge from the function's own description (item, amount, switches) */if(version!=2){volatile BYTE* z=b+256;for(int i=0;i<256;i++)z[i]=0;}
 /* v0.10.692 version 3: Unreal Engine 3 ProcessEvent(function, parameters, result) - the result pointer is always empty */
 if(version==3){
#ifdef _WIN64
  typedef void (*Event3)(void*,void*,void*,void*);((Event3)(PTRSZ)pe)((void*)(PTRSZ)obj,(void*)(PTRSZ)fn,b+256,(void*)0);
#else
  /* 32-bit member call (this in ECX, the rest on the stack, cleaned by the callee) = __fastcall with an unused EDX */
  typedef void (__fastcall *Event3)(void*,void*,void*,void*,void*);((Event3)(PTRSZ)pe)((void*)(PTRSZ)obj,(void*)0,(void*)(PTRSZ)fn,b+256,(void*)0);
#endif
  b[60]=1;return;}
 typedef void (*Event)(void*,void*,void*);((Event)(PTRSZ)pe)((void*)(PTRSZ)obj,(void*)(PTRSZ)fn,b+256);b[60]=1;
}
extern "C" __declspec(dllexport) LRESULT __stdcall CheeseDiggUnrealHook(int code,WPARAM w,LPARAM l){
 if(code>=0&&w==1){MSG* msg=(MSG*)l;if(msg&&msg->message==RegisterWindowMessageW(L"CheeseDigg.UnrealCall.v1")){
 wchar_t name[96];const wchar_t* prefix=L"Local\\CheeseDigg.UnrealCall.";int p=0;do{name[p]=prefix[p];}while(prefix[p++]);DWORD pid=GetCurrentProcessId();wchar_t digits[12];int n=0;do{digits[n++]=L'0'+pid%10;pid/=10;}while(pid);int k=0;while(name[k])k++;while(n)name[k++]=digits[--n];name[k]=0;
 HANDLE map=OpenFileMappingW(0xf001f,0,name);if(map){BYTE* bytes=(BYTE*)MapViewOfFile(map,0xf001f,0,0,4096);if(bytes){if(*(DWORD*)bytes==0x43554443&&*(DWORD*)(bytes+4)==(DWORD)msg->wParam&&_InterlockedCompareExchange((long*)(bytes+8),2,1)==1){*(DWORD*)(bytes+16)=GetCurrentThreadId();Dispatch(bytes);_InterlockedExchange((long*)(bytes+8),3);}UnmapViewOfFile(bytes);}CloseHandle(map);}
 }}return CallNextHookEx(0,code,w,l);
}
extern "C" int __stdcall DllMain(HINSTANCE h,DWORD reason,void*){if(reason==1)DisableThreadLibraryCalls(h);return 1;}
extern "C" { int _fltused = 0; }
