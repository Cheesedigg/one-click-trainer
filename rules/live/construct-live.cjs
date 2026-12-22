// The trick-picking rules for engine/construct-live.cjs: which scanned values make good tricks.
'use strict';
// Construct 2 and 3 live trainer (adapter "construct-live", 0.10.729; Construct 3 since 0.10.730). Construct games run on NW.js (Chromium + JavaScript), like
// RPG Maker MV. CheeseDigg starts the game with a local-only debug port (127.0.0.1) and changes values through the engine's
// own runtime. Construct 2 exports keep the NAMES of global variables and Dictionary keys (object types and instance
// variables lose theirs); Construct 3 also keeps object and instance-variable names ("i:Player:0:cur_ammo"). Plus plus the engine's movement behaviors and the game clock - those are what CheeseDigg uses.
// All in-game code is fixed in this file: a definition (or a community share) only names a value and gives a number.
// Values: "g:Money" (global variable), "d:t99:0:gold" (Dictionary object type, instance, key), "b:Platform:maxspeed"
// (movement behavior property on every object that has it), "speed" (game clock).
const {spawn,execFile}=require('node:child_process'),path=require('node:path'),fs=require('node:fs'),net=require('node:net');
const raw=require('../../engine/cdp-raw.cjs');
const OPT=/^[a-z0-9][a-z0-9-]{0,63}$/,MISSING=-99999;
const BEH={Platform:['maxspeed','jumpStrength','g','maxFall','acc','dec'],EightDir:['maxspeed','acc','dec'],Car:['maxspeed','acc','dec']};
const BEH_LABEL={'Platform.maxspeed':'Run Speed','Platform.jumpStrength':'Jump Strength','Platform.g':'Gravity','Platform.maxFall':'Max Fall Speed','Platform.acc':'Acceleration','Platform.dec':'Braking','EightDir.maxspeed':'Move Speed','EightDir.acc':'Acceleration','EightDir.dec':'Braking','Car.maxspeed':'Car Top Speed','Car.acc':'Car Acceleration','Car.dec':'Car Braking'};
const CHEAT=/^(g:[A-Za-z_][A-Za-z0-9_]{0,63}|i:[A-Za-z0-9_]{1,40}:\d{1,3}:[A-Za-z_][A-Za-z0-9_]{0,63}|d:[A-Za-z0-9_]{1,40}:\d{1,3}:[A-Za-z0-9_ .\-]{1,64}|b:(Platform|EightDir|Car):(maxspeed|jumpStrength|g|maxFall|acc|dec)|speed)$/;
const okCheat=c=>{if(!CHEAT.test(String(c||'')))return false;const m=/^b:(\w+):(\w+)$/.exec(c);return !m||BEH[m[1]].includes(m[2])};

// ---- The game ----
// Construct 2 exports: c2runtime.js + data.js, loose or inside package.nw (a zip). Construct 3: c3runtime.js / scripts/c3main.js.
function zipHas(file,names){try{const st=fs.statSync(file);if(st.isDirectory())return names.find(n=>fs.existsSync(path.join(file,n)))||null;
 // central directory sits at the end of the zip; 6 MB covers ~100k entries
 const n=Math.min(st.size,6*1024*1024),b=Buffer.alloc(n),fd=fs.openSync(file,'r');try{fs.readSync(fd,b,0,n,st.size-n)}finally{fs.closeSync(fd)}const s=b.toString('latin1');return names.find(x=>s.includes(x))||null}catch{return null}}
function kindOf(install){
 const roots=[install,path.join(install,'www'),path.join(install,'package.nw'),path.join(install,'resources','app')];
 for(const r of roots){if(fs.existsSync(path.join(r,'c2runtime.js')))return 'c2';if(fs.existsSync(path.join(r,'c3runtime.js'))||fs.existsSync(path.join(r,'scripts','c3main.js'))||fs.existsSync(path.join(r,'scripts','c3runtime.js')))return 'c3'}
 const pkg=path.join(install,'package.nw');if(fs.existsSync(pkg)&&fs.statSync(pkg).isFile()){const h=zipHas(pkg,['c2runtime.js','c3runtime.js','c3main.js']);if(h)return h==='c2runtime.js'?'c2':'c3'}
 return null}
function gameExecutable(install){let names=[];try{names=fs.readdirSync(install)}catch{return null}
 const exes=names.filter(n=>/\.exe$/i.test(n)&&!/^(notification_helper|nwjc|unins\d*|crashpad_handler|dxwebsetup|vcredist|dxsetup|UnityCrashHandler|payload)/i.test(n));
 // NW.js: nw.exe or the renamed game program (the biggest exe next to nw.pak)
 return exes.find(n=>/^nw\.exe$/i.test(n))||(exes.length===1?exes[0]:exes.map(n=>({n,s:fs.statSync(path.join(install,n)).size})).sort((a,b)=>b.s-a.s)[0]?.n)||null}
const isConstruct=install=>!!kindOf(install)&&['nw.pak','nw.dll','resources.pak'].some(n=>fs.existsSync(path.join(install,n)))&&!!gameExecutable(install);
function supported(install){if(process.platform!=='win32')return {ok:false,reason:'Live Construct cheats need Windows'};const k=kindOf(install);if(!k)return {ok:false,reason:'Not a Construct game'};
 const exe=gameExecutable(install);if(!exe)return {ok:false,reason:'The game program was not found'};return {ok:true,exe,kind:k}}

// ---- Cheats ----
const slotFor=o=>o&&o.implementation==='construct-live-v1'&&OPT.test(o.id||'')&&okCheat(o.cs?.cheat)?{id:o.id,cheat:o.cs.cheat}:null;
const words=s=>String(s).replace(/([a-z0-9])([A-Z])/g,'$1 $2').replace(/[_\-.]+/g,' ').trim();
const WANT=/\b(money|gold|coins?|cash|credits?|dollars?|gems?|diamonds?|crystals?|health|hp|lives|life|score|points?|ammo|bullets|energy|mana|mp|xp|exp|experience|level|keys?|stamina|bombs?|potions?|favou?r|reputation|food|wood|stone|iron|ore|souls?|tokens?|tickets?|stars?|shards?|hearts?|shield|armou?r|strength|attack|defen[cs]e|luck|rank|battery|batteries|fuel|oxygen|aid|medkits?|kits?|grenades?|arrows?|scrap|parts)\b/i;
const NOT=/\b(pos|position|x|y|z|timer|time|vol|volume|music|sound|fx|sfx|setting|settings|resolution|mode|dir|direction|orig|scroll|cam|camera|angle|opacity|alpha|zoom|scale|width|height|offset|index|id|state|step|event|tutorial|checker|loaded|reset|queue|loop|accel|fade|debug|version|language|max|min|cloud|init|temp|tmp|last|prev|old|cooldown|delay|frame|anim|layer|layout|button|menu|option|count|next|select|selector|popup|load|new)\b/i;
const BIG=/\b(money|gold|coins?|cash|credits?|dollars?|score|points?|xp|exp|experience|souls?|tokens?|gems?|diamonds?|crystals?)\b/i;
function labelOf(c,name){if(c==='speed')return 'Game Speed';const b=/^b:(\w+):(\w+)$/.exec(c);if(b)return BEH_LABEL[b[1]+'.'+b[2]]||words(b[2]);const w=words(name).replace(/^(cur|current)\s+/i,'').replace(/\b\w/g,x=>x.toUpperCase());return w.slice(0,40)||'Value'}
function range(c,name,v){if(c==='speed')return {min:0.1,max:5,step:0.1,default:2};
 if(/^b:/.test(c))return {min:0,max:Math.max(2000,Math.abs(v)*5),step:1,default:Math.round(Math.abs(v)*(/maxFall|\.g$|:g$/.test(c)?0.5:2))||1};
 if(BIG.test(words(name)))return {min:0,max:99999999,step:1,default:99999};
 const cur=Math.abs(Number(v))||0;return {min:0,max:Math.max(9999,Math.ceil(cur*10)),step:Number.isInteger(Number(v))?1:0.1,default:Math.max(cur,/\b(level|rank)\b/i.test(words(name))?Math.min(99,cur+10):cur*2||10)}}
// rows from the page: [cheat, name, value, kind]
function pick(rows){const out=[];for(const r of rows){const [c,name,v]=r;if(!okCheat(c))continue;
  if(c==='speed'||/^b:/.test(c)){out.push({path:c,name,value:Number(v)});continue}
  const w=words(name);if(!WANT.test(w)||NOT.test(w))continue;out.push({path:c,name,value:Number(v)})}
 return out.slice(0,40)}
function optionFor(c,seen,names){const lab=labelOf(c.path,c.name);let id=('set-'+lab.toLowerCase().replace(/[^a-z0-9]+/g,'-')).replace(/-+$/,'').slice(0,60);while(seen.has(id))id=id.slice(0,56)+'-'+seen.size;seen.add(id);
 let name=lab,k=2;while(names.has(name))name=lab+' ('+(k++)+')';names.add(name);
 return {id,name,category:c.path==='speed'?'World':/^b:/.test(c.path)?'Movement':'Game',type:'number',...range(c.path,c.name,c.value),normal:c.value,description:c.path==='speed'?'Speeds the whole game up or slows it down (1 = normal speed).':'Sets “'+name+'” in the game and keeps it there while the cheat is on.',implementation:'construct-live-v1',cs:{cheat:c.path},allowUntested:true}}
function optionsFor(list,existing=[]){const seen=new Set(existing.map(o=>o.id)),have=new Set(existing.map(o=>o.cs?.cheat)),names=new Set(existing.map(o=>o.name)),out=[];
 for(const c of list){if(have.has(c.path)||!okCheat(c.path))continue;have.add(c.path);out.push(optionFor(c,seen,names))}return out}
function aiOption(c,pk,seen,names){const base=optionFor({path:c.path,name:String(pk?.name||c.label||c.name||'Value').replace(/[\u0000-\u001f<>]/g,'').trim().slice(0,40),value:c.value},seen,names);
 return {...base,category:['Player','Inventory','Game','World','Combat','Movement'].includes(pk?.category)?pk.category:base.category,description:String(pk?.description||base.description).slice(0,160),aiPicked:true}}
function pruneOptions(options){const seen=new Set();return options.filter(o=>{const t=o?.cs?.cheat;if(!t)return true;if(seen.has(t))return false;seen.add(t);return true})}
function profileFor(definition,installed){if(!installed?.installed||!installed.executable)throw Error('Install the game before turning on its trainer.');const slots=(definition.options||[]).map(slotFor).filter(Boolean).slice(0,96);
 return {executable:installed.executable,install:installed.install||path.dirname(installed.executable),name:String(definition.name||'the game').slice(0,120),appId:/^\d{1,10}$/.test(String(definition.steamAppId||''))?String(definition.steamAppId):'',slots}}

// Runs inside the game (plain ES5: Construct 2 games run on a 2015 Chromium). Installed once per page; every change keeps the
// original and is undone. Construct 2: cr_getC2Runtime(). Construct 3: c3_runtimeInterface._GetLocalRuntime() (the runtime
// runs on the page unless the game uses a worker, which is reported as not supported).
const PAGE=String.raw`(function(){if(window.__cheesedigg_c2)return true;var held={},saved={},timer=null;
function c2(){try{return typeof cr_getC2Runtime==='function'?cr_getC2Runtime():null}catch(e){return null}}
function c3(){try{return typeof c3_runtimeInterface==='object'&&c3_runtimeInterface&&c3_runtimeInterface._GetLocalRuntime?c3_runtimeInterface._GetLocalRuntime():null}catch(e){return null}}
function gvar(r,n){var a=r.all_global_vars||[];for(var i=0;i<a.length;i++){var v=a[i];if(v.name===n&&!v.parent&&!v.is_constant)return v}return null}
function gvar3(r,n){var a=r.GetEventSheetManager().GetAllGlobalVariables();for(var i=0;i<a.length;i++){var v=a[i];if(v.GetName()===n&&v.IsGlobal()&&!v.IsConstant())return v}return null}
function dtype(r,n){var a=r.types_by_index||[];for(var i=0;i<a.length;i++)if(a[i].name===n)return a[i];return null}
function inst3(r,obj,n){var oc=null;try{oc=r.GetObjectClassByName(obj)}catch(e){}if(!oc)return null;var l=oc.GetInstances();return l&&l[n]?{oc:oc,i:l[n]}:null}
function map3(r,obj,n){var x=inst3(r,obj,n);var sdk=x&&x.i.GetSdkInstance();return sdk&&sdk._dataMap instanceof Map?sdk._dataMap:null}
function behs(r,cls){var out=[],B=window.cr&&cr.behaviors&&cr.behaviors[cls];if(!B)return out;var a=r.types_by_index||[];for(var i=0;i<a.length;i++){var t=a[i];if(!t.instances)continue;for(var j=0;j<t.instances.length;j++){var bi=t.instances[j].behavior_insts||[];for(var k=0;k<bi.length;k++)if(bi[k] instanceof B.prototype.Instance)out.push(bi[k])}}return out}
function parse(c){var m;if(c==='speed')return {k:'s'};if(m=/^g:(.+)$/.exec(c))return {k:'g',n:m[1]};if(m=/^d:([^:]+):(\d+):(.+)$/.exec(c))return {k:'d',t:m[1],i:+m[2],key:m[3]};if(m=/^i:([^:]+):(\d+):(.+)$/.exec(c))return {k:'i',t:m[1],i:+m[2],v:m[3]};if(m=/^b:([^:]+):(.+)$/.exec(c))return {k:'b',c:m[1],p:m[2]};return null}
function read(c){var p=parse(c);if(!p)return null;var r=c3();
 if(r){if(p.k==='s')return r.GetTimeScale();
  if(p.k==='g'){var v=gvar3(r,p.n);var x=v&&v.GetValue();return typeof x==='number'?x:null}
  if(p.k==='i'){var t=inst3(r,p.t,p.i);if(!t)return null;var ix=t.oc.GetInstanceVariableIndexByName(p.v);if(!(ix>=0))return null;var y=t.i.GetInstanceVariableValue(ix);return typeof y==='number'?y:null}
  if(p.k==='d'){var m=map3(r,p.t,p.i);var z=m&&m.get(p.key);return typeof z==='number'?z:null}return null}
 r=c2();if(!r)return null;
 if(p.k==='s')return r.timescale;
 if(p.k==='g'){var v2=gvar(r,p.n);return v2&&typeof v2.data==='number'?v2.data:null}
 if(p.k==='d'){var t2=dtype(r,p.t),inst=t2&&t2.instances&&t2.instances[p.i];var d=inst&&inst.dictionary;if(!d||!Object.prototype.hasOwnProperty.call(d,p.key))return null;var x2=d[p.key];return typeof x2==='number'?x2:null}
 if(p.k==='b'){var l=behs(r,p.c);for(var i=0;i<l.length;i++)if(typeof l[i][p.p]==='number')return l[i][p.p];return null}return null}
function write(c,val){var p=parse(c);if(!p)return false;var r=c3();
 if(r){if(p.k==='s'){r.SetTimeScale(Math.max(0.05,Math.min(10,val)));return true}
  if(p.k==='g'){var v=gvar3(r,p.n);if(!v||typeof v.GetValue()!=='number')return false;v.SetValue(val);return true}
  if(p.k==='i'){var t=inst3(r,p.t,p.i);if(!t)return false;var ix=t.oc.GetInstanceVariableIndexByName(p.v);if(!(ix>=0)||typeof t.i.GetInstanceVariableValue(ix)!=='number')return false;t.i.SetInstanceVariableValue(ix,val);return true}
  if(p.k==='d'){var m=map3(r,p.t,p.i);if(!m||typeof m.get(p.key)!=='number')return false;m.set(p.key,val);return true}return false}
 r=c2();if(!r)return false;
 if(p.k==='s'){r.timescale=Math.max(0.05,Math.min(10,val));return true}
 if(p.k==='g'){var v2=gvar(r,p.n);if(!v2||typeof v2.data!=='number')return false;v2.data=val;return true}
 if(p.k==='d'){var t2=dtype(r,p.t),inst=t2&&t2.instances&&t2.instances[p.i];var d=inst&&inst.dictionary;if(!d||typeof d[p.key]!=='number')return false;d[p.key]=val;return true}
 if(p.k==='b'){var l=behs(r,p.c),ok=false;for(var i=0;i<l.length;i++){var b=l[i];if(typeof b[p.p]!=='number')continue;if(!b.__cdOrig)b.__cdOrig={};if(!(p.p in b.__cdOrig))b.__cdOrig[p.p]=b[p.p];b[p.p]=val;ok=true}return ok}return false}
function unwrite(c){var p=parse(c);if(!p)return;var r2=c2();if(p.k==='b'&&r2){var l=behs(r2,p.c);for(var i=0;i<l.length;i++){var b=l[i];if(b.__cdOrig&&p.p in b.__cdOrig){b[p.p]=b.__cdOrig[p.p];delete b.__cdOrig[p.p]}}return}if(saved[c]!==undefined)write(c,saved[c])}
function tick(){for(var c in held)try{write(c,held[c])}catch(e){}}
var KEY=/^[A-Za-z0-9_ .\-]{1,64}$/,NAME=/^[A-Za-z_][A-Za-z0-9_]{0,63}$/,OBJ=/^[A-Za-z0-9_]{1,40}$/,PLAYER=/player|hero|character|^me$|avatar|ship|car/i;
function scan(){var rows=[],r=c3();
 if(r){var a=r.GetEventSheetManager().GetAllGlobalVariables();for(var i=0;i<a.length;i++){var v=a[i];if(!v.IsGlobal()||v.IsConstant()||!NAME.test(v.GetName()))continue;var x=v.GetValue();if(typeof x==='number')rows.push(['g:'+v.GetName(),v.GetName(),x,'g'])}
  var ocs=r.GetAllObjectClasses();for(var j=0;j<ocs.length;j++){var oc=ocs[j];if(!OBJ.test(oc.GetName()))continue;var list=oc.GetInstances?oc.GetInstances():[];if(!list||!list.length)continue;
   var n=oc.GetInstanceVariablesCount?oc.GetInstanceVariablesCount():0;
   // values on objects that exist once or a few times (the player, a game manager); crowds of enemies are left out
   if(n&&list.length<=4){for(var k=0;k<n;k++){var vn=oc.GetInstanceVariableName(k),val=list[0].GetInstanceVariableValue(k);if(typeof val!=='number'||!NAME.test(vn))continue;rows.push(['i:'+oc.GetName()+':0:'+vn,PLAYER.test(oc.GetName())?vn:oc.GetName()+' '+vn,val,'i'])}}
   for(var q=0;q<list.length&&q<4;q++){var sdk=list[q].GetSdkInstance();if(!sdk||!(sdk._dataMap instanceof Map))continue;var cnt=0;sdk._dataMap.forEach(function(dv,dk){if(cnt>300||typeof dv!=='number'||!KEY.test(dk))return;cnt++;rows.push(['d:'+oc.GetName()+':'+q+':'+dk,dk,dv,'d'])})}}
  rows.push(['speed','Game Speed',r.GetTimeScale(),'s']);return rows}
 r=c2();if(!r)return rows;var g2=r.all_global_vars||[];
 for(var i2=0;i2<g2.length;i2++){var v2=g2[i2];if(v2.parent||v2.is_constant||typeof v2.data!=='number')continue;rows.push(['g:'+v2.name,v2.name,v2.data,'g'])}
 var ts=r.types_by_index||[];for(var j2=0;j2<ts.length;j2++){var t=ts[j2];if(!t.instances)continue;for(var n2=0;n2<t.instances.length&&n2<4;n2++){var d=t.instances[n2].dictionary;if(!d||typeof d!=='object')continue;var c=0;for(var key in d){if(!Object.prototype.hasOwnProperty.call(d,key)||typeof d[key]!=='number'||!KEY.test(key))continue;rows.push(['d:'+t.name+':'+n2+':'+key,key,d[key],'d']);if(++c>300)break}}}
 var B={Platform:['maxspeed','jumpStrength','g','maxFall','acc','dec'],EightDir:['maxspeed','acc','dec'],Car:['maxspeed','acc','dec']};for(var cls in B){var l=behs(r,cls);if(!l.length)continue;for(var w=0;w<B[cls].length;w++){var pr=B[cls][w];if(typeof l[0][pr]==='number')rows.push(['b:'+cls+':'+pr,cls+' '+pr,l[0][pr],'b'])}}
 rows.push(['speed','Game Speed',r.timescale,'s']);return rows}
function anyRt(){return c3()||c2()}
window.__cheesedigg_c2={
 ready:function(){var r3=c3();if(r3)return !!r3.GetMainRunningLayout();var r=c2();return !!(r&&r.running_layout)},
 kind:function(){return c3()?'c3':c2()?'c2':(typeof c3_runtimeInterface==='object'?'c3-worker':'')},
 status:function(cs){var o={};for(var i=0;i<cs.length;i++){var v=read(cs[i]);o[cs[i]]=v===null?-99999:v}return o},
 hold:function(c,v){if(!window.__cheesedigg_c2.ready())throw new Error('Start the game first');if(!(c in held)&&saved[c]===undefined){var cur=read(c);if(cur===null)throw new Error('Start or load your game first');saved[c]=cur}if(!write(c,v))throw new Error('The game refused the value');held[c]=v;if(!timer)timer=setInterval(tick,50);return true},
 off:function(c){delete held[c];unwrite(c);delete saved[c];var any=false;for(var k in held){any=true;break}if(!any&&timer){clearInterval(timer);timer=null}return true},
 restore:function(){for(var c in held)window.__cheesedigg_c2.off(c);return true},
 pause:function(on){var me=window.__cheesedigg_c2,r3=c3(),r=r3||c2();if(!r)return false;var isS=function(){return r3?r3.IsSuspended():!!r.isSuspended};
  if(on===true||on===false){if(on){me.until=Date.now()+5000;if(!me.pt)me.pt=setInterval(function(){if(me.ours&&Date.now()>me.until){r.SetSuspended?r.SetSuspended(false):r.setSuspended(false);me.ours=false}if(!me.ours){clearInterval(me.pt);me.pt=null}},500)}
   if(on&&!isS()){r3?r3.SetSuspended(true):r.setSuspended(true);me.ours=true}else if(!on&&me.ours){r3?r3.SetSuspended(false):r.setSuspended(false);me.ours=false}}
  return {paused:isS(),ours:!!me.ours}},
 scan:scan};return true})()`;

// ---- Talking to the game ----
function freePort(){return new Promise((res,rej)=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>res(p))});s.on('error',rej)})}
function pidsOf(exe){return new Promise(res=>{if(process.platform!=='win32')return res([]);const want=path.resolve(exe).toLowerCase(),name=path.basename(exe,path.extname(exe)).replace(/'/g,'');
 execFile(require('../../lib/system.cjs').powershell,['-NoProfile','-Command',"Get-Process -Name '"+name+"' -ErrorAction SilentlyContinue | ForEach-Object { $_.Id.ToString() + '|' + $_.Path }"],{windowsHide:true,timeout:10000},(e,out)=>{if(e)return res([]);
  const ids=[];for(const l of String(out).split(/\r?\n/)){const [id,p]=l.split('|');if(p&&path.resolve(p.trim()).toLowerCase()===want)ids.push(Number(id))}res(ids)})})}
function closeNormally(pids){return Promise.all(pids.map(pid=>new Promise(res=>execFile(require('../../lib/system.cjs').taskkill,['/PID',String(pid)],{windowsHide:true,timeout:8000},()=>res()))))}
let restartUntil=0;const restartNext=()=>{restartUntil=Date.now()+60000};
// Debug ports of games CheeseDigg started (per executable), shared by the builder check and the trainer
const PORTS=new Map();

function createConstructAdapter({label='Game',spawnProcess=spawn,fetchImpl=globalThis.fetch,findPids=pidsOf,getPort=freePort,connectWs=raw.connect,waitMs=90000}={}){
 let ws=null,port=null,slots=[],seq=0,gamePid=null,lastScan=[],chain=Promise.resolve();const waiting=new Map(),on={};
 const tryList=async()=>{if(!port)return null;try{const r=await fetchImpl('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(2000)});const list=await r.json();return list.find(t=>t.type==='page'&&/^ws:\/\/127\.0\.0\.1:/.test(t.webSocketDebuggerUrl||'')&&!/^devtools:/.test(t.url||''))||null}catch{return null}};
 async function connect(profile){if(ws&&ws.open)return;const exe=profile.executable;port=port||PORTS.get(String(exe).toLowerCase())||null;let target=await tryList();
  if(!target){let pids=await findPids(exe);
   if(pids.length&&restartUntil>Date.now()){restartUntil=0;await closeNormally(pids);for(let t=0;t<15&&(pids=await findPids(exe)).length;t++)await new Promise(r=>setTimeout(r,1000));if(pids.length)throw Error(label+' did not close. Close it yourself (it may be asking something), then try again.')}
   if(pids.length)throw Error(label+' was started without the trainer. Close the game, then try again.');
   port=await getPort();PORTS.set(String(exe).toLowerCase(),port);const env={...process.env};if(profile.appId)env.SteamAppId=env.SteamGameId=profile.appId;
   try{const c=spawnProcess(exe,['--remote-debugging-port='+port,'--remote-debugging-address=127.0.0.1'],{cwd:profile.install,detached:true,stdio:'ignore',env,windowsHide:false});c.on?.('error',()=>{});c.unref?.()}catch(e){throw Error(label+' could not be started: '+e.message)}
   const until=Date.now()+waitMs;while(!(target=await tryList())){if(Date.now()>until)throw Error(label+' did not open in time. Close it, then try again.');await new Promise(r=>setTimeout(r,700))}}
  const s=await connectWs(target.webSocketDebuggerUrl);ws=s;
  s.on('close',()=>{if(ws===s)ws=null;for(const [,w] of waiting)w.reject(Error(label+' closed'));waiting.clear()});
  s.on('message',text=>{let m;try{m=JSON.parse(text)}catch{return}const w=waiting.get(m.id);if(!w)return;waiting.delete(m.id);const r=m.result||{};
   if(m.error)w.reject(Error(m.error.message));else if(r.wasThrown||r.exceptionDetails)w.reject(Error(String(r.result?.description||r.exceptionDetails?.exception?.description||r.exceptionDetails?.text||'Game error').split('\n')[0].replace(/^Error: /,'')));else w.resolve(r.result?.value)});
  try{const ids=await findPids(exe);gamePid=ids[0]||null}catch{}
  // the runtime appears a moment after the page
  for(let t=0;t<40;t++){if(await run('window.__cheesedigg_c2.ready()').catch(()=>false))return;await new Promise(r=>setTimeout(r,500))}}
 function evaluate(expression){return new Promise((resolve,reject)=>{if(!ws)return reject(Error('Turn on the '+label+' trainer first'));const id=++seq,t=setTimeout(()=>{waiting.delete(id);reject(Error(label+' did not answer in time'))},10000);waiting.set(id,{resolve:v=>{clearTimeout(t);resolve(v)},reject:e=>{clearTimeout(t);reject(e)}});ws.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression,returnByValue:true}}))})}
 const run=code=>evaluate(PAGE+';'+code);
 async function status(){const v=await run('window.__cheesedigg_c2.status('+JSON.stringify(slots.map(s=>s.cheat))+')');const values={};for(const s of slots){const x=Number(v?.[s.cheat]);values[s.id]=Number.isFinite(x)?x:MISSING}
  return {connected:true,loaded:true,pid:gamePid||undefined,paused:false,focused:true,controls:{...on},values}}
 async function scanRows(){const r=await run('window.__cheesedigg_c2.scan()');return Array.isArray(r)?r.filter(x=>Array.isArray(x)&&okCheat(x[0])&&Number.isFinite(Number(x[2]))):[]}
 function handle(action,value){const task=chain.catch(()=>{}).then(async()=>{
  if(action==='attach'){if(!value||!Array.isArray(value.slots))throw Error('Missing game profile');slots=value.slots.filter(s=>s&&OPT.test(s.id)&&okCheat(s.cheat)).map(s=>({id:s.id,cheat:s.cheat}));await connect(value);return status()}
  if(!ws&&action!=='detach')throw Error('Turn on the '+label+' trainer first');
  if(action==='status')return status();
  if(action==='scan')return lastScan;
  if(action==='discover'){const rows=await scanRows();lastScan=rows.slice(0,400).map(x=>({path:x[0],value:Number(x[2])}));const opts=optionsFor(pick(rows),value?.existing||[]);for(const o of opts){const s=slotFor(o);if(s&&!slots.some(x=>x.cheat===s.cheat))slots.push(s)}return opts}
  if(action==='scan-all'){const rows=await scanRows();lastScan=rows.slice(0,800).map(x=>({path:x[0],value:Number(x[2]),label:/^b:/.test(x[0])||x[0]==='speed'?labelOf(x[0],x[1]):words(x[1])}));return lastScan}
  if(action==='control'){const s=slots.find(x=>x.id===value?.id);if(!s)throw Error('Unknown cheat');
   if(value.enabled){const n=Number(value.value),v=Number.isFinite(n)?n:0;await run('window.__cheesedigg_c2.hold('+JSON.stringify(s.cheat)+','+JSON.stringify(v)+')');on[s.id]=v}
   else{await run('window.__cheesedigg_c2.off('+JSON.stringify(s.cheat)+')');delete on[s.id]}return status()}
  if(action==='pause'){const want=value?.paused===true||value?.paused===false?value.paused:null;return run('window.__cheesedigg_c2.pause('+JSON.stringify(want)+')')}
  if(action==='restore'){await run('window.__cheesedigg_c2.restore()');for(const k of Object.keys(on))delete on[k];return status()}
  if(action==='detach'){try{await run('window.__cheesedigg_c2.restore();window.__cheesedigg_c2.pause(false)')}catch{}for(const k of Object.keys(on))delete on[k];try{ws?.close()}catch{}ws=null;return {controls:{}}}
  throw Error('Unknown trainer request')});chain=task;return task}
 async function stop(){if(ws)await handle('detach').catch(()=>{})}
 return {handle,stop}}
function moduleFor(id){return {id,generic:true,actions:{},createAdapter:l=>createConstructAdapter({label:l||'Game'}),prepareAttach:(definition,installed)=>profileFor(definition,installed)}}
module.exports={CHEAT,okCheat,kindOf,isConstruct,gameExecutable,supported,restartNext,slotFor,pick,labelOf,optionsFor,aiOption,pruneOptions,profileFor,createConstructAdapter,moduleFor,PAGE};
