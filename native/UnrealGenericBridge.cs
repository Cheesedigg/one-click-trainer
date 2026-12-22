using System;using System.IO;using System.Diagnostics;using System.Collections.Generic;using System.Runtime.InteropServices;using System.Security.Cryptography;using System.Text;using System.Text.RegularExpressions;using System.Threading;using System.Web.Script.Serialization;
// Generic Unreal Engine trainer bridge (UE 4.25 - 5.x). Reads and writes the game's memory from outside: nothing is
// loaded into the game. The app sends the game's profile on attach (process, tested executable hash, the object-list
// and name-pool addresses found by Research, and the cheat targets). Engine layouts are discovered at attach time from
// facts every Unreal game shares (name #0 is "None", Actor's parent class is Object, ...), so no version tables.
partial class UnrealGenericBridge:IDisposable{
 /* 0.10.766 Xbox / Game Pass protect their program file: then the same stand-in fingerprint as the app */internal static string FileHash(string file){try{using(var s=SHA256.Create())using(var f=File.OpenRead(file))return BitConverter.ToString(s.ComputeHash(f)).Replace("-","");}catch(UnauthorizedAccessException){return ProtectedPrint(file);}}
 static string ProtectedPrint(string file){var fi=new FileInfo(file);string ver="";foreach(var dir in new[]{Path.GetDirectoryName(file),Path.GetDirectoryName(Path.GetDirectoryName(file))}){try{var m=Regex.Match(File.ReadAllText(Path.Combine(dir,"MicrosoftGame.config")),"<Identity\\b[^>]*\\bVersion\\s*=\\s*\"([^\"]{1,40})\"",RegexOptions.IgnoreCase);ver=m.Success?m.Groups[1].Value:"";break;}catch{}}double ms=(fi.LastWriteTimeUtc-new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc)).Ticks/10000.0;long r=(long)Math.Floor(ms+0.5);using(var s=SHA256.Create())return BitConverter.ToString(s.ComputeHash(Encoding.UTF8.GetBytes("xbox-protected|"+Path.GetFileName(file).ToLowerInvariant()+"|"+fi.Length+"|"+r+"|"+ver))).Replace("-","");}
 [DllImport("kernel32.dll",SetLastError=true)]static extern IntPtr OpenProcess(int access,bool inherit,int pid);[DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr h);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool ReadProcessMemory(IntPtr h,IntPtr addr,byte[] buf,IntPtr size,out IntPtr read);[DllImport("kernel32.dll",SetLastError=true)]static extern bool WriteProcessMemory(IntPtr h,IntPtr addr,byte[] buf,IntPtr size,out IntPtr written);
 const int Slots=128;
 static readonly Regex Ident=new Regex("^[A-Za-z0-9_]{1,120}$"),ProcessName=new Regex("^[A-Za-z0-9 _.()&'+,!-]{1,80}$"),Sha=new Regex("^[A-F0-9]{64}$"),Build=new Regex("^[0-9]{1,12}$");
 readonly object gate=new object();Process process;IntPtr handle;long baseAddr,objects,names;Timer timer;string sha="",build="",gameName="the game",problem="";
 // ---- memory (through IMem so the logic can be tested against a simulated game) ----
 public interface IMem{bool Read(long a,byte[] b);bool Write(long a,byte[] b);}
 class ProcMem:IMem{readonly IntPtr h;public ProcMem(IntPtr h){this.h=h;}public bool Read(long a,byte[] b){IntPtr got;return ReadProcessMemory(h,new IntPtr(a),b,new IntPtr(b.Length),out got)&&got.ToInt64()==b.Length;}public bool Write(long a,byte[] b){IntPtr w;return WriteProcessMemory(h,new IntPtr(a),b,new IntPtr(b.Length),out w)&&w.ToInt64()==b.Length;}}
 IMem mem;
 byte[] Read(long a,int n){if(a<0x10000||n<=0||n>0x2000000)throw new Exception("Bad read");var b=new byte[n];if(!mem.Read(a,b))throw new Exception("Game memory changed");return b;}
 long Q(long a){return BitConverter.ToInt64(Read(a,8),0);}int D(long a){return BitConverter.ToInt32(Read(a,4),0);}
 bool TryQ(long a,out long v){v=0;if(a<0x10000)return false;var b=new byte[8];if(!mem.Read(a,b))return false;v=BitConverter.ToInt64(b,0);return true;}
 void Write(long a,byte[] b){if(a<0x10000||!mem.Write(a,b))throw new Exception("The game refused the change");}
 // ---- names (FNamePool, UE 4.23+): handle -> block (high 16 bits) and 2-byte-aligned offset (low 16 bits) ----
 readonly Dictionary<int,string> nameCache=new Dictionary<int,string>();int lenShift=6;
 /* v0.10.723: Unreal before 4.23 keeps names in chunks of pointers to FNameEntry (text after the index and hash
    link) instead of the newer FNamePool blocks. oldNames holds where that text starts; 0 means the newer pool. */
 int oldNames=0;long modSize=0;bool objFlat=false,objIndirect=false;
 string Name(int index){string s;if(nameCache.TryGetValue(index,out s))return s;s=RawName(index,lenShift);if(nameCache.Count<500000)nameCache[index]=s;return s;}
 string OldName(int index){if(index<0||index>4000000)return null;long chunk;if(!TryQ(names+(index>>14)*8L,out chunk)||chunk<0x10000)return null;long e;if(!TryQ(chunk+(index&0x3FFF)*8L,out e)||e<0x10000)return null;return Ascii(e+oldNames,1024);}
 string Ascii(long at,int max){byte[] b;try{b=Read(at,Math.Min(max,256));}catch{return null;}int n=0;while(n<b.Length&&b[n]>=0x20&&b[n]<0x7F)n++;if(n==0||(n<b.Length&&b[n]!=0))return null;return Encoding.ASCII.GetString(b,0,n);}
 string RawName(int index,int shift){if(oldNames!=0)return OldName(index);if(index<0)return null;int block=(int)((uint)index>>16),off=(index&0xFFFF)*2;if(block>8192)return null;long blk;if(!TryQ(names+block*8L,out blk)||blk<0x10000)return null;byte[] h;try{h=Read(blk+off,2);}catch{return null;}int hdr=BitConverter.ToUInt16(h,0);bool wide=(hdr&1)!=0;int len=hdr>>shift;if(len<=0||len>1024)return null;
  try{var b=Read(blk+off+2,wide?len*2:len);return wide?Encoding.Unicode.GetString(b):Encoding.ASCII.GetString(b);}catch{return null;}}
 string ObjName(long o){int i=D(o+0x18),n=D(o+0x1c);string s=Name(i)??"?";return n>0?s+"_"+(n-1):s;}
 // ---- layout discovered at attach ----
 int superOff=-1,childPropsOff=-1,fieldNextOff=-1,fieldNameOff=-1,fieldClassOff=8,propOffsetOff=-1,propSizeOff=-1,propDimOff=-1,boolOff=-1,objClassOff=-1;
 /* v0.10.723: Unreal before 4.25 keeps properties as UObjects on UStruct::Children (the UE3 shape) instead of
    FFields on ChildProperties. Everything else is read the same way, so one flag switches the two walks. */
 bool legacyProps=false;
 long clsClass,clsObject,clsActor,clsPawn,clsController,clsPlayerController,clsMovement,clsCharacter,clsWorldSettings;
 readonly Dictionary<string,long> classes=new Dictionary<string,long>();
 /* Finds the name table and the object list in the running game, for engines the file search cannot read.
    Both are plain globals in the program's own data, so only that memory is looked at. */
 void FindTables(bool wantNames,bool wantObjects){
  if(modSize<0x10000||modSize>0x20000000)throw new Exception("Could not read "+gameName+"'s program layout");
  var image=new byte[modSize];
  for(long at=0;at<modSize;at+=0x10000){var part=new byte[(int)Math.Min(0x10000,modSize-at)];try{if(mem.Read(baseAddr+at,part))Buffer.BlockCopy(part,0,image,(int)at,part.Length);}catch{}}
  Func<long,bool> inModule=p=>p>=baseAddr&&p<baseAddr+modSize;
  if(wantNames){
   /* The chunk list whose first two names are "None" and "ByteProperty" (the engine always makes those first).
      Some versions keep the list itself in the program's data, others a pointer to it, so both are tried. */
   for(int j=0;j+8<=image.Length&&oldNames==0;j+=8){
    long p=BitConverter.ToInt64(image,j);if(p<0x10000||(p&7)!=0)continue;
    for(int hop=0;hop<2&&oldNames==0;hop++){
     long table=baseAddr+j;long chunk0;
     if(hop==1){long inner;if(!TryQ(p,out inner)||inner<0x10000||(inner&7)!=0)break;table=p;chunk0=inner;}
     else{if(inModule(p))continue;chunk0=p;}
     long e0,e1;if(!TryQ(chunk0,out e0)||e0<0x10000||!TryQ(chunk0+8,out e1)||e1<0x10000)continue;
     foreach(int k in new[]{0x10,0xC,0x8,0x18}){if(Ascii(e0+k,8)=="None"&&Ascii(e1+k,16)=="ByteProperty"){names=table;oldNames=k;break;}}
    }
   }
   /* 0.10.767: Unreal 4.23+ name pool (FNamePool) when the program file is locked (Xbox / Game Pass): the block list
      follows two counters (current block, byte cursor), and block 0 starts with "None" then "ByteProperty" as
      2-byte header + text. names then points at the block list, like the file search gives it. */
   bool pool=false;
   if(oldNames==0)for(int j=8;j+16<=image.Length&&!pool;j+=8){
    uint cb=BitConverter.ToUInt32(image,j-8),cur=BitConverter.ToUInt32(image,j-4);if(cb>=8192||cur>0x40000)continue;
    long p=BitConverter.ToInt64(image,j);if(p<0x10000||(p&1)!=0||inModule(p))continue;if(cb>0&&BitConverter.ToInt64(image,j+8)==0)continue;
    byte[] h;try{h=Read(p,20);}catch{continue;}if(h==null||h.Length<20)continue;
    int h0=BitConverter.ToUInt16(h,0),h1=BitConverter.ToUInt16(h,6);
    foreach(int shift in new[]{6,1}){if((h0&1)!=0||(h0>>shift)!=4||(h1>>shift)!=12)continue;
     if(Encoding.ASCII.GetString(h,2,4)=="None"&&Encoding.ASCII.GetString(h,8,12)=="ByteProperty"){names=baseAddr+j;lenShift=shift;pool=true;break;}}
   }
   if(oldNames==0&&!pool)throw new Exception(gameName+" is still loading (its name table is not ready yet). Try again when you are in the game.");/* 2026-12-10: worded as loading so Check in game waits instead of giving up (Edith Finch right after start) */
   nameCache.Clear();
  }
  if(wantObjects){
   /* The object list: the biggest one with a sane count whose first objects have their class tables inside the
      program. Newer engines keep the objects in chunks, older ones in a single run, so both are tried. */
   int bestCount=0;long bestAt=0;bool bestFlat=false;
   Func<long,int> good=start=>{byte[] items;try{items=Read(start,24*64);}catch{return 0;}int n=0;for(int at=0;at+8<=items.Length;at+=24){long o=BitConverter.ToInt64(items,at);long vt;if(o>0x10000&&TryQ(o,out vt)&&inModule(vt))n++;}return n;};
   for(int j=0;j+32<=image.Length;j+=8){
    long data=BitConverter.ToInt64(image,j);
    if(data<0x10000||(data&7)!=0||inModule(data))continue;
    int cmax=BitConverter.ToInt32(image,j+16),ccount=BitConverter.ToInt32(image,j+20);
    if(ccount>bestCount&&ccount>=1000&&ccount<=4000000&&cmax>=ccount&&cmax<=ccount*64){long chunk;if(TryQ(data,out chunk)&&chunk>0x10000&&good(chunk)>=48){bestCount=ccount;bestAt=baseAddr+j;bestFlat=false;}}
    int fmax=BitConverter.ToInt32(image,j+8),fcount=BitConverter.ToInt32(image,j+12);
    if(fcount>bestCount&&fcount>=1000&&fcount<=4000000&&fmax>=fcount&&fmax<=fcount*64&&good(data)>=48){bestCount=fcount;bestAt=baseAddr+j;bestFlat=true;}
   }
   /* The oldest shape (Unreal 4.0 to about 4.13, seen in What Remains of Edith Finch): 512 chunk pointers kept in
      the program's data, each chunk 16384 plain object pointers, and the count right after the chunk pointers. */
   bool bestIndirect=false;
   for(int j=0;j+0x1008<=image.Length;j+=8){
    long chunk0=BitConverter.ToInt64(image,j);if(chunk0<0x10000||(chunk0&7)!=0||inModule(chunk0))continue;
    int count=BitConverter.ToInt32(image,j+0x1000);if(count<1000||count>4000000||count<=bestCount)continue;
    int used=0;for(int c=0;c<512;c++){long ch=BitConverter.ToInt64(image,j+c*8);if(ch==0)break;if(ch<0x10000||inModule(ch)){used=-1;break;}used++;}
    if(used<1||count>used*16384||count<=(used-1)*16384)continue;
    byte[] first;try{first=Read(chunk0,8*64);}catch{continue;}
    int n=0;for(int at=0;at<first.Length;at+=8){long o=BitConverter.ToInt64(first,at);long vt;if(o>0x10000&&TryQ(o,out vt)&&inModule(vt))n++;}
    if(n>=48){bestCount=count;bestAt=baseAddr+j;bestIndirect=true;}
   }
   if(bestAt==0)throw new Exception(gameName+" is still loading (its object list is not ready yet). Try again when you are in the game.");
   objects=bestAt;objFlat=bestFlat&&!bestIndirect;objIndirect=bestIndirect;
  }
 }
 /* Older engines keep every object in one run instead of chunks; the items themselves look the same. */
 IEnumerable<long> AllFlatObjects(){long items=Q(objects);int count=D(objects+12);if(count<1||count>4000000)throw new Exception(gameName+" is still loading (its object list is not ready yet). Try again when you are in the game.");
  for(int from=0;from<count;from+=65536){int n=Math.Min(65536,count-from);byte[] b;try{b=Read(items+(long)from*24,n*24);}catch{continue;}if(itemObjOff<0)itemObjOff=PickItemOffset(b);
   for(int at=itemObjOff;at+8<=b.Length;at+=24){long o=BitConverter.ToInt64(b,at);if(o!=0)yield return o;}}}
 IEnumerable<long> AllIndirectObjects(){int count=D(objects+0x1000);if(count<1||count>4000000)throw new Exception(gameName+" is still loading (its object list is not ready yet). Try again when you are in the game.");
  for(int ci=0;ci<(count+16383)/16384;ci++){long chunk;if(!TryQ(objects+ci*8L,out chunk)||chunk==0)continue;int n=Math.Min(16384,count-ci*16384);byte[] b;try{b=Read(chunk,n*8);}catch{continue;}
   for(int at=0;at+8<=b.Length;at+=8){long o=BitConverter.ToInt64(b,at);if(o!=0)yield return o;}}}
 IEnumerable<long> AllObjects(){if(objIndirect)return AllIndirectObjects();if(objFlat)return AllFlatObjects();return AllChunkedObjects();}
 IEnumerable<long> AllChunkedObjects(){long chunks=Q(objects);int count=D(objects+20);if(count<1||count>4000000)throw new Exception(gameName+" is still loading (its object list is not ready yet). Try again when you are in the game.");
  for(int ci=0;ci<(count+65535)/65536;ci++){long chunk;if(!TryQ(chunks+ci*8L,out chunk)||chunk==0)continue;int n=Math.Min(65536,count-ci*65536);byte[] items;try{items=Read(chunk,n*24);}catch{continue;}if(itemObjOff<0)itemObjOff=PickItemOffset(items);for(int at=itemObjOff;at+8<=items.Length;at+=24){long o=BitConverter.ToInt64(items,at);if(o!=0)yield return o;}}}
 /* v0.10.621: FUObjectItem keeps the object pointer at +0 (UE4, early UE5) or at +8 after a packed flags/refcount field (newer UE5, e.g. Titan Quest II). Pick the offset whose values are objects with a readable class chain. */
 int itemObjOff=-1;
 int PickItemOffset(byte[] items){int best=0,bestScore=-1;foreach(int off in new[]{0,8}){int score=0;for(int at=off;at+8<=items.Length&&at<off+24*200;at+=24){long o=BitConverter.ToInt64(items,at);if(o<0x10000||o>0x7FFFFFFFFFFF)continue;long c,cc;if(TryQ(o+0x10,out c)&&c>0x10000&&c<0x7FFFFFFFFFFF&&TryQ(c+0x10,out cc)&&cc>0x10000&&cc<0x7FFFFFFFFFFF)score++;}if(score>bestScore){bestScore=score;best=off;}}return best;}
 // One pass over the object list: each object's class pointer, read once. Everything else works from this snapshot.
 List<long> objs=new List<long>(),objClass=new List<long>();
 void Snapshot0(){objs.Clear();objClass.Clear();var buf=new byte[8];foreach(long o in AllObjects()){if(!mem.Read(o+0x10,buf))continue;long c=BitConverter.ToInt64(buf,0);if(c==0)continue;objs.Add(o);objClass.Add(c);}}
 long ClassOf(long o){return Q(o+0x10);}long Outer(long o){return Q(o+0x20);}
 long Super(long c){return superOff<0?0:Q(c+superOff);}
 bool IsA(long o,long cls){long c;if(!TryQ(o+0x10,out c))return false;for(int i=0;c!=0&&i<64;i++){if(c==cls)return true;c=Super(c);}return false;}
 bool IsLive(long o){int flags=D(o+8);if((flags&0x10)!=0)return false;/*class default object*/string n=ObjName(o);return !n.StartsWith("Default__")&&!n.StartsWith("REINST_")&&!n.StartsWith("SKEL_");}
 void Discover(){
  // names: "None" is always name 0; "ByteProperty" is among the first few
  if(oldNames==0)foreach(int shift in new[]{6,1,0}){string a=RawName(0,shift);if(a=="None"){lenShift=shift;break;}}
  if(RawName(0,lenShift)!="None")throw new Exception("Could not read the game's name table (wrong address or unsupported layout)");nameCache.Clear();
  // classes: every UClass object's class is the UClass named "Class"
  // The UClass named "Class" is its own class; every class object is an instance of it.
  /* v0.10.613: while a game is loading (or just started) its object list is incomplete: wait and look again for ~8 s */
  Dictionary<string,List<long>> byName=null;for(int attempt=0;;attempt++){clsClass=0;Snapshot0();for(int i=0;i<objs.Count&&clsClass==0;i++)if(objClass[i]==objs[i]){try{if(ObjName(objs[i])=="Class")clsClass=objs[i];}catch{}}if(clsClass==0){if(attempt>=6)throw new Exception(gameName+" is still loading. Try again when you are in the game.");Thread.Sleep(1300);continue;}
  byName=new Dictionary<string,List<long>>();for(int i=0;i<objs.Count;i++){if(objClass[i]!=clsClass)continue;string n;try{n=ObjName(objs[i]);}catch{continue;}List<long> l;if(!byName.TryGetValue(n,out l))byName[n]=l=new List<long>();l.Add(objs[i]);}
  Func<string,string,long> cls=(n,pkg)=>{List<long> l;if(!byName.TryGetValue(n,out l))return 0;foreach(long c in l){try{if(ObjName(Outer(c))==pkg)return c;}catch{}}return l.Count==1?l[0]:0;};
  clsObject=cls("Object","/Script/CoreUObject");clsActor=cls("Actor","/Script/Engine");clsPawn=cls("Pawn","/Script/Engine");clsCharacter=cls("Character","/Script/Engine");clsController=cls("Controller","/Script/Engine");clsPlayerController=cls("PlayerController","/Script/Engine");clsMovement=cls("CharacterMovementComponent","/Script/Engine");clsWorldSettings=cls("WorldSettings","/Script/Engine");
  if(clsObject!=0&&clsActor!=0&&clsPawn!=0&&(PropsReady()||attempt>=6))break;if(attempt>=6)throw new Exception(gameName+" is still loading. Try again when you are in the game.");Thread.Sleep(1300);}
  foreach(var kv in byName)if(kv.Value.Count>0&&!classes.ContainsKey(kv.Key))classes[kv.Key]=kv.Value[0];
  // UStruct::SuperStruct: Actor -> Object and Pawn -> Actor at the same offset
  for(int k=0x28;k<=0x80;k+=8){long a,b;if(TryQ(clsActor+k,out a)&&a==clsObject&&TryQ(clsPawn+k,out b)&&b==clsActor){superOff=k;break;}}if(superOff<0)throw new Exception("Could not work out the engine's class layout");
  // UStruct::ChildProperties (FField list, UE 4.25+): a pointer whose target's class name ends in "Property"
  /* v0.10.723: the modern list is tried first; a game that has none is read again in the pre-4.25 shape
     (properties are UObjects on UStruct::Children, mixed in with functions, enums and structs). */
  foreach(bool legacy in new[]{false,true}){
   legacyProps=legacy;
   for(int k=superOff+8;k<=0x90&&childPropsOff<0;k+=8){long f;if(!TryQ(clsActor+k,out f)||f<0x10000)continue;foreach(int no in legacy?new[]{0x18,0x20}:new[]{0x28,0x20,0x30,0x18}){string cn=FieldClassName(f),fn=SafeName(f+no);if(cn!=null&&(legacy?IsField(f):cn.EndsWith("Property"))&&fn!=null&&Regex.IsMatch(fn,"^[A-Za-z_][A-Za-z0-9_]*$")){childPropsOff=k;fieldNameOff=no;break;}}}
   if(childPropsOff>=0)break;
  }
  if(childPropsOff<0){legacyProps=false;throw new Exception("Could not find where this game keeps its property lists");}
  // FField::Next: the offset that walks Actor's properties through more "...Property" fields
  long first=Q(clsActor+childPropsOff);for(int k=0x10;k<=0x30;k+=8){int good=0,real=0;long f=first;for(int i=0;i<12;i++){long nx;if(!TryQ(f+k,out nx)||nx<0x10000)break;if(legacyProps?!IsField(nx):!IsProp(nx))break;good++;if(IsProp(nx))real++;f=nx;}if(good>=6&&(!legacyProps||real>=1)){fieldNextOff=k;break;}}if(fieldNextOff<0)throw new Exception("Could not walk the engine's property lists");
  // FProperty::Offset_Internal (and ElementSize 0x10 before it, ArrayDim before that): every Actor property lands inside the object
  var props=new List<long>();for(long f=first;f!=0&&props.Count<400;f=Q(f+fieldNextOff))if(!legacyProps||IsProp(f))props.Add(f);int best=-1,bestScore=0;
  /* v0.10.621: ElementSize sits 0x10 before Offset_Internal (UE4, early UE5) or 0x14 before it (newer UE5, e.g. Titan Quest II); ArrayDim is right before ElementSize */int bestGap=0x10;/* v0.10.723: before 4.25 PropertyFlags and RepIndex sit between them, so Offset_Internal is 0x18 after ElementSize (Edith Finch, 4.13: 0x34 -> 0x4C) */foreach(int gap in legacyProps?new[]{0x18,0x1C,0x10,0x14}:new[]{0x10,0x14})for(int k=0x40;k<=0x60;k+=4){int score=0;foreach(long p in props){int off=D(p+k),size=D(p+k-gap),dim=D(p+k-gap-4);if(off>=0x28&&off<0x2000&&size>0&&size<=0x400&&dim==1)score++;}if(score>bestScore){bestScore=score;best=k;bestGap=gap;}}
  if(best<0||bestScore*10<props.Count*8)throw new Exception("Could not find where the engine keeps property positions");propOffsetOff=best;propSizeOff=best-bestGap;propDimOff=propSizeOff-4;
  // FBoolProperty: FieldSize, ByteOffset, ByteMask, FieldMask right after FProperty; ByteMask==FieldMask and is a single bit (or 0xFF)
  long boolProp=0;foreach(long p in props)if(FieldClassName(p)=="BoolProperty"){boolProp=p;break;}
  if(boolProp!=0)for(int k=propOffsetOff+0x14;k<=propOffsetOff+0x40&&boolOff<0;k+=4){byte[] b;try{b=Read(boolProp+k,4);}catch{continue;}if(b[0]==1&&b[2]==b[3]&&b[2]!=0&&(b[2]==0xFF||(b[2]&(b[2]-1))==0)&&b[1]<8)boolOff=k;}
  // FObjectProperty::PropertyClass sits at the same place: a pointer to a UClass
  long objProp=0;foreach(long p in props)if(FieldClassName(p)=="ObjectProperty"){objProp=p;break;}
  if(objProp!=0)for(int k=(propOffsetOff+0x14+7)&~7;/* pointers are 8-aligned (v0.10.621: Offset_Internal at 0x48 on newer UE5) */k<=propOffsetOff+0x40&&objClassOff<0;k+=8){long c;if(TryQ(objProp+k,out c)&&c>0x10000){long cc;if(TryQ(c+0x10,out cc)&&cc==clsClass)objClassOff=k;}}
 }
 /* v0.10.622: right after the game starts, its classes exist but their property lists are still empty (Ghostrunner): wait for them instead of calling the game an old Unreal version */
 bool PropsReady(){for(int k=0x28;k<=0x90;k+=8){long f;if(!TryQ(clsActor+k,out f)||f<0x10000)continue;string cn=FieldClassName(f);if(cn!=null&&cn.EndsWith("Property"))return true;}return false;}
 /* A field's own class name. New engines: FField::ClassPrivate at +8, whose name index sits at its start.
    Before 4.25 the field is a UObject, so its class is at +0x10 and that class's name at +0x18. */
 string FieldClassName(long f){long fc;if(!TryQ(f+(legacyProps?0x10:fieldClassOff),out fc)||fc<0x10000)return null;try{return Name(D(fc+(legacyProps?0x18:0)));}catch{return null;}}
 bool IsProp(long f){string c=FieldClassName(f);return c!=null&&c.EndsWith("Property");}
 /* Children also holds functions, enums and structs before 4.25; they are stepped over, never used as values. */
 bool IsField(long f){string c=FieldClassName(f);return c!=null&&(c.EndsWith("Property")||c=="Function"||c=="Enum"||c=="ScriptStruct");}
 string SafeName(long at){try{return Name(D(at));}catch{return null;}}
 // A property of a class (or its parents) by name: its field pointer, or 0.
 long Prop(long cls,string name){for(long c=cls;c!=0;c=Super(c)){long f;if(!TryQ(c+childPropsOff,out f))return 0;for(int i=0;f!=0&&i<2000;i++){if(string.Equals(SafeName(f+fieldNameOff),name,StringComparison.OrdinalIgnoreCase)&&(!legacyProps||IsProp(f)))return f;/* FNames are case-insensitive; the pool keeps the first spelling (Ghostrunner: "timeDilation"). Before 4.25 a function can share its name with a property, so only properties count. */if(!TryQ(f+fieldNextOff,out f))break;}}return 0;}
 // ---- live targets ----
 long playerController,pawn,movement,worldSettings;
 readonly Dictionary<long,int> kindOfClass=new Dictionary<long,int>();
 // 1 = a PlayerController class, 2 = a WorldSettings class, 0 = neither (decided once per class).
 int KindOf(long c){int k;if(kindOfClass.TryGetValue(c,out k))return k;k=0;try{for(long x=c;x!=0&&k==0;x=Super(x)){if(x==clsPlayerController)k=1;else if(x==clsWorldSettings&&clsWorldSettings!=0)k=2;}}catch{}kindOfClass[c]=k;return k;}
 long PickWorldSettings(List<long> all){if(all.Count==0)return 0;long pcLevel=0,pcWorld=0;try{if(playerController!=0){pcLevel=Outer(playerController);pcWorld=Outer(pcLevel);}}catch{}
  // 1) the level says which WorldSettings it uses (ULevel.WorldSettings); 2) a game subclass over the plain engine class (a level can hold a stale base one); 3) the persistent level of the player's world
  try{if(pcLevel!=0){long pw=Prop(ClassOf(pcLevel),"WorldSettings"),ws;if(pw!=0&&TryQ(pcLevel+D(pw+propOffsetOff),out ws)&&ws!=0&&all.Contains(ws))return ws;}}catch{}
  long best=0;int bestScore=-1;foreach(long ws in all){try{long level=Outer(ws),world=Outer(level);int score=0;if(level==pcLevel)score+=4;else{long pp=Prop(ClassOf(world),"PersistentLevel"),persistent;if(pp!=0&&TryQ(world+D(pp+propOffsetOff),out persistent)&&persistent==level&&(pcWorld==0||world==pcWorld))score+=2;}if(ClassOf(ws)!=clsWorldSettings)score+=1;if(score>bestScore){bestScore=score;best=ws;}}catch{}}return best!=0?best:all[0];}
 void FindTargets(){playerController=pawn=movement=worldSettings=0;garbageMask=0x60000000;if(clsPlayerController==0)return;Snapshot0();
  var wsAll=new List<long>();for(int i=0;i<objs.Count;i++){int k=KindOf(objClass[i]);if(k==0)continue;try{if(k==1&&IsLive(objs[i])){if(playerController==0)playerController=objs[i];if((D(objs[i]+8)&garbageMask)==0&&(D(playerController+8)&garbageMask)!=0)playerController=objs[i];}else if(k==2&&wsAll.Count<256&&IsLive(objs[i]))wsAll.Add(objs[i]);}catch{}}
   // v0.10.607: every streamed level has its own WorldSettings actor, but the engine uses only the persistent level's one (Coral Island)
   if(playerController!=0)garbageMask&=~D(playerController+8);/* the player's own controller is in use, so its flag bits cannot mean "dead" in this game */
   worldSettings=PickWorldSettings(wsAll);
  FollowPawn();}
 int pawnPropOff=-1;
 void FollowPawn(){long p0=pawn;pawn=0;if(playerController==0)return;if(pawnPropOff<0)foreach(string n in new[]{"AcknowledgedPawn","Pawn"}){long p=Prop(ClassOf(playerController),n);if(p!=0){pawnPropOff=D(p+propOffsetOff);break;}}
  long v;if(pawnPropOff>0&&TryQ(playerController+pawnPropOff,out v)&&v!=0&&Alive(v))pawn=v;if(pawn==p0&&movement!=0&&Alive(movement))return;movement=0;
  if(pawn!=0&&clsMovement!=0){long p=Prop(ClassOf(pawn),"CharacterMovement");long m;if(p!=0&&TryQ(pawn+D(p+propOffsetOff),out m)&&m!=0&&IsA(m,clsMovement))movement=m;}}
 long AnchorObject(string anchor){switch(anchor){case "pawn":return pawn;case "movement":return movement;case "controller":return playerController;case "world":return worldSettings;}return 0;}
 // ---- cheats ----
 enum K{Toggle=1,Scale=3,Lock=4,Set=5,Ceil=6,Mode=7}
 class Slot{public string id,anchor,field;public string[] via;public int kind;public double on=1,off=double.NaN;public bool hasOn,wanted,live;public long holder,addr;public int size,bitMask=-1;public string type;public double original,value;}
 Slot[] slots=new Slot[0];
 bool Resolve(Slot s){s.live=false;long o=AnchorObject(s.anchor);if(o==0)return false;long cls=ClassOf(o),bas=o;/* v0.10.609: a step follows an object link, or steps into a struct (values grouped inside one property) */foreach(string v in s.via){long p=Prop(cls,v);if(p==0)return false;string pt=FieldClassName(p);if(pt=="ObjectProperty"){long next;if(!TryQ(bas+D(p+propOffsetOff),out next)||next==0)return false;o=next;bas=next;cls=ClassOf(next);}else if(pt=="StructProperty"&&D(p+propDimOff)==1){long st=StructOf(p);if(st==0)return false;bas+=D(p+propOffsetOff);cls=st;}else return false;}
  long f=Prop(cls,s.field);if(f==0)return false;string t=FieldClassName(f);int off=D(f+propOffsetOff),size=D(f+propSizeOff);s.type=t;s.holder=o;s.bitMask=-1;
  if(t=="BoolProperty"){if(boolOff<0)return false;byte[] b=Read(f+boolOff,4);s.addr=bas+off+b[1];s.size=1;s.bitMask=b[2];}
  else if(t=="FloatProperty"||t=="DoubleProperty"||t=="IntProperty"||t=="ByteProperty"||t=="Int64Property"||t=="UInt32Property"||t=="Int16Property"||t=="UInt16Property"){s.addr=bas+off;s.size=size;}
  else if(t=="EnumProperty"&&size>=1&&size<=8){s.addr=bas+off;s.size=size;}else return false;
  if(s.kind==(int)K.Toggle&&t!="BoolProperty")return false;return true;}
 double Load(Slot s){byte[] b=Read(s.addr,s.size);if(s.bitMask>=0)return (b[0]&s.bitMask)!=0?1:0;switch(s.type){case "FloatProperty":return BitConverter.ToSingle(b,0);case "DoubleProperty":return BitConverter.ToDouble(b,0);}long n=0;for(int i=s.size-1;i>=0;i--)n=(n<<8)|b[i];if(s.type=="IntProperty"&&s.size==4)n=(int)n;else if(s.type=="Int16Property")n=(short)n;return n;}
 void Store(Slot s,double v){byte[] b;if(s.bitMask>=0){b=Read(s.addr,1);b[0]=(byte)(v!=0?(b[0]|s.bitMask):(b[0]&~s.bitMask));}else if(s.type=="FloatProperty")b=BitConverter.GetBytes((float)v);else if(s.type=="DoubleProperty")b=BitConverter.GetBytes(v);else{long n=(long)Math.Round(v);b=new byte[s.size];for(int i=0;i<s.size;i++){b[i]=(byte)(n&0xFF);n>>=8;}}Write(s.addr,b);}
 double Goal(Slot s){switch((K)s.kind){case K.Toggle:return s.on;case K.Scale:return s.original*s.value;case K.Lock:return s.hasOn?Math.Max(s.original,s.on):s.original;/* 0.10.883: a lock with an "on" value keeps the value at least that high (ASTRONEER oxygen/health: full = 1), so switching it on when low still refills */case K.Ceil:return s.original;case K.Mode:return s.on;}return s.value;}
 static bool Near(double a,double b){return Math.Abs(a-b)<=Math.Abs(b)*1e-6+1e-7;}
 bool Acquire(Slot s){if(!Resolve(s))return false;s.original=Load(s);s.live=true;Store(s,Goal(s));return true;}
 void Hold(Slot s){if(!s.wanted)return;if(s.live){long check;if(!TryQ(s.holder+0x10,out check)||check==0){s.live=false;return;}double v=Load(s),g=Goal(s);if(s.kind==(int)K.Lock){if(v<g)Store(s,g);}else if(s.kind==(int)K.Ceil){if(v>g)Store(s,g);}else if(!Near(v,g))Store(s,g);}}
 void Restore(Slot s){if(s.live&&s.kind!=(int)K.Lock&&s.kind!=(int)K.Ceil){try{Store(s,!double.IsNaN(s.off)?s.off:s.original);}catch{}}s.live=false;s.wanted=false;}
 float Report(Slot s){if(!s.live){Slot t=new Slot{id=s.id,anchor=s.anchor,field=s.field,via=s.via,kind=s.kind,on=s.on};if(!Resolve(t))return -99999;s=t;}double v=Load(s);switch((K)s.kind){case K.Toggle:case K.Mode:return Near(v,s.on)?1:0;case K.Lock:case K.Ceil:return s.wanted&&s.live?1:0;case K.Scale:if(!(s.wanted&&s.live))return 1;return s.original!=0?(float)Math.Round(v/s.original,4):-99999;}return (float)v;}
 // Player, pawn and movement objects are replaced on respawn and level changes; look again every few seconds.
 DateTime lastFind=DateTime.MinValue;
 void Refresh(bool force){long oldPawn=pawn;
  // Cheap path: the controller is still there, so just read which pawn it controls now (respawns, vehicles).
  if(!force&&playerController!=0&&Alive(playerController)){FollowPawn();}
  else{if(!force&&(DateTime.UtcNow-lastFind).TotalSeconds<3)return;FindTargets();lastFind=DateTime.UtcNow;}if(pawn!=oldPawn)foreach(var s in slots)if(s.live&&(s.anchor=="pawn"||s.anchor=="movement"))s.live=false;}
 /* 0.10.883: 0x20000000/0x40000000 mark a dead object only on engines that mirror PendingKill/Garbage into the object
    flags (4.27+/UE5). Older or custom engines use those bits for other things: ASTRONEER sets 0x40000000 on its live
    controller and astronaut, so the character was never found. FindTargets drops any bit the live player controller has. */
 int garbageMask=0x60000000;
 bool Alive(long o){long c;return TryQ(o+0x10,out c)&&c!=0&&(D(o+8)&garbageMask)==0;}
 Dictionary<string,object> Snapshot(){var values=new Dictionary<string,object>();var controls=new Dictionary<string,object>();foreach(var s in slots){float v;try{v=Report(s);}catch{v=-99999;}values[s.id]=v;if(s.wanted)controls[s.id]=v;}
  return new Dictionary<string,object>{{"connected",true},{"running",true},{"pid",process!=null?process.Id:0},{"buildId",build},{"sha256",sha},{"saveKey","loaded-game"},{"playerIdentity",pawn.ToString("X")},{"controls",controls},{"values",values},{"message",problem.Length>0?problem:(pawn==0?"Load into the game so your character can be found":gameName+" connected")}};}
 void Tick(object ignored){lock(gate){if(handle==IntPtr.Zero)return;try{if(process.HasExited){problem=gameName+" closed";return;}Refresh(false);foreach(var s in slots){try{if(s.wanted&&!s.live)Acquire(s);Hold(s);}catch{s.live=false;}}}catch(Exception e){problem=e.Message;}}}
 static int IntOf(Dictionary<string,object> d,string k){int n;return int.TryParse(Str(d,k),out n)?n:0;}
static string Str(Dictionary<string,object> d,string k){object v;return d!=null&&d.TryGetValue(k,out v)&&v!=null?Convert.ToString(v,System.Globalization.CultureInfo.InvariantCulture):"";}
 static long Hex(string s){return s.StartsWith("0x")?Convert.ToInt64(s.Substring(2),16):0;}
 object Attach(Dictionary<string,object> p,bool probeOnly){Dispose();
  string exeName=Str(p,"process");sha=Str(p,"sha256").ToUpperInvariant();build=Str(p,"buildId");gameName=Str(p,"name");if(gameName.Length==0||gameName.Length>120)gameName="the game";
  if(!ProcessName.IsMatch(exeName)||!exeName.EndsWith(".exe",StringComparison.OrdinalIgnoreCase))throw new Exception("This game's definition has no valid executable name");if(!Sha.IsMatch(sha))throw new Exception("This game's definition has no tested executable hash");if(build.Length>0&&!Build.IsMatch(build))throw new Exception("Invalid build id");
  var addr=p.ContainsKey("addresses")?p["addresses"] as Dictionary<string,object>:null;long objRva=Hex(Str(addr,"objects")),nameRva=Hex(Str(addr,"names"));if(objRva<0||nameRva<0||objRva>0x40000000||nameRva>0x40000000)throw new Exception("Research this game first so its engine tables are known");/* v0.10.723: 0 means the file search found nothing (engines before 4.23); the tables are then found in the running game. */
  var ps=Process.GetProcessesByName(exeName.Substring(0,exeName.Length-4));if(ps.Length==0)throw new Exception("Start "+gameName+" first");if(ps.Length>1)throw new Exception("More than one copy of "+gameName+" is running");process=ps[0];
  string exe=process.MainModule.FileName;if(FileHash(exe)!=sha)throw new Exception("This copy of "+gameName+" is not the tested build");
  handle=OpenProcess(0x0438,false,process.Id);if(handle==IntPtr.Zero)throw new Exception("Cannot open "+gameName+": "+Marshal.GetLastWin32Error());mem=new ProcMem(handle);baseAddr=process.MainModule.BaseAddress.ToInt64();modSize=process.MainModule.ModuleMemorySize;objects=baseAddr+objRva;names=baseAddr+nameRva;
  /* v0.10.723: engine versions before 4.23 keep their tables in a shape the file search cannot point at, so when
     it found nothing the running game is searched instead. No game is turned away for its engine version. */
  if(objRva==0||nameRva==0)FindTables(nameRva==0,objRva==0);
  Discover();Refresh(true);
  if(probeOnly)return Probe();
  bool photoOnly=p.ContainsKey("photoOnly")&&p["photoOnly"] is bool&&(bool)p["photoOnly"];if(!photoOnly)LoadSlots(p);timer=new Timer(Tick,null,250,250);return Snapshot();}
 void LoadSlots(Dictionary<string,object> p){
  var list=p.ContainsKey("slots")?p["slots"] as System.Collections.ArrayList:null;if(list==null||list.Count==0||list.Count>Slots)throw new Exception("This game has no cheats the Unreal trainer can run");var made=new List<Slot>();
  foreach(var item in list){var d=item as Dictionary<string,object>;var s=new Slot{id=Str(d,"id"),anchor=Str(d,"anchor"),field=Str(d,"field")};int k;int.TryParse(Str(d,"kind"),out k);s.kind=k;
   if(!Regex.IsMatch(s.id,"^[a-z0-9][a-z0-9-]{0,63}$")||Array.IndexOf(new[]{"pawn","movement","controller","world"},s.anchor)<0||!Ident.IsMatch(s.field)||Array.IndexOf(new[]{1,3,4,5,6,7},k)<0)throw new Exception("Invalid cheat definition: "+s.id);
   var via=new List<string>();var vl=d.ContainsKey("via")?d["via"] as System.Collections.ArrayList:null;if(vl!=null)foreach(var x in vl){string n=Convert.ToString(x);if(!Ident.IsMatch(n)||via.Count>=4)throw new Exception("Invalid cheat definition: "+s.id);via.Add(n);}s.via=via.ToArray();
   double on,off;if(double.TryParse(Str(d,"on"),System.Globalization.NumberStyles.Float,System.Globalization.CultureInfo.InvariantCulture,out on)){s.on=on;s.hasOn=true;}if(double.TryParse(Str(d,"off"),System.Globalization.NumberStyles.Float,System.Globalization.CultureInfo.InvariantCulture,out off))s.off=off;made.Add(s);}
  slots=made.ToArray();}
 // Test entry: the same discovery, targets and cheats against a simulated game's memory (no process).
 public void TestLoad(System.Collections.ArrayList slotList){LoadSlots(new Dictionary<string,object>{{"slots",slotList}});}public object TestAttach(IMem m,long obj,long nm,System.Collections.ArrayList slotList){mem=m;objects=obj;names=nm;handle=new IntPtr(1);Discover();Refresh(true);var p=new Dictionary<string,object>{{"slots",slotList}};LoadSlots(p);return Probe();}
 public object TestCall(string action,Dictionary<string,object> v){if(action=="hud-hide"){Refresh(false);HudHide();return hudHidden;}if(action=="hud-show"){HudShow();return hudHidden;}if(action=="tick"){foreach(var s in slots){if(s.wanted&&!s.live)Acquire(s);Hold(s);}return null;}if(action=="refresh"){Refresh(false);return Snapshot();}return HandleLive(action,v);}
 // A report of everything found, for checking a new engine version.
 Dictionary<string,object> Probe(){var r=new Dictionary<string,object>();var first=new List<string>();for(int i=0;i<40;i+=2){string n=Name(i);if(n!=null)first.Add(n);}
  r["names"]=first;r["nameLengthShift"]=lenShift;r["layout"]=new Dictionary<string,object>{{"superStruct",superOff},{"childProperties",childPropsOff},{"fieldNext",fieldNextOff},{"fieldName",fieldNameOff},{"propertyOffset",propOffsetOff},{"propertySize",propSizeOff},{"boolProperty",boolOff},{"objectPropertyClass",objClassOff}};
  r["classes"]=new Dictionary<string,object>{{"Object",clsObject.ToString("X")},{"Actor",clsActor.ToString("X")},{"Pawn",clsPawn.ToString("X")},{"Character",clsCharacter.ToString("X")},{"PlayerController",clsPlayerController.ToString("X")},{"CharacterMovementComponent",clsMovement.ToString("X")},{"WorldSettings",clsWorldSettings.ToString("X")},{"classCount",classes.Count}};
  r["targets"]=new Dictionary<string,object>{{"playerController",playerController==0?"":ObjName(playerController)+" ("+ObjName(ClassOf(playerController))+")"},{"pawn",pawn==0?"":ObjName(pawn)+" ("+ObjName(ClassOf(pawn))+")"},{"movement",movement==0?"":ObjName(movement)},{"worldSettings",worldSettings==0?"":ObjName(worldSettings)}};
  var std=new Dictionary<string,object>();foreach(var pair in new[]{new[]{"movement","MaxWalkSpeed"},new[]{"movement","JumpZVelocity"},new[]{"movement","GravityScale"},new[]{"movement","MovementMode"},new[]{"movement","MaxFlySpeed"},new[]{"movement","bCheatFlying"},new[]{"pawn","bCanBeDamaged"},new[]{"pawn","bActorEnableCollision"},new[]{"pawn","CustomTimeDilation"},new[]{"world","TimeDilation"}}){var s=new Slot{anchor=pair[0],field=pair[1],via=new string[0],kind=5};try{std[pair[0]+"."+pair[1]]=Resolve(s)?(object)new Dictionary<string,object>{{"type",s.type},{"value",Load(s)},{"bit",s.bitMask}}:"not found";}catch(Exception e){std[pair[0]+"."+pair[1]]="error: "+e.Message;}}
  r["standard"]=std;r["ok"]=pawn!=0&&movement!=0;return r;}
 // v0.10.684: Unreal Engine 3 games (Borderlands 2...) are handled by Ue3 (native/Unreal3.cs); "engine":3 in attach/probe.
 Ue3 ue3;
 object Handle(string action,Dictionary<string,object> v){if((action=="attach"||action=="probe")&&Str(v,"engine")=="3"){lock(gate){Dispose();}if(ue3!=null)ue3.Dispose();ue3=new Ue3();return ue3.Handle(action,v);}
  if(ue3!=null){if(action=="attach"||action=="probe"){ue3.Dispose();ue3=null;}else{object r=ue3.Handle(action,v);if(action=="detach"){ue3.Dispose();ue3=null;}return r;}}
  lock(gate){if(action=="attach")return Attach(v,false);if(action=="probe"){try{return Attach(v,true);}finally{Dispose();}}if(action=="detach"){Dispose();return new{connected=false};}
  if(handle==IntPtr.Zero){if(action=="status")return new{connected=false,message="Turn on the trainer"};throw new Exception("Turn on the trainer first");}
  if(process.HasExited)throw new Exception(gameName+" closed");return HandleLive(action,v);}}
 object HandleLive(string action,Dictionary<string,object> v){{if(action=="status"){Refresh(false);return Snapshot();}if(action=="restore"){PhotoOff();Unpause();foreach(var s in slots)Restore(s);return Snapshot();}
  if(action=="control"){string id=Str(v,"id");Slot s=Array.Find(slots,x=>x.id==id);if(s==null)throw new Exception("Unknown cheat");bool on=v.ContainsKey("enabled")&&Convert.ToBoolean(v["enabled"]);double value=v.ContainsKey("value")?Convert.ToDouble(v["value"],System.Globalization.CultureInfo.InvariantCulture):1;if(double.IsNaN(value)||double.IsInfinity(value)||Math.Abs(value)>1e12||(s.kind==(int)K.Scale&&(value<0||value>100)))throw new Exception("Value is out of range");
   if(on){Refresh(false);bool was=s.wanted;double before=s.value;s.value=value;s.wanted=true;if(!s.live&&!Acquire(s)){s.wanted=was;s.value=before;throw new Exception(pawn==0?"Load into the game so your character can be found":"This cheat's target is not available in this game");}Store(s,Goal(s));}else if(s.wanted)Restore(s);return Snapshot();}
  if(action=="scan")return Scan();if(action=="call")return CallFunction(Str(v,"call"));if(action=="call-info")return CallInfo();if(action=="fn-survey")return FunctionSurvey(Str(v,"match"),Str(v,"owner"));if(action=="struct-info")return StructInfo(Str(v,"name"));if(action=="tables")return Tables(Str(v,"match"));if(action=="give-item-ue")return GiveItemUe(Str(v,"table"),Str(v,"key"),IntOf(v,"amount"));if(action=="giver")return GiverInfo();if(action=="count-item-ue")return CountItemUe(Str(v,"table"),Str(v,"key"));if(action=="item-list-ue")return ItemListUe();if(action=="table-rows")return TableRows(Str(v,"table"),IntOf(v,"start"),IntOf(v,"count"),Str(v,"fields"));if(action=="position")return Position();if(action=="teleport")return TeleportTo(v);if(action=="photo"){bool wantPhoto=v!=null&&v.ContainsKey("on")&&v["on"] is bool&&(bool)v["on"];return Photo(wantPhoto);}
  if(action=="pause"){bool want=v!=null&&v.ContainsKey("paused")&&v["paused"] is bool&&(bool)v["paused"];return SetPause(want);}
  throw new Exception("Unknown game request");}}
 // ---- Photo mode (v0.10.574): a free camera for Unreal games, by memory only (no code is put into the game).
 // The engine's camera manager keeps its view where it is while its CameraStyle is the name "Fixed" (engine code:
 // "do not update, keep previous camera position"). CheeseDigg sets that name, then writes the view's place, direction
 // and field of view about 120 times a second while the game window is in front: W A S D, E/Space up, Q/Ctrl down,
 // Shift fast, right mouse button or arrow keys to look, [ and ] zoom. Leaving puts the original CameraStyle back and the
 // game computes its own view again. A game whose camera manager ignores CameraStyle is detected (the view moves back)
 // and refused. CameraStyle has no reflection data: it sits between TransformComponent and DefaultFOV, which do, and
 // that layout is checked before anything is written.
 [DllImport("user32.dll")]static extern short GetAsyncKeyState(int vk);[DllImport("user32.dll")]static extern bool GetCursorPos(out PhotoPoint p);[DllImport("user32.dll")]static extern IntPtr GetForegroundWindow();[DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 struct PhotoPoint{public int X,Y;}
 long photoMgr,photoStyleAddr,photoPovAddr,photoCacheAddr;int photoLoc,photoRot,photoFovOff,photoFixed=-1;bool photoWide;byte[] photoStyleSaved;Thread photoThread;volatile bool photoOn;readonly double[] photoPos=new double[3];double photoYaw,photoPitch,photoFov=90;
 const string PhotoCant="Photo mode can't take over this game's camera yet.";
 long StructOf(long prop){long s;return objClassOff>0&&TryQ(prop+objClassOff,out s)&&s>0x10000?s:0;}
 // The index of a name in the engine's name pool (blocks of 128 KB; each entry: 2-byte header, then the text).
 int FindName(string text){int last=D(names-8);if(last<0||last>8192)return -1;byte[] want=Encoding.ASCII.GetBytes(text);for(int block=0;block<=last;block++){long blk;if(!TryQ(names+block*8L,out blk)||blk<0x10000)continue;byte[] data=new byte[0x20000];if(!mem.Read(blk,data)){data=new byte[0x10000];if(!mem.Read(blk,data))continue;}
   int at=0;while(at+2<=data.Length){int hdr=BitConverter.ToUInt16(data,at);bool wide=(hdr&1)!=0;int len=hdr>>lenShift;if(len<=0||len>1024)break;int size=wide?len*2:len;if(at+2+size>data.Length)break;if(!wide&&len==want.Length){bool same=true;for(int k=0;k<len&&same;k++)same=(data[at+2+k]|0x20)==(want[k]|0x20);/* names compare without case; the pool keeps whichever spelling came first */if(same)return (block<<16)|(at/2);}at+=2+size;if((at&1)!=0)at++;}}return -1;}
 double PhotoNum(long a){return photoWide?BitConverter.ToDouble(Read(a,8),0):BitConverter.ToSingle(Read(a,4),0);}
 void PhotoPut(long a,double v){Write(a,photoWide?BitConverter.GetBytes(v):BitConverter.GetBytes((float)v));}
 void PhotoWriteView(){int w=photoWide?8:4;for(int k=0;k<3;k++)PhotoPut(photoPovAddr+photoLoc+k*w,photoPos[k]);PhotoPut(photoPovAddr+photoRot,photoPitch);PhotoPut(photoPovAddr+photoRot+w,photoYaw);PhotoPut(photoPovAddr+photoRot+2*w,0);Write(photoPovAddr+photoFovOff,BitConverter.GetBytes((float)photoFov));/* while the game is paused the camera manager does not update, so the view the renderer uses (the camera cache) is written too */if(photoCacheAddr!=0){long keep=photoPovAddr;photoPovAddr=photoCacheAddr;photoCacheAddr=0;try{PhotoWriteView();}finally{photoCacheAddr=photoPovAddr;photoPovAddr=keep;}}}
 Dictionary<string,object> PhotoState(){return new Dictionary<string,object>{{"photo",photoOn},{"copy",false},{"hud",hudHidden?1:0},{"fov",photoOn?photoFov:0},{"pos",new[]{photoPos[0],photoPos[1],photoPos[2]}}};}
 // v0.10.605: photo mode hides the HUD the engine's HUD class draws (PlayerController.MyHUD.bShowHUD, reflected). HUDs made
 // only of UMG widgets do not follow this switch; H toggles it, leaving photo mode puts the game's own setting back.
 long hudAddr;int hudMask;bool hudHidden,hudKey,hudWasOn;
 void HudHide(){try{if(hudHidden||playerController==0||boolOff<0)return;long ph=Prop(ClassOf(playerController),"MyHUD"),hud;if(ph==0||!TryQ(playerController+D(ph+propOffsetOff),out hud)||hud==0||!Alive(hud))return;long pb=Prop(ClassOf(hud),"bShowHUD");if(pb==0||FieldClassName(pb)!="BoolProperty")return;byte[] m=Read(pb+boolOff,4);long a=hud+D(pb+propOffsetOff)+m[1];int mask=m[2];byte cur=Read(a,1)[0];hudWasOn=(cur&mask)!=0;if(!hudWasOn)return;Write(a,new[]{(byte)(cur&~mask)});hudAddr=a;hudMask=mask;hudHidden=true;}catch{}}
 void HudShow(){if(!hudHidden)return;hudHidden=false;try{if(handle!=IntPtr.Zero&&hudAddr!=0){byte cur=Read(hudAddr,1)[0];Write(hudAddr,new[]{(byte)(cur|hudMask)});}}catch{}hudAddr=0;}
 void PhotoOff(){bool was=photoOn;photoOn=false;HudShow();if(was&&photoStyleSaved!=null&&photoStyleAddr!=0){try{if(handle!=IntPtr.Zero&&Alive(photoMgr))Write(photoStyleAddr,photoStyleSaved);}catch{}}photoStyleSaved=null;photoStyleAddr=0;photoMgr=0;}
 Dictionary<string,object> Photo(bool on){if(!on){PhotoOff();return PhotoState();}if(photoOn)return PhotoState();Refresh(false);
  if(playerController==0)throw new Exception("Load into the game first: there is no camera to fly yet.");
  long pm=Prop(ClassOf(playerController),"PlayerCameraManager"),mgr;if(pm==0||!TryQ(playerController+D(pm+propOffsetOff),out mgr)||mgr==0||!Alive(mgr))throw new Exception("Load into the game first: there is no camera to fly yet.");
  long mc=ClassOf(mgr),pT=Prop(mc,"TransformComponent"),pF=Prop(mc,"DefaultFOV"),pV=Prop(mc,"ViewTarget");if(pT==0||pF==0||pV==0)throw new Exception(PhotoCant+" (step 1)");
  int oT=D(pT+propOffsetOff),oF=D(pF+propOffsetOff),oV=D(pV+propOffsetOff);if(oF-oT!=16)throw new Exception(PhotoCant+" (layout "+oT+"/"+oF+"/"+oV+")");
  long styleAddr=mgr+oT+8;int curName=D(styleAddr),curNum=D(styleAddr+4);if(curNum!=0||RawName(curName,lenShift)==null)throw new Exception(PhotoCant+" (step 3)");
  long vt=StructOf(pV),pPov=vt!=0?Prop(vt,"POV"):0,pov=pPov!=0?StructOf(pPov):0;if(pov==0)throw new Exception(PhotoCant+" (step 4)");
  long pL=Prop(pov,"Location"),pR=Prop(pov,"Rotation"),pFo=Prop(pov,"FOV");if(pL==0||pR==0||pFo==0)throw new Exception(PhotoCant+" (step 5)");int sizeL=D(pL+propSizeOff);if(sizeL!=24&&sizeL!=12)throw new Exception(PhotoCant+" (step 6)");
  if(photoFixed<0)photoFixed=FindName("Fixed");if(photoFixed<0||!string.Equals(RawName(photoFixed,lenShift),"Fixed",StringComparison.OrdinalIgnoreCase))throw new Exception(PhotoCant+" (step 7)");
  photoWide=sizeL==24;photoMgr=mgr;photoCacheAddr=0;{long pC=Prop(mc,"CameraCachePrivate");if(pC==0)pC=Prop(mc,"CameraCache");long cs=pC!=0?StructOf(pC):0,pCP=cs!=0?Prop(cs,"POV"):0;if(pCP!=0&&StructOf(pCP)==pov)photoCacheAddr=mgr+D(pC+propOffsetOff)+D(pCP+propOffsetOff);}photoPovAddr=mgr+oV+D(pPov+propOffsetOff);photoLoc=D(pL+propOffsetOff);photoRot=D(pR+propOffsetOff);photoFovOff=D(pFo+propOffsetOff);int w=photoWide?8:4;
  for(int k=0;k<3;k++)photoPos[k]=PhotoNum(photoPovAddr+photoLoc+k*w);photoPitch=PhotoNum(photoPovAddr+photoRot);photoYaw=PhotoNum(photoPovAddr+photoRot+w);photoFov=BitConverter.ToSingle(Read(photoPovAddr+photoFovOff,4),0);
  foreach(double v in photoPos)if(double.IsNaN(v)||Math.Abs(v)>1e9)throw new Exception(PhotoCant+" (step 8)");if(double.IsNaN(photoYaw)||double.IsNaN(photoPitch)||photoFov<1||photoFov>179)throw new Exception(PhotoCant+" (step 9)");if(photoPitch>180)photoPitch-=360;
  photoStyleSaved=Read(styleAddr,8);photoStyleAddr=styleAddr;var fixedBytes=new byte[8];BitConverter.GetBytes(photoFixed).CopyTo(fixedBytes,0);Write(styleAddr,fixedBytes);
  // does the game honour it? Lift the view a little, wait a few frames, and see whether it stayed
  Thread.Sleep(120);double z0=photoPos[2];photoPos[2]=z0+3;PhotoWriteView();Thread.Sleep(160);double back=PhotoNum(photoPovAddr+photoLoc+2*w);photoPos[2]=z0;
  if(Math.Abs(back-(z0+3))>0.5){photoOn=true;PhotoOff();throw new Exception("This game moves its camera in its own way, so photo mode can't take it over yet.");}
  PhotoWriteView();photoOn=true;HudHide();photoThread=new Thread(PhotoLoop);photoThread.IsBackground=true;photoThread.Start();return PhotoState();}
 // v0.10.575: the overlay helper keeps the flying keys away from the game and publishes them (see OverlayWindowTracker.cs).
 // When that block is there and on, keys and mouse movement come from it; otherwise from the keyboard state as before.
 System.IO.MemoryMappedFiles.MemoryMappedViewAccessor photoKeys;static readonly int[] PhotoVk={0x57,0x53,0x41,0x44,0x45,0x51,0x20,0x11,0x10,0x25,0x27,0x26,0x28,0xDB,0xDD,0x48};uint photoMask;bool photoShared;
 void PhotoKeysRead(){photoShared=false;try{if(photoKeys==null&&process!=null){var map=System.IO.MemoryMappedFiles.MemoryMappedFile.OpenExisting("Local\\CheeseDigg.PhotoKeys."+process.Id);photoKeys=map.CreateViewAccessor();}if(photoKeys!=null&&photoKeys.ReadUInt32(0)==0x48504443u&&photoKeys.ReadUInt32(16)==1){photoMask=photoKeys.ReadUInt32(4);photoShared=true;}}catch{photoKeys=null;}}
 bool PhotoKey(int vk){if(photoShared){if(vk==0x02)return (photoMask&(1u<<16))!=0;for(int i=0;i<PhotoVk.Length;i++)if(PhotoVk[i]==vk)return (photoMask&(1u<<i))!=0;return false;}return (GetAsyncKeyState(vk)&0x8000)!=0;}
 void PhotoLoop(){var clock=System.Diagnostics.Stopwatch.StartNew();double last=0;PhotoPoint prev;GetCursorPos(out prev);bool looking=false;var fixedBytes=new byte[8];BitConverter.GetBytes(photoFixed).CopyTo(fixedBytes,0);
  while(photoOn){Thread.Sleep(8);double now=clock.Elapsed.TotalSeconds,dt=Math.Min(0.1,now-last);last=now;uint pid;GetWindowThreadProcessId(GetForegroundWindow(),out pid);Process pr=process;bool front=pr!=null&&pid==(uint)pr.Id;PhotoKeysRead();
   double f=0,r=0,u=0;if(front){double speed=(PhotoKey(0x10)?2400:600)*dt;if(PhotoKey('W'))f+=speed;if(PhotoKey('S'))f-=speed;if(PhotoKey('D'))r+=speed;if(PhotoKey('A'))r-=speed;if(PhotoKey('E')||PhotoKey(0x20))u+=speed;if(PhotoKey('Q')||PhotoKey(0x11))u-=speed;
    double turn=90*dt;if(PhotoKey(0x25))photoYaw-=turn;if(PhotoKey(0x27))photoYaw+=turn;if(PhotoKey(0x26))photoPitch+=turn;if(PhotoKey(0x28))photoPitch-=turn;
    PhotoPoint pt;if(photoShared){pt.X=photoKeys.ReadInt32(8);pt.Y=photoKeys.ReadInt32(12);if(PhotoKey(0x02)){if(looking){photoYaw+=(pt.X-prev.X)*0.15;photoPitch-=(pt.Y-prev.Y)*0.15;}looking=true;}else looking=false;prev=pt;}else if(GetCursorPos(out pt)){if(PhotoKey(0x02)){if(looking){photoYaw+=(pt.X-prev.X)*0.15;photoPitch-=(pt.Y-prev.Y)*0.15;}looking=true;}else looking=false;prev=pt;}
    {bool hk=PhotoKey(0x48);if(hk&&!hudKey){if(hudHidden)HudShow();else HudHide();}hudKey=hk;}if(PhotoKey(0xDB))photoFov+=30*dt;if(PhotoKey(0xDD))photoFov-=30*dt;}else looking=false;
   photoPitch=Math.Max(-89,Math.Min(89,photoPitch));photoYaw%=360;photoFov=Math.Max(8,Math.Min(140,photoFov));
   double py=photoYaw*Math.PI/180,pp=photoPitch*Math.PI/180;photoPos[0]+=f*Math.Cos(pp)*Math.Cos(py)-r*Math.Sin(py);photoPos[1]+=f*Math.Cos(pp)*Math.Sin(py)+r*Math.Cos(py);photoPos[2]+=f*Math.Sin(pp)+u;
   lock(gate){if(!photoOn)break;try{if(handle==IntPtr.Zero||pr==null||pr.HasExited||!Alive(photoMgr)){PhotoOff();break;}PhotoWriteView();if(D(photoStyleAddr)!=photoFixed)Write(photoStyleAddr,fixedBytes);}catch{PhotoOff();break;}}}}
 // ---- Pause (v0.10.461): the engine's own pause. WorldSettings.PauserPlayerState = your PlayerState (what SetGamePaused
 // does); clearing it resumes. Only CheeseDigg's own pause is cleared, never a pause the game set itself.
 long pauseAddr=0,pausedBy=0;
 Dictionary<string,object> SetPause(bool on){Refresh(false);
  if(worldSettings==0||playerController==0)throw new Exception(pawn==0?"Load into the game so your character can be found":"This game can't be paused right now");
  long pp=Prop(ClassOf(worldSettings),"PauserPlayerState"),sp=Prop(ClassOf(playerController),"PlayerState");
  if(pp==0||sp==0||FieldClassName(pp)!="ObjectProperty"||FieldClassName(sp)!="ObjectProperty")throw new Exception("This game can't be paused right now");
  long addr=worldSettings+D(pp+propOffsetOff),cur;if(!TryQ(addr,out cur))throw new Exception("This game can't be paused right now");
  if(on){if(pauseAddr==0&&cur==0){long ps;if(!TryQ(playerController+D(sp+propOffsetOff),out ps)||ps==0||!Alive(ps))throw new Exception("Load into the game first");Write(addr,BitConverter.GetBytes(ps));pauseAddr=addr;pausedBy=ps;}}
  else Unpause();
  long now;if(!TryQ(addr,out now))now=0;return new Dictionary<string,object>{{"paused",now!=0},{"ours",pauseAddr!=0}};}
 void Unpause(){if(pauseAddr==0)return;long cur;if(TryQ(pauseAddr,out cur)&&cur==pausedBy){try{Write(pauseAddr,new byte[8]);}catch{}}pauseAddr=0;pausedBy=0;}
  // ---- Teleport (v0.10.604): memory only. The player's root component keeps RelativeLocation (reflected) and the engine's
  // cached world transform (not reflected: an FTransform = rotation quaternion, translation, scale). For a root component
  // with no parent both hold the same place, so the cached one is found next to it by that layout. CheeseDigg writes both,
  // clears the movement velocity, and checks a moment later that the game did not put the character back.
  double[] Vec(long a,bool wide){byte[] b=Read(a,wide?24:12);return wide?new[]{BitConverter.ToDouble(b,0),BitConverter.ToDouble(b,8),BitConverter.ToDouble(b,16)}:new double[]{BitConverter.ToSingle(b,0),BitConverter.ToSingle(b,4),BitConverter.ToSingle(b,8)};}
  byte[] VecBytes(double[] p,bool wide){var b=new byte[wide?24:12];for(int i=0;i<3;i++){byte[] x=wide?BitConverter.GetBytes(p[i]):BitConverter.GetBytes((float)p[i]);Buffer.BlockCopy(x,0,b,i*(wide?8:4),x.Length);}return b;}
  long tpComp;int tpLoc;bool tpWide;
  double[] TpRead(){Refresh(false);if(pawn==0)Refresh(true);if(pawn==0)throw new Exception("Load into the game so your character can be found");
   long pr=Prop(ClassOf(pawn),"RootComponent");long comp;if(pr==0||!TryQ(pawn+D(pr+propOffsetOff),out comp)||comp<0x10000)throw new Exception("Your character has no position this trainer can read");
   long pl=Prop(ClassOf(comp),"RelativeLocation");if(pl==0)throw new Exception("Your character has no position this trainer can read");int size=D(pl+propSizeOff);if(size!=24&&size!=12)throw new Exception("Your character has no position this trainer can read");
   tpComp=comp;tpLoc=D(pl+propOffsetOff);tpWide=size==24;return Vec(comp+tpLoc,tpWide);}
  static bool Same(double a,double b){return Math.Abs(a-b)<=0.05+Math.Abs(b)*1e-6;}
  int WorldOff(double[] p){int e=tpWide?8:4,q=tpWide?32:16;byte[] b;try{b=Read(tpComp,0x600);}catch{try{b=Read(tpComp,0x300);}catch{return -1;}}
   for(int k=q;k+q+3*e<=b.Length;k+=e){if(k==tpLoc)continue;if(k%(tpWide?16:16)!=0)continue;
    double x=tpWide?BitConverter.ToDouble(b,k):BitConverter.ToSingle(b,k),y=tpWide?BitConverter.ToDouble(b,k+e):BitConverter.ToSingle(b,k+e),z=tpWide?BitConverter.ToDouble(b,k+2*e):BitConverter.ToSingle(b,k+2*e);
    if(!Same(x,p[0])||!Same(y,p[1])||!Same(z,p[2]))continue;double n=0;for(int i=0;i<4;i++){double c=tpWide?BitConverter.ToDouble(b,k-q+i*e):BitConverter.ToSingle(b,k-q+i*e);n+=c*c;}if(Math.Abs(n-1)>0.01)continue;
    double s=tpWide?BitConverter.ToDouble(b,k+q):BitConverter.ToSingle(b,k+q);if(!(s>0.001&&s<1000))continue;return k;}return -1;}
  string SceneName(){try{long level=Outer(pawn),world=level!=0?Outer(level):0;return world!=0?ObjName(world):"";}catch{return "";}}
  object Position(){double[] p=TpRead();return new Dictionary<string,object>{{"x",p[0]},{"y",p[1]},{"z",p[2]},{"dims",3},{"scene",SceneName()}};}
  object TeleportTo(Dictionary<string,object> v){double[] to=new double[3];string[] k={"x","y","z"};for(int i=0;i<3;i++){if(v==null||!v.ContainsKey(k[i]))throw new Exception("Choose where to go");to[i]=Convert.ToDouble(v[k[i]],System.Globalization.CultureInfo.InvariantCulture);if(double.IsNaN(to[i])||double.IsInfinity(to[i])||Math.Abs(to[i])>1e7)throw new Exception("Choose where to go");}
   double[] here=TpRead();long pa=Prop(ClassOf(tpComp),"AttachParent");long parent;if(pa!=0&&TryQ(tpComp+D(pa+propOffsetOff),out parent)&&parent!=0)throw new Exception("Get off your mount or vehicle first, then teleport");
   int w=WorldOff(here);if(w<0)throw new Exception("Teleport is not available in this game yet");
   byte[] nb=VecBytes(to,tpWide);Write(tpComp+tpLoc,nb);Write(tpComp+w,nb);
   if(movement!=0){long pv=Prop(ClassOf(movement),"Velocity");if(pv!=0){int vs=D(pv+propSizeOff);if(vs==24||vs==12)Write(movement+D(pv+propOffsetOff),new byte[vs]);}}
   Thread.Sleep(250);double[] now=TpRead();double dTo=Math.Sqrt(Math.Pow(now[0]-to[0],2)+Math.Pow(now[1]-to[1],2)+Math.Pow(now[2]-to[2],2)),dBack=Math.Sqrt(Math.Pow(now[0]-here[0],2)+Math.Pow(now[1]-here[1],2)+Math.Pow(now[2]-here[2],2));
   if(dTo>500&&dBack<dTo)throw new Exception("The game moved your character back. Teleport does not work in this game");
   return new Dictionary<string,object>{{"x",now[0]},{"y",now[1]},{"z",now[2]},{"dims",3},{"scene",SceneName()}};}
 // ---- Game value scan (v0.10.608) for Improve with AI: every number / on-off property the game itself declares on your
 // character, your controller and objects they point to (components, player state, inventories...), up to two steps away.
 // Engine-internal classes are skipped. Each row is a cheat address the trainer already understands: anchor + steps + field.
 static readonly string[] EnginePkgs={"/Script/Engine","/Script/CoreUObject","/Script/UMG","/Script/AIModule","/Script/NavigationSystem","/Script/GameplayTags","/Script/PhysicsCore","/Script/Niagara","/Script/AudioMixer","/Script/MovieScene","/Script/LevelSequence","/Script/Chaos","/Script/InputCore","/Script/EnhancedInput","/Script/SlateCore","/Script/Slate","/Script/GameplayAbilities","/Script/OnlineSubsystemUtils","/Script/MediaAssets","/Script/CinematicCamera","/Script/AnimGraphRuntime","/Script/ClothingSystemRuntimeInterface","/Script/Landscape","/Script/Foliage"};
 bool GameClass(long c){try{string pkg=ObjName(Outer(c));foreach(string e in EnginePkgs)if(pkg==e)return false;return pkg.StartsWith("/");}catch{return false;}}
 static readonly HashSet<string> NumTypes=new HashSet<string>{"FloatProperty","DoubleProperty","IntProperty","Int64Property","ByteProperty","UInt32Property","Int16Property","UInt16Property","BoolProperty","EnumProperty"};
 object Scan(){Refresh(true);if(pawn==0)throw new Exception("Load into the game so your character can be found");var rows=new List<object>();scanFunctions.Clear();var seen=new HashSet<long>{pawn,playerController};if(movement!=0)seen.Add(movement);
  // breadth first: an object the character holds directly is reached by its shortest path, not through some helper that also points at it
  var queue=new Queue<Tuple<string,List<string>,long>>();queue.Enqueue(Tuple.Create("pawn",new List<string>(),pawn));if(playerController!=0)queue.Enqueue(Tuple.Create("controller",new List<string>(),playerController));
  while(queue.Count>0&&rows.Count<4000&&seen.Count<600){var it=queue.Dequeue();foreach(var nx in ScanObject(it.Item1,it.Item2,it.Item3,rows)){var v2=new List<string>(nx.Key.Split('\u0001'));int links=0;foreach(var _ in v2)links++;if(it.Item2.Count>=2||v2.Count>4||!seen.Add(nx.Value))continue;queue.Enqueue(Tuple.Create(it.Item1,v2,nx.Value));}}
  return new Dictionary<string,object>{{"rows",rows.ToArray()},{"objects",seen.Count},{"functions",scanFunctions.ToArray()}};}
 List<KeyValuePair<string,long>> ScanObject(string anchor,List<string> via,long o,List<object> rows){var next=new List<KeyValuePair<string,long>>();long cls;try{cls=ClassOf(o);}catch{return next;}
  ScanMembers(anchor,via,o,o,cls,rows,next,0);ScanFunctions(anchor,via,cls);return next;}
 // members of a class (or of a struct inside it: base = where that struct starts); v0.10.609 also steps into game structs, two levels deep
 void ScanMembers(string anchor,List<string> via,long holder,long bas,long cls,List<object> rows,List<KeyValuePair<string,long>> next,int structDepth){
  for(long c=cls;c!=0&&rows.Count<4000;c=SafeSuper(c)){bool game=GameClass(c);long f;if(!TryQ(c+childPropsOff,out f))break;string cname=SafeName(c+0x18)??"?";
   for(int i=0;f!=0&&i<600;i++){try{string t=FieldClassName(f),n=SafeName(f+fieldNameOff);int off=D(f+propOffsetOff),size=D(f+propSizeOff),dim=D(f+propDimOff);
     if(n!=null&&dim==1&&off>=0&&off<0x10000&&(off>0||structDepth>0)){
      if(game&&NumTypes.Contains(t)&&(t!="EnumProperty"||size<=8)){var s=new Slot{id="scan",anchor=anchor,field=n,via=via.ToArray(),kind=(int)K.Set};double v=double.NaN;try{s.holder=holder;s.type=t;s.bitMask=-1;if(t=="BoolProperty"){byte[] b=Read(f+boolOff,4);s.addr=bas+off+b[1];s.size=1;s.bitMask=b[2];}else{s.addr=bas+off;s.size=size;}v=Load(s);}catch{}
       if(!double.IsNaN(v)&&!double.IsInfinity(v))rows.Add(new Dictionary<string,object>{{"anchor",anchor},{"via",via.ToArray()},{"field",n},{"class",cname},{"type",t.Replace("Property","")},{"value",Math.Abs(v)<1e15?Math.Round(v,4):0}});}
      else if(t=="ObjectProperty"){long v;if(TryQ(bas+off,out v)&&v>0x10000&&Alive(v)&&IsLive(v)){var vv=new List<string>(via);vv.Add(n);next.Add(new KeyValuePair<string,long>(string.Join("\u0001",vv),v));}}
      else if(t=="StructProperty"&&structDepth<2&&via.Count<4){long st=StructOf(f);if(st!=0&&GameClass(st)){var vs=new List<string>(via);vs.Add(n);ScanMembers(anchor,vs,holder,bas+off,st,rows,next,structDepth+1);}}}
    }catch{}if(!TryQ(f+fieldNextOff,out f))break;}}}
 long SafeSuper(long c){try{return Super(c);}catch{return 0;}}
 public void Dispose(){lock(gate){itemObjOff=-1;oldNames=0;objFlat=false;objIndirect=false;legacyProps=false;if(timer!=null){timer.Dispose();timer=null;}try{if(handle!=IntPtr.Zero&&process!=null&&!process.HasExited){PhotoOff();Unpause();foreach(var s in slots)Restore(s);}}finally{if(handle!=IntPtr.Zero){CloseHandle(handle);handle=IntPtr.Zero;}process=null;slots=new Slot[0];problem="";childrenOff=-1;clsFunction=0;peIndex=-1;peAddr=0;callPoisoned=false;scanFunctions.Clear();nameCache.Clear();classes.Clear();kindOfClass.Clear();objs.Clear();objClass.Clear();pawn=movement=playerController=worldSettings=0;pawnPropOff=-1;pauseAddr=0;pausedBy=0;photoOn=false;photoFixed=-1;photoStyleSaved=null;photoKeys=null;}}}
 static void Main(){var json=new JavaScriptSerializer{MaxJsonLength=8*1024*1024};using(var bridge=new UnrealGenericBridge()){string line;while((line=Console.ReadLine())!=null){try{var d=json.Deserialize<Dictionary<string,object>>(line);var v=d.ContainsKey("value")?d["value"] as Dictionary<string,object>:null;object data=bridge.Handle(Convert.ToString(d["action"]),v??new Dictionary<string,object>());Console.WriteLine(json.Serialize(new{ok=true,data}));}catch(Exception e){Console.WriteLine(json.Serialize(new{ok=false,error=e.Message}));}}}}
}
