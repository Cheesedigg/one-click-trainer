'use strict';
// Source engine games (Half-Life 2, its episodes, Portal and other single-player Source games), adapter "source-live" (0.10.736).
// SourceBridge.exe (first-party) hands console commands to the running game through the engine's own command buffer
// (Cbuf_AddText, found from its text in engine.dll). Tricks are the engine's own cheat commands (god, buddha, notarget,
// noclip, impulse 101 ...) and console values (host_timescale, sv_gravity ...). Every trick reads its real state back
// from the game's console replies ("godmode ON", "\"sv_gravity\" = \"600\""), written by the game's own con_logfile.
// Only built-in commands from the table below are ever sent; nothing from a build file is sent as text.
// Multiplayer Source games (Team Fortress 2, Counter-Strike, Half-Life 2: Deathmatch ...) are refused.
const {spawn,execFile}=require('node:child_process'),os=require('node:os'),path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto'),readline=require('node:readline');
const OPT=/^[a-z0-9][a-z0-9-]{0,63}$/,MISSING=-99999,LOG='cheesedigg_console.log';
const BRIDGE=path.join(__dirname,'..','trainer-runtime','source','SourceBridge.exe').replace('app.asar'+path.sep,'app.asar.unpacked'+path.sep);
const MP_MODS=/^(hl2mp|hl1mp|tf|tf2|cstrike|csgo|dod|left4dead2?|swarm|garrysmod|insurgency|nmrih|synergy|zps|fof|ship|dystopia|pvkii|neotokyo|dinodday|nucleardawn|empires|bms_mp|bmdm)$/i;

// ---- the tricks (fixed table; a build stores only the key) ----
const T=(key,o)=>({key,...o});
const TRICKS=[
 T('god',{name:'God Mode',category:'Player',kind:'toggle',cmd:'god',state:/godmode\s+(on|off)/i,description:'Enemies, falls and hazards cannot hurt you (the game’s own god mode).'}),
 T('buddha',{name:'Can’t Die',category:'Player',kind:'toggle',cmd:'buddha',state:/buddha mode\s+(on|off)/i,description:'You still take damage, but your health never drops below 1.'}),
 T('notarget',{name:'Invisible to Enemies',category:'Player',kind:'toggle',cmd:'notarget',state:/notarget\s+(on|off)/i,description:'Enemies do not notice or attack you.'}),
 T('noclip',{name:'Fly Through Walls',category:'Movement',kind:'toggle',cmd:'noclip',state:/noclip\s+(on|off)/i,description:'Fly freely through walls and floors. Look where you want to go and move.'}),
 T('aux',{name:'Unlimited Sprint & Flashlight',category:'Player',kind:'cvar',cvar:'sv_infinite_aux_power',flag:true,description:'Sprinting, the flashlight and breathing under water never use suit power.'}),
 T('speed',{name:'Game Speed',category:'Game',kind:'cvar',cvar:'host_timescale',min:0.1,max:5,step:0.1,default:2,description:'Speeds up or slows down the whole game (1 = normal).'}),
 T('gravity',{name:'Gravity',category:'Movement',kind:'cvar',cvar:'sv_gravity',min:0,max:2000,step:10,default:200,description:'World gravity. Lower means higher jumps and slower falls (600 = normal).'}),
 T('sprint',{name:'Sprint Speed',category:'Movement',kind:'cvar',cvar:'hl2_sprintspeed',min:100,max:2000,step:10,default:640,description:'How fast you run while sprinting. Half-Life 2 only uses this once you have the HEV suit (320 = normal).'}),
 T('run',{name:'Run Speed',category:'Movement',kind:'cvar',cvar:'hl2_normspeed',min:100,max:2000,step:10,default:380,description:'Your normal running speed. Half-Life 2 only uses this once you have the HEV suit (190 = normal).'}),
 T('weapons',{name:'All Weapons & Ammo',category:'Weapons',kind:'action',cmd:'impulse 101',needs:'impulse',description:'Gives you every weapon with full ammo and charges your suit.'}),
 T('ammo',{name:'Refill Current Ammo',category:'Weapons',kind:'action',cmd:'givecurrentammo',needs:'givecurrentammo',description:'Fills the ammo of the weapon in your hands.'}),
 T('health',{name:'Refill Health',category:'Player',kind:'action',cmd:'ent_fire !player sethealth 100',needs:'ent_fire',description:'Sets your health back to 100.'})
];
const TRICK=Object.fromEntries(TRICKS.map(t=>[t.key,t]));
// ---- the game's own settings (console values), for Improve with AI and Ask for a trick (0.10.737) ----
// "cvarlist" lists every console value with its number; only plain names that exist in the running game are ever used,
// settings that change files, the network, the screen, sound or the console itself are never offered.
const CVAR=/^[a-z][a-z0-9_]{1,62}$/;
const CVAR_BAD=/^(sv_cheats|sv_lan|sv_password|sv_region|sv_logfile|sv_downloadurl|sv_allowupload|sv_allowdownload|con_|rcon|net_|mat_|r_|snd_|voice_|joy_|hud_|vgui|developer|fps_max|host_(?!timescale$)|sys_|engine_|cmd|exec|alias|bind|cfg|vprof|demo|replay|tv_|password|name$|motd|steam|cam_|m_|sensitivity|ui_|gameui|cc_|closecaption|gl_|fog_|dsp_|in_|xbox|joystick|think_limit|log|cl_|mp_|bot_|nav_|ai_debug|ai_show|showfps|crosshair|viewmodel_fov|cs_|achievement|gamepad|sv_unlockedchapters|save_|autosave|map_|skill$|mem_|datacache|filesystem|threadpool|phonemes|commentary|sv_skyname|sv_maxreplay|lservercfgfile|servercfgfile|banid|writeid|writeip|sv_rcon|sv_contact|hostname|hostport|ip$|port$)/;
const cvarOk=n=>CVAR.test(String(n||''))&&!CVAR_BAD.test(String(n));
// cvarlist line: "name   : value   : , "sv", "cheat"   : description"
function parseCvarlist(text){const out=[];for(const l of String(text||'').split(/\r?\n/)){const m=/^([a-z][a-z0-9_]{1,62})\s+:\s+(\S+)\s+:([^:]*):\s?(.*)$/.exec(l);if(!m||m[2]==='cmd')continue;const v=Number(m[2]);if(!Number.isFinite(v)||Math.abs(v)>1e9)continue;out.push({name:m[1],value:v,flags:m[3].replace(/[\s",]+/g,' ').trim(),desc:m[4].replace(/[\u0000-\u001f<>]/g,'').trim().slice(0,120)})}return out}
const WANT_CV=/(^sk_|plr|player|health|armou?r|damage|dmg|ammo|speed|jump|gravity|friction|accelerate|physcannon|weapon|suit|aux|regen|max|clip|charge|battery|power|stamina|timescale|grenade|rpg|crossbow|shotgun|pistol|smg|ar2|crowbar|magnum|357|flashlight|oxygen|drown|fall|zoom|throw|mass|force|hp$)/i;
const NOT_CV=/(debug|show|draw|print|spew|test|dev|visual|vis_|_vis|ent_|trace|log|dump|stat|profile|budget|bench|record|overlay|sound|music|volume|color|colour|alpha|fade|_hud|font|text|menu)/i;
function cvarRows(text,all){const rows=parseCvarlist(text).filter(r=>cvarOk(r.name));const score=r=>(/\bsv\b/.test(r.flags)?3:0)+(/cheat/.test(r.flags)?1:0)+(/^sk_/.test(r.name)?4:0)+(/plr|player|suit|hl2_|max_|_max|regen|charger|battery/.test(r.name)?4:0)+(r.value!==0?1:0)+(WANT_CV.test(r.name)?3:0)-(NOT_CV.test(r.name)?6:0)+(r.desc?1:0);
 return rows.filter(r=>score(r)>0).sort((a,b)=>score(b)-score(a)).slice(0,all?900:200).map(r=>({path:'cv:'+r.name,value:r.value,label:r.name+(r.desc?' ('+r.desc+')':''),node:'console'}))}
const words=s=>String(s).replace(/^sk_/,'').replace(/_/g,' ').replace(/\b(plr)\b/g,'player').replace(/\b(dmg)\b/g,'damage').replace(/\b\w/g,c=>c.toUpperCase()).trim();
function cvarOption(name,value,given,seen,names){const v=Number(value)||0,flag=/^(sv_infinite|infinite_|unlimited|no_)/.test(name)&&(v===0||v===1);let id=('cv-'+name.replace(/_/g,'-')).slice(0,60);while(seen.has(id))id=id.slice(0,56)+'-'+seen.size;seen.add(id);
 let nm=(given||words(name)).slice(0,40),k=2;while(names.has(nm))nm=(given||words(name)).slice(0,36)+' ('+(k++)+')';names.add(nm);
 const base={id,name:nm,category:'Game',implementation:'source-live-v1',src:{cvar:name},normal:v,allowUntested:true};
 if(flag)return {...base,type:'toggle',min:0,max:1,step:1,default:1,src:{cvar:name,flag:true}};
 const int=Number.isInteger(v);return {...base,type:'number',min:Math.min(0,v),max:Math.max(int?Math.ceil(Math.abs(v)*10):Math.abs(v)*10,int?100:10),step:int?1:0.1,default:v===0?(int?1:1):(int?Math.round(v*2):Math.round(v*20)/10)}}
function aiOption(c,pk,seen,names){const name=String(c?.path||'').replace(/^cv:/,'');if(!cvarOk(name))throw Error('Not a game setting');const given=String(pk?.name||'').replace(/[\u0000-\u001f<>]/g,'').trim().slice(0,40)||null;
 const o=cvarOption(name,c.value,given,seen,names);const desc=String(pk?.description||'').replace(/[\u0000-\u001f<>]/g,'').trim().slice(0,160)||'Changes the game’s own “'+name+'” setting while the trick is on.';
 return {...o,category:['Player','Inventory','Game','World','Combat','Movement','Weapons'].includes(pk?.category)?pk.category:o.category,description:desc+' Uses the game’s own cheat setting (sv_cheats), so Steam achievements pause until the game restarts.',aiPicked:true}}
// the same setting as a built-in trick or an AI trick counts once
const keyOf=o=>{const s=o?.src;if(!s)return '';if(s.cvar)return 'cv:'+s.cvar;const tr=trickOf(s);return tr?(tr.cvar?'cv:'+tr.cvar:'k:'+tr.key):''};

// ---- the game ----
const isFile=p=>{try{return fs.statSync(p).isFile()}catch{return false}};
function mods(install){let list=[];try{list=fs.readdirSync(install,{withFileTypes:true})}catch{return []}
 return list.filter(e=>e.isDirectory()&&isFile(path.join(install,e.name,'gameinfo.txt'))).map(e=>{const dir=path.join(install,e.name);let info='';try{info=fs.readFileSync(path.join(dir,'gameinfo.txt'),'latin1').slice(0,20000)}catch{}
  return {name:e.name,dir,code:isFile(path.join(dir,'bin','server.dll'))||isFile(path.join(dir,'bin','client.dll')),mp:MP_MODS.test(e.name)||/\btype\s+"?multiplayer_only"?/i.test(info)}})}
function engineOf(install){const p=path.join(install,'bin','engine.dll');if(isFile(p))return p;const x=path.join(install,'bin','x64','engine.dll');return isFile(x)?x:null}
const textOf=f=>{try{return fs.readFileSync(f).toString('latin1')}catch{return ''}};
function machine(file){try{const b=Buffer.alloc(4096);const fd=fs.openSync(file,'r');try{fs.readSync(fd,b,0,4096,0)}finally{fs.closeSync(fd)}if(b.readUInt16LE(0)!==0x5a4d)return null;const pe=b.readUInt32LE(0x3c);return pe<4000?b.readUInt16LE(pe+4):null}catch{return null}}
// the launcher program next to bin/ with the engine's bitness (hl2.exe, portal.exe ...)
function gameExecutable(install){const eng=engineOf(install);if(!eng)return null;const m=machine(eng);let list=[];try{list=fs.readdirSync(install)}catch{}
 const exes=list.filter(n=>/\.exe$/i.test(n)&&!/^(unins|uninstall|crash|setup|vcredist|dxsetup|steam|srcds|hlds)/i.test(n)&&machine(path.join(install,n))===m);
 exes.sort((a,b)=>(/^(hl2|portal|hl)\b/i.test(b)?1:0)-(/^(hl2|portal|hl)\b/i.test(a)?1:0));return exes[0]?{exe:exes[0],engine:path.relative(install,eng).split(path.sep).join('/')}:null}
function isSource(install){const g=gameExecutable(install);if(!g)return false;const t=textOf(path.join(install,g.engine));return t.includes('Cbuf_AddText: buffer overflow')}
function bridgeReady(){try{const sha=fs.readFileSync(BRIDGE+'.sha256','utf8').trim();return crypto.createHash('sha256').update(fs.readFileSync(BRIDGE)).digest('hex')===sha}catch{return false}}
function supported(install){if(process.platform!=='win32')return {ok:false,reason:'Source tricks need Windows'};const g=gameExecutable(install);if(!g)return {ok:false,reason:'Not a Source engine game'};
 const et=textOf(path.join(install,g.engine));if(!et.includes('Cbuf_AddText: buffer overflow'))return {ok:false,reason:'This Source engine version has no console CheeseDigg knows'};
 const ms=mods(install).filter(m=>m.code);if(!ms.length)return {ok:false,reason:'No game folder with game code was found'};if(ms.every(m=>m.mp))return {ok:false,reason:'This is a multiplayer game. CheeseDigg only works in single-player games'};
 if(!bridgeReady())return {ok:false,reason:'The Source helper is not built yet. Run: npm run build -- source'};return {ok:true,exe:g.exe,engine:g.engine,mods:ms.filter(m=>!m.mp).map(m=>m.name)}}
// the tricks this game has: their commands appear in the engine or the game code
function tricksFor(install){const g=gameExecutable(install);if(!g)return [];let all=textOf(path.join(install,g.engine));for(const m of mods(install).filter(m=>m.code&&!m.mp))for(const f of ['server.dll','client.dll'])all+=textOf(path.join(m.dir,'bin',f));
 const has=w=>all.includes('\0'+w+'\0');return TRICKS.filter(t=>has(t.cvar||t.needs||t.cmd))}
function optionFor(t){const o={id:'src-'+t.key,name:t.name,category:t.category,description:t.description+' Uses the game’s own cheat setting (sv_cheats), so Steam achievements pause until the game restarts.',implementation:'source-live-v1',src:{key:t.key},allowUntested:true};
 if(t.kind==='cvar'&&!t.flag)return {...o,type:'number',min:t.min,max:t.max,step:t.step,default:t.default};
 if(t.kind==='action')return {...o,type:'toggle',min:0,max:1,step:1,default:1,research:{kind:'action'}};return {...o,type:'toggle',min:0,max:1,step:1,default:1}}
function optionsFor(install,existing=[]){const have=new Set(existing.map(o=>o.src?.key));return tricksFor(install).filter(t=>!have.has(t.key)).map(optionFor)}
const slotFor=o=>{if(!o||o.implementation!=='source-live-v1'||!OPT.test(o.id||''))return null;const lim={min:Number.isFinite(Number(o.min))?Number(o.min):0,max:Number.isFinite(Number(o.max))?Number(o.max):1};if(TRICK[o.src?.key])return {id:o.id,key:o.src.key,...lim};if(cvarOk(o.src?.cvar))return {id:o.id,key:'cv:'+o.src.cvar,cvar:o.src.cvar,flag:o.src.flag===true,...lim};return null};
// built-in trick, or a game setting picked by the AI
const trickOf=s=>TRICK[s.key]||(s.cvar&&cvarOk(s.cvar)?{key:'cv:'+s.cvar,kind:'cvar',cvar:s.cvar,flag:!!s.flag,name:s.cvar}:null);
const kindOfKey=k=>TRICK[k]?.kind||(/^cv:/.test(k)&&cvarOk(k.slice(3))?'cvar':null);
function pruneOptions(options){const seen=new Set();return options.filter(o=>{if(o?.implementation==='source-live-v1'&&!slotFor(o))return false;const k=keyOf(o);if(!k)return true;if(seen.has(k))return false;seen.add(k);return true})}
function profileFor(definition,installed){if(!installed?.installed||!installed.executable)throw Error('Install the game first.');const install=installed.install||path.dirname(installed.executable);const g=gameExecutable(install);if(!g)throw Error('Not a Source engine game');
 return {executable:installed.executable,install,engine:path.join(install,g.engine),name:String(definition.name||'the game').slice(0,120),appId:/^\d{1,10}$/.test(String(definition.steamAppId||''))?String(definition.steamAppId):'',slots:(definition.options||[]).map(slotFor).filter(Boolean).slice(0,120)}}

// ---- talking to the game ----
function procsOf(exe){return new Promise(res=>{if(process.platform!=='win32')return res([]);const want=path.resolve(exe).toLowerCase(),name=path.basename(exe,path.extname(exe)).replace(/'/g,'');if(/[$`'"\u2018-\u201f\r\n\0]/.test(name)||!name)return res([]);/* 2026-12-15 security review: the name goes into a PowerShell command, so names with $, backticks or any quote are skipped */
 execFile(require('../lib/system.cjs').powershell,['-NoProfile','-Command',"Get-CimInstance Win32_Process -Filter \"Name='"+name+".exe'\" | ForEach-Object { $_.ProcessId.ToString() + '|' + $_.ExecutablePath + '|' + $_.CommandLine }"],{windowsHide:true,timeout:15000},(e,out)=>{if(e)return res([]);
  const r=[];for(const l of String(out).split(/\r?\n/)){const [id,p,...cl]=l.split('|');if(p&&path.resolve(p.trim()).toLowerCase()===want)r.push({pid:Number(id),cmd:cl.join('|')})}res(r)})})}
const modOf=cmd=>{const m=/-game\s+("([^"]+)"|(\S+))/i.exec(cmd||'');return m?(m[2]||m[3]):'hl2'};
function createSourceAdapter({label='Game',spawnProcess=spawn,findProcs=procsOf,startGame=null,waitMs=150000,sleep=ms=>new Promise(r=>setTimeout(r,ms))}={}){
 let photo=null,child=null,pending=[],slots=[],profile=null,gamePid=null,logFile=null,logPos=0,state={},values={},cheats0=null,paused=false,flash={},chain=Promise.resolve();
 function startBridge(){if(child)return;if(!bridgeReady())throw Error('The Source helper is not built yet. Run: npm run build -- source');const c=spawnProcess(BRIDGE,[],{windowsHide:true,stdio:['pipe','pipe','pipe']});child=c;c.stderr?.resume();
  readline.createInterface({input:c.stdout}).on('line',line=>{if(child!==c)return;const p=pending.shift();if(!p)return;clearTimeout(p.timer);/^ok\b/.test(line)?p.resolve(line.slice(2).trim()):p.reject(Error(line.replace(/^err\s*/,'')||'Request failed'))});
  const gone=()=>{if(child!==c)return;child=null;for(const p of pending.splice(0)){clearTimeout(p.timer);p.reject(Error(label+' trainer closed'))}};c.on('error',gone);c.on('exit',gone);c.stdin.on('error',()=>{})}
 function send(line,timeoutMs=8000){return new Promise((resolve,reject)=>{if(!child)return reject(Error('Turn on the '+label+' trainer first'));const p={resolve,reject,timer:setTimeout(()=>{const i=pending.indexOf(p);if(i>=0){pending.splice(i,1);reject(Error(label+' did not answer in time'))}},timeoutMs)};pending.push(p);child.stdin.write(line+'\n')})}
 const cmd=c=>send('cmd '+c);
 // new console text since the last read (the game appends to its log)
 function readNew(){if(!logFile)return '';try{const st=fs.statSync(logFile);if(st.size<logPos)logPos=0;if(st.size===logPos)return '';const fd=fs.openSync(logFile,'r');try{const n=Math.min(st.size-logPos,1<<20),b=Buffer.alloc(n);fs.readSync(fd,b,0,n,logPos);logPos+=n;return b.toString('latin1')}finally{fs.closeSync(fd)}}catch{return ''}}
 async function ask(c,re,ms=2000){readNew();await cmd(c);const until=Date.now()+ms;let txt='';while(Date.now()<until){await sleep(120);txt+=readNew();const m=re.exec(txt);if(m)return {m,txt};if(/Can't use cheat command|not connected|requires a map|unknown command/i.test(txt))return {m:null,txt}}return {m:null,txt}}
 const cvarRe=n=>new RegExp('"'+n+'" = "([^"]*)"');
 async function cvar(n){const r=await ask(n,cvarRe(n));const v=r.m?Number(r.m[1]):NaN;return Number.isFinite(v)?v:null}
 async function findLog(install){for(let k=0;k<20;k++){let best=null;for(const e of fs.readdirSync(install,{withFileTypes:true})){if(!e.isDirectory())continue;const f=path.join(install,e.name,LOG);try{const st=fs.statSync(f);if(!best||st.mtimeMs>best.t)best={f,t:st.mtimeMs}}catch{}}if(best&&Date.now()-best.t<15000)return best.f;await cmd('echo cheesedigg');await sleep(250)}return null}
 const memoFile=()=>gamePid?path.join(os.tmpdir(),'cheesedigg-source-'+gamePid+'.json'):null;
 function saveMemo(){const f=memoFile();if(!f)return;const orig={},on=[];for(const k of Object.keys(state)){const kd=kindOfKey(k);if(kd==='cvar'&&Number.isFinite(state[k]))orig[k]=state[k];if(kd==='toggle'&&state[k]===true)on.push(k)}
  try{if(cheats0===null&&!on.length&&!Object.keys(orig).length&&!photo)fs.unlinkSync(f);else fs.writeFileSync(f,JSON.stringify({cheats0,orig,on,photo}))}catch{}}
 function loadMemo(){const f=memoFile();if(!f)return;let m;try{m=JSON.parse(fs.readFileSync(f,'utf8'))}catch{return}if(Number.isFinite(m?.cheats0))cheats0=m.cheats0;for(const [k,v] of Object.entries(m?.orig||{}))if(kindOfKey(k)==='cvar'&&Number.isFinite(v))state[k]=v;for(const k of (Array.isArray(m?.on)?m.on:[]))if(kindOfKey(k)==='toggle')state[k]=true;if(m?.photo&&Array.isArray(m.photo.pos)&&m.photo.pos.length===6&&m.photo.pos.every(Number.isFinite))photo={pos:m.photo.pos,hud:Number.isFinite(m.photo.hud)?m.photo.hud:1,vm:Number.isFinite(m.photo.vm)?m.photo.vm:1,phys:Number.isFinite(m.photo.phys)?m.photo.phys:1,ai:m.photo.ai===true,flags:m.photo.flags&&typeof m.photo.flags==='object'?m.photo.flags:{}}}
 async function ensureCheats(){const mp=await ask('host_map',cvarRe('host_map'),1500);if(mp.m&&/^mp_/i.test(mp.m[1]))throw Error(label+' is in a co-op or multiplayer map. CheeseDigg only works in single-player.');if(cheats0===null){const v=await cvar('sv_cheats');cheats0=v===null?0:v;saveMemo()}await cmd('sv_cheats 1')}
 const launch=startGame||(pr=>{if(pr.appId){const c=spawn(require('../lib/system.cjs').cmd,['/c','start','','steam://rungameid/'+pr.appId],{detached:true,stdio:'ignore',windowsHide:true});c.on('error',()=>{});c.unref();return}const c=spawn(pr.executable,[],{cwd:path.dirname(pr.executable),detached:true,stdio:'ignore'});c.on('error',()=>{});c.unref()});
 const fill=()=>{const out={};const now=Date.now();for(const s of slots){const t=trickOf(s);if(t.kind==='action')out[s.id]=flash[s.id]>now?1:0;else if(t.kind==='toggle')out[s.id]=state[s.key]?1:0;else out[s.id]=Number.isFinite(values[s.key])?values[s.key]:MISSING}
  /* the panels read the current number of a trick that is on from controls (presence = on) */const controls={};for(const s of slots){const t=trickOf(s);if(t.kind==='action'?flash[s.id]>now:t.kind==='toggle'?state[s.key]:(t.flag?values[s.key]===1:Number.isFinite(state[s.key])))controls[s.id]=out[s.id]===MISSING?1:out[s.id]}
  return {connected:!!child,loaded:true,pid:gamePid||undefined,paused:false,focused:true,controls,values:out}};
 async function connect(pr){startBridge();let ps=await findProcs(pr.executable);if(!ps.length){launch(pr);const until=Date.now()+waitMs;while(Date.now()<until&&!(ps=await findProcs(pr.executable)).length)await sleep(1500);if(!ps.length)throw Error(label+' did not start. Start it yourself, then try again.')}
  const mod=modOf(ps[0].cmd);if(MP_MODS.test(mod))throw Error(label+' is running a multiplayer game ('+mod+'). CheeseDigg only works in single-player games.');
  gamePid=ps[0].pid;const until=Date.now()+waitMs;let last;
  while(Date.now()<until){try{await send('attach '+gamePid+' '+pr.engine,20000);break}catch(e){last=e;if(/not supported|differs|does not match|no console/i.test(e.message))throw e;if(!(await findProcs(pr.executable)).length)throw Error(label+' closed.')}await sleep(2500)}
  if(Date.now()>=until)throw Error(label+' did not get ready in time'+(last?': '+last.message:''));
  /* 2026-12-10: a game CheeseDigg just started is still loading and runs console commands only once its main loop starts: keep asking up to 90 s while it runs */{const until2=Date.now()+90000;logFile=null;while(!logFile){await cmd('con_logfile '+LOG);logFile=await findLog(pr.install);if(logFile)break;if(Date.now()>until2||!(await findProcs(pr.executable)).length)throw Error(label+' did not answer through its console. Wait until the game shows its main menu, then try again.')}}logPos=0;try{logPos=fs.statSync(logFile).size}catch{}
  for(const s of slots){const t=trickOf(s);if(t.kind==='cvar'){const v=await cvar(t.cvar);if(v!==null){values[t.key]=v}}}}
 async function setToggle(t,on){for(let k=0;k<2;k++){const r=await ask(t.cmd,t.state);if(!r.m){if(/Can't use cheat command/i.test(r.txt))throw Error('The game refused the cheat setting');throw Error('Load into the game first (start or continue a level), then try again')}state[t.key]=/on/i.test(r.m[1]);saveMemo();if(state[t.key]===on)return}throw Error('The game did not switch '+t.name)}
 async function control(s,enabled,value){const t=trickOf(s);
  if(t.kind==='action'){if(!enabled)return;await ensureCheats();await cmd(t.cmd);flash[s.id]=Date.now()+2500;return}
  if(t.kind==='toggle'){if(enabled)await ensureCheats();await setToggle(t,enabled);return}
  // console value: remember the game's own number the first time, set ours, read it back
  if(enabled){if(!Number.isFinite(state[t.key])){const v=await cvar(t.cvar);if(v===null)throw Error(TRICK[t.key]?'Load into the game first, then try again':'The game does not have the setting “'+t.cvar+'” right now. Load into the game first, then try again');state[t.key]=v;saveMemo()}await ensureCheats();const want=t.flag?1:Math.min(s.max,Math.max(s.min,Number(value)));if(!Number.isFinite(want))throw Error('Choose a value');await cmd(t.cvar+' '+want)}
  else{if(!Number.isFinite(state[t.key]))return;await cmd(t.cvar+' '+state[t.key]);delete state[t.key];saveMemo()}
  const v=await cvar(t.cvar);if(v!==null)values[t.key]=v}
 async function restore(){try{await photoOff()}catch{}for(const s of slots){try{await control(s,false)}catch{}}if(paused){try{await cmd('unpause')}catch{}paused=false}if(cheats0!==null){try{await cmd('sv_cheats '+cheats0)}catch{}cheats0=null}saveMemo()}
 /* 0.10.737 photo mode: fly with the engine's own noclip while the world stands still (AI and physics frozen), HUD and
    weapon hidden; leaving puts everything back, you included, where you stood */
 const POS=/setpos\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+);setang\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)/i;
 async function placeAt(x,y,z){await cmd('setpos '+[x,y,z].map(n=>n.toFixed(2)).join(' '));await sleep(350);const r=await ask('getpos',POS);const dz=r.m?Number(r.m[3])-z:0;if(Math.abs(dz)>2&&Math.abs(dz)<200)await cmd('setpos '+[x,y,z-dz].map(n=>n.toFixed(2)).join(' '))}
 async function photoOn(){if(photo)return;const r=await ask('getpos',POS);if(!r.m)throw Error('Load into the game first');await ensureCheats();
  const ph={pos:r.m.slice(1,7).map(Number),hud:await cvar('cl_drawhud'),vm:await cvar('r_drawviewmodel'),phys:await cvar('phys_timescale'),ai:false,flags:{}};if(ph.hud===null)ph.hud=1;if(ph.vm===null)ph.vm=1;if(ph.phys===null)ph.phys=1;
  photo=ph;saveMemo();for(const k of ['noclip','notarget','god']){ph.flags[k]=!!state[k];if(!state[k])await setToggle(TRICK[k],true)}
  await cmd('cl_drawhud 0');await cmd('r_drawviewmodel 0');await cmd('phys_timescale 0');await cmd('ai_disable');ph.ai=true;saveMemo()}
 async function photoOff(){const ph=photo;if(!ph)return;if(ph.ai)await cmd('ai_disable');await cmd('phys_timescale '+ph.phys);await cmd('r_drawviewmodel '+ph.vm);await cmd('cl_drawhud '+ph.hud);
  for(const k of ['god','notarget','noclip'])if(ph.flags[k]===false&&state[k]){try{await setToggle(TRICK[k],false)}catch{}}
  await placeAt(ph.pos[0],ph.pos[1],ph.pos[2]);await cmd('setang '+ph.pos.slice(3).map(n=>n.toFixed(2)).join(' '));photo=null;saveMemo()}
 function handle(action,value){const task=chain.catch(()=>{}).then(async()=>{
  if(action==='attach'){if(!value||!Array.isArray(value.slots))throw Error('Missing game profile');profile=value;slots=value.slots.filter(s=>s&&OPT.test(s.id)&&trickOf(s));
   if(child&&logFile&&gamePid&&await send('alive').then(()=>true,()=>false)&&(await findProcs(value.executable)).some(x=>x.pid===gamePid)){for(const s of slots){const tr=trickOf(s);if(tr.kind==='cvar'&&!Number.isFinite(values[tr.key])){const v=await cvar(tr.cvar);if(v!==null)values[tr.key]=v}}return fill()}
   state={};values={};flash={};cheats0=null;await connect(value);loadMemo();return fill()}
  if(!child&&action==='detach')return {controls:{}};
  if(!child)throw Error('Turn on the '+label+' trainer first');
  if(action==='status'){const ok=await send('alive').then(()=>true,()=>false);if(!ok)throw Error(label+' closed.');return fill()}
  if(action==='discover'){const opts=optionsFor(profile.install,value?.existing||[]);for(const o of opts){const s=slotFor(o);if(s&&!slots.some(x=>x.key===s.key)){slots.push(s);const t=trickOf(s);if(t.kind==='cvar'){const v=await cvar(t.cvar);if(v!==null)values[t.key]=v}}}return opts}
  if(action==='scan'||action==='scan-all'){readNew();await cmd('cvarlist');const until=Date.now()+8000;let txt='';while(Date.now()<until){await sleep(200);txt+=readNew();if(/total convars\/concommands/i.test(txt))break}return cvarRows(txt,action==='scan-all')}
  if(action==='control'){const s=slots.find(x=>x.id===value?.id);if(!s)throw Error('Unknown trick');await control(s,value.enabled===true,value.value);return fill()}
  if(action==='pause'){const want=value?.paused===true||value?.on===true;await cmd(want?'setpause':'unpause');paused=want;return {paused:want,ours:want}}
  if(action==='position'){const r=await ask('getpos',/setpos\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)/i);if(!r.m)throw Error('Load into the game first');const mp=await ask('host_map',cvarRe('host_map'));return {x:Number(r.m[1]),y:Number(r.m[2]),z:Number(r.m[3]),dims:3,scene:mp.m?String(mp.m[1]).replace(/\.bsp$/i,'').slice(0,80):'world'}}
  if(action==='teleport'){const p=['x','y','z'].map(k=>Number(value?.[k]));if(!p.every(n=>Number.isFinite(n)&&Math.abs(n)<1e6))throw Error('Bad position');await ensureCheats();/* setpos counts from the player's eye height on some versions (Half-Life 2 lands 64 units too high): placeAt measures once and corrects */await placeAt(p[0],p[1],p[2]);return {ok:true}}
  if(action==='photo'){if(value?.on===true){await photoOn();return {photo:true}}await photoOff();return {photo:false}}
  if(action==='restore'){await restore();return fill()}
  if(action==='detach'){try{await restore()}catch{}try{await cmd('con_logfile ""')}catch{}const f=logFile;try{child.stdin.end()}catch{}child=null;logFile=null;if(f)setTimeout(()=>{try{fs.unlinkSync(f)}catch{}},1500);return {controls:{}}}
  throw Error('Unknown trainer request')});chain=task;return task}
 async function stop(){if(child)await handle('detach').catch(()=>{})}
 return {handle,stop}}
function moduleFor(id){return {id,generic:true,actions:{},createAdapter:l=>createSourceAdapter({label:l||'Game'}),prepareAttach:(definition,installed)=>profileFor(definition,installed)}}
module.exports={parseCvarlist,cvarRows,cvarOk,aiOption,keyOf,TRICKS,TRICK,BRIDGE,MP_MODS,mods,gameExecutable,isSource,supported,bridgeReady,tricksFor,optionFor,optionsFor,slotFor,pruneOptions,profileFor,createSourceAdapter,moduleFor,modOf};
