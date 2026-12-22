// The trick-picking rules for engine/gamemaker-live.cjs: which scanned values make good tricks.
'use strict';
// GameMaker live trainer (adapter "gamemaker-live"), for 32-bit GameMaker games (YYC or VM).
// CheeseDigg starts the game through its small launcher (trainer-runtime/gamemaker/x86/CheeseDiggLauncher.exe), which loads
// YYToolkit Legacy (0BSD) into the game. YYToolkit then loads CheeseDigg's bridge plugin from <game>\autoexec. The plugin
// opens a local-only connection that needs a secret token and runs a fixed set of commands on the game's main thread:
// read/write numeric global variables and numeric variables of an object's first instance (for example the player).
// It only changes variables that already exist. Two files stay in the game folder while the player has this build:
// autoexec\CheeseDigg.dll and autoexec\CheeseDigg.token. They are removed when the build is deleted. The game's program,
// data and saves are never changed. Freezing = the value is written again several times a second while the cheat is on.
const {spawn,execFile}=require('node:child_process'),path=require('node:path'),fs=require('node:fs'),net=require('node:net'),crypto=require('node:crypto'),os=require('node:os');
const OPT=/^[a-z0-9][a-z0-9-]{0,63}$/,NAME=/^[A-Za-z_][A-Za-z0-9_]{0,63}$/,TARGET=/^(?:g:([A-Za-z_][A-Za-z0-9_]{0,63})|o:([A-Za-z_][A-Za-z0-9_]{0,63})\.([A-Za-z_][A-Za-z0-9_]{0,63}))$/;
const DIR='autoexec',DLL='CheeseDigg.dll',TOKEN='CheeseDigg.token',DEBUG='CheeseDigg.debug',FREEZE_MS=250,MISSING=-99999;
const RUNTIME=path.join(__dirname,'..','trainer-runtime','gamemaker','x86').replace('app.asar'+path.sep,'app.asar.unpacked'+path.sep);
const runtimeFile=n=>path.join(RUNTIME,n);
// 0.10.547-0.10.724 the private Developer build used YYToolkit v4 + Aurie (AGPL) for 64-bit games from <game>\mods\aurie. Replaced in
// 0.10.725 by the own bridge below; RUNTIME64/DIR64 stay only to clean up those old files.
const RUNTIME64=path.join(__dirname,'..','developer','runtime','gamemaker','x64').replace('app.asar'+path.sep,'app.asar.unpacked'+path.sep),DIR64=path.join('mods','aurie');
const kitFor=()=>({root:RUNTIME,dir:DIR,loader:'YYToolkit.dll',copy:[DLL]});
// 0.10.725 64-bit GameMaker games use CheeseDigg's OWN bridge (first-party, every edition): trainer-runtime/gamemaker/own/x64.
// It is loaded into the RUNNING game (no files in the game folder, no restart needed), finds the runner's built-in function
// table in memory and serves the same commands as the 32-bit plugin. Token: %TEMP%\cheesedigg-gm-<pid>.token, written first.
const OWN64=path.join(__dirname,'..','trainer-runtime','gamemaker','own','x64').replace('app.asar'+path.sep,'app.asar.unpacked'+path.sep);
const INJECT64=path.join(__dirname,'..','trainer-runtime','lua','x64','CheeseDiggInject.exe').replace('app.asar'+path.sep,'app.asar.unpacked'+path.sep);
let ownChecked=null;
// {dll} when the bridge file is there and matches the SHA-256 in current.txt, else null
function own64(){try{const [name,sha]=fs.readFileSync(path.join(OWN64,'current.txt'),'utf8').trim().split(/\s+/);if(!/^CheeseDiggGM-[0-9a-f]{8}\.dll$/.test(name||'')||!/^[0-9a-f]{64}$/.test(sha||''))return null;
 const dll=path.join(OWN64,name),st=fs.statSync(dll),key=dll+'|'+st.size+'|'+st.mtimeMs;if(ownChecked?.key===key)return ownChecked.ok?{dll}:null;
 const ok=crypto.createHash('sha256').update(fs.readFileSync(dll)).digest('hex')===sha;ownChecked={key,ok};return ok&&fs.existsSync(INJECT64)?{dll}:null}catch{return null}}
const runtime64Ready=()=>!!own64();
const machineOf=(install,exe)=>{try{return machine(path.isAbsolute(exe)?exe:path.join(install,exe))==='x64'?'x64':'x86'}catch{return 'x86'}};
const MONEY=/money|gold|cash|coin|credit|dollar|gem|wallet|funds|currency|bank|silver|crystal|soul|scrap|token/i;
const WORDS='money|gold|cash|coins?|credits?|dollars?|gems?|wallet|funds|currency|silver|crystals?|souls?|scrap|tokens?|materials?|health|hp|stamina|energy|mana|mp|ammo|bullets?|xp|exp|experience|level|lives|life|score|points?|strength|damage|dmg|attack|defen[cs]e|armou?r|oxygen|hunger|thirst|food|water|fuel|wood|stone|ore|iron|seeds?|potions?|bombs?|arrows?|skill|karma|reputation|luck|regen|crit|bank|hearts?|keys?|droids?|stars?|collect(ed|ibles?|ables?)?|treasures?|combo|secrets?';
const WORD_RE=new RegExp('(^|_)('+WORDS+')(_|$|\\d)','i');
// Display / bookkeeping copies of a value (hpLast, hpAlpha, energyDmg...), timers and engine plumbing
const BAD_RE=/(^|_)(lost|tax|spent|total|earned|accumulated|latest|sick|reduction|golfer|golf|record|best|highest|lifetime|stolen|owed|debt|refund|alpha|white|flash|last|prev|previous|old|draw|display|shown|lerp|smooth|anim\w*|timer|alarm|time|delay|cooldown|cd|blend|angle|scale|index|idx|id|ids|hash|color|colour|sprite|sound|sfx|font|surface|buffer|map|list|grid|array|offset|shake|tween|gain|mult|multiplier|rate|chance|cost|price|bonus|dmg|x|y|dir|direction|roll|stop|names?|match|frequency|period|amplitude|active|enabled|numbers|targeted|click|reset|controller|input|button|menu|ui|hud|debug|unlocked|seen|shown|tutorial|axis|pressed|released|held)(_|$)|^(f|g|mq|mt|scr|spr|snd|obj|rm|fnt)_|^key_/i;
// Built-in GameMaker instance variables: never cheats
const BUILTIN=new Set('x y xprevious yprevious xstart ystart hspeed vspeed speed direction friction gravity gravity_direction image_index image_speed image_xscale image_yscale image_angle image_alpha image_blend image_number image_single sprite_index sprite_width sprite_height sprite_xoffset sprite_yoffset mask_index depth layer visible solid persistent object_index id alarm bbox_left bbox_right bbox_top bbox_bottom path_index path_position path_positionprevious path_speed path_scale path_orientation path_endaction timeline_index timeline_running timeline_speed timeline_position timeline_loop in_sequence sequence_instance managed phy_active'.split(' '));
const PLAYER_OBJ=/player|hero|character|avatar|protag/i,NOT_PLAYER=/menu|button|ui|hud|camera|shadow|effect|particle|spawn|marker|controller|control|manager|tutorial|icon|ghost|dummy|preview/i;
const snake=n=>String(n).replace(/([a-z0-9])([A-Z])/g,'$1_$2').toLowerCase();
const wanted=n=>{const w=snake(n);return WORD_RE.test(w)&&!BAD_RE.test(w)&&!BUILTIN.has(n)};
// Per-frame timers on the player (plugin 3 holds them every frame): invincibility frames held up = no damage,
// action cooldowns and status timers held at 0 = no cooldown / shake it off. Display copies (flash, alpha...) never count.
const TIMER_SKIP=/(^|_)(alpha|flash|white|draw|display|shown|anim\w*|sprite|sound|sfx|max|base|default|start|init|initial|total|length|duration)(_|$)/i;
function timerKind(n){const w=snake(n);if(BUILTIN.has(n)||TIMER_SKIP.test(w))return null;
 if(/(^|_)(invul\w*|invinc\w*|iframes?|i_frames?|immun\w*|hurt_?(timer|cd|cooldown)|dmg_?(timer|cd|cooldown)|damage_?(timer|cd|cooldown))(_|$)/.test(w))return 'invul';
 if(/(^|_)(atk|attack|dodge|dash|roll|skill|ability|spell|shoot|shot|fire|swing|special|parry|block|jump)_(cd|cool_?down|cooldown|timer|delay|wait)(_|$)/.test(w)||/^(cd|cooldown)_(atk|attack|dodge|dash|roll|skill|ability|spell|shoot|fire|swing|special)$/.test(w))return 'cooldown';
 if(/^(stun|stunned|freeze|frozen|poison|poisoned|burn|burning|bleed|slow|slowed|confus\w*|knockback|knock)(_(timer|time|frames?|cd|left))?$/.test(w))return 'status';return null}
const friendly=n=>snake(n).split('_').filter(Boolean).map(w=>/^(hp|xp|mp)$/.test(w)?w.toUpperCase():w[0].toUpperCase()+w.slice(1)).join(' ');

// ---- The game: program file, bitness ----
function gameExecutable(install){return require('../../engine/gamemaker-save.cjs').gameExecutable(install)}
// PE machine of the game's program: 'x86', 'x64' or null
function machine(exe){let fd;try{fd=fs.openSync(exe,'r');const b=Buffer.alloc(4096);fs.readSync(fd,b,0,4096,0);if(b.toString('ascii',0,2)!=='MZ')return null;const pe=b.readUInt32LE(0x3c);if(pe+6>b.length||b.toString('ascii',pe,pe+4)!=='PE\0\0')return null;const m=b.readUInt16LE(pe+4);return m===0x14c?'x86':m===0x8664?'x64':null}catch{return null}finally{if(fd!==undefined)try{fs.closeSync(fd)}catch{}}}
function runtimeReady(){return ['CheeseDiggLauncher.exe','YYToolkit.dll',DLL].every(n=>fs.existsSync(runtimeFile(n)))}
// Can this game use the live trainer? {ok, reason}
function supported(install,exe){exe=exe||gameExecutable(install);if(!exe)return {ok:false,reason:'The game’s program file was not found'};if(process.platform!=='win32')return {ok:false,reason:'Live GameMaker cheats need Windows'};const m=machine(path.join(install,exe));
 if(m==='x64')return runtime64Ready()?{ok:true,exe,machine:m}:{ok:false,reason:'64-bit GameMaker games are not supported live yet'};if(m!=='x86')return {ok:false,reason:'Unknown program format'};if(!runtimeReady())return {ok:false,reason:'The 32-bit GameMaker helper is not built yet, see docs/BUILDING.md'};return {ok:true,exe,machine:m}}

// ---- Cheats ----
const targetOf=(node,name)=>node==='@global'?'g:'+name:'o:'+node+'.'+name;
// Game Speed: the special target "speed" (plugin 4 changes the game's frame rate by a factor, 1 = normal)
const SPEED='speed',SPEED_OPTION={id:'game-speed',name:'Game Speed',category:'World',type:'number',min:0.1,max:10,step:0.1,default:2,description:'Speeds the whole game up or slows it down (1 = normal speed).',implementation:'gamemaker-live-v1',gml:{cheat:SPEED},allowUntested:true};
const isTarget=c=>c===SPEED||TARGET.test(c);
function slotFor(o){if(!o||o.implementation!=='gamemaker-live-v1'||!OPT.test(o.id||''))return null;const c=String(o.gml?.cheat||'');if(c===SPEED)return {id:o.id,cheat:SPEED};const m=TARGET.exec(c);if(!m||BUILTIN.has(m[1]||m[3]))return null;return {id:o.id,cheat:c}}
// GameMaker games often turn a number into things on screen (one heart per HP, one droid per count, a level-up per level),
// so huge values crash them (99999 max HP = 99999 hearts drawn). Limits follow the game's own value: money can go high,
// other values up to 5x normal (3x for movement), at most 9999. Status timers (poison, burn, cooldowns...) default to 0.
const MOVE=/spd|speed|accel|velocity|jump|grav|dash/i,STATUS=/poison|burn|freez|stun|bleed|slow|curse|cooldown|^cd|cd$|invul|knock/i;
function safeRange(money,initial,name){if(money)return {min:0,max:99999999,step:1,default:99999};const n=Number(initial),base=Number.isFinite(n)?Math.abs(n):0,whole=!Number.isFinite(n)||Number.isInteger(n),k=MOVE.test(name)?3:5;
 const r2=v=>Math.round(v*100)/100,max=base>0?Math.min(9999,whole?Math.max(10,Math.ceil(base*k)):Math.max(1,r2(base*k))):10;
 const def=base>0?Math.min(max,whole?Math.max(1,Math.round(base*2)):r2(base*2)):(STATUS.test(name)?0:Math.min(max,5));
 return {min:0,max,step:whole?1:0.01,default:def,...(Number.isFinite(n)?{normal:n}:{})}}
// Older builds used much larger limits: bring a saved cheat back inside the safe range (names/descriptions untouched)
function safeOption(o){const m=TARGET.exec(o?.gml?.cheat||'');if(!m)return o;const name=m[1]||m[3];if(m[3]&&timerKind(name)==='invul')return {...o,min:0,max:Math.max(600,Math.min(Number(o.max)||0,9999)),default:Number(o.default)>0?Math.min(Number(o.default),9999):30};if(m[3]&&timerKind(name)){const nv=Number(o.normal),cap=Number.isFinite(nv)?Math.max(10,Math.min(9999,Math.ceil(Math.abs(nv)*5))):Math.min(Number(o.max)||10,9999);return {...o,min:0,max:Math.min(Number(o.max)||cap,cap),step:1,default:0}}const money=MONEY.test(name)||BIG.test(snake(name))||(o.category==='Inventory'&&o.max>=99999999);
 const r=safeRange(money,Number.isFinite(o.normal)?o.normal:(money?undefined:null),name);if(!money&&!Number.isFinite(o.normal))return {...o,max:Math.min(Number(o.max)||10,9999),default:Math.min(Number(o.default)||0,Math.min(Number(o.max)||10,9999))};return {...o,min:r.min,max:r.max,step:r.step,default:r.default}}
// Score-like counts start at 0 in a new game, so their own value says nothing about their size: money-size range for them too
const BIG=/(^|_)(score|points?|collect(ed|ibles?|ables?)?|kills?)(_|$|\d|[A-Z])/i;
function optionFor(c,seen,names){const {node,path:name}=c,money=MONEY.test(name)||BIG.test(snake(name));let label=friendly(name);if(names){let n=label,k=2;while(names.has(n))n=label+' ('+(k++)+')';names.add(n);label=n}
 let id=('set-'+(node==='@global'?'global-':node.toLowerCase().replace(/[^a-z0-9]+/g,'-')+'-')+snake(name).replace(/[^a-z0-9]+/g,'-')).replace(/-+$/,'').slice(0,60);while(seen.has(id))id=id.slice(0,56)+'-'+seen.size;seen.add(id);
 let range=safeRange(money,c.value,name);const tk=node!=='@global'&&timerKind(name);
 if(tk==='invul'){label=label.replace(/^.*$/,'Invincibility');range={min:0,max:600,step:1,default:30,...(Number.isFinite(Number(c.value))?{normal:Number(c.value)}:{})}}
 else if(tk){const what=friendly(name).replace(/\b(Cd|Cooldown|Cool Down|Timer|Time|Delay|Wait|Frames?|Left)\b/gi,'').replace(/\s+/g,' ').trim();label=(tk==='cooldown'?'No '+what+' Cooldown':'No '+what).replace(/\bAtk\b/,'Attack').replace(/\bDef\b/,'Defense');range={min:0,max:Math.max(10,Math.min(9999,Math.ceil(Math.abs(Number(c.value)||0)*5))),step:1,default:0,...(Number.isFinite(Number(c.value))?{normal:Number(c.value)}:{})}}
 if(tk&&names){names.delete(friendly(name));let n=label,k=2;while(names.has(n))n=label+' ('+(k++)+')';names.add(n);label=n}
 return {id,name:label,category:money?'Inventory':node==='@global'?'Game':'Player',type:'number',...range,description:'Sets “'+name+'” in the game'+(node==='@global'?' (a global value)':' (on “'+node+'”)')+' and keeps it there while the cheat is on.',implementation:'gamemaker-live-v1',gml:{cheat:targetOf(node,name)},allowUntested:true}}
function aiOption(c,pick,seen,names){const o=optionFor(c,seen,names);const n=String(pick.name||'').replace(/[\u0000-\u001f<>]/g,'').trim().slice(0,40);if(n&&!names.has(n)){names.delete(o.name);o.name=n;names.add(n)}return {...o,category:['Player','Movement','Inventory','World','Combat'].includes(pick.category)?pick.category:o.category,description:String(pick.description||o.description).slice(0,160),aiPicked:true}}
function optionsFor(vars,existing=[]){const seen=new Set(existing.map(o=>o.id)),have=new Set(existing.map(o=>o.gml?.cheat)),names=new Set(existing.map(o=>o.name)),out=[];
 for(const v of vars){const t=targetOf(v.node,v.path);if(have.has(t)||!TARGET.test(t))continue;have.add(t);out.push(optionFor(v,seen,names))}return out}
// The same stat stored twice with the words in another order ("maxHp" and "hpMax"): usually only one is really used.
// Keep the one that follows how that object names its other values ("energyMax", "levelMax" -> "hpMax").
const words=n=>snake(n).split('_').filter(Boolean);
const aliasKey=(node,name)=>node+'|'+words(name).slice().sort().join('_');
function styleOf(name){const w=words(name);if(w.length<2)return null;if(/^max|^min/.test(w[0]))return 'prefix';if(/^max|^min/.test(w[w.length-1]))return 'suffix';return null}
// items: [{node, name}]; returns the set of indexes to drop
function aliasDrops(items){const groups=new Map(),styles=new Map();items.forEach((v,i)=>{const k=aliasKey(v.node,v.name);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(i);const s=styleOf(v.name);if(s){const c=styles.get(v.node)||{prefix:0,suffix:0};c[s]++;styles.set(v.node,c)}});
 const drop=new Set();for(const idx of groups.values()){if(idx.length<2)continue;const c=styles.get(items[idx[0]].node)||{prefix:0,suffix:0};const want=c.suffix>=c.prefix?'suffix':'prefix';const keep=idx.find(i=>styleOf(items[i].name)===want)??idx[0];for(const i of idx)if(i!==keep)drop.add(i)}return drop}
function dedupeValues(list){const drop=aliasDrops(list.map(v=>({node:v.node,name:v.path})));return list.filter((v,i)=>!drop.has(i))}
// One cheat per value: exact duplicates of the same target go, and so do word-order copies of the same stat
function pruneOptions(options){const seen=new Set();const out=options.map(o=>o?.implementation==='gamemaker-live-v1'?safeOption(o):o).filter(o=>{const t=o?.gml?.cheat;if(!t)return true;if(seen.has(t))return false;seen.add(t);return true});
 const live=[];out.forEach((o,i)=>{const m=TARGET.exec(o?.gml?.cheat||'');if(m)live.push({i,node:m[1]?'@global':m[2],name:m[1]||m[3]})});const drop=aliasDrops(live);const gone=new Set([...drop].map(k=>live[k].i));return out.filter((o,i)=>!gone.has(i))}
function profileFor(definition,installed){if(!installed?.installed||!installed.executable)throw Error('Install the game before turning on its trainer.');const slots=(definition.options||[]).map(slotFor).filter(Boolean).slice(0,96);
 return {executable:installed.executable,install:installed.install||path.dirname(installed.executable),name:String(definition.name||'the game').slice(0,120),appId:/^\d{1,10}$/.test(String(definition.steamAppId||''))?String(definition.steamAppId):'',slots}}

// ---- Trainer files in the game folder ----
function readToken(install){for(const d of [DIR,DIR64])try{const t=fs.readFileSync(path.join(install,d,TOKEN),'utf8').trim();if(/^[0-9a-f]{48}$/.test(t))return t}catch{}return null}
function sameFile(a,b){try{const x=fs.statSync(a),y=fs.statSync(b);if(x.size!==y.size)return false;return crypto.createHash('sha256').update(fs.readFileSync(a)).digest('hex')===crypto.createHash('sha256').update(fs.readFileSync(b)).digest('hex')}catch{return false}}
// Puts the plugin + a token in <game>\autoexec. Keeps an existing token so a game started earlier still matches.
function placeBridge(install,m='x86'){const kit=kitFor(m),dir=path.join(install,kit.dir);fs.mkdirSync(dir,{recursive:true});for(const n of kit.copy){const to=path.join(dir,n),from=path.join(kit.root,n);if(!sameFile(from,to))fs.copyFileSync(from,to)}
 let token=null;try{const t=fs.readFileSync(path.join(dir,TOKEN),'utf8').trim();if(/^[0-9a-f]{48}$/.test(t))token=t}catch{}if(!token){token=crypto.randomBytes(24).toString('hex');fs.writeFileSync(path.join(dir,TOKEN),token)}return token}
function removeBridge(install){const dir=path.join(install,DIR);for(const n of [DLL,TOKEN,DEBUG])try{fs.unlinkSync(path.join(dir,n))}catch{}try{if(!fs.readdirSync(dir).length)fs.rmdirSync(dir)}catch{}try{fs.unlinkSync(path.join(install,'YYToolkit.log'))}catch{}
 // 64-bit: our files in mods\aurie (YYToolkit.dll only when it is our copy), the loader's logs, and the folders when empty
 const d64=path.join(install,DIR64);for(const n of [DLL,TOKEN,DEBUG])try{fs.unlinkSync(path.join(d64,n))}catch{}try{if(sameFile(path.join(RUNTIME64,'YYToolkit.dll'),path.join(d64,'YYToolkit.dll')))fs.unlinkSync(path.join(d64,'YYToolkit.dll'))}catch{}try{fs.unlinkSync(path.join(install,'aurie.log'))}catch{}
 for(const d of [d64,path.join(install,'mods','native'),path.join(install,'mods')])try{if(!fs.readdirSync(d).length)fs.rmdirSync(d)}catch{}}

// ---- Talking to the game ----
function processId(exe){return new Promise(res=>{if(process.platform!=='win32')return res(null);execFile(require('../../lib/system.cjs').tasklist,['/FI','IMAGENAME eq '+path.basename(exe),'/NH','/FO','CSV'],{windowsHide:true,timeout:8000},(e,out)=>{if(e)return res(null);const m=/^"([^"]+)","(\d+)"/m.exec(String(out));res(m&&m[1].toLowerCase()===path.basename(exe).toLowerCase()?Number(m[2]):null)})})}
function portFor(pid){try{const p=Number(fs.readFileSync(path.join(os.tmpdir(),'cheesedigg-bridge-'+pid+'.port'),'utf8').trim());return p>=47913&&p<47923?p:null}catch{return null}}
// 64-bit own bridge: what it reported ("ERR no-builtins" etc.), the token of this game process, starting it
function bridgeNote(pid){try{const s=fs.readFileSync(path.join(os.tmpdir(),'cheesedigg-bridge-'+pid+'.port'),'utf8').trim();return /^ERR /.test(s)?s:null}catch{return null}}
const ownTokenFile=pid=>path.join(os.tmpdir(),'cheesedigg-gm-'+pid+'.token');
function ownToken(pid){try{const t=fs.readFileSync(ownTokenFile(pid),'utf8').trim();return /^[0-9a-f]{48}$/.test(t)?t:null}catch{return null}}
function injectOwn(pid){return new Promise((res,rej)=>{const o=own64();if(!o)return rej(Error('The 64-bit GameMaker helper is not built yet. Run: npm run build -- gamemaker lua'));
 const token=crypto.randomBytes(24).toString('hex');fs.writeFileSync(ownTokenFile(pid),token);try{fs.unlinkSync(path.join(os.tmpdir(),'cheesedigg-bridge-'+pid+'.port'))}catch{}
 execFile(INJECT64,[String(pid),o.dll],{windowsHide:true,timeout:20000},(e,out,err)=>e?rej(Error('CheeseDigg could not attach to the game'+(String(err||out||'').trim()?': '+String(err||out).trim().split(/\r?\n/).pop():'.'))):res(token))})}
const OWN_ERR={'ERR no-builtins':'This GameMaker version is not supported live yet (its built-in functions were not found).','ERR no-window':'The game window did not appear in time.'};
// One request = one connection; the reply ends when the game closes the connection
function request(port,line,{connectImpl=p=>net.connect(p,'127.0.0.1'),timeoutMs=8000}={}){return new Promise((resolve,reject)=>{const s=connectImpl(port);let out='',done=false;const end=(e,v)=>{if(done)return;done=true;clearTimeout(t);try{s.destroy()}catch{}e?reject(e):resolve(v)};const t=setTimeout(()=>end(Error('The game did not answer in time')),timeoutMs);
 s.setEncoding?.('utf8');s.on('connect',()=>s.write(line+'\n'));s.on('data',d=>{out+=d;if(out.length>4*1024*1024)end(Error('Answer too large'))});s.on('end',()=>end(null,out));s.on('close',()=>end(null,out));s.on('error',e=>end(e))})}
const rows=text=>String(text).split(/\r?\n/).filter(Boolean).map(l=>l.split('\t'));
const num=(kind,value)=>['0','7','10','13'].includes(kind)?Number(value):null;

// The next connection (within a minute) may close a game that was started without its trainer and start it again.
let restartUntil=0;const restartNext=()=>{restartUntil=Date.now()+60000};
// taskkill without /F asks the game's windows to close (WM_CLOSE), the same as pressing X
function closeNormally(pid){return new Promise(res=>{if(process.platform!=='win32'||!(pid>0))return res();execFile(require('../../lib/system.cjs').taskkill,['/PID',String(pid)],{windowsHide:true,timeout:8000},()=>res())})}
function createGameMakerAdapter({label='Game',spawnProcess=spawn,findPid=processId,readPort=portFor,send=request,inject=injectOwn,ownTokenOf=ownToken,noteOf=bridgeNote,waitMs=120000,freezeMs=FREEZE_MS,timers={setInterval,clearInterval}}={}){
 let port=null,token=null,install=null,gamePid=null,slots=[],lastScan=[],freezer=null,chain=Promise.resolve(),canHold=true;const on={},saved={},recalc={};
 const ask=async line=>{if(!port)throw Error('Turn on the '+label+' trainer first');let r;try{r=await send(port,token+' '+line)}catch(e){port=null;stopFreeze();throw Error(label+' closed or stopped answering')}if(/^ERR auth/.test(r)){port=null;throw Error('The trainer files in the game folder changed. Close '+label+' and try again.')}if(/^ERR game busy/.test(r))throw Error(label+' is loading or paused. Try again in a moment.');return r};
 async function tryConnect(pid,tk){const p=readPort(pid);if(!p||!tk)return false;try{const r=await send(p,tk+' ping',{timeoutMs:4000});if(!/^(OK CheeseDigg-Legacy|ERR game busy)/.test(r))return false; /* busy = loading/paused, but the trainer is there */
   const m=/^OK CheeseDigg-Legacy \d+ \S+ (\d+)/.exec(r);port=p;token=tk;gamePid=m?Number(m[1]):Number(pid)||null;return true}catch{return false}}
 // 64-bit: start the game normally when it is not running, then load the own bridge into it (a game that is already running
 // simply gets it, no restart). The bridge reports a problem in its port file ("ERR ...").
 async function connect64(profile,exe){let pid=await findPid(exe);
  if(pid&&await tryConnect(pid,ownTokenOf(pid)))return;
  if(!pid){const env={...process.env};if(profile.appId)env.SteamAppId=env.SteamGameId=profile.appId;
   try{const c=spawnProcess(exe,[],{cwd:install,detached:true,stdio:'ignore',windowsHide:false,env});c.on?.('error',()=>{});c.unref?.()}catch(e){throw Error(label+' could not be started: '+e.message)}
   const until=Date.now()+waitMs;while(!pid&&Date.now()<until){await new Promise(r=>setTimeout(r,800));pid=await findPid(exe)}
   if(!pid)throw Error(label+' did not start in time.')}
  const tk=await inject(pid);const until=Date.now()+waitMs;
  while(Date.now()<until){await new Promise(r=>setTimeout(r,500));if(await tryConnect(pid,tk))return;const note=noteOf(pid);if(note)throw Error(OWN_ERR[note]||label+' could not be read live ('+note.slice(4)+').');
   if(!(await findPid(exe)))throw Error(label+' closed while CheeseDigg was connecting.')}
  throw Error(label+' did not connect in time. This GameMaker version may not be supported live. Close the game and try again.')}
 async function connect(profile){if(port)return;install=profile.install;const exe=profile.executable;
  if(machineOf(install,exe)==='x64')return connect64(profile,exe);
  let pid=await findPid(exe);
  if(pid&&await tryConnect(pid,readToken(install)))return;
  // 0.10.642 "Restart with Cheese": close the plain game the normal way (like its X button: the game can save), then start it below
  if(pid&&restartUntil>Date.now()){restartUntil=0;await closeNormally(pid);for(let t=0;t<12&&(pid=await findPid(exe));t++)await new Promise(r=>setTimeout(r,1000));
   if(pid)throw Error(label+' did not close. Close it yourself (it may be asking something), then try again.')}
  if(pid){if(profile.waitForClose)for(let t=0;t<15&&(pid=await findPid(exe));t++)await new Promise(r=>setTimeout(r,2000));
   if(pid)throw Error(profile.waitForClose?'Close '+label+' completely (check the taskbar and tray), then try again. The tool starts it with the trainer.':label+' was started without its trainer. Close the game, then try again.')}
  const m=machineOf(install,exe),kit=kitFor(m);const tk=placeBridge(install,m);
  const args=[exe,path.join(kit.root,kit.loader)];if(profile.appId)args.push(profile.appId);
  let launchOut='',launchExit=null;const c=spawnProcess(path.join(kit.root,'CheeseDiggLauncher.exe'),args,{cwd:install,windowsHide:true,stdio:['ignore','pipe','pipe']});c.stdout?.on('data',d=>{launchOut=(launchOut+d).slice(-2000)});c.on?.('exit',code=>{launchExit=code});c.on?.('error',e=>{launchExit=-1;launchOut+=e.message});
  const until=Date.now()+waitMs;
  while(Date.now()<until){await new Promise(r=>setTimeout(r,800));pid=await findPid(exe);if(pid&&await tryConnect(pid,tk))return;
   if(launchExit!==null&&launchExit!==0&&!pid)throw Error(label+' could not be started with its trainer'+(launchOut.trim()?': '+launchOut.trim().split(/\r?\n/).pop():'.'))}
  throw Error(label+' did not connect in time. This GameMaker version may not be supported live. Close the game and try again.')}
 async function readSpeed(){let r;try{r=await ask(SPEED)}catch(e){throw e}const m=/^speed\t([\d.eE+-]+)/.exec(r);return m?Number(m[1]):MISSING}
 async function read(){const targets=slots.filter(s=>s.cheat!==SPEED).map(s=>s.cheat);const values={};let found=false;
  for(const s of slots)if(s.cheat===SPEED)values[s.id]=await readSpeed();
  if(targets.length){const r=rows(await ask('read '+targets.join(' ')));const by=new Map(r.map(x=>[x[0],num(x[1],x[2])]));for(const s of slots){if(s.cheat===SPEED)continue;const v=by.get(s.cheat);values[s.id]=Number.isFinite(v)?v:MISSING;if(Number.isFinite(v)&&s.cheat.startsWith('o:'))found=true}}
  return {values,found}}
 // pid: the overlay follows this game window
 async function status(){const {values,found}=await read();for(const id of Object.keys(recalc))if(on[id]!==undefined)values[id]=recalc[id];return {connected:true,loaded:true,pid:Number.isInteger(gamePid)&&gamePid>0?gamePid:undefined,player:found,paused:false,focused:true,controls:{...on},values}}
 async function setSpeed(value){const r=await ask(SPEED+' '+Math.min(10,Math.max(0.1,Number(value)||1)));if(/^ERR unknown command/.test(r))throw Error('Game Speed needs the newest CheeseDigg game files. Close '+label+' and try again.');if(/^ERR no speed/.test(r))throw Error(label+' can’t change its speed.');if(!/^OK/.test(r))throw Error('The game refused the speed')}
 async function write(s,value){if(s.cheat===SPEED)return setSpeed(value);const r=await ask('write '+s.cheat+' '+Number(value));if(!/^OK/.test(r))throw Error(/missing/.test(r)?'Load into your save first':'The game refused the value');}
 // Plugin 3 keeps a value on every game frame (timers like invincibility frames or cooldowns count down per frame,
 // too fast for a rewrite every 250 ms). Each hold lasts 5 s unless renewed. Older plugins: plain writes.
 async function hold(s,value){if(s.cheat===SPEED)return setSpeed(value);if(!canHold)return write(s,value);const r=await ask('hold '+s.cheat+' '+Number(value));if(/^ERR unknown command/.test(r)){canHold=false;return write(s,value)}if(!/^OK/.test(r))throw Error(/missing/.test(r)?'Load into your save first':'The game refused the value');}
 // A held value the game rewrites nearly every frame (a multiplier rebuilt from upgrades) never takes effect, even though
 // reading it back right after the hold would show the cheat's value. Timers are expected to change every frame.
 // Such a value is reported as the game's own value, so Check in game sees that it did not change.
 async function watchHold(s){if(!canHold)return;const name=(TARGET.exec(s.cheat)||[])[3];if(name&&timerKind(name))return;await new Promise(r=>setTimeout(r,500));let r;try{r=rows(await ask('holds'))}catch{return}
  const row=r.find(x=>x[0]===s.cheat);if(!row)return;const frames=Number(row[1]),fights=Number(row[2]),seen=Number(row[3]);if(frames>=6&&fights/frames>=0.3&&Number.isFinite(seen))recalc[s.id]=seen}
 async function unhold(ids){if(!canHold||!ids.length)return;const cheats=ids.map(id=>slots.find(x=>x.id===id)?.cheat).filter(c=>c&&c!==SPEED);if(cheats.length)try{await ask('unhold '+cheats.join(' '))}catch{}}
 function startFreeze(){if(freezer)return;freezer=timers.setInterval(()=>{const ids=Object.keys(on);if(!ids.length||!port)return;chain=chain.catch(()=>{}).then(async()=>{for(const id of Object.keys(on)){const s=slots.find(x=>x.id===id);if(s)try{await hold(s,on[id])}catch{}}})},freezeMs)}
 function stopFreeze(){if(freezer){timers.clearInterval(freezer);freezer=null}}
 async function off(id){const s=slots.find(x=>x.id===id);delete on[id];if(!Object.keys(on).length)stopFreeze();await unhold([id]);delete recalc[id];if(s&&saved[id]!==undefined)await write(s,saved[id]);delete saved[id]}
 // The game's numeric values right now: globals + the player object(s)
 async function scanValues(all){const out=[];const add=(node,lines)=>{for(const [name,kind,value] of lines){const v=num(kind,value);if(v===null||!Number.isFinite(v)||!NAME.test(name||'')||BUILTIN.has(name))continue;if(Math.abs(v)>1e9)continue;if(!all&&!wanted(name)&&!(node!=='@global'&&timerKind(name)))continue;out.push({node,path:name,value:v})}};
  add('@global',rows(await ask('globals')));
  const objs=rows(await ask('objs')).filter(([n,c,id])=>NAME.test(n||'')&&Number(c)>=1&&/^\d+$/.test(id||''));
  const players=objs.filter(([n])=>PLAYER_OBJ.test(n)&&!NOT_PLAYER.test(n)).slice(0,3);
  for(const [name,,id] of players)add(name,rows(await ask('inst '+id)).filter(r=>r[0]!=='#object'));
  const score=v=>(v.node!=='@global'?4:0)+(MONEY.test(v.path)?3:0)+(/hp|health|life|lives|heart|energy|stamina/i.test(v.path)?2:0);const list=all?out:dedupeValues(out);list.sort((a,b)=>score(b)-score(a));return list}
 // Teleport (v0.10.453): the player object's first instance, its built-in x/y, and the current room (when the runner
 // lets the plugin read it). The player object comes from this build's cheats (o:objPlayer.hp), else from the live objects.
 async function playerInstance(){const objs=[...new Set(slots.map(s=>(TARGET.exec(s.cheat)||[])[2]).filter(n=>n&&PLAYER_OBJ.test(n)&&!NOT_PLAYER.test(n)))];
  if(!objs.length)objs.push(...rows(await ask('objs')).filter(([n,c])=>NAME.test(n||'')&&Number(c)>=1&&PLAYER_OBJ.test(n)&&!NOT_PLAYER.test(n)).map(r=>r[0]).slice(0,3));
  for(const o of objs){const r=rows(await ask('find '+o)).find(x=>/^\d+$/.test(x[0]||''));if(r)return {id:r[0],object:o}}return null}
 const getNum=async(id,v)=>{const r=rows(await ask('get '+id+' '+v))[0]||[];return r[0]===v?num(r[1],r[2]):null};
 async function position(){const p=await playerInstance();if(!p)throw Error('The player isn’t in the game world right now. Load into your save first.');const x=await getNum(p.id,'x'),y=await getNum(p.id,'y');if(!Number.isFinite(x)||!Number.isFinite(y))throw Error('The player isn’t in the game world right now. Load into your save first.');
  let scene='';try{const r=rows(await ask('getg room'))[0]||[];const v=num(r[1],r[2]);if(r[0]==='room'&&Number.isFinite(v))scene='room:'+v}catch{}return require('../../engine/teleport.cjs').cleanPos({x,y,dims:2,scene})}
 async function teleport(value){const t=require('../../engine/teleport.cjs').cleanPos({...(value||{}),dims:2});const p=await playerInstance();if(!p)throw Error('The player isn’t in the game world right now. Load into your save first.');
  for(const [v,n] of [['x',t.x],['y',t.y]]){const r=await ask('seti '+p.id+' '+v+' '+n);if(!/^OK/.test(r))throw Error('The game refused the new position')}
  for(const [v,n] of [['xprevious',t.x],['yprevious',t.y]])try{await ask('seti '+p.id+' '+v+' '+n)}catch{}
  return position()}
 function handle(action,value){const task=chain.catch(()=>{}).then(async()=>{
  if(action==='attach'){if(!value||!Array.isArray(value.slots))throw Error('Missing game profile');slots=value.slots.filter(s=>s&&OPT.test(s.id)&&isTarget(s.cheat)).map(s=>({id:s.id,cheat:s.cheat}));await connect(value);return status()}
  if(!port&&action!=='detach')throw Error('Turn on the '+label+' trainer first');
  if(action==='status')return status();
  if(action==='scan')return lastScan;
  if(action==='discover'||action==='scan-all'){const all=action==='scan-all';const list=await scanValues(all);lastScan=list.slice(0,300).map(v=>({node:v.node,path:v.path,value:v.value}));if(all)return lastScan;
   const opts=optionsFor(list.slice(0,60),value?.existing||[]);
   /* Game Speed: offered when this game's runner can change its speed (plugin 4) */if(!(value?.existing||[]).some(o=>o?.gml?.cheat===SPEED)&&!opts.some(o=>o.gml?.cheat===SPEED))try{if(/^speed\t/.test(await ask(SPEED)))opts.push({...SPEED_OPTION})}catch{}
   for(const o of opts){const s=slotFor(o);if(s&&!slots.some(x=>x.cheat===s.cheat))slots.push(s)}return opts}
  if(action==='control'){const s=slots.find(x=>x.id===value?.id);if(!s)throw Error('Unknown cheat');
   if(value.enabled){if(saved[s.id]===undefined){const st=await read();if(st.values[s.id]===MISSING)throw Error('Load into your save first');saved[s.id]=st.values[s.id]}const n=Number(value.value),v=Number.isFinite(n)?n:0;await hold(s,v);on[s.id]=v;startFreeze();await watchHold(s)}else await off(s.id);
   return status()}
  // Pause (0.10.546): the plugin keeps the game thread waiting (5 s unless renewed; game-pause.cjs renews it)
  if(action==='pause'){const r=await ask('pause '+(value?.paused===true?'on':'off'));if(/^ERR unknown command/.test(r))throw Error('Pause needs the newest CheeseDigg game files. Close '+label+' and try again.');const m=/^pause\t([01])/.exec(r);if(!m)throw Error('The game refused to pause');return {paused:m[1]==='1',ours:m[1]==='1'}}
  if(action==='position')return position();
  if(action==='teleport')return teleport(value);
  if(action==='restore'){try{await ask('pause off')}catch{}for(const id of Object.keys(on))await off(id);return status()}
  if(action==='detach'){stopFreeze();try{await ask('pause off')}catch{}try{for(const id of Object.keys(on))await off(id)}catch{}port=null;return {controls:{}}}
  throw Error('Unknown trainer request')});chain=task;return task}
 async function stop(){stopFreeze();if(port)await handle('detach').catch(()=>{})}
 return {handle,stop}}
function moduleFor(id){return {id,generic:true,actions:{},createAdapter:label=>createGameMakerAdapter({label:label||'Game'}),prepareAttach:(definition,installed)=>profileFor(definition,installed)}}
// Server side (v0.10.798): which scanned values become tricks. rows = [{node, path, value}]
function pick(rows,all){const out=(Array.isArray(rows)?rows:[]).filter(v=>v&&typeof v.path==='string'&&typeof v.node==='string'&&Number.isFinite(Number(v.value))&&NAME.test(v.path)&&!BUILTIN.has(v.path)&&(all||wanted(v.path)||(v.node!=='@global'&&timerKind(v.path)))).map(v=>({node:v.node,path:v.path,value:Number(v.value)}));const score=v=>(v.node!=='@global'?4:0)+(MONEY.test(v.path)?3:0)+(/hp|health|life|lives|heart|energy|stamina/i.test(v.path)?2:0);const list=all?out:dedupeValues(out);list.sort((a,b)=>score(b)-score(a));return list}
module.exports={pick,restartNext,RUNTIME64,DIR64,runtime64Ready,safeRange,MONEY,timerKind,RUNTIME,DIR,DLL,TOKEN,TARGET,machine,runtimeReady,supported,gameExecutable,wanted,friendly,slotFor,optionsFor,aiOption,pruneOptions,profileFor,placeBridge,removeBridge,readToken,request,createGameMakerAdapter,moduleFor};
