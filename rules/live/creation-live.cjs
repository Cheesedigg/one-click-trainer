// The trick-picking rules for engine/creation-live.cjs: which scanned values make good tricks.
'use strict';
// Bethesda Creation Engine games (Skyrim Special Edition), adapter "creation-live" (0.10.740).
// The game has a built-in console. CreationBridge.exe (first-party) brings the game to the front, opens the console with
// its own key, types console commands and closes it again, like a player would; the game's own "scof" command writes the
// replies to a text file that the bridge reads back. No game files are changed, nothing is injected, no memory is touched.
// Only commands built from the fixed table below (plus validated numbers and item ids) are ever typed.
const {spawn,execFile}=require('node:child_process'),os=require('node:os'),path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto'),readline=require('node:readline');
const OPT=/^[a-z0-9][a-z0-9-]{0,63}$/,MISSING=-99999;
const BRIDGE=path.join(__dirname,'..','trainer-runtime','creation','CreationBridge.exe').replace('app.asar'+path.sep,'app.asar.unpacked'+path.sep);
// games this adapter knows (tested: Skyrim Special Edition / Anniversary Edition 1.6+, Fallout: New Vegas 1.4, Fallout 3)
// Games whose console does not write its reply file (Fallout 4 1.11) are read from the screen by the bridge ("#screen").
const GAMES=[{id:'skyrim',exe:'SkyrimSE.exe',esm:'Skyrim.esm',name:'Skyrim Special Edition',appId:'489830',world:'Tamriel',worldName:'Skyrim’s main world',refill:['health','magicka','stamina'],items:true},
 /* 0.10.742 Fallout: New Vegas (Gamebryo, the engine before Creation): same console, same scof reply file; its help command cannot list items */
 {id:'fnv',exe:'FalloutNV.exe',esm:'FalloutNV.esm',name:'Fallout: New Vegas',appId:'22380',world:'WastelandNV',worldName:'the Mojave Wasteland',refill:['health','actionpoints'],items:false},
 /* 0.10.743 Fallout 3 (Gamebryo, like New Vegas) */
 {id:'fo3',exe:'Fallout3.exe',esm:'Fallout3.esm',name:'Fallout 3',appId:'22300',world:'Wasteland',worldName:'the Capital Wasteland',refill:['health','actionpoints'],items:false},
 /* 0.10.744 The Elder Scrolls IV: Oblivion (original, Gamebryo). NOT tested on a real install: offered as "should work".
    Only tricks whose commands exist in Oblivion are listed; values are read before anything is set, so an unknown reply
    changes nothing. Oblivion Remastered is a different game (Unreal Engine 5) and is not matched here. */
 {id:'obl',exe:'Oblivion.exe',esm:'Oblivion.esm',name:'The Elder Scrolls IV: Oblivion',appId:'22330',world:'Tamriel',worldName:'Cyrodiil',refill:['health','magicka','fatigue'],refillCmds:['player.resethealth'],noRestoreAv:true,items:false,derivedAv:/^(health|magicka|fatigue|encumbrance)$/i}];
/* 0.10.758 Fallout 4 (Creation Engine, 64-bit). Its console does not write its reply file, so it is only used through
   the bridge's direct mode (the console's own Enter handler, replies read from the console log in memory); the bridge
   never types into Fallout 4. Skyrim Special Edition uses the same direct mode; the 32-bit games still type. */
/* 0.10.762 Starfield (Creation Engine 2, 64-bit; Steam or Xbox / Game Pass). Same direct console as Fallout 4. The Game
   Pass copy runs from Windows' protected WindowsApps folder (matched by its package name) and its program file cannot be
   read (the bridge reads the copy loaded in the game). No world-wide clock; places are planets / cells (teleport spots
   are tied to the planet or room they were saved in). */
GAMES.splice(1,0,{id:'sf',exe:'Starfield.exe',esm:'Starfield.esm',name:'Starfield',appId:'1716740',pkg:'BethesdaSoftworks.ProjectGold',pam:true,world:null,worldName:'this planet',refill:['health','oxygen'],items:true,direct:true,listFrom:2,noGlobals:true,types:['WEAP','ARMO','AMMO','ALCH','MISC','BOOK','IRES'],kinds:{AMMO:'Ammo',ALCH:'Aid & food',BOOK:'Book & slate',IRES:'Resource'}});
GAMES.splice(1,0,{id:'fo4',exe:'Fallout4.exe',esm:'Fallout4.esm',name:'Fallout 4',appId:'377160',world:'Commonwealth',worldName:'the Commonwealth',refill:['health','actionpoints'],items:true,direct:true,types:['WEAP','ARMO','AMMO','ALCH','MISC','BOOK','KEYM'],kinds:{AMMO:'Ammo',BOOK:'Book & holotape',ALCH:'Aid & food'}});

// ---- the tricks (fixed table; a build stores only the key) ----
const T=(key,o)=>({key,...o});
const TRICKS=[
 T('god',{name:'God Mode',category:'Player',kind:'toggle',cmd:'tgm',state:/God Mode (enabled|disabled)/i,on:'enabled',description:'Nothing can hurt you, and your health, magic or action points, ammo and carry weight never run out (the game’s own god mode).'}),
 T('immortal',{name:'Can’t Die',games:['skyrim','fo4','sf'],category:'Player',kind:'toggle',cmd:'tim',state:/Immortal Mode (enabled|disabled)/i,on:'enabled',description:'You still take damage, but you never die.'}),
 T('detect',{name:'Invisible to Everyone',category:'Player',kind:'toggle',cmd:'tdetect',state:/AI Detection is\s+(On|Off)/i,on:'off',description:'Nobody notices you: sneak, steal and walk past enemies.'}),
 T('freeze',{name:'Freeze Everyone',category:'World',kind:'toggle',cmd:'tai',state:/AI Processing is\s+(On|Off)/i,on:'off',single:/^\s*(?!All AI|AI Processing)(.{1,80}?) processing is\s+(On|Off)/im,description:'Every person and creature stops thinking and stands still.'}),
 T('noclip',{name:'Fly Through Walls',category:'Movement',kind:'toggle',cmd:'tcl',state:null,stateFor:{obl:/Collision -> (On|Off)/i,fnv:/Collision -> (On|Off)/i,fo3:/Collision -> (On|Off)/i,fo4:/Collision -> (On|Off)/i,sf:/Collision -> (On|Off)/i},onFor:{obl:'off',fnv:'off',fo3:'off',fo4:'off',sf:'off'},description:'Walk and fly through walls, floors and the sky. Look where you want to go and move.'}),
 T('carry',{notIn:['obl'],name:'Carry Weight',category:'Player',kind:'av',av:'CarryWeight',min:0,max:100000,step:50,default:5000,description:'How much you can carry before you are slowed down.'}),
 T('speed',{notIn:['obl'],name:'Move Speed',category:'Movement',kind:'av',av:'SpeedMult',refresh:true,min:20,max:1000,step:10,default:200,description:'How fast you walk and run (100 = normal).'}),
 T('health',{name:'Max Health',category:'Player',kind:'av',av:'Health',min:1,max:100000,step:10,default:1000,description:'Your maximum health.'}),
 T('ap',{name:'Max Action Points',category:'Player',kind:'av',av:'ActionPoints',games:['fo4','fnv','fo3'],min:1,max:100000,step:10,default:1000,description:'Your maximum action points (for V.A.T.S. and sprinting).'}),
 T('magicka',{name:'Max Magicka',games:['skyrim','obl'],category:'Player',kind:'av',av:'Magicka',min:1,max:100000,step:10,default:1000,description:'Your maximum magicka.'}),
 T('stamina',{name:'Max Stamina',games:['skyrim'],category:'Player',kind:'av',av:'Stamina',min:1,max:100000,step:10,default:1000,description:'Your maximum stamina.'}),
 T('oxygen',{name:'Max Oxygen',games:['sf'],category:'Player',kind:'av',av:'Oxygen',min:1,max:100000,step:10,default:1000,description:'Your maximum oxygen: you can sprint and jump longer before running out of breath.'}),
 T('jump',{notIn:['obl'],name:'Jump Height',category:'Movement',kind:'gs',gs:'fJumpHeightMin',min:10,max:2000,step:10,default:300,description:'How high you jump (76 = normal).',per:{sf:{min:0.5,max:30,step:0.1,default:5,description:'How high you jump (about 1.3 = normal).'}}}),
 T('timescale',{notIn:['sf'],name:'Day Speed',category:'World',kind:'global',global:'timescale',min:1,max:1000,step:1,default:100,description:'How fast the clock and the day go by (20 = normal).'}),
 T('gamespeed',{notIn:['obl'],name:'Game Speed',category:'Game',kind:'sgtm',min:0.1,max:5,step:0.1,default:2,description:'Speeds up or slows down the whole game (1 = normal).'}),
 T('gold',{name:'Add Gold',category:'Inventory',kind:'action',amount:true,games:['skyrim','obl'],min:1,max:100000,step:100,default:1000,description:'Adds gold to your purse.'}),
 T('caps',{name:'Add Bottle Caps',category:'Inventory',kind:'action',amount:true,games:['fo4','fnv','fo3'],min:1,max:100000,step:100,default:1000,description:'Adds bottle caps (the money of the wasteland).'}),
 T('credits',{name:'Add Credits',category:'Inventory',kind:'action',amount:true,games:['sf'],min:1,max:1000000,step:100,default:10000,description:'Adds credits to your account.'}),
 T('souls',{name:'Add Dragon Souls',category:'Player',kind:'action',amount:true,games:['skyrim'],min:1,max:100,step:1,default:5,description:'Adds dragon souls to unlock shouts.'}),
 T('refill',{name:'Refill Health, Magicka & Stamina',category:'Player',kind:'action',games:['skyrim','obl'],per:{obl:{name:'Refill Health',description:'Fills your health to its maximum (Oblivion’s console has no command for magicka and fatigue).'}},description:'Fills your health, magicka and stamina to their maximum.'}),
 T('refillap',{name:'Refill Health & Action Points',category:'Player',kind:'action',games:['fo4','fnv','fo3'],description:'Fills your health and action points to their maximum.'}),
 T('refillsf',{name:'Refill Health & Oxygen',category:'Player',kind:'action',games:['sf'],description:'Fills your health and oxygen to their maximum.'})
];
const TRICK=Object.fromEntries(TRICKS.map(t=>[t.key,t]));
/* 0.10.759 Improve with AI: besides the fixed table, a trick may be one of the game's own game settings ("gs:fName"),
   globals ("global:Name") or the player's actor values ("av:Name"), picked by the AI from what the game lists.
   Only names of letters, digits and _ are accepted; they are used the same way as the fixed tricks of that kind. */
const DYN=/^(gs|global|av):([A-Za-z][A-Za-z0-9_]{1,60})$/;
function trick(key){if(typeof key!=='string')return null;if(Object.hasOwn(TRICK,key))return TRICK[key];const m=DYN.exec(key);if(!m)return null;return {key,kind:m[1],[m[1]]:m[2],name:m[2],dynamic:true}}
const NOTE=' CheeseDigg types it into the game’s console for you, so the console shows for a moment.';
const TYPED=new Set(['fnv','fo3','obl']); // games without the direct console mode (32-bit)
const num=n=>{const r=Math.round(Number(n)*10000)/10000;return String(r)}; // 4 decimals: Starfield keeps small values (jump 1.2859) that must come back exactly
const ITEM_TYPES=['WEAP','ARMO','AMMO','ALCH','INGR','BOOK','MISC','SCRL','SLGM','KEYM','IRES'];
const KIND={WEAP:'Weapon',ARMO:'Armor',AMMO:'Arrow',ALCH:'Potion & food',INGR:'Ingredient',BOOK:'Book',MISC:'Misc',SCRL:'Scroll',SLGM:'Soul gem',KEYM:'Key'};
const BAD_ITEM=/\b(dummy|test|delete|deleted|unused|do not use|dnu|placeholder|zz|nothing|template)\b|^[<\[(]|^\s*$/i;

// ---- the game ----
const isFile=p=>{try{return fs.statSync(p).isFile()}catch{return false}};
function gameOf(install){for(const g of GAMES)if(isFile(path.join(install,g.exe))&&isFile(path.join(install,'Data',g.esm)))return g;return null}
const isCreation=install=>!!gameOf(install);
function bridgeReady(){try{const sha=fs.readFileSync(BRIDGE+'.sha256','utf8').trim();return crypto.createHash('sha256').update(fs.readFileSync(BRIDGE)).digest('hex')===sha}catch{return false}}
function supported(install){if(process.platform!=='win32')return {ok:false,reason:'Bethesda game tricks need Windows'};const g=gameOf(install);if(!g)return {ok:false,reason:'Not a Bethesda game CheeseDigg knows'};if(!bridgeReady())return {ok:false,reason:'The Bethesda game helper is not built yet. Run: npm run build -- creation'};return {ok:true,exe:g.exe,game:g,untested:!!g.untested}}
function optionFor(t0,g){const t=g&&t0.per?.[g.id]?{...t0,...t0.per[g.id]}:t0;const o={id:'cr-'+t.key,name:t.name,category:t.category,description:t.description+(g&&!TYPED.has(g.id)?'':NOTE),implementation:'creation-live-v1',cr:{key:t.key},allowUntested:true};
 if(t.kind==='action')return t.amount?{...o,type:'number',min:t.min,max:t.max,step:t.step,default:t.default,research:{kind:'action'}}:{...o,type:'toggle',min:0,max:1,step:1,default:1,research:{kind:'action'}};
 if(t.kind==='toggle')return {...o,type:'toggle',min:0,max:1,step:1,default:1};return {...o,type:'number',min:t.min,max:t.max,step:t.step,default:t.default}}
const forGame=(t,g)=>(!t.games||t.games.includes(g.id))&&!(t.notIn||[]).includes(g.id);
function optionsFor(install,existing=[]){const have=new Set(existing.map(o=>o.cr?.key));const g=gameOf(install);return g?TRICKS.filter(t=>forGame(t,g)&&!have.has(t.key)).map(t=>optionFor(t,g)):[]}
const slotFor=o=>{if(!o||o.implementation!=='creation-live-v1'||!OPT.test(o.id||'')||!trick(o.cr?.key))return null;const t=trick(o.cr.key);return {id:o.id,key:t.key,min:Number.isFinite(Number(o.min))?Number(o.min):(t.min??0),max:Number.isFinite(Number(o.max))?Number(o.max):(t.max??1)}};
// a fixed trick and an AI trick that change the same game value count once
const keyOf=o=>{const t=o?.cr?.key&&trick(o.cr.key);if(!t)return '';const nm=t.kind==='gs'?t.gs:t.kind==='global'?t.global:t.kind==='av'?t.av:null;return nm?'cr:'+t.kind+':'+nm.toLowerCase():'cr:'+t.key};
/* 0.10.762 Starfield's globals cannot be read or set by name from the console (show / set / getglobalvalue refuse them), so
   global-value tricks are dropped for games marked noGlobals (definition = the build, to know the game) */
const gameOfDef=def=>GAMES.find(g=>g.exe.toLowerCase()===String(def?.observedBuild?.executable||'').split(/[\\/]/).pop().toLowerCase())||null;
function pruneOptions(options,def){const seen=new Set(),ng=!!gameOfDef(def)?.noGlobals;return options.filter(o=>{if(o?.implementation==='creation-live-v1'&&!slotFor(o))return false;if(ng&&o?.implementation==='creation-live-v1'&&/^global:/.test(String(o.cr?.key)))return false;const k=keyOf(o);if(!k)return true;if(seen.has(k))return false;seen.add(k);return true})}
function gameExecutable(install){const g=gameOf(install);return g?{exe:g.exe}:null}
function profileFor(definition,installed){if(!installed?.installed||!installed.executable)throw Error('Install the game first.');const install=installed.install||path.dirname(installed.executable);const g=gameOf(install);if(!g)throw Error('Not a Creation Engine game');
 const sb=definition.storeBinding;/* 0.10.771: a copy from another store starts through that store (Game Pass: its app entry), never through Steam */const other=sb&&sb.store&&sb.store!=='steam'&&sb.store!=='standalone';return {executable:path.join(install,g.exe),install,pkg:sb?.store==='xbox'&&/^[A-Za-z0-9.-]{3,64}$/.test(String(sb.id||''))?sb.id:g.pkg,name:String(definition.name||g.name).slice(0,120),appId:/^\d{1,10}$/.test(String(definition.steamAppId||''))?String(definition.steamAppId):other||(g.pkg&&!/[\\/]steamapps[\\/]/i.test(install))?null:g.appId,world:g.world,worldName:g.worldName,refill:g.refill,refillCmds:g.refillCmds,game:g.id,slots:(definition.options||[]).map(slotFor).filter(Boolean).slice(0,60)}}
// item list lines from "help <letter> 4 <TYPE>": WEAP:  (00012EB7) 'Iron Sword'
function parseItems(text,kinds={}){const out=new Map();for(const l of String(text||'').split(/\r?\n/)){const m=/^([A-Z]{4}):\s+(?:[A-Za-z0-9_]{1,120}\s+)?\(([0-9A-F]{8})\)\s+'(.{1,100})'\s*$/.exec(l.trim()); /* names may contain an apostrophe (Andreja's Inflictor) */ /* Starfield resources also show their editor name */if(!m||!ITEM_TYPES.includes(m[1]))continue;const name=m[3].trim();if(BAD_ITEM.test(name))continue;const k=m[1]+'|'+name.toLowerCase();if(!out.has(k))out.set(k,{key:m[2],name,kind:kinds[m[1]]||KIND[m[1]]})}
 return [...out.values()].sort((a,b)=>a.name.localeCompare(b.name))}

// ---- talking to the game ----
function procsOf(exe,pkg){return new Promise(res=>{if(process.platform!=='win32')return res([]);const want=path.resolve(exe).toLowerCase(),name=path.basename(exe,path.extname(exe)).replace(/'/g,'');
 /* 0.10.762 an Xbox / Game Pass copy runs from C:\Program Files\WindowsApps\<package>_<version>_x64__<publisher>\ */
 const store=typeof pkg==='string'&&/^[A-Za-z0-9.-]{3,64}$/.test(pkg)?'\\windowsapps\\'+pkg.toLowerCase()+'_':null;
 execFile(require('../../lib/system.cjs').powershell,['-NoProfile','-Command',"$q=Add-Type -PassThru -Name Q -Namespace CdQ -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern System.IntPtr OpenProcess(int a,bool b,int p);[DllImport(\"kernel32.dll\",CharSet=CharSet.Unicode)] public static extern bool QueryFullProcessImageName(System.IntPtr h,int f,System.Text.StringBuilder s,ref int n);[DllImport(\"kernel32.dll\")] public static extern bool CloseHandle(System.IntPtr h);'; Get-CimInstance Win32_Process -Filter \"Name='"+name+".exe'\" | ForEach-Object { $p=$_.ExecutablePath; if(-not $p){ $h=$q::OpenProcess(0x1000,$false,[int]$_.ProcessId); if($h -ne [IntPtr]::Zero){ $sb=New-Object System.Text.StringBuilder 1024; $n=1024; if($q::QueryFullProcessImageName($h,0,$sb,[ref]$n)){ $p=$sb.ToString() }; [void]$q::CloseHandle($h) } }; $_.ProcessId.ToString() + '|' + $p }"],{windowsHide:true,timeout:15000},(e,out)=>{if(e)return res([]);
  const r=[];for(const l of String(out).split(/\r?\n/)){const [id,p]=l.split('|');if(!p)continue;const full=path.resolve(p.trim()).toLowerCase();if(full===want||(store&&full.includes(store)&&path.basename(full)===path.basename(want)))r.push({pid:Number(id)})}res(r)})})}
function createCreationAdapter({label='Game',spawnProcess=spawn,findProcs=procsOf,startGame=null,waitMs=180000,sleep=ms=>new Promise(r=>setTimeout(r,ms)),keys=()=>globalThis.__cdConsoleKeys}={}){
 let mode='',attached=false,child=null,pending=[],slots=[],profile=null,gamePid=null,state={},values={},flash={},photo=null,items=null,readAt=0,screen=null,chain=Promise.resolve();
 function startBridge(){if(child)return;if(!bridgeReady())throw Error('The Creation Engine helper is not built yet. Run: npm run build -- creation');const c=spawnProcess(BRIDGE,[],{windowsHide:true,stdio:['pipe','pipe','pipe']});child=c;c.stderr?.resume();
  readline.createInterface({input:c.stdout}).on('line',line=>{if(child!==c)return;const p=pending.shift();if(!p)return;clearTimeout(p.timer);/^ok\b/.test(line)?p.resolve(line.slice(2).trim()):p.reject(Error(line.replace(/^err\s*/,'')||'Request failed'))});
  const gone=()=>{if(child!==c)return;child=null;for(const p of pending.splice(0)){clearTimeout(p.timer);p.reject(Error(label+' trainer closed'))}};c.on('error',gone);c.on('exit',gone);c.stdin.on('error',()=>{})}
 function send(line,timeoutMs=8000){return new Promise((resolve,reject)=>{if(!child)return reject(Error('Turn on the '+label+' trainer first'));const p={resolve,reject,timer:setTimeout(()=>{const i=pending.indexOf(p);if(i>=0){pending.splice(i,1);/* a late answer must never be taken as the answer to the next request: start a fresh bridge */const c=child;child=null;attached=false;for(const q of pending.splice(0)){clearTimeout(q.timer);q.reject(Error(label+' did not answer in time'))}try{c?.kill()}catch{}reject(Error(label+' did not answer in time'))}},timeoutMs)};pending.push(p);child.stdin.write(line+'\n')})}
 // types the commands into the console (one console visit) and returns the game's replies
 async function run(cmds){const k=mode==='direct'?null:keys();try{k?.hold?.()}catch{}try{if(mode!=='direct')await sleep(150);if(!child&&gamePid&&profile){startBridge();await attachBridge(gamePid,profile)}
   if(mode!=='direct'&&GAMES.find(x=>x.id===profile?.game)?.direct)throw Error(label+' can only be used through its direct console connection, and that is not available for this version of the game');
   const r=await send('run '+cmds.join('\x1f'),mode==='direct'?(cmds.some(c=>/^help\b/i.test(c))?40000:15000)+cmds.length*400:30000+cmds.length*6000);const text=Buffer.from(r,'base64').toString('utf8');screen=/^#screen\b/.test(text);
   if(/Invalid object 'player'|Item 'player' not found/i.test(text))throw Error('Load your save first, then try again');return text}
  catch(e){if(mode==='direct'&&/console did not answer|reply was cut/i.test(e.message))throw Error('The game did not answer. Load your save and make sure the game is not paused, then try again');if(/did not take the command/i.test(e.message))throw Error('The game’s console did not take a command correctly, so CheeseDigg stopped before running it. Try again');if(/console did not open/i.test(e.message))throw Error('The console did not open. Close the game’s menus (map, Pip-Boy, pause screen) and stand in the world, then try again'+(process.env.CHEESEDIGG_DEBUG?' '+e.message:''));if(/could not bring|lost the front/i.test(e.message))throw Error(label+' must be in front to use this trick. Click the game, then try again');throw e}finally{try{k?.release?.()}catch{}}}
 const avRe=a=>new RegExp('GetBaseActorValue: '+a+' (?:>>|>|»)?\\s*(-?[\\d.]+)','i');
 const memoFile=()=>gamePid?path.join(os.tmpdir(),'cheesedigg-creation-'+gamePid+'.json'):null;
 function saveMemo(){const f=memoFile();if(!f)return;const keep={};for(const [k,v] of Object.entries(state))if(trick(k)&&v!==undefined&&v!==null&&v!==false)keep[k]=v;try{if(!Object.keys(keep).length&&!photo)fs.unlinkSync(f);else fs.writeFileSync(f,JSON.stringify({state:keep,photo}))}catch{}}
 function loadMemo(){const f=memoFile();if(!f)return;let m;try{m=JSON.parse(fs.readFileSync(f,'utf8'))}catch{return}for(const [k,v] of Object.entries(m?.state||{})){const t=trick(k);if(!t)continue;if(t.kind==='toggle'&&v===true)state[k]=true;else if(t.kind!=='toggle'&&t.kind!=='action'&&Number.isFinite(v))state[k]=v}if(m?.photo&&typeof m.photo==='object')photo={tm:m.photo.tm===true,tfc:m.photo.tfc===true}}
 const launch=startGame||(async pr=>{if(!pr.appId&&pr.pkg){const entry=await require('../../engine/game-launcher.cjs').xboxAppEntry(pr.pkg).catch(()=>null);if(entry){const c=spawn(path.join(process.env.SystemRoot||'C:\\Windows','explorer.exe'),['shell:AppsFolder\\'+entry],{detached:true,stdio:'ignore'});c.on('error',()=>{});c.unref();return}}if(pr.appId){const c=spawn(require('../../lib/system.cjs').cmd,['/c','start','','steam://rungameid/'+pr.appId],{detached:true,stdio:'ignore',windowsHide:true});c.on('error',()=>{});c.unref();return}const c=spawn(pr.executable,[],{cwd:path.dirname(pr.executable),detached:true,stdio:'ignore'});c.on('error',()=>{});c.unref()});
 const fill=()=>{const out={},controls={},now=Date.now();for(const s of slots){const t=trick(s.key);
   if(t.kind==='action'){out[s.id]=flash[s.id]>now?1:0;if(flash[s.id]>now)controls[s.id]=1;continue}
   if(t.kind==='toggle'){out[s.id]=state[s.key]?1:0;if(state[s.key])controls[s.id]=1;continue}
   out[s.id]=Number.isFinite(values[s.key])?values[s.key]:MISSING;if(state[s.key]!==undefined&&state[s.key]!==null)controls[s.id]=out[s.id]===MISSING?1:out[s.id]}
  return {connected:!!child,loaded:true,pid:gamePid||undefined,paused:false,focused:true,keepFocus:true,controls,values:out}};
 // reads every number trick's current value in one console visit (for the panels and Check in game)
 async function readAll(force){const need=slots.map(s=>trick(s.key)).filter(t=>['av','gs','global'].includes(t.kind)&&(force||!Number.isFinite(values[t.key])));if(!need.length||(!force&&Date.now()-readAt<20000))return;readAt=Date.now();
  /* game settings and actor values name themselves in the reply; a global's reply ("Value = n") does not, so each global is read alone */
  const named=need.filter(t=>t.kind!=='global'),globals=need.filter(t=>t.kind==='global');
  if(named.length){const txt=await run(named.map(t=>t.kind==='av'?'player.getbaseav '+t.av:'getgs '+t.gs));for(const t of named){const v=readOne(t,txt);if(v!==null)values[t.key]=v}}
  for(const t of globals){const v=readOne(t,await run(['show '+t.global]));if(v!==null)values[t.key]=v}for(const s of slots)if(trick(s.key).kind==='sgtm'&&!Number.isFinite(values[s.key]))values[s.key]=1}
 async function readSure(t,cmd){for(let k=0;k<2;k++){const r=readOne(t,await run([cmd]));if(r!==null)return r}return null}
 function readLast(t,txt){const re=t.kind==='av'?avRe(t.av):t.kind==='gs'?new RegExp('GameSetting '+t.gs+' >> (-?[\\d.]+)','i'):/Value = (-?[\d.]+)/;const all=[...String(txt).matchAll(new RegExp(re.source,'gi'))];const v=all.length?Number(all[all.length-1][1]):NaN;return Number.isFinite(v)?v:null}
 function readOne(t,txt){const m=t.kind==='av'?avRe(t.av).exec(txt):t.kind==='gs'?new RegExp('GameSetting '+t.gs+' >> (-?[\\d.]+)','i').exec(txt):/Value = (-?[\d.]+)/.exec(txt);const v=m?Number(m[1]):NaN;return Number.isFinite(v)?v:null}
 async function connect(pr){startBridge();let ps=await findProcs(pr.executable,pr.pkg);if(!ps.length){await launch(pr);const until=Date.now()+waitMs;while(Date.now()<until&&!(ps=await findProcs(pr.executable,pr.pkg)).length)await sleep(1500);if(!ps.length)throw Error(label+' did not start. Start it yourself, then try again.');await sleep(8000)}
  gamePid=ps[0].pid;await attachBridge(gamePid,pr)}
 // the bridge answers 'ok direct' when it runs console lines without typing (64-bit Creation games), else 'ok keys <why>'
 async function attachBridge(pid,pr){const r=await send('attach '+pid+' '+pr.install,120000);mode=/^direct\b/.test(r)?'direct':'keys';
  if(mode!=='direct'&&GAMES.find(x=>x.id===pr.game)?.direct)throw Error('CheeseDigg could not connect to '+label+' safely ('+(r.replace(/^keys\s*/,'')||'unknown reason')+'). This version of the game is not supported yet')}
 async function setToggle(t0,on){const g=profile?.game,t=t0.stateFor?.[g]?{...t0,state:t0.stateFor[g],on:t0.onFor?.[g]||t0.on}:GAMES.find(x=>x.id===g)?.untested&&t0.state?{...t0,state:null}:t0;if(!t.state){/* the console prints nothing for this one: CheeseDigg keeps track itself */if(!!state[t.key]===on)return;await run([t.cmd]);state[t.key]=on||undefined;saveMemo();return}
  for(let k=0;k<2;k++){const txt=await run([t.cmd]);const one=t.single&&!t.state.exec(txt)?t.single.exec(txt):null;if(one){/* the console picked the person under the crosshair and the command acted on them only: undo it */await run([t.cmd]);throw Error('The game applied this to '+one[1].trim()+' only (the person you were looking at). Look at the sky or the ground, then try again')}const m=t.state.exec(txt);if(!m)throw Error('Load your save first, then try again');const now=m[1].toLowerCase()===t.on;state[t.key]=now||undefined;saveMemo();if(now===on)return}throw Error('The game did not switch '+t.name)}
 async function control(s,enabled,value){const t=trick(s.key);const v=Math.min(s.max,Math.max(s.min,Number(value)));
  if(t.kind==='action'){if(!enabled)return;if(t.key==='gold'||t.key==='caps'||t.key==='credits'){if(!Number.isFinite(v))throw Error('Choose an amount');const txt=await run(['player.getitemcount f','player.additem f '+Math.round(v),'player.getitemcount f']);const c=[...txt.matchAll(/GetItemCount >> (-?[\d.]+)/gi)].map(m=>Number(m[1]));if(c.length===2&&!(c[1]>c[0]))throw Error('The game did not add the '+(t.key==='caps'?'caps':t.key==='credits'?'credits':'gold'));}
   else if(t.key==='souls'){if(!Number.isFinite(v))throw Error('Choose an amount');await run(['player.modav dragonsouls '+Math.round(v)])}
   else await run(profile.refillCmds||(profile.refill||['health']).map(a=>'player.restoreav '+a+' 100000'));
   flash[s.id]=Date.now()+2500;return}
  if(t.kind==='toggle'){await setToggle(t,enabled);return}
  if(t.kind==='av'){/* sets the stat's base value and remembers the game's own, so turning the trick off puts exactly that back */const after=t.refresh?['player.modav carryweight 1','player.modav carryweight -1']:[];
   /* 0.10.771: in Oblivion, setav on a stat the attributes make (Health, Magicka, Fatigue, Encumbrance) adds on top of that part
      instead of replacing the whole value; CheeseDigg measures the attribute part once (setav 0) and sets only the difference */
   const derived=GAMES.find(x=>x.id===profile?.game)?.derivedAv?.test(t.av),dk=t.key+'#d',ek=t.key+'#e';
   if(!enabled){if(!Number.isFinite(state[t.key]))return;const back=derived&&Number.isFinite(state[ek])?state[ek]:state[t.key];const txt=await run(['player.setav '+t.av+' '+num(back),...after,'player.getbaseav '+t.av]);delete state[t.key];delete state[dk];delete state[ek];saveMemo();const r=readOne(t,txt);if(r!==null)values[t.key]=r;return}
   if(!Number.isFinite(v))throw Error('Choose a value');/* the game's own value is read first (its own visit, read twice if needed); nothing is set without it */if(!Number.isFinite(state[t.key])){const r=await readSure(t,'player.getbaseav '+t.av);if(r===null)throw Error('Load your save first, then try again');state[t.key]=r;
    if(derived){const d=readLast(t,await run(['player.setav '+t.av+' 0','player.getbaseav '+t.av]));if(d===null){await run(['player.setav '+t.av+' 0']);throw Error('The game did not answer, try again')}state[dk]=d;state[ek]=r-d}saveMemo()}
   const want=derived&&Number.isFinite(state[dk])?v-state[dk]:v;const txt=await run(['player.setav '+t.av+' '+num(want),...after,'player.getbaseav '+t.av]);const r=readLast(t,txt);if(r!==null)values[t.key]=r;return}
  if(t.kind==='gs'||t.kind==='global'){const read=t.kind==='gs'?'getgs '+t.gs:'show '+t.global,set=x=>t.kind==='gs'?'setgs '+t.gs+' '+num(x):'set '+t.global+' to '+num(x);
   if(!enabled){if(!Number.isFinite(state[t.key]))return;const txt=await run([set(state[t.key]),read]);delete state[t.key];saveMemo();const r=readOne(t,txt);if(r!==null)values[t.key]=r;return}
   if(!Number.isFinite(v))throw Error('Choose a value');if(!Number.isFinite(state[t.key])){const r=await readSure(t,read);if(r===null)throw Error('Load your save first, then try again');state[t.key]=r;saveMemo()}const txt=await run([set(v),read]);const r=readLast(t,txt);if(r!==null)values[t.key]=r;return}
  if(t.kind==='sgtm'){if(!enabled){if(state[t.key]===undefined)return;await run(['sgtm 1']);delete state[t.key];values[t.key]=1;saveMemo();return}if(!Number.isFinite(v))throw Error('Choose a value');await run(['sgtm '+num(v)]);state[t.key]=1;values[t.key]=v;saveMemo()}}
 // everything back in one console visit
 async function restore(){const cmds=[];if(photo){if(photo.tfc)cmds.push('tfc');if(photo.tm)cmds.push('tm')}
  for(const [k,v] of Object.entries(state)){const t=trick(k);if(!t||v===undefined||v===null)continue;if(t.kind==='toggle'&&v===true)cmds.push(t.cmd);else if(t.kind==='av'&&Number.isFinite(v))cmds.push('player.setav '+t.av+' '+num(v),...(t.refresh?['player.modav carryweight 1','player.modav carryweight -1']:[]));else if(t.kind==='gs'&&Number.isFinite(v))cmds.push('setgs '+t.gs+' '+num(v));else if(t.kind==='global'&&Number.isFinite(v))cmds.push('set '+t.global+' to '+num(v));else if(t.kind==='sgtm')cmds.push('sgtm 1')}
  if(cmds.length)await run(cmds);state={};photo=null;saveMemo()}
 /* 0.10.770: Starfield opens its pause menu when another window (the CheeseDigg panel) takes the focus. Photo mode then
    hid only the menu's buttons and left its dark background: a black screen. Close an open pause menu first and again
    right after (focus going back to the game can open it once more). */
 const closePause=async()=>{if(!GAMES.find(x=>x.id===profile?.game)?.pam)return;try{const t=await run(['pam']);if(/\bPauseMenu\b/.test(t))await run(['HideMenu "PauseMenu"'])}catch{}};
 async function photoSet(on){if(on)await closePause();const txt=await run(on?['tm','tfc 1']:['tfc','tm']);if(on){const tm=setTimeout(()=>{if(photo)closePause()},900);tm.unref?.()}const menus=/Menus -> (On|Off)/i.exec(txt),fly=/Fly Camera Is (On|Off)/i.exec(txt);if(!menus&&!GAMES.find(x=>x.id===profile?.game)?.untested)throw Error('Load your save first, then try again');
  const fix=[];if(!menus){photo=on?{tm:true,tfc:true}:null;saveMemo();return}if(on){if(/on/i.test(menus[1]))fix.push('tm');if(fly&&/off/i.test(fly[1]))fix.push('tfc 1')}else{if(/off/i.test(menus[1]))fix.push('tm');if(fly&&/on/i.test(fly[1]))fix.push('tfc')}if(fix.length)await run(fix);photo=on?{tm:true,tfc:true}:null;saveMemo()}
 // 0.10.759 the game's own values for Improve with AI: globals and actor values from the console's lists, game settings
 // whose names appear in the game's program file and that the game answers for. Read once per game session (cached).
 let scanned=null;
 async function helpList(q,filter,ty,depth=0){try{return await run(['help "'+q+'" '+filter+(ty?' '+ty:'')])}catch(e){if(!/reply too long/i.test(e.message)||depth>2)throw e;let all='';for(const c of 'abcdefghijklmnopqrstuvwxyz ')all+=await helpList(q+c,filter,ty,depth+1)+'\n';return all}}
 async function scanAll(){if(scanned)return scanned;const cf=gamePid?path.join(os.tmpdir(),'cheesedigg-creation-scan-'+gamePid+'.json'):null;if(cf){try{const c=JSON.parse(fs.readFileSync(cf,'utf8'));if(Array.isArray(c)&&c.length)return scanned=c}catch{}}
  const rows=new Map(),add=(kind,name,value,label)=>{if(!SCAN_NAME.test(name)||!Number.isFinite(value))return;const k=kind+':'+name.toLowerCase();if(!rows.has(k))rows.set(k,{path:kind+':'+name,value,label,node:kind==='gs'?'game setting':kind==='global'?'global':'actor value',score:scanScore(name)+(value!==0?1:0)+(kind==='av'?3:kind==='gs'?1:(GLOBAL_JUNK.test(name)?-5:-1))})};
  let g='';if(!GAMES.find(x=>x.id===profile?.game)?.noGlobals)for(const v of 'aeiou')g+=await helpList(v,3,'')+'\n';for(const m of g.matchAll(/^([A-Za-z][A-Za-z0-9_]{1,60}) = (-?[\d.]+)\s*$/gm))add('global',m[1],Number(m[2]),m[1]+' (global)');
  let a='';for(const v of 'aeiou')a+=await helpList(v,4,'AVIF')+'\n';const avs=[...new Set([...a.matchAll(/^AVIF:\s+([A-Za-z][A-Za-z0-9_]{1,60})\s+\(/gm)].map(m=>m[1]))].filter(n=>scanScore(n)>=0).slice(0,400);
  for(let i=0;i<avs.length;i+=30){const part=avs.slice(i,i+30);const txt=await run(part.map(n=>'player.getbaseav '+n));for(const n of part){const m=new RegExp('GetBaseActorValue: '+n+' >> (-?[\\d.]+)','i').exec(txt);if(m)add('av',n,Number(m[1]),n+' (your actor value)')}}
  /* 0.10.769: Game Pass locks the program file; then the names come from the program already in the game's memory */let names=settingNames(profile?.executable);if(!names.length){try{names=Buffer.from(await send('settingnames',60000),'base64').toString('utf8').split('\n').filter(n=>/^[fib][A-Z][A-Za-z0-9_]{3,50}$/.test(n))}catch{names=[]}}
  const gs=names.filter(n=>scanScore(n)>0).slice(0,700);
  for(let i=0;i<gs.length;i+=30){const part=gs.slice(i,i+30);const txt=await run(part.map(n=>'getgs '+n));for(const m of txt.matchAll(/GameSetting ([A-Za-z][A-Za-z0-9_]{1,60}) >> (-?[\d.]+)/g))add('gs',m[1],Number(m[2]),m[1]+' (game setting)')}
  const out=[...rows.values()].filter(r=>r.score>0||r.node==='actor value').sort((x,y)=>y.score-x.score).map(({score,...r})=>r);
  if(cf&&out.length){try{fs.writeFileSync(cf,JSON.stringify(out))}catch{}}return scanned=out}
 function handle(action,value){const task=chain.catch(()=>{}).then(async()=>{
  if(action==='attach'){if(!value||!Array.isArray(value.slots))throw Error('Missing game profile');profile=value;slots=value.slots.filter(s=>s&&OPT.test(s.id)&&trick(s.key));
   if(child&&gamePid&&await send('alive').then(()=>true,()=>false)&&(await findProcs(value.executable,value.pkg)).some(x=>x.pid===gamePid))return fill();
   state={};values={};flash={};photo=null;items=null;readAt=0;screen=null;await connect(value);loadMemo();return fill()}
  if(!child&&action==='detach')return {controls:{}};
  if(!child)throw Error('Turn on the '+label+' trainer first');
  if(action==='status'){const ok=await send('alive').then(()=>true,()=>false);if(!ok)throw Error(label+' closed.');return fill()}
  if(action==='discover'){const opts=optionsFor(profile.install,value?.existing||[]);for(const o of opts){const s=slotFor(o);if(s&&!slots.some(x=>x.key===s.key))slots.push(s)}try{await readAll(false)}catch{}return opts}
  if(action==='scan'||action==='scan-all'){if(mode!=='direct')return [];const rows=await scanAll();return rows.slice(0,action==='scan-all'?900:200)}
  if(action==='control'){const s=slots.find(x=>x.id===value?.id);if(!s)throw Error('Unknown trick');await control(s,value.enabled===true,value.value);return fill()}
  if(action==='position'&&!profile.world){const txt=await run(['getcurrentcell','player.getpos x','player.getpos y','player.getpos z']);const p=['X','Y','Z'].map(a=>{const m=new RegExp('GetPos: '+a+' >> (-?[\\d.]+)','i').exec(txt);return m?Number(m[1]):NaN});
   if(!p.every(Number.isFinite))throw Error('Load your save first, then try again');const c=/is at Cell (.*?)(?::\s*-?\d+\s+-?\d+\s+\(([A-Za-z0-9_]{1,120})\))?\s+\(([0-9A-F]{8})\)/i.exec(txt);if(!c)throw Error('CheeseDigg could not tell where you are. Close the game’s menus and try again.');
   return {x:p[0],y:p[1],z:p[2],dims:3,scene:c[2]?c[2]:('room '+(c[1].trim()||c[3])+' '+c[3]).slice(0,200)}}
  if(action==='teleport'&&!profile.world){const p=['x','y','z'].map(k=>Number(value?.[k]));if(!p.every(n=>Number.isFinite(n)&&Math.abs(n)<1e7))throw Error('Bad position');await run(['player.setpos x '+num(p[0]),'player.setpos y '+num(p[1]),'player.setpos z '+num(p[2]+0.5)]);return {ok:true}}
  if(action==='position'){const txt=await run(['player.getinworldspace '+profile.world,'player.getpos x','player.getpos y','player.getpos z']);const w=/GetInWorldspace >> (-?[\d.]+)/i.exec(txt);const p=['X','Y','Z'].map(a=>{const m=new RegExp('GetPos: '+a+' >> (-?[\\d.]+)','i').exec(txt);return m?Number(m[1]):NaN});
   if(!p.every(Number.isFinite))throw Error('Load your save first, then try again');if(!w||Number(w[1])!==1)throw Error('Teleport works outdoors in '+(profile.worldName||profile.world)+'. Step outside first.');return {x:p[0],y:p[1],z:p[2],dims:3,scene:profile.world}}
  if(action==='teleport'){const p=['x','y','z'].map(k=>Number(value?.[k]));if(!p.every(n=>Number.isFinite(n)&&Math.abs(n)<1e7))throw Error('Bad position');const txt=await run(['player.getinworldspace '+profile.world]);const w=/GetInWorldspace >> (-?[\d.]+)/i.exec(txt);if(!w||Number(w[1])!==1)throw Error('Teleport works outdoors in '+(profile.worldName||profile.world)+'. Step outside first.');
   await run(['player.setpos x '+num(p[0]),'player.setpos y '+num(p[1]),'player.setpos z '+num(p[2]+30)]);return {ok:true}}
  if(action==='photo'){await photoSet(value?.on===true);return {photo:!!photo}}
  // 0.10.763 effect test for God Mode: health, a 10-point hit, health again; the health is put back right away
  if(action==='effect-hurt'){const av=x=>{const m=[...String(x).matchAll(/(?:GetActorValue|GetAV)[^\n>]*>>\s*(-?[\d.]+)/gi)].map(m=>Number(m[1]));return m};const a=av(await run(['player.getav health']))[0];if(!Number.isFinite(a))throw Error('no safe way to read health in this game');if(GAMES.find(x=>x.id===profile?.game)?.noRestoreAv)throw Error('no safe way to give the health back in this game');if(a<=25)throw Error('Your health is too low for the test');await run(['player.damageav health 10']);await sleep(300);const b=av(await run(['player.getav health']))[0];if(Number.isFinite(b)&&b<a)await run(['player.restoreav health '+num(a-b)]);return {before:a,after:b}}
  if(action==='items-creation'){if(GAMES.find(x=>x.id===profile?.game)?.items===false)throw Error('Give items isn’t available for '+label+': its console can’t list items. The tricks still work.');if(screen===null&&!items){try{await run(['player.getlevel'])}catch{}}if(screen&&!items)throw Error('Give items needs the game’s console reply file, and '+label+' does not write it. The tricks still work.');/* the game's own form list (all loaded plugins), read once per game session */const cf=gamePid?path.join(os.tmpdir(),'cheesedigg-creation-items-'+gamePid+'.json'):null;if(!items&&cf){try{const c=JSON.parse(fs.readFileSync(cf,'utf8'));if(Array.isArray(c)&&c.length)items=c}catch{}}
   if(!items){if(mode==='direct'){/* each listing alone; one too long for the game's 64 KB console log is split into narrower searches ("a" -> "aa".."a ") */
     /* 0.10.762 several narrow searches share one batch (a batch costs about one game frame); a batch that does not fit is
        run search by search, and a search that does not fit alone is split one letter deeper. Starfield starts at two
        letters (a one-letter search there builds a huge listing for many seconds and then drops it). */
     let all='';const CH='abcdefghijklmnopqrstuvwxyz ';const list=async(qs,ty,depth)=>{const G=qs.length>1?8:1;for(let i=0;i<qs.length;i+=G){const part=qs.slice(i,i+G);
       try{all+=await run(part.map(q=>'help "'+q+'" 4 '+ty))+'\n'}catch(e){if(!/reply too long/i.test(e.message))throw e;if(part.length>1){for(const q of part)await list([q],ty,depth)}else{if(depth>4)throw e;await list([...CH].map(c=>part[0]+c),ty,depth+1)}}}};
     const gm=GAMES.find(x=>x.id===profile?.game)||{};const seeds=gm.listFrom===2?['a','e','i','o','u'].flatMap(v=>[...CH].map(c=>v+c)):['a','e','i','o','u'];for(const ty of gm.types||ITEM_TYPES)await list(seeds,ty,gm.listFrom===2?1:0);items=parseItems(all,gm.kinds)}
    else{const cmds=[];for(const ty of ITEM_TYPES)for(const l of ['a','e','i','o','u'])cmds.push('help "'+l+'" 4 '+ty);items=parseItems(await run(cmds))}if(cf&&items.length){try{fs.writeFileSync(cf,JSON.stringify(items))}catch{}}}return {items}}
  if(action==='give-item-creation'){const key=String(value?.key||''),n=Math.max(1,Math.min(9999,Math.round(Number(value?.amount)||1)));if(!/^[0-9A-F]{8}$/.test(key))throw Error('Choose an item');
   const txt=await run(['player.getitemcount '+key,'player.additem '+key+' '+n,'player.getitemcount '+key]);const c=[...txt.matchAll(/GetItemCount >> (-?[\d.]+)/gi)].map(m=>Number(m[1]));return {before:c.length===2?c[0]:null,after:c.length===2?c[1]:null}}
  if(action==='restore'){await restore();return fill()}
  if(action==='detach'){try{await restore()}catch{}try{child.stdin.end()}catch{}child=null;return {controls:{}}}
  throw Error('Unknown trainer request')});chain=task;return task}
 async function stop(){if(child)await handle('detach').catch(()=>{})}
 return {handle,stop}}
// ---- 0.10.759 Improve with AI ----
const SCAN_NAME=/^[A-Za-z][A-Za-z0-9_]{1,60}$/;
const WANT_S=/damage|health|carry|weight|encumb|speed|jump|fall|stamina|fatigue|action ?points|actionpoint|\bap|xp|experience|level|perk|skill|rad|price|barter|sneak|detect|ammo|reload|crit|magic|regen|armor|shout|dragon|gold|caps|luck|strength|lockpick|hack|craft|smith|enchant|potion|chem|food|thirst|hunger|sleep|vats|melee|power|cost|duration|loot|bounty|swim|run|walk|sprint|oxygen|breath|heal|resist|poison|weapon|spell|charge|durab|condition|limb|bash|block|bow|arrow|steal|pickpocket|persuas|speech|hostil|aggress|fov|timescale|levelup|xpmult|mult/i;
const NOT_S=/ui|menu|hud|audio|sound|music|volume|camera|fade|lod|shadow|grass|tree|light|debug|render|texture|mesh|anim|blend|ragdoll|physics|havok|navmesh|path|cell|grid|fog|sky|weather|cloud|particle|decal|imagespace|bloom|color|colour|font|text|tutorial|load|save|journal|map|pip|terminal|dialog|subtitle|mouse|gamepad|controller|rumble|lip|face|hair|morph|sun|moon|water|wind|cursor|screen|window|fps|ini|log|memory|thread|queue|cache|buffer|editor|test|dummy|dlc\d|^ms\d|^mq\d|^com[A-Z]|timer|stamp|reset|count$|flag$|^sac_|quest/i;
// quest/encounter bookkeeping globals (enemy levels of random encounters, radiant quest limits, lock tiers...): not player tricks
const GLOBAL_JUNK=/^(RE|CC_|Min[A-Z]|LevelGated|LockLevel|Inst\d|BoS\d|RR|DN\d|MQ\d|MS\d|DLC|Radio|TypeCommand|LL_|SpeakDetect)|ChanceNone|Odds$|Available$|Ready$|Safety|Checkpoint|Radiant|Slot|Broadcast/;
function scanScore(n){return (WANT_S.test(n)?4:0)-(NOT_S.test(n)?6:0)}
// game setting names in the game's program file: f/i/b + CapitalLetter..., zero-terminated (checked with getgs before use)
const settingCache=new Map();
function settingNames(exe){if(!exe)return [];let st;try{st=fs.statSync(exe)}catch{return []}const key=exe+'|'+st.size+'|'+st.mtimeMs;if(settingCache.has(key))return settingCache.get(key);
 const out=new Set();try{const fd=fs.openSync(exe,'r');try{const size=Math.min(st.size,400*1024*1024),chunk=8*1024*1024,buf=Buffer.alloc(chunk+64);for(let pos=0;pos<size;pos+=chunk){const n=fs.readSync(fd,buf,0,Math.min(chunk+64,size-pos),pos);const s=buf.toString('latin1',0,n);for(const m of s.matchAll(/\0([fib][A-Z][A-Za-z0-9_]{3,50})\0/g))out.add(m[1])}}finally{fs.closeSync(fd)}}catch{}
 const list=[...out];settingCache.set(key,list);return list}
const wordsOf=s=>String(s).replace(/^[fib](?=[A-Z])/,'').replace(/_/g,' ').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g,'$1 $2').replace(/\bMult\b/g,'Multiplier').replace(/\bAV\b/g,'').replace(/\s+/g,' ').trim();
function aiOption(c,pk,seen,names){const m=DYN.exec(String(c?.path||''));if(!m)throw Error('Not a game value');const kind=m[1],name=m[2],v=Number(c.value);if(!Number.isFinite(v))throw Error('No value');
 let id=('cr-'+kind+'-'+name.toLowerCase().replace(/_/g,'-')).slice(0,60);while(seen.has(id))id=id.slice(0,56)+'-'+seen.size;seen.add(id);
 const given=String(pk?.name||'').replace(/[\u0000-\u001f<>]/g,'').trim().slice(0,40);let nm=given||wordsOf(name).slice(0,40),k=2;while(names.has(nm))nm=(given||wordsOf(name)).slice(0,36)+' ('+(k++)+')';names.add(nm);
 const what=kind==='gs'?'game setting':kind==='global'?'global value':'actor value';
 const desc=String(pk?.description||'').replace(/[\u0000-\u001f<>]/g,'').trim().slice(0,160)||'Changes the game’s own “'+name+'” '+what+' while the trick is on.';
 const base={id,name:nm,category:['Player','Inventory','Game','World','Combat','Movement','Weapons'].includes(pk?.category)?pk.category:(kind==='av'?'Player':'Game'),description:desc+' Turning it off puts the game’s own value back.',implementation:'creation-live-v1',cr:{key:kind+':'+name},normal:v,allowUntested:true,aiPicked:true};
 if((kind==='gs'&&/^b[A-Z]/.test(name))||(v===0||v===1)&&/^b[A-Z]|enable|disable|^no[A-Z]|allow/i.test(name))return {...base,type:'toggle',min:0,max:1,step:1,default:v===1?0:1};
 const int=Number.isInteger(v)&&!/^f[A-Z]/.test(name),big=Math.max(Math.abs(v)*10,int?100:10);
 return {...base,type:'number',min:Math.min(0,v),max:int?Math.ceil(big):Math.round(big*100)/100,step:int?1:(Math.abs(v)<2?0.05:0.1),default:v===0?1:(int?Math.round(v*2):Math.round(v*200)/100)}}
// 0.10.759 exclusive full screen hides every other window (also CheeseDigg's in-game panel). Skyrim SE and Fallout 4 have
// their own borderless full-screen setting in the Prefs ini: off full screen, on borderless, size = the screen. The first
// change keeps a copy of the original file next to it. Only applied while the game is closed (it rewrites the file).
const PREFS={skyrim:['Skyrim Special Edition','SkyrimPrefs.ini'],fo4:['Fallout4','Fallout4Prefs.ini']};
function borderless(install,documents,{width,height}){const g=gameOf(install);const where=g&&PREFS[g.id];if(!where)return {ok:false,error:'CheeseDigg can’t change this game’s screen mode. Choose “Borderless” or “Windowed full screen” in the game’s own video settings.'};
 const f=path.join(documents,'My Games',where[0],where[1]);let t;try{t=fs.readFileSync(f,'latin1')}catch{return {ok:false,error:'Start the game once so it creates its settings file, then try again.'}}
 if(!/^\[Display\]/mi.test(t))return {ok:false,error:'The game’s settings file looks different than expected; nothing was changed.'};
 const backup=f.replace(/\.ini$/i,'.cheesedigg-backup.ini');if(!isFile(backup))fs.writeFileSync(backup,t,'latin1');
 const W=Math.max(640,Math.min(16384,Math.round(width))),H=Math.max(480,Math.min(16384,Math.round(height)));
 const set=(s,k,v)=>{const re=new RegExp('^'+k.replace(/ /g,' ')+'=.*$','mi');return re.test(s)?s.replace(re,k+'='+v):s.replace(/^\[Display\]\s*$/mi,m=>m+'\r\n'+k+'='+v)};
 for(const [k,v] of [['bFull Screen','0'],['bBorderless','1'],['iSize W',String(W)],['iSize H',String(H)]])t=set(t,k,v);
 fs.writeFileSync(f+'.tmp',t,'latin1');fs.renameSync(f+'.tmp',f);return {ok:true,file:f,backup,width:W,height:H}}
const canBorderless=install=>!!PREFS[gameOf(install)?.id];
// true when the game's own setting is exclusive full screen (bFull Screen=1)
function exclusiveSet(install,documents){const where=PREFS[gameOf(install)?.id];if(!where)return false;try{return /^bFull Screen\s*=\s*1\s*$/mi.test(fs.readFileSync(path.join(documents,'My Games',where[0],where[1]),'latin1'))}catch{return false}}
function moduleFor(id){return {id,generic:true,actions:{},createAdapter:l=>createCreationAdapter({label:l||'Game'}),prepareAttach:(definition,installed)=>profileFor(definition,installed)}}
// Server side (v0.10.799): which game names are worth reading. rows = [{k:'global'|'av'|'gs', n}] -> [{k,n,r,s}]
// r = the name's own rating (reads actor values when >= 0, settings when > 0), s = its rank with the kind bonus
function pick(rows){return (Array.isArray(rows)?rows:[]).filter(x=>x&&['global','av','gs'].includes(x.k)&&typeof x.n==='string'&&SCAN_NAME.test(x.n)).slice(0,60000).map(({k,n})=>{const r=scanScore(n);return {k,n,r,s:r+(k==='av'?3:k==='gs'?1:(GLOBAL_JUNK.test(n)?-5:-1))}})}
module.exports={pick,aiOption,scanScore,settingNames,borderless,canBorderless,exclusiveSet,hasItems:exe=>GAMES.find(g=>g.exe.toLowerCase()===path.basename(String(exe||'')).toLowerCase())?.items!==false,GAMES,TRICKS,TRICK,BRIDGE,ITEM_TYPES,gameOf,isCreation,supported,bridgeReady,optionFor,optionsFor,slotFor,keyOf,pruneOptions,gameExecutable,profileFor,parseItems,createCreationAdapter,moduleFor};
