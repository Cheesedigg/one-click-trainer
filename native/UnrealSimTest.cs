using System;using System.Collections;using System.Collections.Generic;using System.Text;
// Simulated UE5 game memory for testing UnrealGenericBridge without a real game. Layout: UObject (class 0x10, name
// 0x18, outer 0x20), UStruct (SuperStruct 0x40, Children 0x48, ChildProperties 0x50), FField (class 0x08, next 0x20,
// name 0x28), FProperty (ArrayDim 0x38, ElementSize 0x3C, Offset 0x4C), FBoolProperty / FObjectProperty extras at 0x78.
class Heap:UnrealGenericBridge.IMem{public const long Base=0x10000000;public byte[] m=new byte[24<<20];long top=Base+0x1000;
 public bool Read(long a,byte[] b){if(a<Base||a+b.Length>Base+m.Length)return false;Array.Copy(m,a-Base,b,0,b.Length);return true;}
 public bool Write(long a,byte[] b){if(a<Base||a+b.Length>Base+m.Length)return false;Array.Copy(b,0,m,a-Base,b.Length);return true;}
 public long Alloc(int n){long a=(top+15)&~15L;top=a+n;return a;}
 public void Q(long a,long v){Write(a,BitConverter.GetBytes(v));}public void D(long a,int v){Write(a,BitConverter.GetBytes(v));}public void F(long a,float v){Write(a,BitConverter.GetBytes(v));}public void B(long a,byte v){Write(a,new[]{v});}
 public long GetQ(long a){var b=new byte[8];Read(a,b);return BitConverter.ToInt64(b,0);}public float GetF(long a){var b=new byte[4];Read(a,b);return BitConverter.ToSingle(b,0);}public byte GetB(long a){var b=new byte[1];Read(a,b);return b[0];}public int GetD(long a){var b=new byte[4];Read(a,b);return BitConverter.ToInt32(b,0);}
}
class Sim{
 public Heap h=new Heap();public long names,objects,pool,chunk;int poolTop=0;public List<long> all=new List<long>();Dictionary<string,int> ids=new Dictionary<string,int>();
 public int Name(string s){int id;if(ids.TryGetValue(s,out id))return id;id=poolTop/2;var bytes=Encoding.ASCII.GetBytes(s);h.Write(pool+poolTop,BitConverter.GetBytes((ushort)(bytes.Length<<6)));h.Write(pool+poolTop+2,bytes);poolTop+=(2+bytes.Length+1)&~1;ids[s]=id;return id;}
 public long Obj(string name,long cls,long outer,int size=0x400,int flags=0){long o=h.Alloc(size);h.Q(o,0x7FF600000000);h.D(o+8,flags);h.D(o+0xC,all.Count);h.Q(o+0x10,cls);h.D(o+0x18,Name(name));h.Q(o+0x20,outer);all.Add(o);return o;}
 public Dictionary<string,long> fieldClass=new Dictionary<string,long>();
 long FC(string n){long c;if(!fieldClass.TryGetValue(n,out c)){c=h.Alloc(0x40);h.D(c,Name(n));fieldClass[n]=c;}return c;}
 Dictionary<string,long> propClasses=new Dictionary<string,long>();
 /* Before 4.25 a property's class is an ordinary UClass object, so its name sits at 0x18 like any object's. */
 long PropClass(string n){long c;if(!propClasses.TryGetValue(n,out c)){c=Obj(n,classClass,core);propClasses[n]=c;}return c;}
 // Adds a property to a class's ChildProperties list (prepended, as the engine's linked list allows any order).
 public long Prop(long cls,string name,string type,int offset,int size,byte mask=0,long propClass=0){
  if(legacy){long g=h.Alloc(0x90);h.Q(g,0x7FF611110000);h.Q(g+0x10,PropClass(type));h.D(g+0x18,Name(name));h.Q(g+0x20,cls);h.Q(g+0x28,h.GetQ(cls+0x48));h.D(g+0x30,1);h.D(g+0x34,size);h.Q(g+0x38,0x40000);h.D(g+0x4C,offset);/* measured on What Remains of Edith Finch (UE 4.13): PropertyFlags 0x38, Offset_Internal 0x4C */
   if(type=="BoolProperty"){h.B(g+0x70,1);h.B(g+0x71,0);h.B(g+0x72,mask);h.B(g+0x73,mask);}if(type=="ObjectProperty"||type=="StructProperty")h.Q(g+0x70,propClass);h.Q(cls+0x48,g);return g;}
  long f=h.Alloc(0x90);h.Q(f,0x7FF611110000);h.Q(f+8,FC(type));h.Q(f+0x10,cls);h.Q(f+0x20,h.GetQ(cls+0x50));h.D(f+0x28,Name(name));h.D(f+0x38,1);h.D(f+0x3C,size);h.D(f+0x4C,offset);
  if(type=="BoolProperty"){h.B(f+0x78,1);h.B(f+0x79,0);h.B(f+0x7A,mask);h.B(f+0x7B,mask);}if(type=="ObjectProperty"||type=="StructProperty")h.Q(f+0x78,propClass);h.Q(cls+0x50,f);return f;}
 public long classClass,engine,core,funcClass;
 /* v0.10.723: legacy=true builds the pre-4.25 shape instead: properties are UObjects on Children (0x48),
    linked by Next (0x28), named at 0x18, with ArrayDim 0x30, ElementSize 0x34 and Offset 0x4C. */
 public bool legacy=false;
 public long Class(string name,long super,long pkg){long c=Obj(name,classClass,pkg);h.Q(c+0x30,h.Alloc(16));/*StructBaseChain decoy*/h.Q(c+0x40,super);long fn=Obj("Exec_"+name,legacy?funcClass:(classClass==0?0:classClass),c,0x100);h.Q(c+0x48,fn);/*Children: UFunctions, not properties*/return c;}
 public void Build(){names=h.Alloc(0x100);pool=h.Alloc(0x40000);h.Q(names,pool);Name("None");Name("ByteProperty");Name("IntProperty");
  long pkgClass=h.Alloc(0x100);classClass=Obj("Class",0,0);h.Q(classClass+0x10,classClass);core=Obj("/Script/CoreUObject",pkgClass,0);engine=Obj("/Script/Engine",pkgClass,0);h.D(pkgClass+0x18,Name("Package"));funcClass=Obj("Function",classClass,core);
  objects=h.Alloc(0x40);chunk=h.Alloc(65536*24);h.Q(objects,h.Alloc(64));h.Q(h.GetQ(objects),chunk);}
 public void Finish(){h.D(objects+16,65536);h.D(objects+20,all.Count);for(int i=0;i<all.Count;i++)h.Q(chunk+i*24,all[i]);}
}
class UnrealSimTest{
 static int fails=0;static void Check(bool ok,string what){Console.WriteLine((ok?"ok   ":"FAIL ")+what);if(!ok)fails++;}
 static Dictionary<string,object> Slot(string id,string anchor,string field,int kind,object on=null,object off=null,params string[] via){var d=new Dictionary<string,object>{{"id",id},{"anchor",anchor},{"field",field},{"kind",kind},{"via",new ArrayList(via)}};if(on!=null)d["on"]=on;if(off!=null)d["off"]=off;return d;}
 static void Main(){
  var s=new Sim();s.Build();var h=s.h;
  long obj=s.Class("Object",0,s.core),actor=s.Class("Actor",obj,s.engine),pawn=s.Class("Pawn",actor,s.engine),character=s.Class("Character",pawn,s.engine),controller=s.Class("Controller",actor,s.engine),pc=s.Class("PlayerController",controller,s.engine);
  long comp=s.Class("ActorComponent",obj,s.engine),move=s.Class("CharacterMovementComponent",comp,s.engine),ws=s.Class("WorldSettings",actor,s.engine);
  long gamePkg=s.Obj("/Script/MyGame",h.GetQ(s.core+0x10),0),myPc=s.Class("MyPlayerController",pc,gamePkg),myChar=s.Class("BP_Hero_C",character,gamePkg);
  foreach(var p in new[]{"PrimaryActorTick","Tags","Layer","NetPriority","InitialLifeSpan","Owner","Instigator","Children"})s.Prop(actor,p,p=="Owner"||p=="Instigator"?"ObjectProperty":"FloatProperty",0x40+p.Length*8,4,0,actor);
  s.Prop(actor,"bCanBeDamaged","BoolProperty",0x5C,1,0x04);s.Prop(actor,"bActorEnableCollision","BoolProperty",0x5C,1,0x10);s.Prop(actor,"CustomTimeDilation","FloatProperty",0x60,4);s.Prop(actor,"RootComponent","ObjectProperty",0x130,8,0,comp);
  s.Prop(character,"CharacterMovement","ObjectProperty",0x288,8,0,move);s.Prop(controller,"Pawn","ObjectProperty",0x250,8,0,pawn);s.Prop(pc,"AcknowledgedPawn","ObjectProperty",0x2A0,8,0,pawn);
  s.Prop(move,"GravityScale","FloatProperty",0x168,4);s.Prop(move,"JumpZVelocity","FloatProperty",0x16C,4);s.Prop(move,"bCheatFlying","BoolProperty",0x1F0,1,0x08);s.Prop(move,"MovementMode","ByteProperty",0x201,1);s.Prop(move,"MaxWalkSpeed","FloatProperty",0x248,4);s.Prop(move,"MaxFlySpeed","FloatProperty",0x254,4);
  s.Prop(ws,"TimeDilation","FloatProperty",0x3A0,4);long psCls=s.Class("PlayerState",actor,s.engine);s.Prop(ws,"PauserPlayerState","ObjectProperty",0x3B0,8,0,psCls);s.Prop(controller,"PlayerState","ObjectProperty",0x2B0,8,0,psCls);s.Prop(myChar,"Stamina","FloatProperty",0x600,4);
  long cdo=s.Obj("Default__MyPlayerController",myPc,gamePkg,0x400,0x10);
  long livePc=s.Obj("MyPlayerController_0",myPc,gamePkg),hero=s.Obj("BP_Hero_C_0",myChar,gamePkg,0x800),mc=s.Obj("CharMoveComp",move,hero),world=s.Obj("WorldSettings_0",ws,gamePkg);
  h.Q(livePc+0x2A0,hero);h.Q(hero+0x288,mc);h.B(hero+0x5C,0x04|0x10|0x01);h.F(hero+0x60,1);h.F(mc+0x168,1);h.F(mc+0x16C,420);h.B(mc+0x201,1);h.F(mc+0x248,600);h.F(mc+0x254,600);h.F(world+0x3A0,1);h.F(hero+0x600,100);
  h.Q(cdo+0x2A0,hero+8);/*the class default object points nowhere useful*/long myPs=s.Obj("PlayerState_0",psCls,gamePkg);h.Q(livePc+0x2B0,myPs);s.Finish();
  var b=new UnrealGenericBridge();var slots=new ArrayList{Slot("god-mode","pawn","bCanBeDamaged",1,0),Slot("walk-speed","movement","MaxWalkSpeed",3),Slot("jump","movement","JumpZVelocity",3),Slot("gravity","movement","GravityScale",3),Slot("fly","movement","MovementMode",7,5,1),Slot("slow-mo","world","TimeDilation",3),Slot("lock-stamina","pawn","Stamina",4),Slot("no-such","pawn","Nope",3)};
  var probe=(Dictionary<string,object>)b.TestAttach(h,s.objects,s.names,slots);var lay=(Dictionary<string,object>)probe["layout"];
  Check((int)lay["superStruct"]==0x40,"SuperStruct offset found (0x40)");Check((int)lay["childProperties"]==0x50,"ChildProperties offset found (0x50), Children's functions ignored");Check((int)lay["fieldNext"]==0x20&&(int)lay["fieldName"]==0x28,"FField next/name offsets found");
  Check((int)lay["propertyOffset"]==0x4C,"FProperty offset found (0x4C)");Check((int)lay["boolProperty"]==0x78,"bool bit layout found (0x78)");Check((int)lay["objectPropertyClass"]==0x78,"object property class found (0x78)");
  var t=(Dictionary<string,object>)probe["targets"];Check(((string)t["playerController"]).StartsWith("MyPlayerController_0"),"live player controller, not the class default object");Check(((string)t["pawn"]).StartsWith("BP_Hero_C_0"),"pawn found");Check((string)t["movement"]=="CharMoveComp","movement component found");Check(((bool)probe["ok"]),"probe ok");
  var std=(Dictionary<string,object>)probe["standard"];Check(std["movement.MaxWalkSpeed"] is Dictionary<string,object>,"standard: MaxWalkSpeed");Check(std["pawn.bCanBeDamaged"] is Dictionary<string,object>,"standard: bCanBeDamaged");
  Func<string,bool,double,Dictionary<string,object>> ctl=(id,on,v)=>(Dictionary<string,object>)b.TestCall("control",new Dictionary<string,object>{{"id",id},{"enabled",on},{"value",v}});
  var st=(Dictionary<string,object>)b.TestCall("status",null);var vals=(Dictionary<string,object>)st["values"];Check((float)vals["god-mode"]==0f&&(float)vals["walk-speed"]==1f&&(float)vals["no-such"]==-99999f,"status before: god off, speed x1, unknown field reported missing");
  ctl("god-mode",true,1);Check((h.GetB(hero+0x5C)&0x04)==0&&(h.GetB(hero+0x5C)&0x11)==0x11,"god mode clears only the bCanBeDamaged bit");
  ctl("walk-speed",true,2);Check(h.GetF(mc+0x248)==1200,"walk speed x2");h.F(mc+0x248,600);b.TestCall("tick",null);Check(h.GetF(mc+0x248)==1200,"held when the game resets it");
  ctl("fly",true,1);Check(h.GetB(mc+0x201)==5,"fly sets MovementMode to flying");ctl("fly",false,1);Check(h.GetB(mc+0x201)==1,"and back to walking");
  ctl("slow-mo",true,0.5);Check(Math.Abs(h.GetF(world+0x3A0)-0.5f)<1e-6,"time dilation x0.5");
  ctl("lock-stamina",true,1);h.F(hero+0x600,10);b.TestCall("tick",null);Check(h.GetF(hero+0x600)==100,"stamina locked");
  bool threw=false;try{ctl("no-such",true,2);}catch{threw=true;}Check(threw,"a missing field is refused");
  // respawn: the controller now has a new pawn; cheats move to it
  long hero2=s.Obj("BP_Hero_C_1",myChar,gamePkg,0x800),mc2=s.Obj("CharMoveComp_1",move,hero2);h.Q(hero2+0x288,mc2);h.F(mc2+0x248,500);h.B(hero2+0x5C,0x04);h.Q(livePc+0x2A0,hero2);s.Finish();
  b.TestCall("refresh",null);b.TestCall("tick",null);Check(h.GetF(mc2+0x248)==1000,"after a respawn the speed cheat applies to the new character");Check((h.GetB(hero2+0x5C)&0x04)==0,"and god mode too");
  // pause (v0.10.461): engine pause through WorldSettings.PauserPlayerState; the game's own pause is never cleared
  Func<bool,Dictionary<string,object>> pz=on=>(Dictionary<string,object>)b.TestCall("pause",new Dictionary<string,object>{{"paused",on}});
  var r1=pz(true);Check(h.GetQ(world+0x3B0)==myPs&&(bool)r1["paused"]&&(bool)r1["ours"],"pause writes the player state into PauserPlayerState");
  var r2=pz(false);Check(h.GetQ(world+0x3B0)==0&&!(bool)r2["paused"],"resume clears it");
  h.Q(world+0x3B0,0x1234500);var r3=pz(true);Check(h.GetQ(world+0x3B0)==0x1234500&&(bool)r3["paused"]&&!(bool)r3["ours"],"a game that paused itself is left alone");pz(false);Check(h.GetQ(world+0x3B0)==0x1234500,"and resume does not clear the game's own pause");h.Q(world+0x3B0,0);
  pz(true);b.TestCall("restore",null);Check(h.GetQ(world+0x3B0)==0,"restore resumes the game");
  // teleport (v0.10.604): RelativeLocation (reflected) + the cached world transform found by its layout, velocity cleared
  long scene=s.Class("SceneComponent",comp,s.engine);s.Prop(scene,"RelativeLocation","StructProperty",0x128,24);s.Prop(scene,"AttachParent","ObjectProperty",0x100,8,0,scene);s.Prop(move,"Velocity","StructProperty",0x180,24);
  long root=s.Obj("CollisionCylinder",scene,hero2,0x600);h.Q(hero2+0x130,root);s.Finish();
  Action<long,double> dq=(a,v)=>h.Q(a,BitConverter.DoubleToInt64Bits(v));Func<long,double> gd=a=>BitConverter.Int64BitsToDouble(h.GetQ(a));
  dq(root+0x128,100);dq(root+0x130,200);dq(root+0x138,300);dq(root+0x1C0,0);dq(root+0x1C8,0);dq(root+0x1D0,0);dq(root+0x1D8,1);dq(root+0x1E0,100);dq(root+0x1E8,200);dq(root+0x1F0,300);dq(root+0x200,1);dq(root+0x208,1);dq(root+0x210,1);dq(mc2+0x180,55);
  b.TestCall("refresh",null);var pos=(Dictionary<string,object>)b.TestCall("position",null);Check((double)pos["x"]==100&&(double)pos["y"]==200&&(double)pos["z"]==300&&(int)pos["dims"]==3,"position reads the character's place");
  var tp=(Dictionary<string,object>)b.TestCall("teleport",new Dictionary<string,object>{{"x",-5000.5},{"y",7000},{"z",120}});
  Check(gd(root+0x128)==-5000.5&&gd(root+0x138)==120&&gd(root+0x1E0)==-5000.5&&gd(root+0x1F0)==120&&gd(root+0x1C0)==0&&gd(root+0x1D8)==1&&gd(root+0x200)==1,"teleport writes the place and the cached world place, rotation and scale untouched");
  Check(gd(mc2+0x180)==0&&(double)tp["x"]==-5000.5,"teleport clears the velocity and reports the new place");
  h.Q(root+0x100,root);bool refused=false;try{b.TestCall("teleport",new Dictionary<string,object>{{"x",1},{"y",2},{"z",3}});}catch(Exception e){refused=e.Message.Contains("mount");}Check(refused&&gd(root+0x128)==-5000.5,"a character on a mount or vehicle is not moved");h.Q(root+0x100,0);
  dq(root+0x1D8,0);refused=false;try{b.TestCall("teleport",new Dictionary<string,object>{{"x",1},{"y",2},{"z",3}});}catch(Exception e){refused=e.Message.Contains("not available");}Check(refused&&gd(root+0x128)==-5000.5,"no recognisable world transform: nothing is written");dq(root+0x1D8,1);
  refused=false;try{b.TestCall("teleport",new Dictionary<string,object>{{"x",double.NaN},{"y",2},{"z",3}});}catch{refused=true;}Check(refused,"bad coordinates refused");
  // values grouped in a game struct (v0.10.609): a step can go into a StructProperty; the scan opens game structs
  long stats=s.Class("PlayerStats",0,gamePkg);s.Prop(stats,"Gold","IntProperty",0x4,4);s.Prop(stats,"Stamina","FloatProperty",0x8,4);s.Prop(myChar,"Stats","StructProperty",0x700,0x10,0,stats);s.Finish();
  h.D(hero2+0x704,608);h.F(hero2+0x708,42);b.TestCall("refresh",null);
  var scan=(Dictionary<string,object>)b.TestCall("scan",null);bool sawGold=false;foreach(object row in (object[])scan["rows"]){var rd=(Dictionary<string,object>)row;var rv=(string[])rd["via"];if((string)rd["field"]=="Gold"&&rv.Length==1&&rv[0]=="Stats"&&Convert.ToDouble(rd["value"])==608)sawGold=true;}
  Check(sawGold,"the scan finds Gold inside the Stats struct (pawn.Stats > Gold = 608)");
  b.TestLoad(new ArrayList{Slot("set-gold","pawn","Gold",5,null,null,"Stats")});b.TestCall("control",new Dictionary<string,object>{{"id","set-gold"},{"enabled",true},{"value",50000.0}});
  Check(h.GetD(hero2+0x704)==50000&&Math.Abs(h.GetF(hero2+0x708)-42)<1e-6,"a cheat writes the struct member only (Gold 50000, Stamina untouched)");
  b.TestCall("control",new Dictionary<string,object>{{"id","set-gold"},{"enabled",false},{"value",0.0}});Check(h.GetD(hero2+0x704)==608,"switching it off puts the struct member back");
  // photo mode HUD (v0.10.605): PlayerController.MyHUD.bShowHUD off while hidden, back afterwards; a HUD the game had already hidden stays hidden
  long hudCls=s.Class("HUD",actor,s.engine);s.Prop(hudCls,"bShowHUD","BoolProperty",0x280,1,0x02);s.Prop(pc,"MyHUD","ObjectProperty",0x2C0,8,0,hudCls);long hudObj=s.Obj("HUD_0",hudCls,gamePkg,0x400);h.B(hudObj+0x280,0x02|0x01);h.Q(livePc+0x2C0,hudObj);s.Finish();
  Check((bool)b.TestCall("hud-hide",null)&&h.GetB(hudObj+0x280)==0x01,"HUD hidden by clearing only its bShowHUD bit");Check(!(bool)b.TestCall("hud-show",null)&&h.GetB(hudObj+0x280)==0x03,"HUD shown again");
  h.B(hudObj+0x280,0x01);Check(!(bool)b.TestCall("hud-hide",null)&&h.GetB(hudObj+0x280)==0x01,"a HUD the game hid itself is left alone");b.TestCall("hud-show",null);Check(h.GetB(hudObj+0x280)==0x01,"and is not turned on afterwards");
  pz(true);
  b.TestCall("restore",null);Check(h.GetF(mc2+0x248)==500&&(h.GetB(hero2+0x5C)&0x04)!=0&&Math.Abs(h.GetF(world+0x3A0)-1)<1e-6,"restore puts originals back");
  Legacy();
  Console.WriteLine(fails==0?"PASS":"FAILED "+fails);Environment.Exit(fails==0?0:1);
 }
 /* v0.10.723: the same game built in the pre-4.25 shape (properties as UObjects on Children). Unreal 4.0 to 4.24
    covers hundreds of games CheeseDigg used to refuse, so the bridge must read this layout as well. */
 static void Legacy(){
  var s=new Sim{legacy=true};s.Build();var h=s.h;
  long obj=s.Class("Object",0,s.core),actor=s.Class("Actor",obj,s.engine),pawn=s.Class("Pawn",actor,s.engine),character=s.Class("Character",pawn,s.engine),controller=s.Class("Controller",actor,s.engine),pc=s.Class("PlayerController",controller,s.engine);
  long comp=s.Class("ActorComponent",obj,s.engine),move=s.Class("CharacterMovementComponent",comp,s.engine),ws=s.Class("WorldSettings",actor,s.engine);
  long gamePkg=s.Obj("/Script/MyGame",h.GetQ(s.core+0x10),0),myPc=s.Class("MyPlayerController",pc,gamePkg),myChar=s.Class("BP_Hero_C",character,gamePkg);
  foreach(var p in new[]{"PrimaryActorTick","Tags","Layer","NetPriority","InitialLifeSpan","Owner","Instigator","Children"})s.Prop(actor,p,p=="Owner"||p=="Instigator"?"ObjectProperty":"FloatProperty",0x40+p.Length*8,4,0,actor);
  s.Prop(actor,"bCanBeDamaged","BoolProperty",0x5C,1,0x04);s.Prop(actor,"CustomTimeDilation","FloatProperty",0x60,4);s.Prop(actor,"RootComponent","ObjectProperty",0x130,8,0,comp);
  s.Prop(character,"CharacterMovement","ObjectProperty",0x288,8,0,move);s.Prop(controller,"Pawn","ObjectProperty",0x250,8,0,pawn);s.Prop(pc,"AcknowledgedPawn","ObjectProperty",0x2A0,8,0,pawn);
  s.Prop(move,"JumpZVelocity","FloatProperty",0x16C,4);s.Prop(move,"MaxWalkSpeed","FloatProperty",0x248,4);s.Prop(ws,"TimeDilation","FloatProperty",0x3A0,4);s.Prop(myChar,"Stamina","FloatProperty",0x600,4);
  long livePc=s.Obj("MyPlayerController_0",myPc,gamePkg),hero=s.Obj("BP_Hero_C_0",myChar,gamePkg,0x800),mc=s.Obj("CharMoveComp",move,hero),world=s.Obj("WorldSettings_0",ws,gamePkg);
  h.Q(livePc+0x2A0,hero);h.Q(hero+0x288,mc);h.B(hero+0x5C,0x04|0x01);h.F(hero+0x60,1);h.F(mc+0x16C,420);h.F(mc+0x248,600);h.F(world+0x3A0,1);h.F(hero+0x600,100);s.Finish();
  var b=new UnrealGenericBridge();
  var slots=new ArrayList{Slot("god-mode","pawn","bCanBeDamaged",1,0),Slot("walk-speed","movement","MaxWalkSpeed",3),Slot("stamina","pawn","Stamina",3)};
  var probe=(Dictionary<string,object>)b.TestAttach(h,s.objects,s.names,slots);var lay=(Dictionary<string,object>)probe["layout"];
  Check((int)lay["childProperties"]==0x48,"pre-4.25: properties found on Children (0x48)");
  Check((int)lay["fieldNext"]==0x28&&(int)lay["fieldName"]==0x18,"pre-4.25: next/name offsets found, functions stepped over");
  Check((int)lay["propertyOffset"]==0x4C&&(int)lay["boolProperty"]==0x70,"pre-4.25: property offset (0x4C) and bool bits (0x70) found, as in a real 4.13 game");
  var std=(Dictionary<string,object>)probe["standard"];Check(std["movement.MaxWalkSpeed"] is Dictionary<string,object>,"pre-4.25: standard controls resolve");
  b.TestCall("control",new Dictionary<string,object>{{"id","walk-speed"},{"enabled",true},{"value",2.0}});
  Check(Math.Abs(h.GetF(mc+0x248)-1200)<1e-3,"pre-4.25: walk speed written");
  b.TestCall("control",new Dictionary<string,object>{{"id","god-mode"},{"enabled",true},{"value",1.0}});
  Check((h.GetB(hero+0x5C)&0x04)==0,"pre-4.25: only the bool's own bit cleared");Check((h.GetB(hero+0x5C)&0x01)!=0,"pre-4.25: the neighbouring bit is left alone");
  var scan=(Dictionary<string,object>)b.TestCall("scan",null);var rows=(System.Collections.IEnumerable)scan["rows"];
  bool found=false;foreach(Dictionary<string,object> r in rows)if((string)r["field"]=="Stamina"&&Math.Abs(Convert.ToDouble(r["value"])-100)<1e-6)found=true;
  Check(found,"pre-4.25: scan finds the game's own values for Build Cheese and the AI");
  b.TestCall("restore",null);
  Check(Math.Abs(h.GetF(mc+0x248)-600)<1e-3&&(h.GetB(hero+0x5C)&0x04)!=0,"pre-4.25: restore puts originals back");
 }
}
