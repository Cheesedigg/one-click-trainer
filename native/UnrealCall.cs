using System;using System.IO;using System.Collections.Generic;using System.Runtime.InteropServices;using System.Threading;using System.IO.MemoryMappedFiles;using System.Text;
// Game actions for Unreal games (v0.10.612): a cheat that runs one of the game's own functions once, the way Ask for a
// cheat already does for Unity games ("Start Creative Mode"). Only functions declared by the GAME (not the engine) and
// only functions that take nothing and return nothing (the function's own property list is empty) are offered or run.
// The call itself goes through UnrealGameThread.dll on the game thread (see that file); everything else stays outside.
partial class UnrealGenericBridge{
 [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode,EntryPoint="LoadLibraryW")]static extern IntPtr UcLoadLibrary(string p);
 [DllImport("kernel32.dll",SetLastError=true,EntryPoint="GetProcAddress")]static extern IntPtr UcGetProcAddress(IntPtr h,string n);
 [DllImport("kernel32.dll",EntryPoint="FreeLibrary")]static extern bool UcFreeLibrary(IntPtr h);
 [DllImport("kernel32.dll",EntryPoint="GetTickCount64")]static extern ulong UcTicks();
 [DllImport("user32.dll",SetLastError=true,EntryPoint="SetWindowsHookExW")]static extern IntPtr UcHook(int id,IntPtr proc,IntPtr module,uint thread);
 [DllImport("user32.dll",EntryPoint="UnhookWindowsHookEx")]static extern bool UcUnhook(IntPtr h);
 [DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="RegisterWindowMessageW")]static extern uint UcMessage(string n);
 [DllImport("user32.dll",SetLastError=true,EntryPoint="PostMessageW")]static extern bool UcPost(IntPtr w,uint m,IntPtr a,IntPtr b);
 int childrenOff=-1;const int UFieldNext=0x28;long clsFunction;int peIndex=-1;long peAddr;bool callPoisoned;
 static readonly string[] SkipFn={"ExecuteUbergraph","UserConstructionScript","Receive","OnRep_","BndEvt_","InpActEvt_","InpAxisEvt_","InpAxisKeyEvt_","InpTchEvt_","K2Node_"};
 // UStruct::Children (UField list): between SuperStruct and ChildProperties, its first entry is a UFunction
 bool FunctionLayout(){if(childrenOff>0)return true;if(superOff<0||childPropsOff<0)return false;
  for(int k=superOff+8;k<childPropsOff;k+=8){long f;if(!TryQ(clsActor+k,out f)||f<0x10000)continue;long c;if(!TryQ(f+0x10,out c)||c<0x10000)continue;string cn;try{cn=ObjName(c);}catch{continue;}if(cn=="Function"){childrenOff=k;clsFunction=c;return true;}}
  return false;}
 static bool Skippable(string n){if(n==null||n.Contains("__"))return true;foreach(string s in SkipFn)if(n.StartsWith(s))return true;return false;}
 // game functions of an object's class (and its game parents) that take no parameters and return nothing
 IEnumerable<KeyValuePair<string,long>> GameFunctions(long cls){if(!FunctionLayout())yield break;var seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
  for(long c=cls;c!=0;c=SafeSuper(c)){if(!GameClass(c))continue;long f;if(!TryQ(c+childrenOff,out f))break;
   for(int i=0;f!=0&&i<2000;i++){long fc,props;string n=null;bool ok=TryQ(f+0x10,out fc)&&fc==clsFunction&&TryQ(f+childPropsOff,out props)&&props==0;if(ok){try{n=ObjName(f);}catch{n=null;}}
    if(ok&&n!=null&&System.Text.RegularExpressions.Regex.IsMatch(n,"^[A-Za-z][A-Za-z0-9_]{0,79}$")&&!Skippable(n)&&seen.Add(n))yield return new KeyValuePair<string,long>(n,f);
    if(!TryQ(f+UFieldNext,out f))break;}}}
 List<object> scanFunctions=new List<object>();
 void ScanFunctions(string anchor,List<string> via,long cls){if(scanFunctions.Count>=1500)return;string cname="?";try{cname=ObjName(cls);}catch{}
  try{foreach(var kv in GameFunctions(cls)){if(scanFunctions.Count>=1500)break;scanFunctions.Add(new Dictionary<string,object>{{"anchor",anchor},{"via",via.ToArray()},{"class",cname},{"function",kv.Key}});}}catch{}}
 // an object reached from an anchor through object links only (functions live on objects, not inside structs)
 long ObjectAt(string anchor,string[] via){long o=AnchorObject(anchor);if(o==0)return 0;foreach(string v in via){long p=Prop(ClassOf(o),v);if(p==0||FieldClassName(p)!="ObjectProperty")return 0;long next;if(!TryQ(o+D(p+propOffsetOff),out next)||next==0)return 0;o=next;}return o;}
 long imageEnd(){try{return baseAddr+process.MainModule.ModuleMemorySize;}catch{return baseAddr+0x20000000;}}
 // UObject::ProcessEvent at run time: the vtable entry (same index in every UObject class) whose code tests the
 // object-item "pending kill / unreachable" flags (UE4: 0x20000000, UE5: 0x60000000 at +8), preferring the one the
 // object's own override (AActor::ProcessEvent) jumps to. The index is learned once per connection.
 static bool FlagTest(byte[] b){for(int i=0;i+7<=b.Length;i++){if(b[i]==0xF7&&(b[i+1]&0xF8)==0x40&&(b[i+1]&7)!=4&&b[i+2]==8&&b[i+3]==0&&b[i+4]==0&&b[i+5]==0&&(b[i+6]==0x20||b[i+6]==0x60||b[i+6]==0x30))return true;if(b[i]==0xF6&&(b[i+1]&0xF8)==0x40&&(b[i+1]&7)!=4&&b[i+2]==0x0B&&(b[i+3]==0x20||b[i+3]==0x60||b[i+3]==0x30))return true;}return false;}
 static bool Ue4Prologue(byte[] b){byte[] p={0x40,0x55,0x56,0x57,0x41,0x54,0x41,0x55,0x41,0x56,0x41,0x57,0x48,0x81,0xEC};if(b.Length<24)return false;for(int i=0;i<p.Length;i++)if(b[i]!=p[i])return false;return b[17]==0&&b[18]==0&&b[19]==0x48&&b[20]==0x8D&&b[21]==0x6C&&b[22]==0x24;}
 byte[] Code(long f){byte[] b;try{b=Read(f,0x180);}catch{return null;}if(b[0]==0xE9){long t=f+5+BitConverter.ToInt32(b,1);try{b=Read(t,0x180);}catch{return null;}}return b;}
 static List<long> Targets(long f,byte[] b){var r=new List<long>();for(int i=0;i+5<=b.Length;i++)if(b[i]==0xE8||b[i]==0xE9)r.Add(f+i+5+BitConverter.ToInt32(b,i+1));return r;}
 string peNote="";
 void FindProcessEvent(){if(peIndex>=0)return;long end=imageEnd();long vtObj,vtComp=0,vtActor=0;vtObj=Q(clsActor);/* a UClass object: UClass does not override ProcessEvent */if(movement!=0)TryQ(movement,out vtComp);if(pawn!=0)TryQ(pawn,out vtActor);
  var cands=new List<int>();var called=new List<int>();int pick=-1;
  for(int i=0;i<220;i++){long f;if(!TryQ(vtObj+i*8L,out f)||f<baseAddr||f>=end)continue;if(vtComp!=0){long g;if(!TryQ(vtComp+i*8L,out g)||g!=f)continue;}byte[] code=Code(f);if(code==null)continue;
   bool calls=false;if(vtActor!=0){long ac;if(TryQ(vtActor+i*8L,out ac)&&ac!=f&&ac>=baseAddr&&ac<end){byte[] acode;try{acode=Read(ac,0x300);}catch{acode=null;}calls=acode!=null&&Targets(ac,acode).Contains(f);}}
   bool known=Ue4Prologue(code)||FlagTest(code);if(known)cands.Add(i);if(calls)called.Add(i);if(known&&calls&&pick<0)pick=i;}
  peNote="pattern "+string.Join(",",cands)+"; actor calls "+string.Join(",",called);
  if(pick<0&&cands.Count==1)pick=cands[0];if(pick<0)throw new Exception("Game actions are not available in this game yet (the engine's function call could not be identified: "+peNote+")");
  peIndex=pick;peAddr=Q(vtObj+pick*8L);}
 static readonly System.Text.RegularExpressions.Regex CallSpec=new System.Text.RegularExpressions.Regex("^(pawn|movement|controller|world)\\|([A-Za-z0-9_]{1,120}(\\.[A-Za-z0-9_]{1,120}){0,3})?\\|[A-Za-z][A-Za-z0-9_]{0,79}$");
 object CallFunction(string spec){if(spec==null||!CallSpec.IsMatch(spec))throw new Exception("Unknown game action");if(callPoisoned)throw new Exception("The last game action timed out. Reconnect the trainer before trying again.");
  string[] parts=spec.Split('|');string[] via=parts[1].Length>0?parts[1].Split('.'):new string[0];string fname=parts[2];
  Refresh(false);if(pawn==0)throw new Exception("Load into the game so your character can be found");
  long o=ObjectAt(parts[0],via);if(o==0)throw new Exception("This game action's object is not there right now");if(!IsLive(o))throw new Exception("This game action's object is not ready");
  long cls=ClassOf(o),fn=0;foreach(var kv in GameFunctions(cls))if(string.Equals(kv.Key,fname,StringComparison.OrdinalIgnoreCase)){fn=kv.Value;break;}
  if(fn==0)throw new Exception("This game function is not available in this version of the game");
  FindProcessEvent();long own;if(!TryQ(Q(o)+peIndex*8L,out own)||own<baseAddr||own>=imageEnd())throw new Exception("Game actions are not available for this object");
  long[,] guards={{o+0x10,cls},{fn+0x10,clsFunction},{fn+childPropsOff,0},{Q(o)+peIndex*8L,own}};
  DispatchCall(o,fn,own,guards);return Snapshot();}
 unsafe void DispatchCall(long obj,long fn,long pe,long[,] guards){DispatchCall(obj,fn,pe,guards,null);}
 unsafe void DispatchCall(long obj,long fn,long pe,long[,] guards,byte[] inputs){
  process.Refresh();IntPtr window=process.MainWindowHandle;uint pid;uint thread=GetWindowThreadProcessId(window,out pid);if(window==IntPtr.Zero||pid!=process.Id||thread==0)throw new Exception(gameName+"'s game window is not available");
  using(var map=MemoryMappedFile.CreateNew("Local\\CheeseDigg.UnrealCall."+pid,4096))using(var a=map.CreateViewAccessor()){byte* pointer=null;a.SafeMemoryMappedViewHandle.AcquirePointer(ref pointer);IntPtr module=IntPtr.Zero,hook=IntPtr.Zero;
   try{uint nonce=(uint)new Random().Next(1,int.MaxValue);a.Write(0,0x43554443u);a.Write(4,nonce);a.Write(12,inputs!=null?2:1);if(inputs!=null){if(inputs.Length>256)throw new Exception("This game function takes too much input");a.WriteArray(256,inputs,0,inputs.Length);}a.Write(24,obj);a.Write(32,fn);a.Write(40,baseAddr);a.Write(48,pe);a.Write(56,peIndex);a.Write(64,(long)UcTicks()+5000);int n=guards.GetLength(0);a.Write(72,n);for(int i=0;i<n;i++){a.Write(80+i*16,guards[i,0]);a.Write(88+i*16,guards[i,1]);}
    module=UcLoadLibrary(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"UnrealGameThread.dll"));if(module==IntPtr.Zero)throw new Exception("The game action component could not load: "+Marshal.GetLastWin32Error());IntPtr cb=UcGetProcAddress(module,"CheeseDiggUnrealHook");if(cb==IntPtr.Zero)throw new Exception("The game action component is damaged");
    hook=UcHook(3,cb,module,thread);if(hook==IntPtr.Zero)throw new Exception("Windows could not connect the game action: "+Marshal.GetLastWin32Error());Interlocked.Exchange(ref *(int*)(pointer+8),1);
    if(!UcPost(window,UcMessage("CheeseDigg.UnrealCall.v1"),new IntPtr(nonce),IntPtr.Zero))throw new Exception(gameName+" did not accept the game action");
    var watch=System.Diagnostics.Stopwatch.StartNew();while(Volatile.Read(ref *(int*)(pointer+8))!=3&&watch.ElapsedMilliseconds<6000)Thread.Sleep(10);
    if(Volatile.Read(ref *(int*)(pointer+8))!=3){if(Interlocked.CompareExchange(ref *(int*)(pointer+8),-1,1)==1)throw new Exception("The game did not run the action (is it paused in a menu or minimized?). Nothing was changed.");callPoisoned=true;throw new Exception("The game action timed out. Return to the game, then reconnect the trainer.");}
    int result=a.ReadByte(60);if(result==1){if(inputs!=null)a.ReadArray(256,inputs,0,inputs.Length);return;}
    var desc=new StringBuilder();for(int k=0;k<31;k++){char ch=(char)a.ReadUInt16(512+k*2);if(ch==0)break;desc.Append(ch);}
    throw new Exception(result==252?"The game runs its window on a different thread"+(desc.Length>0?" ("+desc+")":"")+", so game actions are not available yet. Nothing was changed.":result==253?"The game changed before the action could run. Nothing was changed.":result==254?"The engine's function call changed. Nothing was changed.":result==251?"The game was too slow to answer. Nothing was changed.":"The game action could not run ("+result+"). Nothing was changed.");
   }finally{Interlocked.CompareExchange(ref *(int*)(pointer+8),-1,1);if(hook!=IntPtr.Zero)UcUnhook(hook);if(module!=IntPtr.Zero)UcFreeLibrary(module);a.SafeMemoryMappedViewHandle.ReleasePointer();}}}
 // 0.10.635 parameters of a game function (FProperty flags sit right after ElementSize: CPF_Parm 0x80, OutParm 0x100, ReturnParm 0x400)
 List<Dictionary<string,object>> FunctionParams(long fn){var list=new List<Dictionary<string,object>>();long f;if(!TryQ(fn+childPropsOff,out f))return list;
  for(int i=0;f!=0&&i<40;i++){string t=FieldClassName(f),n=SafeName(f+fieldNameOff);long flags=0;TryQ(f+propSizeOff+4,out flags);int off=D(f+propOffsetOff),size=D(f+propSizeOff);string sub=null;
   if(t=="ObjectProperty"||t=="ClassProperty"||t=="StructProperty"||t=="SoftObjectProperty"){long s=StructOf(f);if(s!=0){try{sub=ObjName(s);}catch{}}}
   list.Add(new Dictionary<string,object>{{"name",n},{"type",t},{"sub",sub},{"off",off},{"size",size},{"parm",(flags&0x80)!=0},{"out",(flags&0x100)!=0},{"ret",(flags&0x400)!=0},{"flags",flags.ToString("X")}});
   if(!TryQ(f+fieldNextOff,out f))break;}return list;}
 // read-only survey: every loaded game function named like add/give item, with its owner class and inputs (nothing is called)
 object FunctionSurvey(string pattern,string ownerPattern=null){var ore=string.IsNullOrEmpty(ownerPattern)?null:new System.Text.RegularExpressions.Regex(ownerPattern,System.Text.RegularExpressions.RegexOptions.IgnoreCase);Snapshot0();FunctionLayout();var re=new System.Text.RegularExpressions.Regex(string.IsNullOrEmpty(pattern)?"(add|give|grant|spawn|award).*item|item.*(add|give)":pattern,System.Text.RegularExpressions.RegexOptions.IgnoreCase);
  var rows=new List<object>();for(int i=0;i<objs.Count&&rows.Count<400;i++){if(objClass[i]!=clsFunction)continue;long fn=objs[i];string n;try{n=ObjName(fn);}catch{continue;}if(!re.IsMatch(n))continue;long owner=0;string on="?";try{owner=Outer(fn);on=ObjName(owner);}catch{}
   if(owner!=0&&!GameClass(owner))continue;if(ore!=null&&!ore.IsMatch(on))continue;rows.Add(new Dictionary<string,object>{{"owner",on},{"function",n},{"params",FunctionParams(fn).ToArray()}});}
  return new Dictionary<string,object>{{"count",rows.Count},{"rows",rows.ToArray()}};}
 // read-only: members of a struct or class by name (offset, size, type)
 object StructInfo(string name){Snapshot0();for(int i=0;i<objs.Count;i++){string n;try{n=ObjName(objs[i]);}catch{continue;}if(!string.Equals(n,name,StringComparison.OrdinalIgnoreCase))continue;string cn;try{cn=ObjName(objClass[i]);}catch{continue;}if(cn!="ScriptStruct"&&cn!="Class"&&cn!="BlueprintGeneratedClass")continue;
   var rows=new List<object>();for(long c=objs[i];c!=0&&rows.Count<200;c=SafeSuper(c)){long f;if(!TryQ(c+childPropsOff,out f))break;for(int k=0;f!=0&&k<300;k++){string t=FieldClassName(f),fn=SafeName(f+fieldNameOff);string sub=null;long s=StructOf(f);if(s!=0){try{sub=ObjName(s);}catch{}}rows.Add(new Dictionary<string,object>{{"name",fn},{"type",t},{"sub",sub},{"off",D(f+propOffsetOff)},{"size",D(f+propSizeOff)}});if(!TryQ(f+fieldNextOff,out f))break;}}
   return new Dictionary<string,object>{{"kind",cn},{"rows",rows.ToArray()}};}
  throw new Exception("No such struct");}
 // read-only: the game's data tables (UDataTable: RowStruct right after UObject, RowMap TMap<FName,uint8*> after it)
 object Tables(string pattern){Snapshot0();var re=new System.Text.RegularExpressions.Regex(string.IsNullOrEmpty(pattern)?"item":pattern,System.Text.RegularExpressions.RegexOptions.IgnoreCase);var rows=new List<object>();
  for(int i=0;i<objs.Count&&rows.Count<200;i++){string cn;try{cn=ObjName(objClass[i]);}catch{continue;}if(cn!="DataTable"&&cn!="CompositeDataTable")continue;string n;try{n=ObjName(objs[i]);}catch{continue;}if(!re.IsMatch(n))continue;
   long rs=0;TryQ(objs[i]+0x28,out rs);string rsn=null;try{if(rs>0x10000)rsn=ObjName(rs);}catch{}
   long data=0;TryQ(objs[i]+0x30,out data);int num=0,max=0;try{num=D(objs[i]+0x38);max=D(objs[i]+0x3C);}catch{}
   var keys=new List<string>();if(data>0x10000&&num>0&&num<=max&&max<200000){for(int k=0;k<num&&keys.Count<6;k++){try{int ni=D(data+k*24L);string kn=Name(ni);if(kn!=null)keys.Add(kn);}catch{}}}
   rows.Add(new Dictionary<string,object>{{"table",n},{"rowStruct",rsn},{"num",num},{"keys",keys.ToArray()}});}
  return new Dictionary<string,object>{{"count",rows.Count},{"rows",rows.ToArray()}};}
 // FName with its number ("item" #11 -> "item_10")
 string FullName(long at){int i=D(at),n=D(at+4);string s=Name(i)??"";return n>0?s+"_"+(n-1):s;}
 // FString {wchar_t* data, int num (with the 0), int max}
 string FStr(long at){long p;if(!TryQ(at,out p)||p<0x10000)return null;int num=D(at+8);if(num<=0||num>1024)return null;byte[] b;try{b=Read(p,(num-1)*2);}catch{return null;}return Encoding.Unicode.GetString(b);}
 // FText: TextData -> TTextData: vtable, LocalizedString (TSharedPtr<FString>) at +8; else the first readable FString in the history
 string TextOf(long at){long td;if(!TryQ(at,out td)||td<0x10000)return null;long ls;if(TryQ(td+8,out ls)&&ls>0x10000){string s=FStr(ls);if(!string.IsNullOrEmpty(s))return s;}
  for(int o=0x10;o<=0x60;o+=8){string s=FStr(td+o);if(!string.IsNullOrEmpty(s)&&s.Length<200)return s;}return null;}
 long TableByName(string name){Snapshot0();for(int i=0;i<objs.Count;i++){string cn;try{cn=ObjName(objClass[i]);}catch{continue;}if(cn!="DataTable"&&cn!="CompositeDataTable")continue;string n;try{n=ObjName(objs[i]);}catch{continue;}if(string.Equals(n,name,StringComparison.OrdinalIgnoreCase))return objs[i];}return 0;}
 // read-only: rows of a data table with chosen members (Name/Text/Int/Str/Float/Bool)
 object TableRows(string table,int start,int count,string fields){long dt=TableByName(table);if(dt==0)throw new Exception("No such table");long rs=Q(dt+0x28),data=Q(dt+0x30);int num=D(dt+0x38);
  var want=new List<long>();foreach(string fn in (fields??"").Split(','))if(fn.Length>0){long p=Prop(rs,fn);if(p!=0)want.Add(p);}
  var rows=new List<object>();for(int k=Math.Max(0,start);k<num&&rows.Count<Math.Min(200,Math.Max(1,count));k++){long el=data+k*24L;string key;try{key=FullName(el);}catch{continue;}long row;if(!TryQ(el+8,out row)||row<0x10000)continue;
   var r=new Dictionary<string,object>{{"key",key}};foreach(long p in want){string n=SafeName(p+fieldNameOff),t=FieldClassName(p);long a=row+D(p+propOffsetOff);object v=null;try{if(t=="TextProperty")v=TextOf(a);else if(t=="NameProperty")v=FullName(a);else if(t=="StrProperty")v=FStr(a);else if(t=="IntProperty")v=D(a);else if(t=="FloatProperty")v=BitConverter.ToSingle(Read(a,4),0);else if(t=="BoolProperty")v=Read(a,1)[0]!=0;else v="("+t+")";}catch{}r[n]=v;}rows.Add(r);}
  return new Dictionary<string,object>{{"num",num},{"rows",rows.ToArray()}};}
 // ---- v0.10.636 Give items for Unreal games ----
 // a game function on the character (or an object it holds, two steps at most) named like AddItem / GiveItem whose inputs
 // CheeseDigg can fill: the item (a Name, or a struct holding a DataTableRowHandle and/or Name ids), an amount, switches.
 static readonly System.Text.RegularExpressions.Regex GiveName=new System.Text.RegularExpressions.Regex("^(add|give|grant)_?(item|items)(_?to_?inventory)?$|^additemtoinventory$",System.Text.RegularExpressions.RegexOptions.IgnoreCase);
 bool GiveShape(long fn){bool item=false,amount=false;foreach(var p in FunctionParams(fn)){if(!(bool)p["parm"]||(bool)p["ret"])continue;string t=(string)p["type"],n=((string)p["name"]??"");
   if(!item&&(t=="NameProperty"||t=="StructProperty")&&!System.Text.RegularExpressions.Regex.IsMatch(n,"slot|index|transform|location",System.Text.RegularExpressions.RegexOptions.IgnoreCase))item=true;
   else if(!amount&&t=="IntProperty"&&System.Text.RegularExpressions.Regex.IsMatch(n,"quantity|amount|count|num|qty|stack",System.Text.RegularExpressions.RegexOptions.IgnoreCase))amount=true;
   else if(t=="BoolProperty"||t=="IntProperty"||t=="ByteProperty"||t=="EnumProperty"||t=="FloatProperty")continue;else return false;}return item&&amount;}
 List<Tuple<string,List<string>,long,long>> found=new List<Tuple<string,List<string>,long,long>>();
 // the player's own bag first: names like inventory/bag/backpack win, storage/chest/house/shop lose
 static int GiverScore(Tuple<string,List<string>,long,long> g){string p=g.Item1+"."+string.Join(".",g.Item2);int s=-g.Item2.Count;if(System.Text.RegularExpressions.Regex.IsMatch(p,"inventor|bag|backpack|pocket|satchel",System.Text.RegularExpressions.RegexOptions.IgnoreCase))s+=6;if(System.Text.RegularExpressions.Regex.IsMatch(p,"storage|chest|house|shop|cart|mail|stash|box|container|shipping|bin",System.Text.RegularExpressions.RegexOptions.IgnoreCase))s-=6;return s;}
 Tuple<string,List<string>,long,long> FindGiver(){found.Clear();Refresh(false);if(pawn==0)throw new Exception("Load into your save first");var queue=new Queue<Tuple<string,List<string>,long>>();var seen=new HashSet<long>();
  queue.Enqueue(Tuple.Create("pawn",new List<string>(),pawn));if(playerController!=0)queue.Enqueue(Tuple.Create("controller",new List<string>(),playerController));
  while(queue.Count>0&&seen.Count<400){var it=queue.Dequeue();if(!seen.Add(it.Item3))continue;long cls;try{cls=ClassOf(it.Item3);}catch{continue;}
   foreach(var kv in AllGameFunctions(cls))if(GiveName.IsMatch(kv.Key)&&GiveShape(kv.Value)){found.Add(Tuple.Create(it.Item1,it.Item2,it.Item3,kv.Value));break;}
   if(it.Item2.Count>=2)continue;for(long c=cls;c!=0;c=SafeSuper(c)){long f;if(!TryQ(c+childPropsOff,out f))break;for(int i=0;f!=0&&i<600;i++){if(FieldClassName(f)=="ObjectProperty"){long v;string n=SafeName(f+fieldNameOff);if(n!=null&&TryQ(it.Item3+D(f+propOffsetOff),out v)&&v>0x10000&&Alive(v)&&IsLive(v)){var via=new List<string>(it.Item2);via.Add(n);queue.Enqueue(Tuple.Create(it.Item1,via,v));}}if(!TryQ(f+fieldNextOff,out f))break;}}}
  if(found.Count==0)return null;Tuple<string,List<string>,long,long> best=null;foreach(var g in found)if(best==null||GiverScore(g)>GiverScore(best))best=g;return best;}
 // every game function of a class (with or without inputs)
 IEnumerable<KeyValuePair<string,long>> AllGameFunctions(long cls){if(!FunctionLayout())yield break;var seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
  for(long c=cls;c!=0;c=SafeSuper(c)){if(!GameClass(c))continue;long f;if(!TryQ(c+childrenOff,out f))break;for(int i=0;f!=0&&i<2000;i++){long fc;string n=null;if(TryQ(f+0x10,out fc)&&fc==clsFunction){try{n=ObjName(f);}catch{}}if(n!=null&&seen.Add(n))yield return new KeyValuePair<string,long>(n,f);if(!TryQ(f+UFieldNext,out f))break;}}}
 // the table row's key (8 bytes FName as stored in the table) and the table object
 byte[] RowKey(long dt,string key,out int index){long data=Q(dt+0x30);int num=D(dt+0x38);for(int k=0;k<num&&k<300000;k++){long el=data+k*24L;string kn;try{kn=FullName(el);}catch{continue;}if(kn==key){index=k;return Read(el,8);}}index=-1;return null;}
 object GiveItemUe(string table,string key,int amount){if(callPoisoned)throw new Exception("The last game action timed out. Reconnect the trainer before trying again.");
  long dt=TableByName(table);if(dt==0)throw new Exception("This game version no longer has that item list");int idx;byte[] name=RowKey(dt,key,out idx);if(name==null)throw new Exception("That item is not in this game version");
  var g=FindGiver();if(g==null)throw new Exception("CheeseDigg could not find how this game gives items");long o=g.Item3,fn=g.Item4;
  var ps=FunctionParams(fn);int size=0;foreach(var p in ps)size=Math.Max(size,(int)p["off"]+(int)p["size"]);if(size<=0||size>256)throw new Exception("This game function takes too much input");byte[] buf=new byte[(size+7)&~7];bool itemDone=false,amountDone=false;int retOff=-1;
  foreach(var p in ps){if(!(bool)p["parm"])continue;int off=(int)p["off"];string t=(string)p["type"],n=((string)p["name"]??"");if((bool)p["ret"]){retOff=off;continue;}
   if(!itemDone&&t=="NameProperty"){Array.Copy(name,0,buf,off,8);itemDone=true;}
   else if(!itemDone&&t=="StructProperty"){long st=0;long pf=PropByName(fn,n);if(pf!=0)st=StructOf(pf);if(st==0)throw new Exception("Unknown item input");FillItemStruct(st,buf,off,dt,name);itemDone=true;}
   else if(!amountDone&&t=="IntProperty"&&System.Text.RegularExpressions.Regex.IsMatch(n,"quantity|amount|count|num|qty|stack",System.Text.RegularExpressions.RegexOptions.IgnoreCase)){BitConverter.GetBytes(Math.Max(1,Math.Min(9999,amount))).CopyTo(buf,off);amountDone=true;}
   else if(t=="BoolProperty"){if(System.Text.RegularExpressions.Regex.IsMatch(n,"notif|show|popup|message|sound|announce|display|full",System.Text.RegularExpressions.RegexOptions.IgnoreCase))buf[off]=1;}}
  if(!itemDone||!amountDone)throw new Exception("CheeseDigg could not fill this game's give function");
  FindProcessEvent();long own;if(!TryQ(Q(o)+peIndex*8L,out own)||own<baseAddr||own>=imageEnd())throw new Exception("Game actions are not available for this object");
  long cls=ClassOf(o);long[,] guards={{o+0x10,cls},{fn+0x10,clsFunction},{Q(o)+peIndex*8L,own}};DispatchCall(o,fn,own,guards,buf);
  int result=retOff>=0?buf[retOff]:-1;return new Dictionary<string,object>{{"result",result},{"giver",g.Item1+"."+string.Join(".",g.Item2)},{"function",ObjName(fn)}};}
 long PropByName(long owner,string name){long f;if(!TryQ(owner+childPropsOff,out f))return 0;for(int i=0;f!=0&&i<60;i++){if(string.Equals(SafeName(f+fieldNameOff),name,StringComparison.OrdinalIgnoreCase))return f;if(!TryQ(f+fieldNextOff,out f))break;}return 0;}
 // a struct describing an item: DataTableRowHandle members get {table, row}; Name members called like id/row/item get the row key
 void FillItemStruct(long st,byte[] buf,int at,long dt,byte[] name){for(long c=st;c!=0;c=SafeSuper(c)){long f;if(!TryQ(c+childPropsOff,out f))break;for(int i=0;f!=0&&i<60;i++){string t=FieldClassName(f),n=SafeName(f+fieldNameOff)??"";int off=at+D(f+propOffsetOff);
   if(t=="StructProperty"){long s=StructOf(f);string sn=null;try{sn=s!=0?ObjName(s):null;}catch{}if(sn=="DataTableRowHandle"&&off+16<=buf.Length){BitConverter.GetBytes(dt).CopyTo(buf,off);Array.Copy(name,0,buf,off+8,8);}}
   else if(t=="NameProperty"&&System.Text.RegularExpressions.Regex.IsMatch(n,"id$|^id|row|item|key|name",System.Text.RegularExpressions.RegexOptions.IgnoreCase)&&off+8<=buf.Length)Array.Copy(name,0,buf,off,8);
   if(!TryQ(f+fieldNextOff,out f))break;}}}
 // ---- count: an array of slot structs on the giving object with an id-like Name and a quantity-like Int (read only) ----
 int StructSize(long st){try{return D(st+childPropsOff+8);}catch{return 0;}}
 object CountItemUe(string table,string key){long dt=TableByName(table);if(dt==0)throw new Exception("This game version no longer has that item list");int idx;byte[] name=RowKey(dt,key,out idx);if(name==null)throw new Exception("That item is not in this game version");
  var g=FindGiver();if(g==null)throw new Exception("No inventory");long o=g.Item3;long cls=ClassOf(o);int bestNum=-1,bestTotal=0;var seenArrays=new List<string>();
  for(long c=cls;c!=0;c=SafeSuper(c)){long f;if(!TryQ(c+childPropsOff,out f))break;for(int i=0;f!=0&&i<600;i++){if(FieldClassName(f)=="ArrayProperty"){long inner;if(TryQ(f+objClassOff,out inner)&&inner>0x10000&&FieldClassName(inner)=="StructProperty"){long st=StructOf(inner);int es=StructSize(st);int nameOff=-1,qtyOff=-1;
     long g2;if(st!=0&&es>0&&es<4096&&TryQ(st+childPropsOff,out g2)){for(int k=0;g2!=0&&k<80;k++){string t=FieldClassName(g2),n=SafeName(g2+fieldNameOff)??"";int off=D(g2+propOffsetOff);if(nameOff<0&&t=="NameProperty"&&System.Text.RegularExpressions.Regex.IsMatch(n,"^(item_?)?id$|^row_?name$|^item$|^key$",System.Text.RegularExpressions.RegexOptions.IgnoreCase))nameOff=off;if(qtyOff<0&&t=="IntProperty"&&System.Text.RegularExpressions.Regex.IsMatch(n,"^(quantity|amount|count|stack|num)$",System.Text.RegularExpressions.RegexOptions.IgnoreCase))qtyOff=off;if(!TryQ(g2+fieldNextOff,out g2))break;}}
     if(nameOff>=0&&qtyOff>=0){long arr=o+D(f+propOffsetOff);long data;int num;string an=SafeName(f+fieldNameOff)??"?";if(TryQ(arr,out data)){num=D(arr+8);seenArrays.Add(an+":"+num+"x"+es);if(num>bestNum&&num<=5000&&data>0x10000){bestNum=num;int total=0;for(int s=0;s<num;s++){long el=data+(long)s*es;byte[] nb;try{nb=Read(el+nameOff,8);}catch{continue;}bool same=true;for(int b=0;b<8;b++)if(nb[b]!=name[b]){same=false;break;}if(same)total+=D(el+qtyOff);}bestTotal=total;}}}}}
   if(!TryQ(f+fieldNextOff,out f))break;}}
  if(bestNum<0)throw new Exception("This game's inventory cannot be counted ("+string.Join(", ",seenArrays)+")");return new Dictionary<string,object>{{"count",bestTotal},{"slots",bestNum},{"lists",seenArrays.ToArray()}};}
 // ---- the item list: a data table named like item whose rows have a display-name text; the largest one wins ----
 object ItemListUe(){Snapshot0();long best=0;int bestNum=0;long bestName=0;string bestTable=null;
  for(int i=0;i<objs.Count;i++){string cn;try{cn=ObjName(objClass[i]);}catch{continue;}if(cn!="DataTable"&&cn!="CompositeDataTable")continue;string n;try{n=ObjName(objs[i]);}catch{continue;}if(!System.Text.RegularExpressions.Regex.IsMatch(n,"item",System.Text.RegularExpressions.RegexOptions.IgnoreCase))continue;
   long rs;if(!TryQ(objs[i]+0x28,out rs)||rs<0x10000)continue;int num=D(objs[i]+0x38);if(num<20||num<=bestNum||num>300000)continue;long np=0;foreach(string want in new[]{"Name","DisplayName","ItemName","Title"}){np=Prop(rs,want);if(np!=0&&FieldClassName(np)=="TextProperty")break;np=0;}if(np==0)continue;best=objs[i];bestNum=num;bestName=np;bestTable=n;}
  if(best==0)throw new Exception("CheeseDigg could not find this game's item list");long data=Q(best+0x30);int noff=D(bestName+propOffsetOff);var items=new List<object>();
  for(int k=0;k<bestNum;k++){long el=data+k*24L;string key;try{key=FullName(el);}catch{continue;}long row;if(!TryQ(el+8,out row)||row<0x10000)continue;string nm=null;try{nm=TextOf(row+noff);}catch{}if(string.IsNullOrEmpty(nm))continue;items.Add(new Dictionary<string,object>{{"key",key},{"name",nm}});}
  return new Dictionary<string,object>{{"table",bestTable},{"items",items.ToArray()}};}
 // read-only diagnostics for the developer: functions on the character and the ProcessEvent guess
 object GiverInfo(){var g=FindGiver();if(g==null)return new Dictionary<string,object>{{"found",false}};return new Dictionary<string,object>{{"found",true},{"anchor",g.Item1},{"via",g.Item2.ToArray()},{"class",ObjName(ClassOf(g.Item3))},{"function",ObjName(g.Item4)},{"params",FunctionParams(g.Item4).ToArray()},{"all",found.ConvertAll(x=>x.Item1+"."+string.Join(".",x.Item2)+" "+ObjName(x.Item4)+" score "+GiverScore(x)).ToArray()}};}
 object CallInfo(){Refresh(false);if(pawn==0)throw new Exception("Load into the game so your character can be found");bool layout=FunctionLayout();string err=null;try{FindProcessEvent();}catch(Exception e){err=e.Message;}
  var fns=new List<string>();foreach(var kv in GameFunctions(ClassOf(pawn))){fns.Add(kv.Key);if(fns.Count>=60)break;}
  return new Dictionary<string,object>{{"layout",layout},{"children",childrenOff},{"processEventIndex",peIndex},{"note",peNote},{"error",err},{"pawnFunctions",fns.ToArray()}};}
}
