// Generic Unity field helper (Mono and IL2CPP). Runs on the game's window thread, driven by targets the bridge
// defines from a game's definition: a static field, or a field reached from a static singleton (Player.main.x.y).
// Only registered control fields are written. Singleton and read-only gameplay getters (position, energy, sprint)
// are used for discovery and observation. Control-field changes are remembered and restored.
typedef unsigned long DWORD;typedef unsigned int UINT;typedef unsigned long long U64;typedef long long I64;
#if defined(_M_IX86)
typedef unsigned long WPARAM;typedef long LPARAM;typedef long LRESULT;typedef unsigned long UPTR;
#else
typedef U64 WPARAM;typedef I64 LPARAM;typedef I64 LRESULT;typedef U64 UPTR;
#endif
typedef void* HANDLE;typedef void* HINSTANCE;typedef unsigned char BYTE;
// Managed arrays (Mono and IL2CPP): header = 2 pointers, then bounds pointer, then length, then the elements.
// 64-bit games: length at +0x18 (64-bit), elements at +0x20. 32-bit games: length at +0x0C (32-bit), elements at +0x10.
#if defined(_M_IX86)
#define MV_ARRLEN(a) ((U64)*(DWORD*)((BYTE*)(a)+0x0C))
#define MV_ARRDATA(a) ((BYTE*)(a)+0x10)
#else
#define MV_ARRLEN(a) (*(U64*)((BYTE*)(a)+0x18))
#define MV_ARRDATA(a) ((BYTE*)(a)+0x20)
#endif
#ifdef MV_TRACE
extern "C" __declspec(dllimport) void* __stdcall CreateFileA(const char*,DWORD,DWORD,void*,DWORD,DWORD,void*);extern "C" __declspec(dllimport) int __stdcall WriteFile(void*,const void*,DWORD,DWORD*,void*);extern "C" __declspec(dllimport) DWORD __stdcall GetTempPathA(DWORD,char*);extern "C" __declspec(dllimport) int __stdcall CloseHandle(void*);
static void Trace(const char*s,long long n=-1){char p[300];DWORD k=GetTempPathA(260,p);const char*f="cheesedigg-unity-trace.txt";for(int i=0;f[i];i++)p[k++]=f[i];p[k]=0;char line[200];int j=0;while(s[j]&&j<150){line[j]=s[j];j++;}if(n!=-1){line[j++]=' ';char d[24];int c=0;bool neg=n<0;unsigned long long u=neg?(unsigned long long)(-n):(unsigned long long)n;do{d[c++]=(char)('0'+u%10);u/=10;}while(u);if(neg)line[j++]='-';while(c)line[j++]=d[--c];}line[j++]='\r';line[j++]='\n';void*h=CreateFileA(p,4,3,0,4,0x80,0);if(h!=(void*)-1){DWORD w;WriteFile(h,line,j,&w,0);CloseHandle(h);}}
#define TRACE(...) Trace(__VA_ARGS__)
#else
#define TRACE(...) ((void)0)
#endif
extern "C" void* __cdecl memset(void*destination,int value,UPTR count){volatile BYTE*out=(volatile BYTE*)destination;for(UPTR i=0;i<count;i++)out[i]=(BYTE)value;return destination;}
extern "C" void* __cdecl memcpy(void*destination,const void*source,UPTR count){volatile BYTE*out=(volatile BYTE*)destination;const BYTE*in=(const BYTE*)source;for(UPTR i=0;i<count;i++)out[i]=in[i];return destination;}
struct POINT{long x,y;};struct MSG{void* hwnd;UINT message;WPARAM wParam;LPARAM lParam;DWORD time;POINT pt;DWORD priv;};
#define API extern "C" __declspec(dllimport)
API void __stdcall RaiseException(DWORD,DWORD,DWORD,const UPTR*);
API void* __stdcall GetProcAddress(HANDLE,const char*);API HANDLE __stdcall GetModuleHandleW(const wchar_t*);API DWORD __stdcall GetCurrentProcessId();API U64 __stdcall GetTickCount64();API UINT __stdcall RegisterWindowMessageW(const wchar_t*);API HANDLE __stdcall OpenFileMappingW(DWORD,int,const wchar_t*);API void* __stdcall MapViewOfFile(HANDLE,DWORD,DWORD,DWORD,UPTR);API int __stdcall UnmapViewOfFile(const void*);API int __stdcall CloseHandle(HANDLE);API LRESULT __stdcall CallNextHookEx(HANDLE,int,WPARAM,LPARAM);API int __stdcall DisableThreadLibraryCalls(HINSTANCE);API UPTR __stdcall SetTimer(void*,UPTR,UINT,void*);API int __stdcall GetModuleHandleExW(DWORD,const wchar_t*,HANDLE*);
extern "C" long _InterlockedCompareExchange(long volatile*,long,long);extern "C" long _InterlockedExchange(long volatile*,long);
#pragma intrinsic(_InterlockedCompareExchange)
#pragma intrinsic(_InterlockedExchange)
bool Eq(const char*a,const char*b){if(!a||!b)return false;for(int i=0;i<250;i++){if(a[i]!=b[i])return false;if(!a[i])return true;}return false;}
// Assembly names may come back with or without ".dll".
bool EqImage(const char*a,const char*b){if(!a||!b)return false;int i=0;for(;i<250&&a[i]&&a[i]==b[i];i++);if(!a[i]&&!b[i])return true;const char*rest=a[i]?a+i:b+i;return (a[i]==0||b[i]==0)&&Eq(rest,".dll");}
void Copy(char*out,const char*in,int n){int i=0;for(;in&&in[i]&&i<n-1;i++)out[i]=in[i];out[i]=0;}

// Both runtimes expose the same shape of API; only static field access differs (Mono needs the class vtable).
enum{MONO=1,IL2CPP=2};
struct Rt{int kind;void*domain;
 void*(*root)();void*(*threadCurrent)();void*(*attach)(void*);void*(*image)(void*);const char*(*imageName)(void*);void*(*klass)(void*,const char*,const char*);void*(*field)(void*,const char*);void*(*fieldType)(void*);int(*fieldFlags)(void*);int(*typeKind)(void*);void*(*objectClass)(void*);void*(*parent)(void*);U64(*rootObject)(void*,int);void*(*target)(U64);void(*unroot)(U64);DWORD(*monoRootObject)(void*,int);void*(*monoTarget)(DWORD);void(*monoUnroot)(DWORD);void(*get)(void*,void*,void*);void(*set)(void*,void*,void*);
 void(*monoForeach)(void(*)(void*,void*),void*);void*(*monoVtable)(void*,void*);void(*monoStaticGet)(void*,void*,void*);void(*monoStaticSet)(void*,void*,void*);
 void**(*il2Assemblies)(void*,U64*);void(*il2StaticGet)(void*,void*);void(*il2StaticSet)(void*,void*);
 void*(*elementClass)(void*);int(*isValueType)(void*);void*(*classFromType)(void*);void*(*enumBase)(void*);void*(*method)(void*,const char*,int);void*(*invoke)(void*,void*,void**,void**);void*(*classType)(void*);void*(*typeObject1)(void*);void*(*typeObject2)(void*,void*);
 void*(*methods)(void*,void**);const char*(*methodName)(void*);DWORD(*methodFlags)(void*,DWORD*);DWORD(*paramCount)(void*);void*(*param)(void*,DWORD);
 int(*fieldOffset)(void*);void*(*monoNew2)(void*,int);void*(*monoTarget2)(void*);void(*monoFree2)(void*);void*(*unbox)(void*);void*(*monoSignature)(void*);DWORD(*monoParamCount)(void*);void*(*monoParam)(void*,void**);
}m;
void* images[512];int imageCount=0;
void AddImage(void*assembly,void*){if(imageCount<512){void*i=m.image(assembly);if(i)images[imageCount++]=i;}}
// Every request can run on a new game thread. Mono (and IL2CPP) need each thread registered before their API is used;
// an unregistered thread can read fields but crashes when writing on newer Mono runtimes (seen as "fault during apply").
bool Init(){if(m.domain){if(m.threadCurrent&&m.attach&&!m.threadCurrent())m.attach(m.domain);return true;}HANDLE h=GetModuleHandleW(L"GameAssembly.dll");
#define LOAD(member,name) *(void**)(&m.member)=GetProcAddress(h,name);if(!m.member)return false
#define OPT(member,name) *(void**)(&m.member)=GetProcAddress(h,name)
 if(h){m.kind=IL2CPP;LOAD(root,"il2cpp_domain_get");LOAD(threadCurrent,"il2cpp_thread_current");LOAD(attach,"il2cpp_thread_attach");LOAD(image,"il2cpp_assembly_get_image");LOAD(imageName,"il2cpp_image_get_name");LOAD(klass,"il2cpp_class_from_name");LOAD(field,"il2cpp_class_get_field_from_name");LOAD(fieldType,"il2cpp_field_get_type");LOAD(fieldFlags,"il2cpp_field_get_flags");LOAD(typeKind,"il2cpp_type_get_type");LOAD(objectClass,"il2cpp_object_get_class");LOAD(parent,"il2cpp_class_get_parent");LOAD(rootObject,"il2cpp_gchandle_new");LOAD(target,"il2cpp_gchandle_get_target");LOAD(unroot,"il2cpp_gchandle_free");LOAD(get,"il2cpp_field_get_value");LOAD(set,"il2cpp_field_set_value");LOAD(il2Assemblies,"il2cpp_domain_get_assemblies");LOAD(il2StaticGet,"il2cpp_field_static_get_value");LOAD(il2StaticSet,"il2cpp_field_static_set_value");LOAD(method,"il2cpp_class_get_method_from_name");LOAD(invoke,"il2cpp_runtime_invoke");OPT(classType,"il2cpp_class_get_type");OPT(typeObject1,"il2cpp_type_get_object");OPT(classFromType,"il2cpp_class_from_type");OPT(elementClass,"il2cpp_class_get_element_class");OPT(isValueType,"il2cpp_class_is_valuetype");OPT(enumBase,"il2cpp_class_enum_basetype");OPT(unbox,"il2cpp_object_unbox");OPT(methods,"il2cpp_class_get_methods");OPT(methodName,"il2cpp_method_get_name");OPT(methodFlags,"il2cpp_method_get_flags");OPT(paramCount,"il2cpp_method_get_param_count");OPT(param,"il2cpp_method_get_param");OPT(fieldOffset,"il2cpp_field_get_offset");}
 else{h=GetModuleHandleW(L"mono-2.0-bdwgc.dll");if(!h)h=GetModuleHandleW(L"mono.dll");if(!h)h=GetModuleHandleW(L"mono-2.0-sgen.dll");if(!h)return false;m.kind=MONO;
  LOAD(root,"mono_get_root_domain");LOAD(threadCurrent,"mono_thread_current");LOAD(attach,"mono_thread_attach");LOAD(image,"mono_assembly_get_image");LOAD(imageName,"mono_image_get_name");LOAD(klass,"mono_class_from_name");LOAD(field,"mono_class_get_field_from_name");LOAD(fieldType,"mono_field_get_type");LOAD(fieldFlags,"mono_field_get_flags");LOAD(typeKind,"mono_type_get_type");LOAD(objectClass,"mono_object_get_class");LOAD(parent,"mono_class_get_parent");// Newer Mono (Unity 2021+) keeps GC handles as 64-bit pointers; its old 32-bit handle functions cut them in half.
  LOAD(monoRootObject,"mono_gchandle_new");LOAD(monoTarget,"mono_gchandle_get_target");LOAD(monoUnroot,"mono_gchandle_free");OPT(monoNew2,"mono_gchandle_new_v2");OPT(monoTarget2,"mono_gchandle_get_target_v2");OPT(monoFree2,"mono_gchandle_free_v2");if(!m.monoNew2||!m.monoTarget2||!m.monoFree2){m.monoNew2=0;m.monoTarget2=0;m.monoFree2=0;}LOAD(get,"mono_field_get_value");LOAD(set,"mono_field_set_value");LOAD(monoForeach,"mono_assembly_foreach");LOAD(monoVtable,"mono_class_vtable");LOAD(monoStaticGet,"mono_field_static_get_value");LOAD(monoStaticSet,"mono_field_static_set_value");LOAD(method,"mono_class_get_method_from_name");LOAD(invoke,"mono_runtime_invoke");OPT(classType,"mono_class_get_type");OPT(typeObject2,"mono_type_get_object");OPT(classFromType,"mono_class_from_mono_type");OPT(elementClass,"mono_class_get_element_class");OPT(isValueType,"mono_class_is_valuetype");OPT(enumBase,"mono_class_enum_basetype");OPT(unbox,"mono_object_unbox");OPT(methods,"mono_class_get_methods");OPT(methodName,"mono_method_get_name");OPT(methodFlags,"mono_method_get_flags");OPT(monoSignature,"mono_method_signature");OPT(monoParamCount,"mono_signature_get_param_count");OPT(monoParam,"mono_signature_get_params");OPT(fieldOffset,"mono_field_get_offset");}
#undef LOAD
#undef OPT
 void*d=m.root();if(!d)return false;if(!m.threadCurrent())m.attach(d);m.domain=d;return true;}
// New IL2CPP runtimes use pointer-sized GC handles; Mono retains its 32-bit API.
U64 Keep(void*o){if(m.kind==MONO)return m.monoNew2?(U64)m.monoNew2(o,0):(U64)m.monoRootObject(o,0);return m.rootObject(o,0);}
void* Held(U64 h){if(m.kind==MONO)return m.monoTarget2?m.monoTarget2((void*)h):m.monoTarget((DWORD)h);return m.target(h);}
void Drop(U64 h){if(m.kind==MONO){if(m.monoFree2)m.monoFree2((void*)h);else m.monoUnroot((DWORD)h);}else m.unroot(h);}
void LoadImages(){imageCount=0;if(m.kind==MONO)m.monoForeach(AddImage,0);else{U64 n=0;void**list=m.il2Assemblies(m.domain,&n);for(U64 i=0;list&&i<n;i++)AddImage(list[i],0);}}
const char* KName(void*c);void* RtProc(const char*mono,const char*il2);
void* FindClass(const char*ns,const char*name){{int sl=-1;for(int q=0;name[q];q++)if(name[q]=='/'){sl=q;break;}if(sl>0){/* 0.10.639 nested class: find the outer class, then its nested type by name */char outer[128];int q=0;for(;q<sl&&q<127;q++)outer[q]=name[q];outer[q]=0;void*oc=FindClass(ns,outer);if(!oc)return 0;typedef void*(*NT)(void*,void**);NT nested=(NT)RtProc("mono_class_get_nested_types","il2cpp_class_get_nested_types");if(!nested)return 0;void*it=0,*c=0;while((c=nested(oc,&it))!=0){const char*n=KName(c);if(n&&Eq(n,name+sl+1))return c;}return 0;}}if(!imageCount)LoadImages();for(int pass=0;pass<2;pass++){for(int i=0;i<imageCount;i++){if(pass==0&&!EqImage(m.imageName(images[i]),"Assembly-CSharp"))continue;void*c=m.klass(images[i],ns,name);if(c)return c;}}return 0;}
void* Field(void*klass,const char*name){for(int i=0;klass&&i<16;i++,klass=m.parent(klass)){void*f=m.field(klass,name);if(f)return f;}return 0;}
bool StaticGet(void*klass,void*f,void*out){if(m.kind==IL2CPP){m.il2StaticGet(f,out);return true;}void*v=m.monoVtable(m.domain,klass);if(!v)return false;m.monoStaticGet(v,f,out);return true;}
bool StaticSet(void*klass,void*f,void*in){if(m.kind==IL2CPP){m.il2StaticSet(f,in);return true;}void*v=m.monoVtable(m.domain,klass);if(!v)return false;m.monoStaticSet(v,f,in);return true;}
bool IsStatic(void*f){return (m.fieldFlags(f)&0x10)!=0;}bool IsConst(void*f){return (m.fieldFlags(f)&0x40)!=0;}
// Unity objects outlive their scene as empty shells; m_CachedPtr is zero once destroyed.
bool Alive(void*o);void* RtProc(const char*mono,const char*il2);
// The live singleton: a static field on the class or one of its bases (Singleton<GameManager>.Instance), or the
// static getter of that name, which is how generic singletons like SRSingleton<SceneContext> hand it out.
// Components with no singleton (the player's character controller) are found with Unity's own FindObjectOfType.
// It walks every object, so each result is kept and only looked up again after it is destroyed (at most every 2 s).
// Select the static overload taking System.Type, never a generic overload taking bool/an enum.
void* TypeLookup(void*c,const char*name){if(!m.methods||!m.methodName||!m.methodFlags||!m.classFromType)return 0;if(m.kind==IL2CPP?(!m.paramCount||!m.param):(!m.monoSignature||!m.monoParamCount||!m.monoParam))return 0;
 void*typeClass=FindClass("System","Type");if(!typeClass)return 0;void*iter=0;for(int n=0;n<2048;n++){void*fn=m.methods(c,&iter);if(!fn)break;if(!Eq(m.methodName(fn),name))continue;DWORD impl=0;if(!(m.methodFlags(fn,&impl)&0x10))continue;void*param=0;
 if(m.kind==IL2CPP){if(m.paramCount(fn)!=1)continue;param=m.param(fn,0);}else{void*sig=m.monoSignature(fn);if(!sig||m.monoParamCount(sig)!=1)continue;void*pi=0;param=m.monoParam(sig,&pi);}
 if(param&&m.typeKind(param)==0x12&&m.classFromType(param)==typeClass)return fn;}return 0;}
struct Found{void*klass;U64 handle;U64 retry;};Found found[16];
bool FindObject(void*klass,void**out){*out=0;Found*slot=0;for(int i=0;i<16;i++)if(found[i].klass==klass){slot=&found[i];break;}
 if(!slot)for(int i=0;i<16;i++)if(!found[i].klass){slot=&found[i];slot->klass=klass;break;}if(!slot)return false;
 if(slot->handle){void*o=Held(slot->handle);if(Alive(o)){*out=o;return true;}Drop(slot->handle);slot->handle=0;}
 U64 now=GetTickCount64();if(now<slot->retry)return false;slot->retry=now+2000;if(!m.classType||(!m.typeObject1&&!m.typeObject2))return false;
 void*t=m.classType(klass);void*type=t?(m.kind==IL2CPP?m.typeObject1(t):m.typeObject2(m.domain,t)):0;if(!type)return false;void*uo=FindClass("UnityEngine","Object");if(!uo)return false;
 const char*names[3]={"FindObjectOfType","FindFirstObjectByType","FindAnyObjectByType"};for(int k=0;k<3;k++){void*fn=TypeLookup(uo,names[k]);if(!fn)continue;void*args[1]={type};void*exc=0;void*o=m.invoke(fn,0,args,&exc);if(exc||!Alive(o))continue;slot->handle=Keep(o);*out=o;return true;}return false;}
bool FindLoaded(void*,void**);
bool Anchor(void*klass,const char*name,void**out){*out=0;if(Eq(name,"<find-loaded>"))return FindLoaded(klass,out);if(Eq(name,"<find>"))return FindObject(klass,out);for(void*c=klass;c&&*name;c=m.parent(c)){void*f=m.field(c,name);if(f&&IsStatic(f)&&!IsConst(f)){int k=m.typeKind(m.fieldType(f));if(k!=0x12&&k!=0x1c&&k!=0x13&&k!=0x15)break;/* 0.10.638 the field may belong to a (generic) base class: its statics live with that class, never with c */typedef void*(*FP)(void*);static FP fieldParent;if(!fieldParent)fieldParent=(FP)RtProc("mono_field_get_parent","il2cpp_field_get_parent");void*owner=fieldParent?fieldParent(f):0;if(!owner&&m.kind!=IL2CPP)break;void*o=0;if(StaticGet(owner?owner:c,f,&o)&&o&&Alive(o)){*out=o;return true;}break;}}
 {char g[136]={'g','e','t','_'};int gl=0;for(;name[gl]&&gl<127;gl++)g[4+gl]=name[gl];g[4+gl]=0;if(g[4]>='a'&&g[4]<='z')g[4]=(char)(g[4]-32);for(void*c=klass;c;c=m.parent(c)){void*fn=m.method(c,g,0);if(!fn)continue;void*exc=0;void*o=m.invoke(fn,0,0,&exc);if(!exc&&o&&Alive(o)){*out=o;return true;}break;}}
 char getter[136]={'g','e','t','_'};int n=0;for(;name[n]&&n<127;n++)getter[4+n]=name[n];getter[4+n]=0;
 for(void*c=klass;c;c=m.parent(c)){void*fn=m.method(c,getter,0);if(!fn)continue;void*exc=0;void*o=m.invoke(fn,0,0,&exc);if(exc)return false;*out=o;return Alive(o);}return false;}
bool Alive(void*o){if(!o)return false;void*f=Field(m.objectClass(o),"m_CachedPtr");if(!f)return true;void*p=0;m.get(o,f,&p);return p!=0;}
void* Obj(void*o,const char*name){if(!o)return 0;void*f=Field(m.objectClass(o),name);if(!f||IsStatic(f))return 0;void*t=m.fieldType(f);int k=m.typeKind(t);if(k==0x15){void*c=m.classFromType?m.classFromType(t):0;if(!c||!m.isValueType||m.isValueType(c))return 0;}else if(k!=0x12&&k!=0x1c)return 0;void*v=0;m.get(o,f,&v);return v;}

// Targets the bridge defined, one per cheat slot. Strings are copied here and checked to be plain identifiers.
const int SLOTS=128,NAME=128;
enum{TOGGLE=1,FLAG=2,SCALE=3,LOCK=4,SET=5,CEIL=6};
struct Spec{int kind;int isStatic;int mask;int nvia;char ns[NAME],cls[NAME],field[NAME],ans[NAME],acls[NAME],afield[NAME],via[4][NAME];};
// A cheat can cover every element of a list (Slots[] -> each ammo slot), each with its own original value.
const int H=32;
struct Record{bool defined,wanted,live;int vt,n,accessor,shift;void*klass;void*field[H];U64 owner[H];double original[H];bool changed[H];double value;U64 retry;void*eget,*eset;int ent;};
Spec specs[SLOTS];Record records[SLOTS];
void* ReadGetter(void*,const char*);bool TryRestoreOne(int);
// Plain identifiers; a path step may end in "[]" to mean "every element of this array or list".
bool Ident(const char*s,bool empty){int n=0;for(;n<NAME&&s[n];n++){char c=s[n];if(c=='['&&n>0&&s[n+1]==']'&&s[n+2]==0){n+=2;break;}/* [N]: one element (0-99) of the list */if(c=='['&&n>0&&s[n+1]>='0'&&s[n+1]<='9'&&(s[n+2]==']'&&s[n+3]==0||s[n+2]>='0'&&s[n+2]<='9'&&s[n+3]==']'&&s[n+4]==0)){n+=s[n+2]==']'?2:3;break;}if(!((c>='a'&&c<='z')||(c>='A'&&c<='Z')||(c>='0'&&c<='9')||c=='_'||c=='<'||c=='>'||c=='.'||c=='`'||c=='$'||c=='|'||c=='-'))return false;}return n<NAME&&(empty||n>0);}
bool ListStep(const char*s,char*base,int*idx){*idx=-1;int n=0;while(n<NAME&&s[n])n++;if(n<3||s[n-1]!=']')return false;int open=n-2;while(open>0&&s[open]!='[')open--;if(open<=0||s[open]!='[')return false;int digits=n-1-open-1;if(digits==0){}else if(digits<=2){int v=0;for(int q=open+1;q<n-1;q++){if(s[q]<'0'||s[q]>'9')return false;v=v*10+(s[q]-'0');}*idx=v;}else return false;for(int k=0;k<open;k++)base[k]=s[k];base[open]=0;return true;}
// Value types this helper knows how to read and write: bool, int, uint, long, float, double, and int-sized enums.
enum{VT_BOOL=1,VT_I4,VT_U4,VT_I8,VT_R4,VT_R8,VT_I1,VT_U1,VT_I2,VT_U2};
int ValueType(void*f){void*t=m.fieldType(f);int k=m.typeKind(t);if(k==0x11&&m.classFromType&&m.enumBase){void*c=m.classFromType(t);void*b=c?m.enumBase(c):0;if(b)k=m.typeKind(b);else return 0;}
 switch(k){case 2:return VT_BOOL;case 4:return VT_I1;case 5:return VT_U1;case 6:return VT_I2;case 7:return VT_U2;case 8:return VT_I4;case 9:return VT_U4;case 0xa:return VT_I8;case 0xc:return VT_R4;case 0xd:return VT_R8;}return 0;}
bool KindFits(int kind,int vt){if(kind==TOGGLE)return vt==VT_BOOL;if(kind==FLAG)return vt>=VT_I4&&vt<=VT_I8||vt==VT_I1||vt==VT_U1||vt==VT_I2||vt==VT_U2;return vt!=0&&vt!=VT_BOOL;}
const int ENTITAS=90; bool EntitasRead(Record&r,void*o,void**comp);void EntitasWrite(Record&r,void*o,const BYTE*buf);
// Static property (no field behind it, e.g. UnityEngine.Time.timeScale): read with get_X(), write with set_X(value).
const int STATICPROP=91;
int VtOfKind(int k){switch(k){case 2:return VT_BOOL;case 4:return VT_I1;case 5:return VT_U1;case 6:return VT_I2;case 7:return VT_U2;case 8:return VT_I4;case 9:return VT_U4;case 0xa:return VT_I8;case 0xc:return VT_R4;case 0xd:return VT_R8;}return 0;}
void PropGet(Record&r,BYTE*buf){if(!r.eget||!m.unbox)RaiseException(0xE0000001,0,0,0);void*exc=0;void*boxed=m.invoke(r.eget,0,0,&exc);if(exc||!boxed)RaiseException(0xE0000001,0,0,0);const BYTE*p=(const BYTE*)m.unbox(boxed);if(!p)RaiseException(0xE0000001,0,0,0);int size=r.vt==VT_I8||r.vt==VT_R8?8:r.vt==VT_I4||r.vt==VT_U4||r.vt==VT_R4?4:r.vt==VT_I2||r.vt==VT_U2?2:1;for(int k=0;k<size;k++)buf[k]=p[k];}
double Load(Record&r,int j,void*o){if(r.accessor==STATICPROP){BYTE buf[8]={0};PropGet(r,buf);switch(r.vt){case VT_BOOL:case VT_U1:return buf[0];case VT_I1:return (signed char)buf[0];case VT_I2:return *(short*)buf;case VT_U2:return *(unsigned short*)buf;case VT_I4:return *(int*)buf;case VT_U4:return *(unsigned int*)buf;case VT_I8:return (double)*(I64*)buf;case VT_R4:return *(float*)buf;case VT_R8:return *(double*)buf;}return 0;}if(r.accessor==ENTITAS){void*c=0;if(!EntitasRead(r,o,&c))RaiseException(0xE0000001,0,0,0);o=c;}BYTE buf[8]={0};if(o&&r.shift)o=(BYTE*)o+r.shift;if(o)m.get(o,r.field[j],buf);else StaticGet(r.klass,r.field[j],buf);switch(r.vt){case VT_BOOL:case VT_U1:return buf[0];case VT_I1:return (signed char)buf[0];case VT_I2:return *(short*)buf;case VT_U2:return *(unsigned short*)buf;case VT_I4:return *(int*)buf;case VT_U4:return *(unsigned int*)buf;case VT_I8:return (double)*(I64*)buf;case VT_R4:return *(float*)buf;case VT_R8:return *(double*)buf;}return 0;}
void Store(Record&r,int j,void*o,double v){if(o&&r.shift)o=(BYTE*)o+r.shift;BYTE buf[8]={0};I64 n=(I64)(v<0?v-0.5:v+0.5);switch(r.vt){case VT_BOOL:buf[0]=v!=0;break;case VT_U1:case VT_I1:buf[0]=(BYTE)n;break;case VT_I2:case VT_U2:*(short*)buf=(short)n;break;case VT_I4:case VT_U4:*(int*)buf=(int)n;break;case VT_I8:*(I64*)buf=n;break;case VT_R4:*(float*)buf=(float)v;break;case VT_R8:*(double*)buf=v;break;}if(r.accessor==ENTITAS){EntitasWrite(r,o,buf);return;}if(r.accessor==STATICPROP){if(!r.eset)RaiseException(0xE0000001,0,0,0);void*args[1]={buf};void*exc=0;m.invoke(r.eset,0,args,&exc);if(exc)RaiseException(0xE0000001,0,0,0);return;}if(o)m.set(o,r.field[j],buf);else StaticSet(r.klass,r.field[j],buf);}
// Reference-type elements of an array (T[]) or List<T> field. Arrays in both runtimes keep their length at +0x18
// and their elements from +0x20; List<T> keeps them in _items with the count in _size.
int Elements(void*o,const char*name,void**out,int max){if(!o||max<=0)return 0;void*f=Field(m.objectClass(o),name);if(!f||IsStatic(f))return 0;int k=m.typeKind(m.fieldType(f));void*v=0;m.get(o,f,&v);if(!v)return 0;
 U64 count=0;void*arr=v;if(k==0x15||k==0x12){void*items=Field(m.objectClass(v),"_items"),*size=Field(m.objectClass(v),"_size");if(!items||!size)return 0;int n=0;m.get(v,size,&n);arr=0;m.get(v,items,&arr);if(!arr||n<0)return 0;count=(U64)n;U64 cap=MV_ARRLEN(arr);if(count>cap)count=cap;}
 else if(k==0x1d)count=MV_ARRLEN(arr);else return 0;if(count>100000)return 0;
 if(m.elementClass&&m.isValueType){void*ec=m.elementClass(m.objectClass(arr));if(!ec||m.isValueType(ec))return 0;}
 void**items=(void**)MV_ARRDATA(arr);int got=0;for(U64 i=0;i<count&&got<max;i++){void*e=items[i];if(Alive(e))out[got++]=e;}return got;}
// Entitas games (ECS: Cat Quest II and others) keep numbers in components, reached through the game's generated code:
// Contexts.sharedInstance.<context> (via[0]), then the context's unique component (context.gold), or every entity
// whose flag getter (via[1], e.g. isPlayerControlled) is true. Reads use get_<component>; writes call
// Replace<Component>(value), the game's own way to change it, so its listeners (HUD, saves) see the new value.
// Entities are pooled and reused, so each one is checked again (enabled, still flagged, still has it) before every use.
bool IsEntitas(Spec&s){return !s.isStatic&&Eq(s.afield,"<entitas>")&&s.nvia>=1&&s.nvia<=2;}
void* MethodN(void*o,const char*name,int n){if(!o)return 0;for(void*c=m.objectClass(o);c;c=m.parent(c)){void*fn=m.method(c,name,n);if(fn)return fn;}return 0;}
void Join(char*out,const char*a,const char*b,bool lowerFirst){int n=0;for(;a[n]&&n<NAME;n++)out[n]=a[n];for(int k=0;b[k]&&n<NAME+15;k++,n++){char c=b[k];if(k==0&&lowerFirst&&c>='A'&&c<='Z')c=(char)(c+32);out[n]=c;}out[n]=0;}
bool ReadScalarGetter(void*,const char*,const char*,int*);void PhotoOff();
bool EntitasValid(Spec&s,void*o){if(!o)return false;if(s.nvia>=2){void*f=Field(m.objectClass(o),"_isEnabled");if(f){BYTE b=0;m.get(o,f,&b);if(!b)return false;}char g[NAME+16];Join(g,"get_",s.via[1],false);int v=0;if(!ReadScalarGetter(o,g,"Boolean",&v)||!v)return false;}
 char h[NAME+16];Join(h,"get_has",s.cls,false);if(MethodN(o,h,0)){int has=0;if(!ReadScalarGetter(o,h,"Boolean",&has)||!has)return false;}return true;}
bool EntitasRead(Record&r,void*o,void**comp){*comp=0;if(!o||!r.eget)return false;if(r.ent&&!EntitasValid(specs[r.ent-1],o))return false;void*exc=0;void*c=m.invoke(r.eget,o,0,&exc);if(exc||!c)return false;*comp=c;return true;}
void EntitasWrite(Record&r,void*o,const BYTE*buf){void*c=0;if(!EntitasRead(r,o,&c))RaiseException(0xE0000001,0,0,0);
 if(r.eset){BYTE arg[8];for(int k=0;k<8;k++)arg[k]=buf[k];void*args[1]={arg};void*exc=0;m.invoke(r.eset,o,args,&exc);if(exc)RaiseException(0xE0000001,0,0,0);return;}m.set(c,r.field[0],(void*)buf);}
// The kind of a method's only parameter, or 0.
int ParamKind(void*fn){void*param=0;if(m.kind==IL2CPP){if(!m.paramCount||!m.param||m.paramCount(fn)!=1)return 0;param=m.param(fn,0);}else{if(!m.monoSignature||!m.monoParamCount||!m.monoParam)return 0;void*sig=m.monoSignature(fn);if(!sig||m.monoParamCount(sig)!=1)return 0;void*pi=0;param=m.monoParam(sig,&pi);}return param?m.typeKind(param):0;}
bool LocateEntitas(int i,Record&r,void**holders){Spec&s=specs[i];void*cc=FindClass(s.ans,s.acls);if(!cc){TRACE("ent: no Contexts class");return false;}void*root=0;if(!Anchor(cc,"sharedInstance",&root)||!root){TRACE("ent: no sharedInstance");return false;}
 char g[NAME+16];Join(g,"get_",s.via[0],false);void*ctx=ReadGetter(root,g);if(!ctx){TRACE("ent: no context");return false;}int n=0;
 if(s.nvia==1){if(!EntitasValid(s,ctx)){TRACE("ent: unique invalid");return false;}holders[n++]=ctx;}
 else{void*fn=MethodN(ctx,"GetEntities",0);if(!fn){TRACE("ent: no GetEntities");return false;}void*exc=0;void*arr=m.invoke(fn,ctx,0,&exc);if(exc||!arr){TRACE("ent: GetEntities failed");return false;}U64 count=MV_ARRLEN(arr);TRACE("ent: entities",(long long)count);if(count>200000)return false;void**items=(void**)MV_ARRDATA(arr);for(U64 k=0;k<count&&n<H;k++)if(EntitasValid(s,items[k]))holders[n++]=items[k];}
 if(!n){TRACE("ent: no holders");return false;}char cg[NAME+16],rp[NAME+16];Join(cg,"get_",s.cls,true);Join(rp,"Replace",s.cls,false);
 r.eget=MethodN(holders[0],cg,0);if(!r.eget){TRACE("ent: no getter");return false;}r.ent=i+1;void*comp=0;if(!EntitasRead(r,holders[0],&comp)){TRACE("ent: read failed");return false;}
 void*f=Field(m.objectClass(comp),s.field);if(!f||IsStatic(f)||IsConst(f)){TRACE("ent: no field");return false;}int vt=ValueType(f);if(!KindFits(s.kind,vt)){TRACE("ent: kind",vt);return false;}TRACE("ent: ok holders",n);
 // Replace<Component>(value) only for one-number components whose parameter has the field's exact type
 void*rs=MethodN(holders[0],rp,1);r.eset=rs&&ParamKind(rs)==m.typeKind(m.fieldType(f))?rs:0;
 for(int k=0;k<n;k++){r.field[k]=f;}r.n=n;r.vt=vt;r.accessor=ENTITAS;return true;}
// Finds every object that holds a slot's field (one null holder for static fields) and the field in each.
bool Locate(int i,Record&r,void**holders){Spec&s=specs[i];r.n=0;r.klass=0;r.vt=0;r.accessor=0;r.shift=0;r.eget=0;r.eset=0;r.ent=0;if(IsEntitas(s))return LocateEntitas(i,r,holders);
 if(s.isStatic){void*c=FindClass(s.ns,s.cls);if(!c)return false;void*f=m.field(c,s.field);
  if(!f){/* static property: get_X() with no arguments + set_X(value) of the same number type */char g[NAME+16],st[NAME+16];Join(g,"get_",s.field,false);Join(st,"set_",s.field,false);void*gf=m.method(c,g,0),*sf=m.method(c,st,1);if(!gf||!sf)return false;int vt=VtOfKind(ParamKind(sf));if(!KindFits(s.kind,vt))return false;r.klass=c;r.eget=gf;r.eset=sf;r.field[0]=0;holders[0]=0;r.n=1;r.vt=vt;r.accessor=STATICPROP;return true;}
  if(!IsStatic(f)||IsConst(f))return false;r.klass=c;r.field[0]=f;holders[0]=0;r.n=1;r.vt=ValueType(f);return KindFits(s.kind,r.vt);}
 void*ac=FindClass(s.ans,s.acls);if(!ac)return false;void*cur[H],*next[H];int nc=0;void*o=0;if(!Anchor(ac,s.afield,&o))return false;cur[nc++]=o;
 for(int k=0;k<s.nvia&&nc;k++){char base[NAME];int nn=0;int idx=-1;if(ListStep(s.via[k],base,&idx)){for(int c=0;c<nc&&nn<H;c++){if(idx<0){nn+=Elements(cur[c],base,next+nn,H-nn);continue;}void*tmp[128];int got=Elements(cur[c],base,tmp,128);if(idx<got)next[nn++]=tmp[idx];}}else{for(int c=0;c<nc;c++){void*x=0;x=Obj(cur[c],s.via[k]);if(Alive(x))next[nn++]=x;}}for(int c=0;c<nn;c++)cur[c]=next[c];nc=nn;}
 // "Outer.Inner": a number inside a small struct field (PrimaryCurrency.Value). Only a dot outside <...> splits.
 char outer[NAME],inner[NAME];int dot=-1,depth=0;for(int q=0;q<NAME&&s.field[q];q++){char ch=s.field[q];if(ch=='<')depth++;else if(ch=='>'&&depth>0)depth--;else if(ch=='.'&&!depth&&q>0&&s.field[q+1])dot=q;}
 if(dot>0){for(int q=0;q<dot;q++)outer[q]=s.field[q];outer[dot]=0;Copy(inner,s.field+dot+1,NAME);}
 for(int c=0;c<nc&&r.n<H;c++){void*f=Field(m.objectClass(cur[c]),s.field);int shift=0;if(!f&&dot>0){void*f1=Field(m.objectClass(cur[c]),outer);if(!f1||IsStatic(f1)||IsConst(f1)||!m.fieldOffset||!m.classFromType)continue;void*ft=m.fieldType(f1);if(!ft||m.typeKind(ft)!=0x11)continue;void*sc=m.classFromType(ft);if(!sc||(m.enumBase&&m.enumBase(sc)))continue;f=Field(sc,inner);int off=m.fieldOffset(f1);if(!f||off<16||off>65536)continue;shift=off-16;}
  if(!f||IsStatic(f)||IsConst(f))continue;int vt=ValueType(f);if(!KindFits(s.kind,vt)||(r.n&&(vt!=r.vt||shift!=r.shift)))continue;r.vt=vt;r.shift=shift;r.field[r.n]=f;holders[r.n]=cur[c];r.n++;}
 return r.n>0;}
// What the app sees for a slot (its first live holder): switches report 0/1, multipliers the multiplier, editors the raw value.
float Report(int i,Record&r,int j,void*holder){Spec&s=specs[i];double v=Load(r,j,holder);if(s.kind==TOGGLE)return v!=0?1.f:0.f;if(s.kind==FLAG)return ((I64)v&s.mask)?1.f:0.f;if(s.kind==LOCK||s.kind==CEIL)return r.wanted&&r.live?1.f:0.f;if(s.kind==SCALE){if(!(r.wanted&&r.live))return 1.f;double want=r.original[j]*r.value,d=v-want;if(d<0)d=-d;if(d<=(want<0?-want:want)*0.0005+0.00001)return (float)r.value;return r.original[j]!=0?(float)(v/r.original[j]):-99999.f;}return (float)v;}
// cur: the field's value right now. Flag cheats change only their own bit, so the game keeps its other flags.
double Goal(int i,Record&r,int j,double cur){Spec&s=specs[i];if(s.kind==TOGGLE)return r.value!=0?1:0;if(s.kind==FLAG)return (double)((I64)cur|(I64)s.mask);if(s.kind==SCALE){double base=r.original[j];if(r.accessor==STATICPROP&&base<=0)base=1; /* switched on while the game was paused */return base*r.value;}if(s.kind==LOCK||s.kind==CEIL)return r.original[j];return r.value;}
void Release(Record&r){for(int j=0;j<r.n;j++){if(r.owner[j])Drop(r.owner[j]);r.owner[j]=0;}r.live=false;}
// The live object for holder j (null for a static field); false once it has been destroyed.
bool HolderAt(Record&r,int j,void**o){*o=0;if(!r.owner[j])return r.klass!=0;*o=Held(r.owner[j]);if(!Alive(*o))return false;if(r.accessor==ENTITAS&&r.ent&&!EntitasValid(specs[r.ent-1],*o))return false;return true;}
// Takes hold of a slot's current fields: remembers each original and applies the wanted value.
int faultSlot=-1;const char*faultPhase="request";
bool Acquire(int i){Record&r=records[i];Record located={};void*h[H];faultSlot=i;faultPhase="target lookup";if(!Locate(i,located,h))return false;
 // Capture all originals before writing anything. Keep partial ownership visible to cleanup if a read fails.
 r.klass=located.klass;r.vt=located.vt;r.accessor=located.accessor;r.shift=located.shift;r.eget=located.eget;r.eset=located.eset;r.ent=located.ent;r.n=0;r.live=true;
 for(int j=0;j<located.n;j++){r.field[j]=located.field[j];r.owner[j]=0;r.changed[j]=false;r.n=j+1;faultPhase="original read";r.owner[j]=h[j]?Keep(h[j]):0;if(h[j]&&!r.owner[j]){Release(r);r.n=0;return false;}r.original[j]=Load(r,j,h[j]);}
 for(int j=0;j<r.n;j++){faultPhase="apply";r.changed[j]=true;Store(r,j,h[j],Goal(i,r,j,r.original[j]));}return true;}
bool Near(double a,double b){double d=a-b;if(d<0)d=-d;double s=b<0?-b:b;return d<=s*0.000001+0.0000001;}
// Keeps wanted values in place. Objects that die with a scene are picked up again when the scene comes back.
void Hold(int i){Record&r=records[i];if(!r.wanted)return;
 if(r.live){int alive=0;for(int j=0;j<r.n;j++){void*o=0;if(!HolderAt(r,j,&o))continue;alive++;double v=Load(r,j,o),g=Goal(i,r,j,v);if(r.accessor==STATICPROP&&v==0)continue; /* game paused itself (timeScale 0): leave it paused */if(specs[i].kind==LOCK){if(v<g)Store(r,j,o,g);}else if(specs[i].kind==CEIL){if(v>g)Store(r,j,o,g);}else if(!Near(v,g))Store(r,j,o,g);}if(!alive)Release(r);return;}
 U64 now=GetTickCount64();if(now<r.retry)return;r.retry=now+1000;Acquire(i);}
// A holder that died with its scene has nothing left to restore. Locks only kept a floor (or a ceiling), so they just let go.
bool RestoreOne(int i){Record&r=records[i];faultSlot=i;faultPhase="restore";if(r.live&&specs[i].kind!=LOCK&&specs[i].kind!=CEIL)for(int j=0;j<r.n;j++){if(!r.changed[j])continue;void*o=0;if(!HolderAt(r,j,&o))continue;double back=r.original[j];if(r.accessor==STATICPROP){if(back<=0)back=1;if(Load(r,j,o)==0){r.changed[j]=false;continue;} /* paused: the game sets its own speed when it unpauses */}if(specs[i].kind==FLAG){I64 cur=(I64)Load(r,j,o),msk=specs[i].mask;back=(double)((cur&~msk)|((I64)r.original[j]&msk));}Store(r,j,o,back);if(!Near(Load(r,j,o),back))return false;r.changed[j]=false;}Release(r);r.wanted=false;return true;}
bool TryRestoreOne(int i){__try{return RestoreOne(i);}__except(1){return false;}}
DWORD session=0;U64 heartbeat=0,timer=0;
bool RestoreAll(){bool ok=true;
int first=-1;for(int i=0;i<SLOTS;i++)if(records[i].wanted&&!TryRestoreOne(i)){ok=false;if(first<0)first=i;}if(first>=0){faultSlot=first;faultPhase="restore";}
 return ok;}
void ResumePause();
void __stdcall Watch(void*,UINT,UPTR,DWORD){TRACE("watch tick"); /* TIMERPROC: pointer-sized id (a U64 here broke the 32-bit stack) */ __try{if(!session)return;if(heartbeat&&GetTickCount64()-heartbeat>6000){PhotoOff();ResumePause();RestoreAll();heartbeat=0;session=0;return;}for(int i=0;i<SLOTS;i++)if(records[i].wanted)Hold(i);}__except(1){}}
void Error(BYTE*b,const char*s){Copy((char*)b+192,s,128);*(DWORD*)(b+44)=0;}
void Append(char*out,const char*text,int max){int n=0;while(n<max&&out[n])n++;if(n<max)Copy(out+n,text,max-n);}
void FaultError(BYTE*b){char text[128];Copy(text,"Game data fault during ",128);Append(text,faultPhase,128);if(faultSlot>=0&&faultSlot<SLOTS){Append(text," for ",128);Append(text,specs[faultSlot].cls,128);Append(text,".",128);Append(text,specs[faultSlot].field,128);}Error(b,text);}

// Shared block: 0 magic, 4 serial, 8 state, 12 op, 16 deadline, 24 value (double), 32 slot, 36 enabled, 44 ok,
// 56 session token, 192 error text, 432 original (double), 448 runtime kind, 1024 slot values (float x128),
// 1536 slot flags (byte x128), 2048 slot definition.
bool DefineSlot(BYTE*b,int i){const BYTE*p=b+2048;Spec s;s.kind=*(int*)p;s.isStatic=*(int*)(p+4);s.mask=*(int*)(p+8);s.nvia=*(int*)(p+12);const char*t=(const char*)(p+16);
 Copy(s.ns,t,NAME);Copy(s.cls,t+NAME,NAME);Copy(s.field,t+2*NAME,NAME);Copy(s.ans,t+3*NAME,NAME);Copy(s.acls,t+4*NAME,NAME);Copy(s.afield,t+5*NAME,NAME);for(int k=0;k<4;k++)Copy(s.via[k],t+(6+k)*NAME,NAME);
 if(s.kind<TOGGLE||s.kind>CEIL||s.nvia<0||s.nvia>4||(s.kind==FLAG&&s.mask<=0))return false;if(!Ident(s.ns,true)||!Ident(s.cls,false)||!Ident(s.field,false))return false;
 if(!s.isStatic){if(!Ident(s.ans,true)||!Ident(s.acls,false)||!Ident(s.afield,false))return false;for(int k=0;k<s.nvia;k++)if(!Ident(s.via[k],false))return false;}
 if(records[i].wanted)RestoreOne(i);specs[i]=s;Record blank={};records[i]=blank;records[i].defined=true;return true;}
// Read-only gameplay observation: obtain the anchor component's Transform.position through engine getters.
void* ReadGetter(void*o,const char*name){if(!o)return 0;for(void*c=m.objectClass(o);c;c=m.parent(c)){void*fn=m.method(c,name,0);if(!fn)continue;void*exc=0;void*r=m.invoke(fn,o,0,&exc);return exc?0:r;}return 0;}
bool WritePosition(BYTE*b,void*o){if(!m.unbox)return false;void*t=ReadGetter(o,"get_transform");if(!Alive(t))return false;void*boxed=ReadGetter(t,"get_position");if(!boxed||m.objectClass(boxed)!=FindClass("UnityEngine","Vector3"))return false;float*p=(float*)m.unbox(boxed);if(!p)return false;for(int k=0;k<3;k++){float v=p[k];if(v!=v||v>100000000.f||v<-100000000.f)return false;*(float*)(b+460+k*4)=v;}*(U64*)(b+480)=GetTickCount64();*(int*)(b+800)=0;void*agent=ReadGetter(o,"get_Agent"),*velocity=agent?ReadGetter(agent,"get_velocity"):0;if(velocity&&m.objectClass(velocity)==FindClass("UnityEngine","Vector3")){float*v=(float*)m.unbox(velocity);bool valid=v!=0;for(int k=0;valid&&k<3;k++)if(v[k]!=v[k]||v[k]>10000.f||v[k]<-10000.f)valid=false;if(valid){for(int k=0;k<3;k++)*(float*)(b+804+k*4)=v[k];*(int*)(b+800)=1;}}return true;}
bool ObservePosition(BYTE*b,int i){if(i<0||i>=SLOTS||!records[i].defined||specs[i].isStatic)return false;Spec&s=specs[i];void*c=FindClass(s.ans,s.acls),*o=0;return c&&Anchor(c,s.afield,&o)&&WritePosition(b,o);}
bool EndsWith(const char*s,const char*tail){if(!s)return false;int n=0,t=0;while(s[n]&&n<4096)n++;while(tail[t])t++;return n>=t&&Eq(s+n-t,tail);}
void* ZeroMethod(void*c,const char*name){if(!m.methods||!m.methodName||!m.paramCount)return 0;for(int k=0;c&&k<16;c=m.parent(c),k++){void*it=0;void*fn=0;while((fn=m.methods(c,&it))!=0)if(m.paramCount(fn)==0&&(Eq(m.methodName(fn),name)||EndsWith(m.methodName(fn),name)))return fn;}return 0;}
bool FindLoaded(void*c,void**out){*out=0;if(!c||m.kind!=IL2CPP||!m.classType||!m.typeObject1||!m.unbox)return false;void*resources=FindClass("UnityEngine","Resources"),*t=m.classType(c),*type=t?m.typeObject1(t):0;if(!resources||!type)return false;void*fn=TypeLookup(resources,"FindObjectsOfTypeAll");if(!fn)return false;void*args[1]={type},*exc=0;void*array=m.invoke(fn,0,args,&exc);if(exc||!array)return false;U64 count=*(U64*)((BYTE*)array+0x18);if(count>4096)return false;void**items=(void**)((BYTE*)array+0x20);for(U64 i=0;i<count;i++){void*o=items[i];if(!Alive(o))continue;void*go=ReadGetter(o,"get_gameObject"),*scene=go?ReadGetter(go,"get_scene"):0;if(!scene)continue;void*method=ZeroMethod(m.objectClass(scene),"get_isLoaded"),*error=0;if(!method)continue;void*loaded=m.invoke(method,m.unbox(scene),0,&error);if(!error&&loaded&&m.objectClass(loaded)==FindClass("System","Boolean")&&*(BYTE*)m.unbox(loaded)){*out=o;return true;}}return false;}
bool ReadScalarGetter(void*o,const char*getter,const char*type,int*out){if(!o||!m.unbox)return false;void*boxed=ReadGetter(o,getter);if(!boxed||m.objectClass(boxed)!=FindClass("System",type))return false;void*p=m.unbox(boxed);if(!p)return false;*out=Eq(type,"Boolean")?(*(BYTE*)p?1:0):*(int*)p;return true;}
// ---- Teleport (v0.10.456), every Unity game: find the player's GameObject, read / move its position. ----
// Player: Unity's "Player" tag first, then hints from the bridge at b+2500 ("ns|Class|field;..." = the game's own player
// classes from its cheats, then common names). The object that carries the movement component (CharacterController,
// Rigidbody(2D), NavMeshAgent) up to 4 parents above is moved, so the game's movement code does not snap it back.
// Layout: in x,y,z floats b+2400; out x,y,z b+2416, scene text b+2432 (64), what found the player b+2620 (64).
void* RtProc(const char*mono,const char*il2){HANDLE h=GetModuleHandleW(L"GameAssembly.dll");if(h)return GetProcAddress(h,il2);h=GetModuleHandleW(L"mono-2.0-bdwgc.dll");if(!h)h=GetModuleHandleW(L"mono.dll");if(!h)h=GetModuleHandleW(L"mono-2.0-sgen.dll");return h?GetProcAddress(h,mono):0;}
void* NewStr(const char*s){if(m.kind==IL2CPP){typedef void*(*F)(const char*);F f=(F)RtProc("mono_none","il2cpp_string_new");return f?f(s):0;}typedef void*(*G)(void*,const char*);G g=(G)RtProc("mono_string_new","il2cpp_none");return g?g(m.domain,s):0;}
// 0.10.638 text of a managed string: the runtime's own functions when exported, else the standard layout (old Unity
// mono.dll does not export mono_string_length): object header of two pointers, int32 length, then UTF-16 characters
bool StrRaw(void*s,int*k,const unsigned short**t){if(!s)return false;typedef int(*L)(void*);typedef const unsigned short*(*C)(void*);static L len=0;static C chars=0;static bool looked=false;if(!looked){len=(L)RtProc("mono_string_length","il2cpp_string_length");chars=(C)RtProc("mono_string_chars","il2cpp_string_chars");looked=true;}
 if(len&&chars){*k=len(s);*t=chars(s);}else{*k=*(const int*)((const BYTE*)s+2*sizeof(void*));*t=(const unsigned short*)((const BYTE*)s+2*sizeof(void*)+4);}return *t&&*k>=0&&*k<100000;}
void StrOut(void*s,char*out,int n){out[0]=0;if(!s)return;int k=0;const unsigned short*t=0;if(!StrRaw(s,&k,&t))return;int i=0;for(;i<k&&i<n-1;i++){unsigned short c=t[i];out[i]=(c>=32&&c<127)?(char)c:'?';}out[i]=0;}
// 0.10.635 item names as UTF-8 (accents, Cyrillic, Japanese...); a character is never cut in half
void StrOut8(void*s,char*out,int n){out[0]=0;if(!s)return;int k=0;const unsigned short*t=0;if(!StrRaw(s,&k,&t))return;int o=0;
 for(int i=0;i<k;i++){unsigned cp=t[i];if(cp>=0xD800&&cp<0xDC00&&i+1<k&&t[i+1]>=0xDC00&&t[i+1]<0xE000){cp=0x10000+((cp-0xD800)<<10)+(t[i+1]-0xDC00);i++;}else if(cp>=0xD800&&cp<0xE000)cp='?';if(cp<32||cp=='\t'||cp=='\n'||cp=='|')cp=' ';
  int need=cp<0x80?1:cp<0x800?2:cp<0x10000?3:4;if(o+need>=n)break;if(need==1)out[o++]=(char)cp;else if(need==2){out[o++]=(char)(0xC0|(cp>>6));out[o++]=(char)(0x80|(cp&0x3F));}else if(need==3){out[o++]=(char)(0xE0|(cp>>12));out[o++]=(char)(0x80|((cp>>6)&0x3F));out[o++]=(char)(0x80|(cp&0x3F));}else{out[o++]=(char)(0xF0|(cp>>18));out[o++]=(char)(0x80|((cp>>12)&0x3F));out[o++]=(char)(0x80|((cp>>6)&0x3F));out[o++]=(char)(0x80|(cp&0x3F));}}out[o]=0;}
void* TypeOf(void*klass){if(!klass||!m.classType)return 0;void*t=m.classType(klass);if(!t)return 0;if(m.kind==IL2CPP)return m.typeObject1?m.typeObject1(t):0;return m.typeObject2?m.typeObject2(m.domain,t):0;}
// Instance method taking one System.Type argument (GetComponent(Type), never GetComponent(string)).
void* TypeArgInstance(void*c,const char*name){if(!m.methods||!m.methodName||!m.methodFlags||!m.classFromType)return 0;if(m.kind==IL2CPP?(!m.paramCount||!m.param):(!m.monoSignature||!m.monoParamCount||!m.monoParam))return 0;void*typeClass=FindClass("System","Type");if(!typeClass)return 0;
 for(int depth=0;c&&depth<8;depth++,c=m.parent(c)){void*iter=0;for(int n=0;n<2048;n++){void*fn=m.methods(c,&iter);if(!fn)break;if(!Eq(m.methodName(fn),name))continue;DWORD impl=0;if(m.methodFlags(fn,&impl)&0x10)continue;void*param=0;
  if(m.kind==IL2CPP){if(m.paramCount(fn)!=1)continue;param=m.param(fn,0);}else{void*sig=m.monoSignature(fn);if(!sig||m.monoParamCount(sig)!=1)continue;void*pi=0;param=m.monoParam(sig,&pi);}
  if(param&&m.typeKind(param)==0x12&&m.classFromType(param)==typeClass)return fn;}}return 0;}
void* GetComp(void*go,const char*ns,const char*cls){void*k=FindClass(ns,cls);void*type=TypeOf(k);if(!type||!go)return 0;void*fn=TypeArgInstance(m.objectClass(go),"GetComponent");if(!fn)return 0;void*args[1]={type};void*exc=0;void*o=m.invoke(fn,go,args,&exc);return exc||!Alive(o)?0:o;}
bool Call1(void*o,const char*name,void*arg){if(!o)return false;for(void*c=m.objectClass(o);c;c=m.parent(c)){void*fn=m.method(c,name,1);if(!fn)continue;void*args[1]={arg};void*exc=0;m.invoke(fn,o,args,&exc);return !exc;}return false;}
bool AsGameObject(void*o,void**go){*go=0;if(!Alive(o))return false;if(m.objectClass(o)==FindClass("UnityEngine","GameObject")){*go=o;return true;}void*g=ReadGetter(o,"get_gameObject");if(!Alive(g))return false;*go=g;return true;}
bool ActiveGo(void*go){int a=0;return ReadScalarGetter(go,"get_activeInHierarchy","Boolean",&a)&&a;}
bool HasMover(void*go){return GetComp(go,"UnityEngine","CharacterController")||GetComp(go,"UnityEngine","Rigidbody")||GetComp(go,"UnityEngine","Rigidbody2D")||GetComp(go,"UnityEngine.AI","NavMeshAgent");}
void* MoverRoot(void*go){void*best=go,*t=ReadGetter(go,"get_transform");for(int up=0;t&&up<4;up++){t=ReadGetter(t,"get_parent");if(!Alive(t))break;void*p=ReadGetter(t,"get_gameObject");if(!Alive(p))break;if(HasMover(p))best=p;}return best;}
bool FindAny(void*klass,void**out){*out=0;void*type=TypeOf(klass),*uo=FindClass("UnityEngine","Object");if(!type||!uo)return false;const char*names[3]={"FindObjectOfType","FindFirstObjectByType","FindAnyObjectByType"};for(int k=0;k<3;k++){void*fn=TypeLookup(uo,names[k]);if(!fn)continue;void*args[1]={type};void*exc=0;void*o=m.invoke(fn,0,args,&exc);if(exc||!Alive(o))continue;*out=o;return true;}return false;}
U64 playerHandle=0;char playerHow[64];
bool FindPlayer(BYTE*b,void**go){*go=0;
 if(playerHandle){void*o=Held(playerHandle);if(Alive(o)&&ActiveGo(o)){*go=o;return true;}Drop(playerHandle);playerHandle=0;}
 void*found=0;void*goc=FindClass("UnityEngine","GameObject");
 const char*tagFns[2]={"FindGameObjectWithTag","FindWithTag"};for(int k=0;goc&&!found&&k<2;k++){void*fn=m.method(goc,tagFns[k],1);if(!fn)continue;void*s=NewStr("Player");if(!s)break;void*args[1]={s};void*exc=0;void*o=m.invoke(fn,0,args,&exc);void*g=0;if(!exc&&AsGameObject(o,&g)&&ActiveGo(g)){found=g;Copy(playerHow,"Player tag",64);}}
 if(!found){char list[300];Copy(list,(const char*)(b+2500),300);int at=0;while(!found&&list[at]){char part[3][NAME];int f=0,k=0;part[0][0]=part[1][0]=part[2][0]=0;while(list[at]&&list[at]!=';'){if(list[at]=='|'){part[f][k]=0;if(f<2)f++;k=0;}else if(k<NAME-1){part[f][k++]=list[at];}at++;}part[f][k]=0;if(list[at]==';')at++;
   void*c=part[1][0]?FindClass(part[0],part[1]):0;void*o=0;if(!c)continue;if(!part[2][0]||Eq(part[2],"<find>"))FindAny(c,&o);else Anchor(c,part[2],&o);void*g=0;if(AsGameObject(o,&g)&&ActiveGo(g)){found=g;Copy(playerHow,part[1],64);}}}
 if(!found)return false;found=MoverRoot(found);playerHandle=Keep(found);*go=found;return true;}
bool ReadVec(void*t,float*out){void*boxed=ReadGetter(t,"get_position");if(!boxed||m.objectClass(boxed)!=FindClass("UnityEngine","Vector3")||!m.unbox)return false;float*p=(float*)m.unbox(boxed);if(!p)return false;for(int k=0;k<3;k++){if(p[k]!=p[k]||p[k]>10000000.f||p[k]<-10000000.f)return false;out[k]=p[k];}return true;}
void SceneName(char*out,int n){out[0]=0;void*sm=FindClass("UnityEngine.SceneManagement","SceneManager");void*fn=sm?m.method(sm,"GetActiveScene",0):0;if(!fn||!m.unbox)return;void*exc=0;void*box=m.invoke(fn,0,0,&exc);if(exc||!box)return;int*hp=(int*)m.unbox(box);if(!hp)return;int handle=*hp;void*sc=FindClass("UnityEngine.SceneManagement","Scene");void*gn=sc?m.method(sc,"GetNameInternal",1):0;if(gn){void*args[1]={&handle};exc=0;void*s=m.invoke(gn,0,args,&exc);if(!exc&&s){StrOut(s,out,n);if(out[0])return;}}
 const char*p="scene#";int i=0;for(;p[i];i++)out[i]=p[i];char d[12];int k=0;unsigned u=(unsigned)handle;do{d[k++]=(char)('0'+u%10);u/=10;}while(u&&k<11);while(k&&i<n-1)out[i++]=d[--k];out[i]=0;}
bool WritePlayer(BYTE*b,void*go){void*t=ReadGetter(go,"get_transform");float p[3];if(!Alive(t)||!ReadVec(t,p))return false;for(int k=0;k<3;k++)*(float*)(b+2416+k*4)=p[k];SceneName((char*)(b+2432),64);Copy((char*)(b+2620),playerHow,64);return true;}
bool GameTeleport(void*go,float*v);
bool TeleportPlayer(BYTE*b,void*go){float v[3];for(int k=0;k<3;k++){v[k]=*(float*)(b+2400+k*4);if(v[k]!=v[k]||v[k]>10000000.f||v[k]<-10000000.f)return false;}void*t=ReadGetter(go,"get_transform");if(!Alive(t))return false;
 void*cc=GetComp(go,"UnityEngine","CharacterController");int ccOn=0;if(cc&&ReadScalarGetter(cc,"get_enabled","Boolean",&ccOn)&&ccOn){int off=0;Call1(cc,"set_enabled",&off);}else ccOn=0;
 void*agent=GetComp(go,"UnityEngine.AI","NavMeshAgent");int agentOn=0;if(agent&&ReadScalarGetter(agent,"get_enabled","Boolean",&agentOn)&&agentOn)Call1(agent,"Warp",v);
 bool moved=Call1(t,"set_position",v);
 float zero[3]={0,0,0};void*rb=GetComp(go,"UnityEngine","Rigidbody");if(rb){Call1(rb,"set_position",v);if(!Call1(rb,"set_linearVelocity",zero))Call1(rb,"set_velocity",zero);}
 void*rb2=GetComp(go,"UnityEngine","Rigidbody2D");if(rb2){float p2[2]={v[0],v[1]},z2[2]={0,0};Call1(rb2,"set_position",p2);if(!Call1(rb2,"set_linearVelocity",z2))Call1(rb2,"set_velocity",z2);}
 if(ccOn){int on=1;Call1(cc,"set_enabled",&on);}
 /* 2026-12-08 (7 Days to Die): games that keep their own copy of the player's position get it through their own function */GameTeleport(go,v);
 return moved&&WritePlayer(b,go);}
// ---- Pause (v0.10.458): UnityEngine.Time.timeScale = 0. Only CheeseDigg's own pause is undone (never the game's own
// pause menu); restore, disconnect and a lost CheeseDigg (heartbeat) put the saved time scale back. Out: b+2412 paused, b+2428 ours.
float pauseSaved=-1.f;int audioSaved=-1;
// v0.10.459: game sound is paused too (AudioListener.pause), and put back exactly on resume
void AudioPause(bool on){void*al=FindClass("UnityEngine","AudioListener");if(!al||!m.unbox)return;if(on){if(audioSaved>=0)return;void*g=m.method(al,"get_pause",0),*st=m.method(al,"set_pause",1);if(!g||!st)return;void*exc=0;void*bx=m.invoke(g,0,0,&exc);if(exc||!bx)return;BYTE*p=(BYTE*)m.unbox(bx);if(!p)return;audioSaved=*p?1:0;if(!audioSaved){int one=1;void*args[1]={&one};exc=0;m.invoke(st,0,args,&exc);}}else{if(audioSaved<0)return;if(!audioSaved){void*st=m.method(al,"set_pause",1);if(st){int zero=0;void*args[1]={&zero};void*exc=0;m.invoke(st,0,args,&exc);}}audioSaved=-1;}}
bool TimeScale(float*get,const float*set){void*tc=FindClass("UnityEngine","Time");if(!tc)return false;if(get){void*fn=m.method(tc,"get_timeScale",0);if(!fn||!m.unbox)return false;void*exc=0;void*bx=m.invoke(fn,0,0,&exc);if(exc||!bx)return false;float*p=(float*)m.unbox(bx);if(!p)return false;*get=*p;}if(set){void*fn=m.method(tc,"set_timeScale",1);if(!fn)return false;float v=*set;void*args[1]={&v};void*exc=0;m.invoke(fn,0,args,&exc);if(exc)return false;}return true;}
// v0.10.460: many Unity games read the mouse/keyboard as raw input even when not focused (Rewired, the new Input
// System). While paused their keyboard, mouse and gamepad are switched off inside the game, and only those CheeseDigg
// switched off are switched back on when the game resumes.
struct Blocked{U64 h;int kind;};Blocked blocked[8];int nblocked=0;
void* StaticGet0(void*klass,const char*getter){if(!klass)return 0;for(void*c=klass;c;c=m.parent(c)){void*fn=m.method(c,getter,0);if(!fn)continue;void*exc=0;void*o=m.invoke(fn,0,0,&exc);return exc?0:o;}return 0;}
bool BoolGetter(void*o,const char*g,int*out){return ReadScalarGetter(o,g,"Boolean",out);}
void InputBlock(bool on){
 if(on){if(nblocked)return;
  void*ri=FindClass("Rewired","ReInput");int ready=0;void*rb=ri?StaticGet0(ri,"get_isReady"):0;if(rb&&m.unbox&&m.objectClass(rb)==FindClass("System","Boolean"))ready=*(BYTE*)m.unbox(rb);
  if(ready){void*ctl=StaticGet0(ri,"get_controllers");const char*gs[2]={"get_Keyboard","get_Mouse"};for(int k=0;ctl&&k<2&&nblocked<8;k++){void*d=ReadGetter(ctl,gs[k]);int en=0;if(d&&BoolGetter(d,"get_enabled",&en)&&en){int zero=0;if(Call1(d,"set_enabled",&zero)){blocked[nblocked].h=Keep(d);blocked[nblocked].kind=1;nblocked++;}}}}
  void*is=FindClass("UnityEngine.InputSystem","InputSystem");void*dis=0;if(is){for(void*c=is;c&&!dis;c=m.parent(c))dis=m.method(c,"DisableDevice",2);}
  if(dis){const char*cls[3]={"Keyboard","Mouse","Gamepad"};for(int k=0;k<3&&nblocked<8;k++){void*d=StaticGet0(FindClass("UnityEngine.InputSystem",cls[k]),"get_current");int en=0;if(!d||!BoolGetter(d,"get_enabled",&en)||!en)continue;int keep=0;void*args[2]={d,&keep};void*exc=0;m.invoke(dis,0,args,&exc);if(!exc){blocked[nblocked].h=Keep(d);blocked[nblocked].kind=2;nblocked++;}}}
 }else{void*is=FindClass("UnityEngine.InputSystem","InputSystem");void*ena=0;if(is){for(void*c=is;c&&!ena;c=m.parent(c))ena=m.method(c,"EnableDevice",1);}
  for(int i=0;i<nblocked;i++){void*d=Held(blocked[i].h);if(d){if(blocked[i].kind==1){int one=1;Call1(d,"set_enabled",&one);}else if(ena){void*args[1]={d};void*exc=0;m.invoke(ena,0,args,&exc);}}Drop(blocked[i].h);}nblocked=0;}}
void ResumePause(){InputBlock(false);AudioPause(false);if(pauseSaved<0.f)return;float cur=1.f;if(TimeScale(&cur,0)&&cur==0.f){float v=pauseSaved>0.f?pauseSaved:1.f;TimeScale(0,&v);}pauseSaved=-1.f;}
bool SetPause(BYTE*b,bool on){float cur=1.f;if(!TimeScale(&cur,0))return false;if(on){if(pauseSaved<0.f&&cur!=0.f){float zero=0.f;if(!TimeScale(0,&zero))return false;pauseSaved=cur;AudioPause(true);InputBlock(true);}}else ResumePause();float now=1.f;TimeScale(&now,0);*(int*)(b+2412)=now==0.f?1:0;*(int*)(b+2428)=pauseSaved>=0.f?1:0;return true;}
// ---- Photo mode (v0.10.570): a free camera for any Unity game. The game's own camera scripts set the camera every
// frame, so moving it directly never sticks. Instead the camera object is COPIED (Object.Instantiate), the copy's game
// scripts are switched off (only engine components stay, so the picture keeps its look), the game's camera is switched
// off while the copy is on, and the copy is flown with the keyboard and mouse from a 15 ms timer on the game thread:
// W A S D move, E/Space up, Q/Ctrl down, Shift fast, hold the right mouse button (or the arrow keys) to look,
// H shows/hides the game's HUD (Canvas / UIDocument), [ and ] zoom. Leaving photo mode destroys the copy, switches the
// game's camera back on and shows the HUD again. Out: b+2720 active, b+2724 copy made, b+2728 HUD parts hidden, b+2732 fov.
API short __stdcall GetAsyncKeyState(int);API int __stdcall GetCursorPos(long*);API void* __stdcall GetForegroundWindow();API DWORD __stdcall GetWindowThreadProcessId(void*,DWORD*);API int __stdcall KillTimer(void*,UPTR);
// Two ways to take the camera (0.10.571). FIRST the game's own camera: the game scripts on the camera object and on its
// parents (up to the object that moves the player) are switched off, so nothing pulls it back, and everything that is
// tied to that camera (world streaming, GPU instancing, post-processing) keeps working. If the game still moves the
// camera every frame (a script somewhere else), the fallback is a COPY of the camera object that the game does not know.
struct Photo{bool on;int mode;U64 cam,origCam,cloneGo;bool origOff;float yaw,pitch,fov,fov0;U64 hud[96];int nhud;bool hudHidden,hKey;long mx,my;bool looking;U64 last;UPTR timer;U64 off[64];int noff;float pos0[3],rot0[4];bool saved;float lastPos[3];bool haveLast;int fought;U64 es;float rect0[4];bool rectSaved;}photo={};
// A static method with ONE parameter of type UnityEngine.Object (Instantiate(Object), Destroy(Object)); never the generic overloads.
void* ObjArgStatic(const char*name){void*c=FindClass("UnityEngine","Object");if(!c||!m.methods||!m.methodName||!m.methodFlags||!m.classFromType)return 0;if(m.kind==IL2CPP?(!m.paramCount||!m.param):(!m.monoSignature||!m.monoParamCount||!m.monoParam))return 0;void*iter=0;
 for(int n=0;n<2048;n++){void*fn=m.methods(c,&iter);if(!fn)break;if(!Eq(m.methodName(fn),name))continue;DWORD impl=0;if(!(m.methodFlags(fn,&impl)&0x10))continue;void*param=0;
  if(m.kind==IL2CPP){if(m.paramCount(fn)!=1)continue;param=m.param(fn,0);}else{void*sig=m.monoSignature(fn);if(!sig||m.monoParamCount(sig)!=1)continue;void*pi=0;param=m.monoParam(sig,&pi);}
  if(param&&m.typeKind(param)==0x12&&m.classFromType(param)==c)return fn;}return 0;}
bool FloatGetter(void*o,const char*g,float*out){if(!o||!m.unbox)return false;void*bx=ReadGetter(o,g);if(!bx||m.objectClass(bx)!=FindClass("System","Single"))return false;float*p=(float*)m.unbox(bx);if(!p)return false;*out=*p;return true;}
bool VecGetter(void*o,const char*g,const char*cls,int n,float*out){if(!o||!m.unbox)return false;void*bx=ReadGetter(o,g);if(!bx||m.objectClass(bx)!=FindClass("UnityEngine",cls))return false;float*p=(float*)m.unbox(bx);if(!p)return false;for(int k=0;k<n;k++)out[k]=p[k];return true;}
bool Vec3Getter(void*o,const char*g,float*out){return VecGetter(o,g,"Vector3",3,out);}
// Every live object of a component class (Object.FindObjectsOfType(Type)); returns the managed array or null.
void* FindAll(const char*ns,const char*cls){void*k=FindClass(ns,cls),*uo=FindClass("UnityEngine","Object");void*type=TypeOf(k);if(!type||!uo)return 0;void*fn=TypeLookup(uo,"FindObjectsOfType");if(!fn)return 0;void*args[1]={type};void*exc=0;void*arr=m.invoke(fn,0,args,&exc);return exc?0:arr;}
void PhotoHud(bool hide){if(hide){if(photo.hudHidden)return;const char*kinds[2][2]={{"UnityEngine","Canvas"},{"UnityEngine.UIElements","UIDocument"}};for(int q=0;q<2;q++){void*arr=FindAll(kinds[q][0],kinds[q][1]);if(!arr)continue;U64 n=MV_ARRLEN(arr);if(n>4096)continue;void**items=(void**)MV_ARRDATA(arr);
   for(U64 i=0;i<n&&photo.nhud<96;i++){void*c=items[i];int en=0;if(!Alive(c)||!BoolGetter(c,"get_enabled",&en)||!en)continue;int zero=0;if(Call1(c,"set_enabled",&zero)){U64 h=Keep(c);if(h)photo.hud[photo.nhud++]=h;}}}photo.hudHidden=true;}
 else{for(int i=0;i<photo.nhud;i++){void*c=Held(photo.hud[i]);if(Alive(c)){int one=1;Call1(c,"set_enabled",&one);}Drop(photo.hud[i]);}photo.nhud=0;photo.hudHidden=false;}}
// Engine components (UnityEngine.*: Camera, post-processing, render-pipeline data) are never switched off; game scripts,
// Cinemachine and the like are.
void ExcText(void*exc,const char*lead,char*out,int n){Copy(out,lead,n);if(!exc)return;typedef const char*(*Nm)(void*);static Nm nm=0;if(!nm)nm=(Nm)RtProc("mono_class_get_name","il2cpp_class_get_name");const char*s=nm?nm(m.objectClass(exc)):0;if(s){Append(out," (",n);Append(out,s,n);Append(out,")",n);}}
bool EngineClass(void*c){static const char*(*nsOf)(void*)=0;if(!nsOf)nsOf=(const char*(*)(void*))RtProc("mono_class_get_namespace","il2cpp_class_get_namespace");if(!nsOf||!c)return true;const char*ns=nsOf(c);if(!ns)return false;const char*a="UnityEngine";int i=0;for(;a[i];i++)if(ns[i]!=a[i])return false;return ns[i]==0||ns[i]=='.';}
// Switches off the game scripts on one object (deep: also its children). keep=true remembers them for switching back on.
void PhotoScriptsOff(void*go,bool deep,bool keep){void*bk=FindClass("UnityEngine","Behaviour");void*type=TypeOf(bk);if(!type||!go)return;void*fn=TypeArgInstance(m.objectClass(go),deep?"GetComponentsInChildren":"GetComponents");if(!fn)return;void*args[1]={type};void*exc=0;void*arr=m.invoke(fn,go,args,&exc);if(exc||!arr)return;U64 n=MV_ARRLEN(arr);if(n>2048)return;void**items=(void**)MV_ARRDATA(arr);void*al=FindClass("UnityEngine","AudioListener");
 for(U64 i=0;i<n;i++){void*c=items[i];if(!Alive(c))continue;void*k=m.objectClass(c);if(EngineClass(k)&&!(k==al&&!keep))continue;/* a script with its own OnDisable/OnEnable does things when switched off (a menu that thinks it ended): never touch those on the real camera */if(keep&&(MethodN(c,"OnDisable",0)||MethodN(c,"OnEnable",0)))continue;int en=0;if(!BoolGetter(c,"get_enabled",&en)||!en)continue;int zero=0;if(!Call1(c,"set_enabled",&zero))continue;if(keep&&photo.noff<64){U64 h=Keep(c);if(h)photo.off[photo.noff++]=h;}}}
void PhotoScriptsOn(){for(int i=0;i<photo.noff;i++){void*c=Held(photo.off[i]);if(Alive(c)){int one=1;Call1(c,"set_enabled",&one);}Drop(photo.off[i]);}photo.noff=0;}
void PhotoDropCopy(){if(photo.cloneGo){void*go=Held(photo.cloneGo);if(Alive(go)){void*d=ObjArgStatic("Destroy");if(d){void*args[1]={go};void*exc=0;m.invoke(d,0,args,&exc);}}Drop(photo.cloneGo);photo.cloneGo=0;}
 if(photo.origOff&&photo.origCam){void*c=Held(photo.origCam);if(Alive(c)){if(photo.rectSaved)Call1(c,"set_rect",photo.rect0);else{int one=1;Call1(c,"set_enabled",&one);}}}photo.origOff=false;photo.rectSaved=false;if(photo.origCam){Drop(photo.origCam);photo.origCam=0;}}
void PhotoOff(){if(photo.timer){KillTimer(0,photo.timer);photo.timer=0;}if(!photo.on)return;photo.on=false;PhotoHud(false);
 if(photo.mode==2)PhotoDropCopy();
 else if(photo.cam){void*cam=Held(photo.cam);if(Alive(cam)){void*t=ReadGetter(cam,"get_transform");if(photo.saved&&Alive(t)){Call1(t,"set_localPosition",photo.pos0);Call1(t,"set_localRotation",photo.rot0);}if(photo.fov0>0.f){float v=photo.fov0;Call1(cam,"set_fieldOfView",&v);}}}
 PhotoScriptsOn();if(photo.es){void*es=Held(photo.es);if(Alive(es)){int one=1;Call1(es,"set_enabled",&one);}Drop(photo.es);photo.es=0;}if(photo.cam){Drop(photo.cam);photo.cam=0;}photo.mode=0;photo.saved=false;}
// v0.10.575: the overlay helper keeps the flying keys away from the game and publishes them in shared memory
// "Local\\CheeseDigg.PhotoKeys.<pid>" (+0 magic CDPH, +4 pressed keys, +8/+12 mouse totals, +16 on). Read from there when
// it is on; otherwise from the keyboard state as before.
BYTE*photoKeys=0;bool photoShared=false;unsigned photoMask=0;
void PhotoKeysRead(){photoShared=false;if(!photoKeys){wchar_t name[64];const wchar_t*p=L"Local\\CheeseDigg.PhotoKeys.";int k=0;for(;p[k];k++)name[k]=p[k];DWORD pid=GetCurrentProcessId();wchar_t digits[12];int n=0;do{digits[n++]=L'0'+pid%10;pid/=10;}while(pid);while(n)name[k++]=digits[--n];name[k]=0;HANDLE map=OpenFileMappingW(4,0,name);if(map){photoKeys=(BYTE*)MapViewOfFile(map,4,0,0,64);CloseHandle(map);}}
 if(photoKeys&&*(unsigned*)photoKeys==0x48504443u&&*(unsigned*)(photoKeys+16)==1){photoMask=*(unsigned*)(photoKeys+4);photoShared=true;}}
bool PhotoDown(int vk){if(photoShared){static const int map[16]={0x57,0x53,0x41,0x44,0x45,0x51,0x20,0x11,0x10,0x25,0x27,0x26,0x28,0xDB,0xDD,0x48};if(vk==0x02)return (photoMask&(1u<<16))!=0;for(int i=0;i<16;i++)if(map[i]==vk)return (photoMask&(1u<<i))!=0;return false;}return (GetAsyncKeyState(vk)&0x8000)!=0;}
// Fallback: a copy of the camera object, placed where the camera is, with its game scripts off; the game's camera is off meanwhile.
bool PhotoUseCopy(void*cam){void*go=ReadGetter(cam,"get_gameObject");void*inst=Alive(go)?ObjArgStatic("Instantiate"):0;if(!inst)return false;void*args[1]={go};void*exc=0;void*copy=m.invoke(inst,0,args,&exc);if(exc||!Alive(copy))return false;void*ccam=GetComp(copy,"UnityEngine","Camera");
 if(!ccam){void*d=ObjArgStatic("Destroy");if(d){void*a2[1]={copy};void*e2=0;m.invoke(d,0,a2,&e2);}return false;}
 void*t0=ReadGetter(cam,"get_transform"),*t1=ReadGetter(copy,"get_transform");float p[3],q[4];if(Alive(t0)&&Alive(t1)){if(Vec3Getter(t0,"get_position",p))Call1(t1,"set_position",p);if(VecGetter(t0,"get_rotation","Quaternion",4,q))Call1(t1,"set_rotation",q);}
 PhotoScriptsOff(copy,true,false);int one=1;Call1(ccam,"set_enabled",&one);/* the game must never adopt the copy as its main camera, and its own camera stays on (systems tied to it keep running) but draws nothing */{void*s=NewStr("Untagged");if(s)Call1(copy,"set_tag",s);}photo.rectSaved=VecGetter(cam,"get_rect","Rect",4,photo.rect0);if(photo.rectSaved){float none[4]={0,0,0,0};if(Call1(cam,"set_rect",none))photo.origOff=true;else photo.rectSaved=false;}if(!photo.rectSaved){int en=0;if(BoolGetter(cam,"get_enabled",&en)&&en){int zero=0;if(Call1(cam,"set_enabled",&zero))photo.origOff=true;}}
 photo.cloneGo=Keep(copy);photo.origCam=Keep(cam);U64 h=Keep(ccam);if(!h){PhotoDropCopy();return false;}if(photo.cam)Drop(photo.cam);photo.cam=h;photo.mode=2;photo.haveLast=false;photo.fought=0;return true;}
void PhotoStep(){if(!photo.on)return;if(!session||(heartbeat&&GetTickCount64()-heartbeat>6000)){PhotoOff();return;}void*cam=Held(photo.cam);if(!Alive(cam)){PhotoOff();return;}
 U64 now=GetTickCount64();float dt=(float)(now-photo.last)/1000.f;photo.last=now;if(dt<=0.f)return;if(dt>0.1f)dt=0.1f;
 void*t=ReadGetter(cam,"get_transform");if(!Alive(t))return;
 // did the game move its camera since our last step? A few times in a row = something else drives it: use a copy instead
 if(photo.mode==1&&photo.haveLast){float p[3];if(Vec3Getter(t,"get_position",p)){float d=0;for(int k=0;k<3;k++){float x=p[k]-photo.lastPos[k];d+=x<0?-x:x;}if(d>0.002f){if(++photo.fought>=6){void*t0=t;if(photo.saved){Call1(t0,"set_localPosition",photo.pos0);Call1(t0,"set_localRotation",photo.rot0);}if(photo.fov0>0.f){float v=photo.fov0;Call1(cam,"set_fieldOfView",&v);}PhotoScriptsOn();photo.saved=false;if(PhotoUseCopy(cam)){cam=Held(photo.cam);t=ReadGetter(cam,"get_transform");if(!Alive(t))return;}else{photo.mode=3;/* no copy possible: keep trying on the game camera */}}}else photo.fought=0;}}
 DWORD pid=0;GetWindowThreadProcessId(GetForegroundWindow(),&pid);bool front=pid==GetCurrentProcessId();float mv[3]={0,0,0};PhotoKeysRead();
 if(front){float speed=(PhotoDown(0x10)?12.f:3.f)*dt;if(PhotoDown('W'))mv[2]+=speed;if(PhotoDown('S'))mv[2]-=speed;if(PhotoDown('D'))mv[0]+=speed;if(PhotoDown('A'))mv[0]-=speed;if(PhotoDown('E')||PhotoDown(0x20))mv[1]+=speed;if(PhotoDown('Q')||PhotoDown(0x11))mv[1]-=speed;
  float turn=90.f*dt;if(PhotoDown(0x25))photo.yaw-=turn;if(PhotoDown(0x27))photo.yaw+=turn;if(PhotoDown(0x26))photo.pitch-=turn;if(PhotoDown(0x28))photo.pitch+=turn;
  long pt[2]={0,0};bool havePt=photoShared;if(photoShared){pt[0]=*(int*)(photoKeys+8);pt[1]=*(int*)(photoKeys+12);}else havePt=GetCursorPos(pt)!=0;if(havePt){if(PhotoDown(0x02)){if(photo.looking){photo.yaw+=(float)(pt[0]-photo.mx)*0.15f;photo.pitch+=(float)(pt[1]-photo.my)*0.15f;}photo.looking=true;}else photo.looking=false;photo.mx=pt[0];photo.my=pt[1];}
  if(PhotoDown(0xDB))photo.fov+=30.f*dt;if(PhotoDown(0xDD))photo.fov-=30.f*dt;bool h=PhotoDown('H');if(h&&!photo.hKey)PhotoHud(!photo.hudHidden);photo.hKey=h;}else photo.looking=false;
 if(photo.pitch>89.f)photo.pitch=89.f;if(photo.pitch<-89.f)photo.pitch=-89.f;while(photo.yaw>360.f)photo.yaw-=360.f;while(photo.yaw<0.f)photo.yaw+=360.f;if(photo.fov<8.f)photo.fov=8.f;if(photo.fov>140.f)photo.fov=140.f;
 float e[3]={photo.pitch,photo.yaw,0.f};Call1(t,"set_eulerAngles",e);if(mv[0]!=0.f||mv[1]!=0.f||mv[2]!=0.f)Call1(t,"Translate",mv);
 float cur=0.f;if(FloatGetter(cam,"get_fieldOfView",&cur)){float d=cur-photo.fov;if(d<0)d=-d;if(d>0.01f){float v=photo.fov;Call1(cam,"set_fieldOfView",&v);}}
 photo.haveLast=Vec3Getter(t,"get_position",photo.lastPos);}
void __stdcall PhotoTick(void*,UINT,UPTR,DWORD){__try{PhotoStep();}__except(1){__try{PhotoOff();}__except(1){photo.on=false;}}}
bool PhotoOn(BYTE*b){if(photo.on)return true;void*cc=FindClass("UnityEngine","Camera");void*cam=StaticGet0(cc,"get_main");if(!Alive(cam))cam=StaticGet0(cc,"get_current");if(!Alive(cam)){Error(b,"This game has no camera to fly right now. Load into the game world first.");return false;}
 void*t=ReadGetter(cam,"get_transform");if(!Alive(t)){Error(b,"The camera could not be taken over.");return false;}photo.cam=Keep(cam);if(!photo.cam){Error(b,"The camera could not be taken over.");return false;}
 photo.mode=1;photo.noff=0;photo.origOff=false;photo.cloneGo=photo.origCam=0;photo.haveLast=false;photo.fought=0;photo.saved=Vec3Getter(t,"get_localPosition",photo.pos0)&&VecGetter(t,"get_localRotation","Quaternion",4,photo.rot0);
 // game scripts on the camera object and on its parents, up to (not including) the object that moves the player
 void*node=ReadGetter(cam,"get_gameObject");for(int up=0;Alive(node)&&up<6;up++){if(up>0&&HasMover(node))break;PhotoScriptsOff(node,false,true);void*nt=ReadGetter(node,"get_transform");void*pt=Alive(nt)?ReadGetter(nt,"get_parent"):0;node=Alive(pt)?ReadGetter(pt,"get_gameObject"):0;}
 float e[3]={0,0,0};Vec3Getter(t,"get_eulerAngles",e);photo.pitch=e[0]>180.f?e[0]-360.f:e[0];photo.yaw=e[1];photo.fov=60.f;photo.fov0=FloatGetter(cam,"get_fieldOfView",&photo.fov)?photo.fov:-1.f;
 photo.nhud=0;photo.hudHidden=false;photo.hKey=PhotoDown('H');photo.looking=false;photo.last=GetTickCount64();photo.on=true;PhotoHud(true);/* the game's menus must not react to the flying keys (W, arrows, Space...): its UI event system is off meanwhile */{void*es=StaticGet0(FindClass("UnityEngine.EventSystems","EventSystem"),"get_current");int en=0;photo.es=0;if(Alive(es)&&BoolGetter(es,"get_enabled",&en)&&en){int zero=0;if(Call1(es,"set_enabled",&zero))photo.es=Keep(es);}}if(!photo.timer)photo.timer=SetTimer(0,0,15,(void*)&PhotoTick);return true;}
bool PhotoOp(BYTE*b,bool on){bool ok=true;if(on)ok=PhotoOn(b);else PhotoOff();*(int*)(b+2720)=photo.on?1:0;*(int*)(b+2724)=photo.on&&photo.mode==2?1:0;*(int*)(b+2728)=photo.nhud;*(float*)(b+2732)=photo.on?photo.fov:0.f;*(int*)(b+2736)=photo.noff;void*c=photo.on?Held(photo.cam):0;void*t=Alive(c)?ReadGetter(c,"get_transform"):0;float p[3]={0,0,0};if(Alive(t))Vec3Getter(t,"get_position",p);for(int k=0;k<3;k++)*(float*)(b+2740+k*4)=p[k];return ok;}
bool PhotoSafe(BYTE*b,bool on){__try{return PhotoOp(b,on);}__except(1){__try{PhotoOff();}__except(1){photo.on=false;}Error(b,"Photo mode could not start in this game.");return false;}}
// Action cheat (0.10.565): runs ONE of the game's own functions that takes no arguments, on the game's own thread.
// "ns|Class|field|Method" at b+2500: Class.field is the static field (or <find>) that holds the object; an empty field
// means a static function. Nothing else can be called: no arguments, no code from outside the game.
bool CallActionInner(BYTE*b){char list[300];Copy(list,(const char*)(b+2500),300);char part[4][NAME];int f=0,k=0;for(int q=0;q<4;q++)part[q][0]=0;
 for(int at=0;list[at];at++){if(list[at]=='|'){part[f][k]=0;if(f<3)f++;k=0;}else if(k<NAME-1)part[f][k++]=list[at];}part[f][k]=0;
 if(f!=3||!part[1][0]||!part[3][0]){Error(b,"Invalid game action");return false;}void*c=FindClass(part[0],part[1]);if(!c){Error(b,"This game version no longer has that action.");return false;}
 void*o=0;if(part[2][0]){if(!Anchor(c,part[2],&o)||!Alive(o)){Error(b,"Load into your save first: the game object for this action is not there yet.");return false;}}
 void*fn=o?MethodN(o,part[3],0):m.method(c,part[3],0);if(!fn){Error(b,"This game version no longer has that action.");return false;}
 void*exc=0;m.invoke(fn,o,0,&exc);if(exc){Error(b,"The game reported an error while running that action.");return false;}return true;}
bool CallAction(BYTE*b){__try{return CallActionInner(b);}__except(1){Error(b,"The game could not run that action.");return false;}}

// ---- Item giver (0.10.628): read a game's item list, give an item with the game's own function, count it ----
// Request text at b+2500 split by '|'. Item ids/names come back in pages (the shared area is 4 KB):
//   op 125 "ns|Class|holder|listField|nameField|idMember"  start index b+32 -> lines "id\tname\n" at b+3000 (<=1080 bytes),
//          total b+2804, next index b+2808. idMember: an int field, "method()" (no input, returns int) or empty (= position).
//   op 126 "ns|Class|holder|method|spec"  spec = one letter per input: i item id, n amount, t true, f false, z zero.
//          item id b+32, amount b+24 (double). Result b+2812: 1 true, 0 false, -1 nothing returned.
//   op 127 "ns|Class|holder|method"  item id b+32 -> count (int) at b+2808.
int SplitReq(BYTE*b,char part[][NAME],int maxParts){char list[300];Copy(list,(const char*)(b+2500),300);int f=0,k=0;for(int q=0;q<maxParts;q++)part[q][0]=0;
 for(int at=0;list[at];at++){if(list[at]=='|'){part[f][k]=0;if(f<maxParts-1)f++;else return -1;k=0;}else if(k<NAME-1)part[f][k++]=list[at];}part[f][k]=0;return f+1;}
void IntText(int v,char*out){char tmp[16];int n=0;bool neg=v<0;unsigned u=neg?(unsigned)(-(long long)v):(unsigned)v;do{tmp[n++]=(char)('0'+u%10);u/=10;}while(u&&n<12);int i=0;if(neg)out[i++]='-';while(n)out[i++]=tmp[--n];out[i]=0;}
bool ItemHolder(BYTE*b,char part[][NAME],void**holder){void*c=FindClass(part[0],part[1]);if(!c){Error(b,"This game version no longer has its item list.");return false;}
 char chain[NAME];Copy(chain,part[2],NAME);char*rest=0;for(int q=0;chain[q];q++)if(chain[q]=='.'){chain[q]=0;rest=chain+q+1;break;}
 if(!chain[0]||!Anchor(c,chain,holder)||!Alive(*holder)){Error(b,"Load into your save first: the game's inventory is not there yet.");return false;}
 while(rest&&*rest){char*nx=0;for(int q=0;rest[q];q++)if(rest[q]=='.'){rest[q]=0;nx=rest+q+1;break;}
  void*o=*holder,*next=0;void*fd=Field(m.objectClass(o),rest);if(fd&&!IsStatic(fd))m.get(o,fd,&next);else{char g[NAME];Copy(g,"get_",NAME);Append(g,rest,NAME);void*fn=MethodN(o,g,0);if(fn){void*exc=0;next=m.invoke(fn,o,0,&exc);if(exc)next=0;}}
  if(!next||!Alive(next)){Error(b,"Load into your save first: the game's inventory is not there yet.");return false;}*holder=next;rest=nx;}
 return true;}
// the text of a member: a text field, or a method with no input ("Name()") or one true/false input ("Name(1)")
void MemberText(void*it,const char*spec,char*out,int n,bool u8=false){out[0]=0;char nm[NAME];Copy(nm,spec,NAME);int L=0;while(nm[L])L++;
 if(L>2&&nm[L-1]==')'){int args=nm[L-2]=='('?0:1;for(int q=0;nm[q];q++)if(nm[q]=='('){nm[q]=0;break;}void*fn=MethodN(it,nm,args);if(!fn)return;int one=1;void*a1[1]={&one};void*exc=0;void*s=m.invoke(fn,it,args?a1:0,&exc);if(!exc){if(u8)StrOut8(s,out,n);else StrOut(s,out,n);}return;}
 void*f=Field(m.objectClass(it),nm);if(!f||IsStatic(f))return;if(m.typeKind(m.fieldType(f))!=0x0e)return;void*s=0;m.get(it,f,&s);if(u8)StrOut8(s,out,n);else StrOut(s,out,n);}
/* 0.10.702 shared item list reader. Path "a.b.list" or "a.b.list>groups": the list's entries, then (groups of groups, like
   Slime Rancher 2's item groups) the entries of every object in the groups list, and their groups, up to 4 levels, each once. */
static void* gItems[20000];
static bool ListData(void*o,const char*name,void***data,long long*count){*data=0;*count=0;if(!o||!name||!name[0])return false;void*f=Field(m.objectClass(o),name);if(!f||IsStatic(f))return false;void*arr=0;m.get(o,f,&arr);if(!arr)return false;
 int k=m.typeKind(m.fieldType(f));if(k==0x1d){*count=(long long)MV_ARRLEN(arr);*data=(void**)MV_ARRDATA(arr);}else{void*fi=Field(m.objectClass(arr),"_items"),*fs=Field(m.objectClass(arr),"_size");if(!fi||!fs)return false;void*inner=0;int size=0;m.get(arr,fi,&inner);m.get(arr,fs,&size);if(!inner)return false;long long c=size;if(c>(long long)MV_ARRLEN(inner))c=(long long)MV_ARRLEN(inner);*count=c;*data=(void**)MV_ARRDATA(inner);}
 if(*count<0||*count>200000){*count=0;return false;}return true;}
static void GatherGroup(void*o,const char*list,const char*groups,int depth,int*n,void**seen,int*ns){if(!o||depth>4||*n>=20000)return;for(int s=0;s<*ns;s++)if(seen[s]==o)return;if(*ns<512)seen[(*ns)++]=o;
 void**d=0;long long c=0;if(ListData(o,list,&d,&c))for(long long i=0;i<c&&*n<20000;i++){void*it=d[i];if(!it||!Alive(it))continue;bool dup=false;for(int q=0;q<*n;q++)if(gItems[q]==it){dup=true;break;}if(!dup)gItems[(*n)++]=it;}
 if(groups&&groups[0]&&ListData(o,groups,&d,&c))for(long long i=0;i<c;i++){void*g=d[i];if(g&&Alive(g))GatherGroup(g,list,groups,depth+1,n,seen,ns);}}
/* returns the item count (gItems filled) or -1 when the list cannot be read */
static int GatherList(void*o,const char*path){if(!o||!path||!path[0])return -1;void*lo=o;char lp[NAME];Copy(lp,path,NAME);char*seg=lp;char*grp=0;for(int q=0;lp[q];q++)if(lp[q]=='>'){lp[q]=0;grp=lp+q+1;break;}
 for(int q=0;lp[q];q++)if(lp[q]=='.'){lp[q]=0;void*fd=Field(m.objectClass(lo),seg);void*nx=0;if(fd&&!IsStatic(fd))m.get(lo,fd,&nx);if(!nx)return -1;lo=nx;seg=lp+q+1;}
 if(!grp){void**d=0;long long c=0;if(!ListData(lo,seg,&d,&c))return -1;int n=0;for(long long i=0;i<c&&n<20000;i++)gItems[n++]=d[i];return n;}
 int n=0,ns=0;static void*seen[512];GatherGroup(lo,seg,grp,0,&n,seen,&ns);return n;}
bool ItemsInner(BYTE*b){char part[6][NAME];if(SplitReq(b,part,6)!=6||!part[1][0]||!part[3][0]||!part[4][0]){Error(b,"Invalid item list request");return false;}
 void*o=0;if(!ItemHolder(b,part,&o))return false;int gc=GatherList(o,part[3]);if(gc<0){Error(b,"The item list is empty right now.");return false;}long long count=gc;void**data=gItems;
 int start=*(int*)(b+32);if(start<0)start=0;char*out=(char*)(b+3000);out[0]=0;int used=0;int i=start;
 bool method=false;char idName[NAME];Copy(idName,part[5],NAME);int L=0;while(idName[L])L++;if(L>2&&idName[L-1]==')'&&idName[L-2]=='('){idName[L-2]=0;method=true;}
 for(;i<count;i++){void*it=data[i];char line[300];char num[16];int id=i;char nm[96];nm[0]=0;
  char key[NAME];key[0]=0;
  if(it){if(part[4][0]!='@')MemberText(it,part[4],nm,96,true);
   if(idName[0]&&!method){void*kf=Field(m.objectClass(it),idName);if(kf&&!IsStatic(kf)&&m.typeKind(m.fieldType(kf))==0x0e){MemberText(it,idName,key,NAME);}}
   if(idName[0]&&!key[0]){if(method){void*fn=MethodN(it,idName,0);if(fn){void*exc=0;void*boxed=m.invoke(fn,it,0,&exc);if(!exc&&boxed&&m.unbox){const int*p=(const int*)m.unbox(boxed);if(p)id=*p;}}}else{void*idf=Field(m.objectClass(it),idName);if(idf&&!IsStatic(idf)){int v=0;m.get(it,idf,&v);id=v;}}}}
  if(it&&part[4][0]=='@'){void*hf=MethodN(o,part[4]+1,1);if(hf){int iv=id;void*ha[1]={&iv};void*he=0;void*hs=m.invoke(hf,o,ha,&he);if(!he)StrOut8(hs,nm,96);}}
  IntText(id,num);line[0]=0;Append(line,num,300);Append(line,"\t",300);Append(line,it?nm:"",120);char pos[16];IntText(i,pos);Append(line,"\t",300);Append(line,pos,300);if(key[0]){Append(line,"\t",300);Append(line,key,300);}Append(line,"\n",300);int n=0;while(line[n])n++;
  if(used+n>=1080)break;Copy(out+used,line,1090-used);used+=n;}
 *(int*)(b+2804)=(int)count;*(int*)(b+2808)=i;return true;}
const char* ClsName(void*o){typedef const char*(*Nm)(void*);static Nm nm=0;if(!nm)nm=(Nm)RtProc("mono_class_get_name","il2cpp_class_get_name");return (o&&nm)?nm(m.objectClass(o)):"-";}
void Hex(unsigned long long v,char*out){const char*d="0123456789abcdef";char t[20];int n=0;do{t[n++]=d[v&15];v>>=4;}while(v&&n<16);int i=0;out[i++]='0';out[i++]='x';while(n)out[i++]=t[--n];out[i]=0;}
bool ItemDebugInner(BYTE*b){char part[6][NAME];if(SplitReq(b,part,6)!=6){Error(b,"Invalid");return false;}char*out=(char*)(b+3000);out[0]=0;char tmp[64];
 void*o=0;if(!ItemHolder(b,part,&o))return false;Append(out,"holder ",1080);Append(out,ClsName(o),1080);Hex((unsigned long long)o,tmp);Append(out," ",1080);Append(out,tmp,1080);
 void*f=Field(m.objectClass(o),part[3]);if(!f){Append(out," nolist",1080);return true;}void*arr=0;m.get(o,f,&arr);Append(out," list ",1080);Append(out,ClsName(arr),1080);
 void*fi=arr?Field(m.objectClass(arr),"_items"):0;void*inner=0;if(fi)m.get(arr,fi,&inner);if(!inner){Append(out," noinner",1080);return true;}void*it=((void**)MV_ARRDATA(inner))[0];Append(out," item0 ",1080);Append(out,ClsName(it),1080);
 void*nf=Field(m.objectClass(it),part[4][0]=='@'?"iconPath":part[4]);if(nf){int k=m.typeKind(m.fieldType(nf));IntText(k,tmp);Append(out," fieldkind ",1080);Append(out,tmp,1080);void*s=0;m.get(it,nf,&s);Hex((unsigned long long)s,tmp);Append(out," s=",1080);Append(out,tmp,1080);
  if(s){Append(out," scls ",1080);Append(out,ClsName(s),1080);typedef int(*L)(void*);L len=(L)RtProc("mono_string_length","il2cpp_string_length");Append(out," lenfn ",1080);Hex((unsigned long long)len,tmp);Append(out,tmp,1080);if(len){IntText(len(s),tmp);Append(out," len ",1080);Append(out,tmp,1080);}char t8[96];StrOut8(s,t8,96);Append(out," u8=[",1080);Append(out,t8,1080);Append(out,"]",1080);char t1[96];StrOut(s,t1,96);Append(out," old=[",1080);Append(out,t1,1080);Append(out,"]",1080);}}
 else Append(out," nofield",1080);
 void*idf=Field(m.objectClass(it),part[5]);int id=0;if(idf)m.get(it,idf,&id);IntText(id,tmp);Append(out," id ",1080);Append(out,tmp,1080);
 if(part[4][0]=='@'){void*hf=MethodN(o,part[4]+1,1);Append(out,hf?" method ok":" nomethod",1080);if(hf){int iv=id;void*ha[1]={&iv};void*he=0;void*hs=m.invoke(hf,o,ha,&he);if(he){Append(out," exc ",1080);Append(out,ClsName(he),1080);}else{Hex((unsigned long long)hs,tmp);Append(out," ret ",1080);Append(out,tmp,1080);if(hs){Append(out," rcls ",1080);Append(out,ClsName(hs),1080);char t8[96];StrOut8(hs,t8,96);Append(out," [",1080);Append(out,t8,1080);Append(out,"]",1080);}}}}
 return true;}
const char* KName(void*c){typedef const char*(*Nm)(void*);static Nm nm=0;if(!nm)nm=(Nm)RtProc("mono_class_get_name","il2cpp_class_get_name");return (c&&nm)?nm(c):"-";}
int ProbeStep(void*c,int what,void**res){__try{if(what==0){*res=m.parent(c);return 1;}if(what==1){*res=m.method(c,"get_Self",0);return 1;}if(what==2){*res=m.field(c,"self");return 1;}if(what==3){void*exc=0;*res=m.invoke(*res,0,0,&exc);return exc?2:1;}}__except(1){return -1;}return 0;}
void ProbeChain(void*klass,char*out){char tmp[32];for(void*c=klass;c;){Append(out," [",1080);Append(out,KName(c),1080);void*r=0;int a=ProbeStep(c,1,&r);Append(out,a<0?" getSelf CRASH":r?" getSelf yes":" getSelf no",1080);if(a>0&&r){int b2=ProbeStep(c,3,&r);Append(out,b2<0?" call CRASH":b2==2?" call EXC":r?" call obj":" call null",1080);}
  void*f=0;int fz=ProbeStep(c,2,&f);Append(out,fz<0?" field CRASH":f?" field yes":" field no",1080);Append(out,"]",1080);void*p=0;if(ProbeStep(c,0,&p)<0){Append(out," parent CRASH",1080);break;}c=p;}}
bool CountDebugInner(BYTE*b){char part[6][NAME];int parts=SplitReq(b,part,6);char*out=(char*)(b+3000);out[0]=0;char tmp[64];if(parts<4){Error(b,"Invalid");return false;}
 void*c=FindClass(part[0],part[1]);Append(out,c?"class ok":"noclass",1080);if(!c)return true;ProbeChain(c,out);char chain[NAME];Copy(chain,part[2],NAME);char*rest=0;for(int q=0;chain[q];q++)if(chain[q]=='.'){chain[q]=0;rest=chain+q+1;break;}
 void*o=0;bool an=Anchor(c,chain,&o);Append(out,an?" anchor ok ":" anchor FAIL ",1080);Append(out,ClsName(o),1080);if(!an)return true;
 while(rest&&*rest){char*nx=0;for(int q=0;rest[q];q++)if(rest[q]=='.'){rest[q]=0;nx=rest+q+1;break;}void*fd=Field(m.objectClass(o),rest);void*next=0;if(fd)m.get(o,fd,&next);Append(out," .",1080);Append(out,rest,1080);Append(out,fd?(next?"=":"=null"):"(nofield)",1080);if(!next)return true;Append(out,ClsName(next),1080);o=next;rest=nx;}
 void*fn=MethodN(o,part[3],1);Append(out,fn?" method ok":" nomethod",1080);if(!fn)return true;int id=*(int*)(b+32);void*args[1]={&id};void*exc=0;void*r=m.invoke(fn,o,args,&exc);Append(out,exc?" exc ":" ret ",1080);if(exc)Append(out,ClsName(exc),1080);else{Hex((unsigned long long)r,tmp);Append(out,tmp,1080);Append(out,m.unbox?" unbox ok":" NO UNBOX",1080);if(r&&m.unbox){IntText(*(int*)m.unbox(r),tmp);Append(out," value ",1080);Append(out,tmp,1080);}}return true;}
bool CountDebug(BYTE*b){__try{return CountDebugInner(b);}__except(1){Append((char*)(b+3000)," CRASHED",1080);return true;}}
bool ItemDebug(BYTE*b){__try{return ItemDebugInner(b);}__except(1){Append((char*)(b+3000)," CRASHED",1080);return true;}}
bool Items(BYTE*b){__try{return ItemsInner(b);}__except(1){Error(b,"The game's item list could not be read.");return false;}}
// 0.10.702 the entry at position pos of a list reached from o by a dotted field path ("_refineryTypeGroup._memberTypes"):
// games whose give function takes the item object itself (Slime Rancher 2: GadgetDirector.AddItem(IdentifiableType, count))
void* EntryAt(void*o,const char*path,int pos){if(!o||!path||!path[0]||pos<0)return 0;int count=GatherList(o,path);if(count<0||pos>=count)return 0;void*it=gItems[pos];return it&&Alive(it)?it:0;}
bool GiveInner(BYTE*b){char part[11][NAME];int parts=SplitReq(b,part,11);if((parts!=5&&parts!=6&&parts!=10)||!part[1][0]||!part[3][0]||!part[4][0]){Error(b,"Invalid item request");return false;}
 int n=0;while(part[4][n])n++;if(n<1||n>8){Error(b,"Invalid item request");return false;}
 void*o=0;if(!ItemHolder(b,part,&o))return false;void*fn=MethodN(o,part[3],n);if(!fn){Error(b,"This game version no longer has that item function.");return false;}
 int id=*(int*)(b+32);double av=*(double*)(b+24);int amount=av<1?1:av>9999?9999:(int)av;int vals[8];void*args[8];void*made=0;
 if(parts==10){/* 0.10.639 two-step giving: the factory makes the item (id, count), the add function takes it */void*mo=0;if(!ItemHolder(b,part+5,&mo))return false;int mn=0;while(part[9][mn])mn++;if(mn<1||mn>6){Error(b,"Invalid item request");return false;}void*mf=MethodN(mo,part[8],mn);if(!mf){Error(b,"This game version no longer has that item function.");return false;}int mv[6];void*ma[6];for(int q=0;q<mn;q++){char ch=part[9][q];if(ch!='i'&&ch!='n'&&ch!='z'&&ch!='f'&&ch!='t'){Error(b,"Invalid item request");return false;}mv[q]=ch=='i'?id:ch=='n'?amount:ch=='t'?1:0;ma[q]=&mv[q];}void*me=0;made=m.invoke(mf,mo,ma,&me);if(me||!made){char e[160];ExcText(me,"The game could not make that item",e,160);Error(b,e);return false;}}
 for(int q=0;q<n;q++){char ch=part[4][q];vals[q]=ch=='i'?id:ch=='n'?amount:ch=='t'?1:0;if(ch=='o'){if(!made){Error(b,"Invalid item request");return false;}args[q]=made;continue;}
  if(ch=='e'){if(parts!=6||!part[5][0]){Error(b,"Invalid item request");return false;}void*it=EntryAt(o,part[5],id);if(!it){Error(b,"That item is not in the game's list right now.");return false;}args[q]=it;continue;}if(ch=='s'){if(parts!=6||!part[5][0]){Error(b,"Invalid item request");return false;}void*s=NewStr(part[5]);if(!s){Error(b,"The game could not take the item name");return false;}args[q]=s;continue;}if(ch!='i'&&ch!='n'&&ch!='t'&&ch!='f'&&ch!='z'){Error(b,"Invalid item request");return false;}args[q]=&vals[q];}
 void*exc=0;void*boxed=m.invoke(fn,o,args,&exc);if(exc){Error(b,"The game refused to give that item.");return false;}
 int res=-1;if(boxed&&m.unbox&&Eq(ClsName(boxed),"Boolean")){const BYTE*p=(const BYTE*)m.unbox(boxed);if(p)res=*p?1:0;}*(int*)(b+2812)=res;return true;}
bool Give(BYTE*b){__try{return GiveInner(b);}__except(1){Error(b,"The game could not give that item.");return false;}}
bool CountInner(BYTE*b){char part[6][NAME];int parts=SplitReq(b,part,6);if(parts<4||!part[1][0]||!part[3][0]){Error(b,"Invalid item request");return false;}
 char letters[8];Copy(letters,parts>=5&&part[4][0]?part[4]:"i",8);int n=0;while(letters[n])n++;if(n<1||n>4){Error(b,"Invalid item request");return false;}
 void*o=0;if(!ItemHolder(b,part,&o))return false;void*fn=MethodN(o,part[3],n);if(!fn){Error(b,"This game version no longer has that item function.");return false;}
 int id=*(int*)(b+32);int vals[4];void*args[4];/*0.10.638*/for(int q=0;q<n;q++){char ch=letters[q];if(ch=='e'){if(parts<6||!part[5][0]){Error(b,"Invalid item request");return false;}args[q]=EntryAt(o,part[5],id);if(!args[q]){Error(b,"That item is not in the game's list right now.");return false;}continue;}if(ch=='s'){if(parts<6||!part[5][0]){Error(b,"Invalid item request");return false;}args[q]=NewStr(part[5]);if(!args[q]){Error(b,"The game could not take the item name");return false;}continue;}vals[q]=ch=='i'?id:ch=='t'?1:0;args[q]=&vals[q];}void*exc=0;void*boxed=m.invoke(fn,o,args,&exc);if(exc||!boxed||!m.unbox){char e[160];ExcText(exc,exc?"The game could not count that item":"The game could not count that item (no answer)",e,160);Error(b,e);return false;}const int*p=(const int*)m.unbox(boxed);if(!p){Error(b,"The game could not count that item.");return false;}*(int*)(b+2808)=*p;return true;}
bool CountItem(BYTE*b){__try{return CountInner(b);}__except(1){Error(b,"The game could not count that item (crashed).");return false;}}

// ---- Item icons (0.10.631): the game's own Unity functions draw an item's sprite into a small picture ----
//   op 128 "ns|Class|holder|listField|spriteField"  position b+32, size b+24 (16..128 px): Graphics.Blit of the sprite's part
//          of its texture into a RenderTexture, ReadPixels into a new Texture2D, ImageConversion.EncodeToPNG; the PNG is
//          kept here and its first piece returned. op 129: piece at offset b+32. Pieces: bytes at b+3000 (<=1080), total
//          size b+2804, piece length b+2808. The active render target is put back and the temporary objects released.
static BYTE iconBuf[262144];static int iconLen=0;
void* NewObj(void*klass){if(!klass)return 0;if(m.kind==IL2CPP){typedef void*(*F)(void*);F f=(F)RtProc("mono_none","il2cpp_object_new");return f?f(klass):0;}typedef void*(*G)(void*,void*);G g=(G)RtProc("mono_object_new","il2cpp_none");return g?g(m.domain,klass):0;}
// a method of klass (static or not) with exactly these parameter classes (overloads such as Graphics.Blit)
bool ParamTypes(void*fn,int n,void**out){if(m.kind==IL2CPP){if(!m.paramCount||!m.param||(int)m.paramCount(fn)!=n)return false;for(int k=0;k<n;k++)out[k]=m.param(fn,k);return true;}if(!m.monoSignature||!m.monoParamCount||!m.monoParam)return false;void*sig=m.monoSignature(fn);if(!sig||(int)m.monoParamCount(sig)!=n)return false;void*pi=0;for(int k=0;k<n;k++){out[k]=m.monoParam(sig,&pi);if(!out[k])return false;}return true;}
void* MethodSig(void*klass,const char*name,int n,void**types){if(!klass||!m.methods||!m.methodName||!m.classFromType||n>8)return 0;for(void*c=klass;c;c=m.parent(c)){void*it=0,*fn=0;while((fn=m.methods(c,&it))!=0){if(!Eq(m.methodName(fn),name))continue;void*pt[8];if(!ParamTypes(fn,n,pt))continue;bool ok=true;for(int k=0;k<n&&ok;k++)ok=types[k]&&m.classFromType(pt[k])==types[k];if(ok)return fn;}}return 0;}
// 2026-12-08: some games keep their own position copy and put the character back after a Transform move (7 Days to Die
// Entity.SetPosition(Vector3, bool)). The game's own scripts on the player object are asked once through a method with
// exactly this shape: SetPosition / Teleport / TeleportTo / SetPos / Warp taking (Vector3) or (Vector3, bool). Nothing else is called.
bool GameTeleport(void*go,float*v){void*bk=FindClass("UnityEngine","MonoBehaviour");void*type=TypeOf(bk);void*vec=FindClass("UnityEngine","Vector3");void*boo=FindClass("System","Boolean");if(!type||!go||!vec||!boo)return false;
 void*fn=TypeArgInstance(m.objectClass(go),"GetComponents");if(!fn)return false;void*args[1]={type};void*exc=0;void*arr=m.invoke(fn,go,args,&exc);if(exc||!arr)return false;U64 n=MV_ARRLEN(arr);if(n>256)return false;void**items=(void**)MV_ARRDATA(arr);
 const char*names[5]={"SetPosition","Teleport","TeleportTo","SetPos","Warp"};
 for(U64 i=0;i<n;i++){void*c=items[i];if(!Alive(c))continue;void*k=m.objectClass(c);if(EngineClass(k))continue;
  for(int j=0;j<5;j++){void*t2[2]={vec,boo};void*f2=MethodSig(k,names[j],2,t2);if(f2){int yes=1;void*a2[2]={v,&yes};exc=0;m.invoke(f2,c,a2,&exc);if(!exc)return true;}
   void*t1[1]={vec};void*f1=MethodSig(k,names[j],1,t1);if(f1){void*a1[1]={v};exc=0;m.invoke(f1,c,a1,&exc);if(!exc)return true;}}}
 return false;}void* Call0(void*o,const char*name){void*fn=MethodN(o,name,0);if(!fn)return 0;void*exc=0;void*r=m.invoke(fn,o,0,&exc);return exc?0:r;}
bool IconPiece(BYTE*b,int off){if(off<0||off>iconLen){Error(b,"Invalid icon piece");return false;}int n=iconLen-off;if(n>1080)n=1080;for(int i=0;i<n;i++)b[3000+i]=iconBuf[off+i];*(int*)(b+2804)=iconLen;*(int*)(b+2808)=n;return true;}
bool IconInner(BYTE*b){char part[9][NAME];int parts=SplitReq(b,part,9);if((parts!=5&&parts!=8&&parts!=9)||!part[1][0]||!part[3][0]||!part[4][0]){Error(b,"Invalid icon request");return false;}
 void*o=0;if(!ItemHolder(b,part,&o))return false;int gc=GatherList(o,part[3]);if(gc<0){Error(b,"No item list");return false;}long long count=gc;void**data=gItems;
 int pos=*(int*)(b+32);if(pos<0||pos>=count||!data[pos]){Error(b,"No such item");return false;}void*item=data[pos];
 double sd=*(double*)(b+24);int size=sd<16?16:sd>128?128:(int)sd;
 void*sprite=0;
 if(parts>=8){/* 0.10.635 the item names its picture; the game's own Class.Method(name) gives the Sprite */char pn[NAME];MemberText(item,part[4],pn,NAME);if(!pn[0]){Error(b,"This item has no picture");return false;}void*lc=FindClass(part[5],part[6]);if(!lc){Error(b,"No pictures for this game");return false;}char lt[8];Copy(lt,parts==9&&part[8][0]?part[8]:"s",8);int ln=0;while(lt[ln])ln++;if(ln<1||ln>4||lt[0]!='s'){Error(b,"Invalid icon request");return false;}void*cStr=FindClass("System","String"),*cBool=FindClass("System","Boolean");void*tS[4];int fv[4]={0,0,0,0};void*ga[4];for(int q=0;q<ln;q++){if(lt[q]=='s'||lt[q]=='z')tS[q]=cStr;else if(lt[q]=='f'){tS[q]=cBool;ga[q]=&fv[q];}else{Error(b,"Invalid icon request");return false;}if(lt[q]=='z')ga[q]=0;}void*gs=MethodSig(lc,part[7],ln,tS);if(!gs){Error(b,"No pictures for this game");return false;}void*ns=NewStr(pn);if(!ns){Error(b,"This item has no picture");return false;}ga[0]=ns;void*ge=0;sprite=m.invoke(gs,0,ga,&ge);if(ge||!sprite||!Alive(sprite)){Error(b,"This item has no picture");return false;}}
 else{void*sf=Field(m.objectClass(item),part[4]);if(!sf||IsStatic(sf)){Error(b,"This item has no picture");return false;}m.get(item,sf,&sprite);if(!sprite||!Alive(sprite)){Error(b,"This item has no picture");return false;}}
 /* 0.10.638 a loaded asset may be a whole Texture2D instead of a Sprite */bool whole=Eq(ClsName(sprite),"Texture2D");void*tex=whole?sprite:Call0(sprite,"get_texture");if(!tex||!Alive(tex)){Error(b,"This item's picture is not loaded");return false;}
 void*rb=whole?0:Call0(sprite,"get_textureRect");void*tw=Call0(tex,"get_width"),*th=Call0(tex,"get_height");if((!whole&&!rb)||!tw||!th||!m.unbox){Error(b,"This item's picture could not be read");return false;}
 int texW=*(const int*)m.unbox(tw),texH=*(const int*)m.unbox(th);float fullRect[4]={0,0,(float)texW,(float)texH};const float*rc=whole?fullRect:(const float*)m.unbox(rb);if(!rc||texW<=0||texH<=0||rc[2]<=0||rc[3]<=0){Error(b,"This item's picture could not be read");return false;}
 void*cInt=FindClass("System","Int32"),*cTex=FindClass("UnityEngine","Texture"),*cRT=FindClass("UnityEngine","RenderTexture"),*cT2=FindClass("UnityEngine","Texture2D"),*cV2=FindClass("UnityEngine","Vector2"),*cRect=FindClass("UnityEngine","Rect"),*cG=FindClass("UnityEngine","Graphics"),*cIC=FindClass("UnityEngine","ImageConversion");
 {char miss[128];miss[0]=0;const char*nm[8]={"Int32","Texture","RenderTexture","Texture2D","Vector2","Rect","Graphics","ImageConversion"};void*cs[8]={cInt,cTex,cRT,cT2,cV2,cRect,cG,cIC};for(int q=0;q<8;q++)if(!cs[q]){Append(miss,nm[q],128);Append(miss," ",128);}if(miss[0]){char e[128];Copy(e,"Missing class: ",128);Append(e,miss,128);Error(b,e);return false;}}
 void*tGT[2]={cInt,cInt};void*getTemp=MethodSig(cRT,"GetTemporary",2,tGT);void*tBlit[4]={cTex,cRT,cV2,cV2};void*blit=MethodSig(cG,"Blit",4,tBlit);void*getActive=m.method(cRT,"get_active",0);void*tSA[1]={cRT};void*setActive=MethodSig(cRT,"set_active",1,tSA);void*release=MethodSig(cRT,"ReleaseTemporary",1,tSA);
 void*tCt[2]={cInt,cInt};void*ctor=MethodSig(cT2,".ctor",2,tCt);void*tRP[3]={cRect,cInt,cInt};void*readPixels=MethodSig(cT2,"ReadPixels",3,tRP);void*tEnc[1]={cT2};void*enc=MethodSig(cIC,"EncodeToPNG",1,tEnc);void*destroy=ObjArgStatic("Destroy");
 {char miss[128];miss[0]=0;const char*nm[8]={"GetTemporary","Blit","get_active","set_active","ReleaseTemporary",".ctor","ReadPixels","EncodeToPNG"};void*fs2[8]={getTemp,blit,getActive,setActive,release,ctor,readPixels,enc};for(int q=0;q<8;q++)if(!fs2[q]){Append(miss,nm[q],128);Append(miss," ",128);}if(miss[0]){char e[128];Copy(e,"Missing function: ",128);Append(e,miss,128);Error(b,e);return false;}}
 void*exc=0;int w=size,h=size;void*gtArgs[2]={&w,&h};void*rt=m.invoke(getTemp,0,gtArgs,&exc);if(exc||!rt){Error(b,"The picture could not be drawn");return false;}
 void*prev=m.invoke(getActive,0,0,&exc);exc=0;
 float scale[2]={rc[2]/texW,rc[3]/texH},offs[2]={rc[0]/texW,rc[1]/texH};void*bArgs[4]={tex,rt,scale,offs};m.invoke(blit,0,bArgs,&exc);
 bool ok=!exc;void*png=0,*out=0;
 if(ok){void*saArgs[1]={rt};m.invoke(setActive,0,saArgs,&exc);ok=!exc;}
 if(ok){out=NewObj(cT2);ok=out!=0;if(ok){void*cArgs[2]={&w,&h};m.invoke(ctor,out,cArgs,&exc);ok=!exc;}}
 if(ok){float rr[4]={0,0,(float)w,(float)h};int z=0;void*rArgs[3]={rr,&z,&z};m.invoke(readPixels,out,rArgs,&exc);ok=!exc;}
 if(ok){void*ap=MethodN(out,"Apply",0);if(ap){m.invoke(ap,out,0,&exc);ok=!exc;}}
 if(ok){void*eArgs[1]={out};png=m.invoke(enc,0,eArgs,&exc);ok=!exc&&png;}
 {void*pa[1]={prev};void*e2=0;m.invoke(setActive,0,pa,&e2);void*ra[1]={rt};m.invoke(release,0,ra,&e2);if(out&&destroy){void*da[1]={out};m.invoke(destroy,0,da,&e2);}}
 if(!ok||!png){Error(b,"The picture could not be drawn");return false;}
 long long len=(long long)MV_ARRLEN(png);if(len<=0||len>(long long)sizeof(iconBuf)){Error(b,"The picture is too large");return false;}const BYTE*src=MV_ARRDATA(png);for(long long i=0;i<len;i++)iconBuf[i]=src[i];iconLen=(int)len;
 return IconPiece(b,0);}
bool Icon(BYTE*b){__try{return IconInner(b);}__except(1){Error(b,"The game could not draw that picture.");return false;}}
API HANDLE __stdcall CreateFileW(const wchar_t*,DWORD,DWORD,void*,DWORD,DWORD,void*);API DWORD __stdcall GetTempPathW(DWORD,wchar_t*);
#ifndef MV_TRACE
API int __stdcall WriteFile(void*,const void*,DWORD,DWORD*,void*);
#endif
#define CD_NOFILE ((HANDLE)(I64)-1)
// ---- 0.10.728 class list from the running game (IL2CPP): for games whose code files no reader understands (Unity 6000.6+).
// op 132: start = global class index at b+32 (0 = new list). Game classes (not System/Unity/Mono...) are appended as text to
// %TEMP%\cheesedigg-unity-classes-<pid>.txt for about 300 ms per call; total classes b+2804, next index b+2808, done b+2812.
// Lines: C ns name parentNs parentName declaring image / F name flags kind ns class elemNs elemClass / M name flags params ret pkinds
static BYTE dumpBuf[65536];static int dumpLen=0;static HANDLE dumpFile=CD_NOFILE;
void DumpFlush(){if(dumpFile!=CD_NOFILE&&dumpLen>0){DWORD w=0;WriteFile(dumpFile,dumpBuf,dumpLen,&w,0);}dumpLen=0;}
void DumpPut(const char*s){if(!s)s="";for(int i=0;s[i]&&i<400;i++){char c=s[i];if(c=='\t'||c=='\n'||c=='\r')c=' ';if(dumpLen>=(int)sizeof(dumpBuf)-2)DumpFlush();dumpBuf[dumpLen++]=(BYTE)c;}}
void DumpTab(){if(dumpLen>=(int)sizeof(dumpBuf)-2)DumpFlush();dumpBuf[dumpLen++]='\t';}
void DumpEnd(){if(dumpLen>=(int)sizeof(dumpBuf)-2)DumpFlush();dumpBuf[dumpLen++]='\n';}
void DumpNum(long long v){char t[24];int n=0;bool neg=v<0;if(neg)v=-v;do{t[n++]=(char)('0'+v%10);v/=10;}while(v&&n<20);char o[24];int k=0;if(neg)o[k++]='-';while(n)o[k++]=t[--n];o[k]=0;DumpPut(o);}
bool SkipImage(const char*n){if(!n)return true;const char*bad[]={"System","Unity","Mono.","mscorlib","netstandard","Microsoft.","Newtonsoft","Il2Cpp","__Generated"};for(int i=0;i<9;i++){int k=0;while(bad[i][k]&&n[k]==bad[i][k])k++;if(!bad[i][k])return true;}return false;}
void DumpClassName(void*c){typedef const char*(*Nm)(void*);static Nm ns=0;if(!ns)ns=(Nm)RtProc("mono_class_get_namespace","il2cpp_class_get_namespace");if(c){DumpPut(ns?ns(c):"");DumpTab();DumpPut(KName(c));}else{DumpTab();}}
void DumpType(void*t){int kind=t?(m.typeKind(t)&0xff):0;DumpNum(kind);DumpTab();void*c=(t&&m.classFromType&&(kind==0x11||kind==0x12||kind==0x15||kind==0x1d||kind==0x14))?m.classFromType(t):0;
 DumpClassName(c);DumpTab();void*e=(c&&(kind==0x1d||kind==0x14)&&m.elementClass)?m.elementClass(c):0;DumpClassName(e);}
bool ClassDumpInner(BYTE*b){if(m.kind!=IL2CPP){Error(b,"The class list is only needed for IL2CPP games");return false;}
 typedef U64(*CC)(void*);typedef void*(*CG)(void*,U64);typedef void*(*FI)(void*,void**);typedef const char*(*FN)(void*);typedef void*(*DT)(void*);typedef void*(*RT)(void*);
 static CC count=0;static CG get=0;static FI fields=0;static FN fname=0;static DT decl=0;static RT ret=0;
 if(!count){count=(CC)RtProc("","il2cpp_image_get_class_count");get=(CG)RtProc("","il2cpp_image_get_class");fields=(FI)RtProc("","il2cpp_class_get_fields");fname=(FN)RtProc("","il2cpp_field_get_name");decl=(DT)RtProc("","il2cpp_class_get_declaring_type");ret=(RT)RtProc("","il2cpp_method_get_return_type");}
 if(!count||!get||!fields||!fname){Error(b,"This game's Unity runtime has no class list functions");return false;}
 int start=*(int*)(b+32);if(start<0)start=0;
 if(start==0){LoadImages();if(dumpFile!=CD_NOFILE){CloseHandle(dumpFile);dumpFile=CD_NOFILE;}}
 if(dumpFile==CD_NOFILE){wchar_t path[300];DWORD n=GetTempPathW(260,path);if(!n||n>260){Error(b,"No temp folder");return false;}const wchar_t*p=L"cheesedigg-unity-classes-";int k=0;while(p[k]){path[n++]=p[k++];}DWORD pid=GetCurrentProcessId();wchar_t d[12];int dn=0;do{d[dn++]=(wchar_t)(L'0'+pid%10);pid/=10;}while(pid);while(dn)path[n++]=d[--dn];const wchar_t*x=L".txt";k=0;while(x[k])path[n++]=x[k++];path[n]=0;
  dumpFile=CreateFileW(path,4,1,0,start==0?2:4,0x100,0);if(dumpFile==CD_NOFILE){Error(b,"The class list file could not be written");return false;}}
 long long total=0;for(int i=0;i<imageCount;i++)if(!SkipImage(m.imageName(images[i])))total+=(long long)count(images[i]);
 U64 until=GetTickCount64()+300;long long g=0;int idx=start;dumpLen=0;
 for(int i=0;i<imageCount;i++){const char*in=m.imageName(images[i]);if(SkipImage(in))continue;U64 n=count(images[i]);
  if(g+(long long)n<=idx){g+=(long long)n;continue;}
  for(U64 j=(U64)(idx-g);j<n;j++,idx++){if(GetTickCount64()>until)goto out;void*c=get(images[i],j);if(!c)continue;
   DumpPut("C");DumpTab();DumpClassName(c);DumpTab();DumpClassName(m.parent(c));DumpTab();void*dc=decl?decl(c):0;DumpPut(dc?KName(dc):"");DumpTab();DumpPut(in);DumpEnd();
   void*it=0,*f=0;int nf=0;while((f=fields(c,&it))!=0&&nf<400){nf++;DumpPut("F");DumpTab();DumpPut(fname(f));DumpTab();DumpNum(m.fieldFlags(f));DumpTab();DumpType(m.fieldType(f));DumpEnd();}
   if(m.methods&&m.methodName){void*mi=0,*fn=0;int nm=0;while((fn=m.methods(c,&mi))!=0&&nm<400){nm++;DWORD impl=0;int pc=m.paramCount?(int)m.paramCount(fn):-1;DumpPut("M");DumpTab();DumpPut(m.methodName(fn));DumpTab();DumpNum(m.methodFlags?(long long)m.methodFlags(fn,&impl):0);DumpTab();DumpNum(pc);DumpTab();DumpNum(ret&&ret(fn)?(m.typeKind(ret(fn))&0xff):0);DumpTab();
    for(int q=0;q<pc&&q<6&&m.param;q++){void*pt=m.param(fn,q);if(q)DumpPut(",");DumpNum(pt?(m.typeKind(pt)&0xff):0);void*pcls=(pt&&m.classFromType&&((m.typeKind(pt)&0xff)==0x12||(m.typeKind(pt)&0xff)==0x11))?m.classFromType(pt):0;if(pcls){DumpPut(":");DumpPut(KName(pcls));}}DumpEnd();}}}
  g+=(long long)n;}
 out:
 DumpFlush();bool done=idx>=total;if(done){CloseHandle(dumpFile);dumpFile=CD_NOFILE;}
 *(int*)(b+2804)=(int)total;*(int*)(b+2808)=idx;*(int*)(b+2812)=done?1:0;return true;}
bool ClassDump(BYTE*b){__try{return ClassDumpInner(b);}__except(1){Error(b,"The game's class list could not be read.");return false;}}
bool Dispatch(BYTE*b){TRACE("dispatch op",*(int*)(b+12));faultSlot=-1;faultPhase="runtime request";if(GetTickCount64()>*(U64*)(b+16)){Error(b,"Request expired before the game could run it");return false;}if(!Init()){TRACE("init FAILED");Error(b,"The game's Unity runtime is not ready yet");return false;}TRACE("init ok kind",m.kind);*(int*)(b+448)=m.kind;
 DWORD token=*(DWORD*)(b+56);int op=*(int*)(b+12);if(session&&session!=token){Error(b,"Another trainer session is active");return false;}if(!session){session=token;HANDLE pin=0;GetModuleHandleExW(5,(const wchar_t*)&Dispatch,&pin);if(!timer)timer=SetTimer(0,0,250,(void*)&Watch);}heartbeat=GetTickCount64();
 if(op==3||op==4){PhotoOff();ResumePause();bool ok=RestoreAll();if(op==4){session=0;heartbeat=0;}if(!ok){FaultError(b);return false;}if(op==4){*(DWORD*)(b+44)=1;return true;}}
 else if(op==20){int i=*(int*)(b+32);if(i<0||i>=SLOTS||!DefineSlot(b,i)){Error(b,"Invalid cheat definition");return false;}}
 else if(op==21){TRACE("load images");LoadImages();TRACE("images",imageCount);}
 else if(op==132){faultPhase="class list";if(!ClassDump(b))return false;*(DWORD*)(b+44)=1;return true;}
 else if(op==130||op==131){faultPhase="item debug";if(!(op==130?ItemDebug(b):CountDebug(b)))return false;*(DWORD*)(b+44)=1;return true;}
 else if(op==128||op==129){faultPhase="item picture";if(!(op==128?Icon(b):IconPiece(b,*(int*)(b+32))))return false;*(DWORD*)(b+44)=1;return true;}
 else if(op==125||op==126||op==127){faultPhase=op==125?"item list":op==126?"give item":"count item";if(!(op==125?Items(b):op==126?Give(b):CountItem(b)))return false;*(DWORD*)(b+44)=1;return true;}
 else if(op==124){faultPhase="photo mode";if(!PhotoSafe(b,*(int*)(b+36)!=0))return false;*(DWORD*)(b+44)=1;return true;}
 else if(op==123){faultPhase="game action";if(!CallAction(b))return false;*(DWORD*)(b+44)=1;return true;}
 else if(op==122){faultPhase="pause";if(!SetPause(b,*(int*)(b+36)!=0)){Error(b,"This game can't be paused right now.");return false;}*(DWORD*)(b+44)=1;return true;}
 else if(op==120||op==121){faultPhase=op==120?"player position":"teleport";void*go=0;if(!FindPlayer(b,&go)){Error(b,"Your character wasn't found. Load into your save and stand in the game world.");return false;}if(op==120?!WritePlayer(b,go):!TeleportPlayer(b,go)){Error(b,op==120?"Your character's position can't be read right now.":"Your character couldn't be moved there.");return false;}*(DWORD*)(b+44)=1;return true;}
 else if(op==22){faultSlot=*(int*)(b+32);faultPhase="position observation";if(!ObservePosition(b,faultSlot)){Error(b,"No live component position is available for this target");return false;}*(DWORD*)(b+44)=1;return true;}
 else if(op==1){int i=*(int*)(b+32);bool on=*(int*)(b+36)!=0;double value=*(double*)(b+24);if(i<0||i>=SLOTS||!records[i].defined||value!=value){Error(b,"Invalid cheat request");return false;}Spec&s=specs[i];Record&r=records[i];
  if((s.kind==SCALE&&!(value>=0&&value<=100))||(s.kind==SET&&!(value>-1e12&&value<1e12))){Error(b,"Value is out of range");return false;}
  if(on){if(s.kind==TOGGLE||s.kind==FLAG||s.kind==LOCK||s.kind==CEIL)value=1;bool was=r.wanted;double before=r.value;r.value=value;r.wanted=true;if(!r.live&&!Acquire(i)){r.wanted=was;r.value=before;Error(b,"This cheat's target is not loaded right now; load into the game first");return false;}
   int alive=0;for(int j=0;j<r.n;j++){void*o=0;if(!HolderAt(r,j,&o))continue;alive++;Store(r,j,o,Goal(i,r,j,Load(r,j,o)));}if(!alive){Release(r);r.wanted=false;Error(b,"The game object changed; try again");return false;}*(double*)(b+432)=r.original[0];}
  else if(r.wanted){*(double*)(b+432)=r.original[0];RestoreOne(i);}}
 else if(op!=0){Error(b,"Unknown trainer request");return false;}
 for(int i=0;i<SLOTS;i++){float*out=(float*)(b+1024)+i;b[1536+i]=records[i].wanted?1:0;if(!records[i].defined){*out=-99999.f;continue;}Record&r=records[i];
  __try{if(r.live){void*o=0;int j=0;while(j<r.n&&!HolderAt(r,j,&o))j++;if(j==r.n){Release(r);*out=-99999.f;}else *out=Report(i,r,j,o);}else{Record t=r;void*h[H];if(Locate(i,t,h)){t.live=false;TRACE("report slot",i);*out=Report(i,t,0,h[0]);TRACE("reported x1000",(long long)(*out*1000));}else *out=-99999.f;}}__except(1){TRACE("report EXCEPTION slot",i);*out=-99999.f;}}
 *(DWORD*)(b+44)=1;return true;}
bool Safe(BYTE*b){__try{return Dispatch(b);}__except(1){TRACE("safe: EXCEPTION");FaultError(b);return false;}}
extern "C" __declspec(dllexport) LRESULT __stdcall CheeseDiggUnityHook(int code,WPARAM w,LPARAM l){if(code>=0&&w==1){MSG*msg=(MSG*)l;if(msg&&msg->message==RegisterWindowMessageW(L"CheeseDigg.UnityGeneric.v1")){wchar_t name[96];const wchar_t*prefix=L"Local\\CheeseDigg.UnityGeneric.";int k=0;while(prefix[k]){name[k]=prefix[k];k++;}DWORD pid=GetCurrentProcessId();wchar_t digits[12];int n=0;do{digits[n++]=L'0'+pid%10;pid/=10;}while(pid);while(n)name[k++]=digits[--n];name[k]=0;HANDLE map=OpenFileMappingW(0xf001f,0,name);if(map){BYTE*b=(BYTE*)MapViewOfFile(map,0xf001f,0,0,4096);if(b){if(*(DWORD*)b==0x4d56554e&&*(DWORD*)(b+4)==(DWORD)msg->wParam&&_InterlockedCompareExchange((long*)(b+8),2,1)==1){TRACE("hook: request");Safe(b);TRACE("hook: done");_InterlockedExchange((long*)(b+8),3);}UnmapViewOfFile(b);}CloseHandle(map);}}}return CallNextHookEx(0,code,w,l);}
extern "C" int __stdcall DllMain(HINSTANCE h,DWORD reason,void*){if(reason==1)DisableThreadLibraryCalls(h);return 1;}
extern "C" {int _fltused=0;}
extern "C" int __cdecl __C_specific_handler(void*a,void*b,void*c,void*d){typedef int(*Fn)(void*,void*,void*,void*);auto f=(Fn)GetProcAddress(GetModuleHandleW(L"ntdll.dll"),"__C_specific_handler");return f?f(a,b,c,d):1;}
