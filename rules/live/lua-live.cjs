// The trick-picking rules for engine/lua-live.cjs: which scanned values make good tricks.
'use strict';
// Lua live trainer (adapter "lua-live") for games whose Lua runtime is its own DLL: LÖVE games (Kingdom Rush, Balatro...),
// LuaJIT games like Noita, and other lua5x.dll games. CheeseDigg loads its bridge (trainer-runtime/lua/<x64|x86>) into the
// RUNNING game with CheeseDiggInject.exe; if the game isn't running yet, CheeseDigg starts it first. No game file is changed
// and nothing is left in the game folder. The bridge runs a fixed set of commands inside the game's Lua, on its main thread:
// find the numbers in the game's tables, read them, change numbers that already exist, keep them there every frame, and
// (LÖVE) Game Speed. A secret token in %TEMP%\cheesedigg-lua-<pid>.token protects the local connection.
const {spawn,execFile}=require('node:child_process'),path=require('node:path'),fs=require('node:fs'),net=require('node:net'),crypto=require('node:crypto'),os=require('node:os');
const gm=require('./gamemaker-live.cjs');
const OPT=/^[a-z0-9][a-z0-9-]{0,63}$/,NAME=/^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
// a value path from the global table: _G.name.name[3]["odd key"] (same grammar as bridge.lua), ending in a plain name.
// One [*] step is allowed: a group = that value on every entry of a list (all enemies' gold, all towers' range...)
const PATH=/^_G(?:\.[A-Za-z_][A-Za-z0-9_]{0,63}|\[-?\d{1,10}\]|\["[^"\[\]\s\\\u0000-\u001f]{1,60}"\]|\[\*\])*(?:\.[A-Za-z_][A-Za-z0-9_]{0,63}|\._\.[A-Za-z_][A-Za-z0-9_]{0,63}\[1\])$/;
const SPEED='speed',FREEZE_MS=250,MISSING=-99999;
const TARGET={test:c=>typeof c==='string'&&c.length<=300&&PATH.test(c)&&c.split('[*]').length<=2};
const isGroup=c=>typeof c==='string'&&c.includes('[*]');
const RUNTIME=path.join(__dirname,'..','trainer-runtime','lua').replace('app.asar'+path.sep,'app.asar.unpacked'+path.sep);
const LUA_DLL=/^(lua5[1-4]|lua5\.[1-4]|lua51|luajit[\w.-]*|lua)\.dll$/i;
const HELPER_EXE=/^(unins\w*|uninstall\w*|crash\w*|.*crashhandler.*|setup|vc_?redist.*|dxsetup|.*launcher.*|.*updater.*|love|lovec)\.exe$/i;

// ---- The game ----
function list(dir){try{return fs.readdirSync(dir,{withFileTypes:true})}catch{return []}}
function luaDll(dir){return list(dir).find(e=>e.isFile()&&LUA_DLL.test(e.name))?.name||null}
// The game's program: an exe next to the Lua DLL (LÖVE games fuse the game into a big exe), largest first
function gameExecutable(install){const top=topExecutable(install);if(top&&luaDll(install))return top;/* 0.10.623: build sub-folders (Hades: x64\Hades.exe next to x64\lua52.dll), 64-bit first */for(const sub of list(install).filter(e=>e.isDirectory()&&/^(x64|win64|bin64|x86|win32|bin32|bin)$/i.test(e.name)).map(e=>e.name).sort((a,b)=>(/64/.test(b)-/64/.test(a)))){const dir=path.join(install,sub);if(!luaDll(dir))continue;const e=topExecutable(dir);if(e)return sub+'/'+e}if(top&&builtInLua(install))return top;return deepExecutable(install)||top}
function topExecutable(install){const exes=list(install).filter(e=>e.isFile()&&/\.exe$/i.test(e.name)&&!HELPER_EXE.test(e.name));if(!exes.length)return null;
 const size=n=>{try{return fs.statSync(path.join(install,n)).size}catch{return 0}};const base=path.basename(install).toLowerCase().replace(/[^a-z0-9]/g,'');
 return exes.map(e=>e.name).sort((a,b)=>(b.toLowerCase().replace(/\.exe$/,'').replace(/[^a-z0-9]/g,'')===base)-(a.toLowerCase().replace(/\.exe$/,'').replace(/[^a-z0-9]/g,'')===base)||size(b)-size(a))[0]}
function peImports(file){try{const fd=fs.openSync(file,'r');try{const st=fs.fstatSync(fd);if(st.size<1024||st.size>256*1024*1024)return [];const head=Buffer.alloc(4096);fs.readSync(fd,head,0,4096,0);if(head.readUInt16LE(0)!==0x5a4d)return [];const pe=head.readUInt32LE(0x3c);if(pe+0x108>4096||head.readUInt32LE(pe)!==0x4550)return [];const magic=head.readUInt16LE(pe+24),nsec=head.readUInt16LE(pe+6),optSize=head.readUInt16LE(pe+20);const dd=pe+24+(magic===0x20b?112:96);const impRva=head.readUInt32LE(dd+8);if(!impRva)return [];const secs=[];for(let i=0;i<nsec;i++){const o=pe+24+optSize+i*40;if(o+40>4096)break;secs.push({va:head.readUInt32LE(o+12),vs:Math.max(head.readUInt32LE(o+8),head.readUInt32LE(o+16)),raw:head.readUInt32LE(o+20)})}
 const off=rva=>{const s=secs.find(s=>rva>=s.va&&rva<s.va+s.vs);return s?rva-s.va+s.raw:-1};const read=(pos,n)=>{const b=Buffer.alloc(n);fs.readSync(fd,b,0,n,pos);return b};const names=[];let at=off(impRva);for(let i=0;at>=0&&i<256;i++,at+=20){const d=read(at,20);const nameRva=d.readUInt32LE(12);if(!nameRva)break;const no=off(nameRva);if(no<0)continue;const s=read(no,64).toString('latin1');names.push(s.slice(0,s.indexOf('\0')>=0?s.indexOf('\0'):64).toLowerCase())}return names}finally{fs.closeSync(fd)}}catch{return []}}
function luaImported(dir,dll){const want=String(dll).toLowerCase();return list(dir).some(e=>e.isFile()&&/\.(exe|dll)$/i.test(e.name)&&e.name.toLowerCase()!==want&&peImports(path.join(dir,e.name)).includes(want))}
// 0.10.623 built-in Lua: the game's Lua is compiled into its own program (Hades). Detected when a Lua DLL lies next to the
// game but nothing imports it, or when a program/DLL there carries Lua 5.1/5.2's version text. Those games use the memory
// helper trainer-runtime/lua/CheeseDiggLuaMem.exe (64-bit and, from 0.10.696, 32-bit games) instead of the injected bridge.
const MEM_EXE=path.join(RUNTIME,'CheeseDiggLuaMem.exe');
function memHelper(){try{const sha=fs.readFileSync(MEM_EXE+'.sha256','utf8').trim();const real=require('node:crypto').createHash('sha256').update(fs.readFileSync(MEM_EXE)).digest('hex');return sha===real?MEM_EXE:null}catch{return null}}
// 0.10.695: returns the Lua version ('5.1', '5.2', '5.3', '5.4', 'jit') or null; also finds Lua without its version text
// (Factorio / Don't Starve style) through engine/lua-detect.cjs. Results are kept per folder while its files are unchanged.
const builtInCache=new Map();
function builtInLua(dir){const dll=luaDll(dir);if(dll&&luaImported(dir,dll))return null;
 let key='';try{key=list(dir).filter(e=>e.isFile()&&/\.(exe|dll)$/i.test(e.name)).map(e=>{const s=fs.statSync(path.join(dir,e.name));return e.name+':'+s.size+':'+s.mtimeMs}).join('|')}catch{}
 if(builtInCache.has(dir)&&builtInCache.get(dir).key===key)return builtInCache.get(dir).v;
 const ld=require('../../engine/lua-detect.cjs');const hit=ld.inFolder(dir,{skip:LUA_DLL})[0];let v=hit?hit.version:null;if(!v&&dll)v=(ld.inFile(path.join(dir,dll))||{}).version||null;
 builtInCache.set(dir,{key,v});return v}
const MEM_VERSIONS=['5.1','5.2','5.3','5.4','jit']; // 0.10.701: LuaJIT built into the program too (Helldivers); 0.10.703: Lua 5.3/5.4 (Starbound)
// a game program deeper in the install whose folder has Lua built in (Prey: Binaries/Danielle/x64-GOG/Release/Prey.exe)
function deepExecutable(install){const dirs=[];(function walk(d,rel,depth){if(depth>4||dirs.length>60)return;for(const e of list(d)){if(!e.isDirectory()||/^(redist|_commonredist|directx|support|tools|docs?|crashreport\w*)$/i.test(e.name))continue;const r=rel?rel+'/'+e.name:e.name;if(list(path.join(d,e.name)).some(x=>x.isFile()&&/\.exe$/i.test(x.name)&&!HELPER_EXE.test(x.name)))dirs.push(r);walk(path.join(d,e.name),r,depth+1)}})(install,'',1);
 dirs.sort((a,b)=>(/64/.test(b)-/64/.test(a))||a.split('/').length-b.split('/').length);for(const r of dirs.slice(0,8)){const dir=path.join(install,r);if(!builtInLua(dir))continue;const e=topExecutable(dir);if(e)return r+'/'+e}return null}
function currentDll(){try{const n=fs.readFileSync(path.join(RUNTIME,'current.txt'),'utf8').trim();return /^CheeseDiggLua-[0-9a-f]{8}\.dll$/.test(n)?n:null}catch{return null}}
function runtimeFor(machine){const dll=currentDll();if(!dll||!['x64','x86'].includes(machine))return null;const dir=path.join(RUNTIME,machine);const r={dll:path.join(dir,dll),inject:path.join(dir,'CheeseDiggInject.exe')};return fs.existsSync(r.dll)&&fs.existsSync(r.inject)?r:null}
// Can this game use the live Lua trainer? {ok, reason, exe, machine}
function supported(install,exe){exe=exe||gameExecutable(install);if(!exe)return {ok:false,reason:'The game’s program file was not found'};if(process.platform!=='win32')return {ok:false,reason:'Live Lua cheats need Windows'};
 {const dir=path.dirname(path.join(install,exe)),v=builtInLua(dir);if(v){if(!MEM_VERSIONS.includes(v))return {ok:false,reason:'This game has '+(v==='jit'?'LuaJIT':'Lua '+v)+' built into its program, which isn’t supported yet'};const m=gm.machine(path.join(install,exe));/* 0.10.696: the memory helper reads 32-bit games too (Don't Starve) */if(m!=='x64'&&m!=='x86')return {ok:false,reason:'This game has its Lua built into an unknown kind of program, which isn’t supported yet'};if(!memHelper())return {ok:false,reason:'The Lua helper is not built yet. Run: npm run build -- lua'};return {ok:true,exe,machine:m,memory:true,luaVersion:v}}}
 if(!luaDll(path.dirname(path.join(install,exe))))return {ok:false,reason:'This game has its Lua built into its program, which isn’t supported yet'};
 const m=gm.machine(path.join(install,exe));if(!m)return {ok:false,reason:'Unknown program format'};if(!runtimeFor(m))return {ok:false,reason:'The Lua helper is not built yet. Run: npm run build -- lua'};return {ok:true,exe,machine:m}}

// ---- Cheats ----
const parentOf=p=>p.slice(0,p.lastIndexOf('.')),leaf=p=>p.slice(p.lastIndexOf('.')+1);
// Tables that hold templates, settings or caches, not the live game: their numbers are never cheats
const NOT_LIVE=/(^|[._\["])(db|dbs|templates?|tpl|data|defaults?|configs?|conf|settings|constants?|consts?|strings|i18n|locale|caches?|cache_data|presets?|prefabs?|archetypes?|definitions?|defs|catalog|assets|animations?|anims?|sounds?|sfx|music|fonts?|images?|textures?|shaders?|kui\w*|gui\w*|ui|views?|layout|styles?|themes?|achievements?|iap\w*|shop\w*|remote_config|privacy\w*|marketing|platform\w*|debug\w*|editor\w*|tests?|benchmark\w*|log|logs|logger|args|params|options|upgrades?|list|lists|tutorials?|hints?|camera|render\w*|screen_\w*|director)($|[._\]"])/i;
const LIVE_HINT=/(^|[._])(store|state|player|players|hero|heroes|character|char|avatar|game|run|session|save|profile|stats|status|inventory|wallet|bank|resources?|level|world|current|active)($|[._])/i;
const CONST=/^[A-Z0-9_]+$/;
// map/stage levels, modes and difficulty are game setup, not cheats; a level counts only on a player or hero
const SETUP=/level|difficulty|seed|mode|terrain|stage|wave_?(number|group|idx)|idx|index|type|kind|slot/i,PLAYER_PARENT=/(^|[._])(player|players|hero|heroes|character|char|avatar|stats)($|[._])/i;
// 0.10.623: PascalCase table names (Hades: EnemyData, HealthUI, ScreenAnchors, GiftOrderingReverseLookup) split into words
const JUNK_WORD=/^(data|ui|ids|anchors|lookup|spacing|voice|lines|cache|caches|record|records|args|last|format|presentation|text|defaults|settings|config|order|ordering|reverse|templates?|debug|tests?|lifetime|occurred|completed|history|interactions|previous|death|encounter|properties|instance|vars|sound|signals|movement|ability|melee|perception|behavior|behaviour|index|dependencies|protected|keys|ref|hud|screens|screen|menu|tween|tweener|snapshots|snapshot|telemetry|network|statistics|end|ending|results|rewards?|spent|earned|lost|total|totals|accumulated|best|highest|record|shrine|upgrade|widget|widgets|loading|selected|frontend|popup|dialog|button|buttons)$/;
// leaf names that are setup or bookkeeping, not values a player changes (PascalCase words)
const JUNK_LEAF=/^(point|threshold|ramp|cache|cap|radius|camera|spacing|offset|scale|alpha|duration|delay|cooldown|chance|weight|id)$/;
const junkLeaf=n=>camelWords(n).some(w=>JUNK_LEAF.test(w.toLowerCase()));
// 0.10.701: snake_case leaves that are display or bookkeeping (Helldivers: arrow_blink, credits_fadein, spawn_point, required_xp)
const SNAKE_JUNK=/^(blink|fade|fadein|fadeout|tween|required|point|threshold|offset|radius|alpha|index|idx|handle)$/;const snakeJunk=n=>/_/.test(n)&&n.toLowerCase().split('_').some(w=>SNAKE_JUNK.test(w));
const camelWords=s=>String(s).match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+/g)||[];
const junkParent=p=>segsOf(p).map(segName).some(seg=>camelWords(seg).some(w=>JUNK_WORD.test(w.toLowerCase())));
// a container of the player's resources: every whole number in it counts, whatever its own name (Hades: Resources.MetaPoints, LockKeys)
const CONTAINER=/(^|[._])(resources?|currenc(y|ies)|wallet|bank|stash|materials?|inventory|consumables?|ingredients?|loot)$/i;
const ENUM=/^(e[A-Z][A-Za-z0-9]*_|[a-z]{2,5}_[a-z0-9_]+$)/;
// 0.10.696: entity-component games (Klei: Don't Starve) keep a stat as its own table: components.hunger.current,
// components.health.currenthealth. The stat's name is then the table's name (or the word after "current").
// 0.10.697: Klei watched values (Don't Starve Together): component._.name[1] is the stat "name" of that component;
// AllPlayers[1] / players[1] is the player (the first player is you in a world you host)
const vpath=p=>String(p).replace(/\._\.([A-Za-z_][A-Za-z0-9_]*)\[1\]$/,'.$1').replace(/(players?)\[1\]/ig,'$1');
const GENERIC_LEAF=/^(current|cur|value|val|amount)$/i,EXTRA_VITAL=/^(sanity|thirst|oxygen|breath|warmth|morale|nutrition|hydration|temperature|moisture|wetness)$/i;
function statOf(p0){const p=vpath(p0),name=leaf(p);if(GENERIC_LEAF.test(name)){const s=segName(segsOf(parentOf(p)).slice(-1)[0]||'');if(/^[A-Za-z_]\w*$/.test(s))return s}const m=/^current_?([a-z]{3,})$/i.exec(name);return m?m[1]:name}
// a table named in capitals (TUNING, VEGGIES, STRINGS) holds the game's fixed data, not live state
const CAPS_TABLE=p=>segsOf(p).map(segName).some(s=>/^[A-Z][A-Z0-9_]{2,}$/.test(s));
function wantedPath(p0,value){const p=vpath(p0),name0=leaf(p),parent=parentOf(p);if(CONST.test(name0))return false;if(CAPS_TABLE(parent))return false;const stat=statOf(p),name=stat!==name0&&(gm.wanted(stat)||EXTRA_VITAL.test(stat))?stat:name0;if(EXTRA_VITAL.test(name)){/* only on a character: its components or a player, never world weather or network copies */const vp=parentOf(p);return (/\.components\./.test(vp+'.')||PLAYER_PARENT.test(vp))&&!/classified|season|weather|world|state\b/i.test(vp)&&!junkParent(parent)&&!NOT_LIVE.test(vp.replace(/^_G/,''))}if(parent==='_G'&&ENUM.test(name))return false;if(junkParent(parent))return false;if(/[a-z][A-Z]/.test(name)&&junkLeaf(name))return false;if(snakeJunk(name0))return false;if(CONTAINER.test(parent)&&!SETUP.test(name)&&Number.isInteger(value)&&value>=0&&!/\[/.test(parent))return true;if(!gm.wanted(name))return false;if(/\[(?!\*\])/.test(parent))return false;if(SETUP.test(name)&&!(/^(player_?|hero_?)?(level|lvl)$/i.test(name)&&PLAYER_PARENT.test(parent)))return false;if(NOT_LIVE.test(parentOf(p).replace(/^_G/,'')))return false;if(Math.abs(value)>1e12)return false;return true}
function score(v){const name=statOf(v.node+'.'+v.path),parent=parentOf(v.path);return (CONTAINER.test(v.node||parent)?7:0)+(gm.MONEY.test(name)?6:0)+(/lives|life|health|hp|heart|energy|stamina|mana|hunger|sanity|thirst|oxygen/i.test(name)?5:0)+(LIVE_HINT.test(parent.replace(/^_G/,''))?4:0)-v.depth*1.5-(/package\.loaded/.test(parent)?1:0)-(isGroup(v.path)||isGroup(v.node)?1:0)}
const friendly=n=>gm.friendly(n);
// scan rows -> [{node: parent path, path: name, value, depth}] (the shape the Godot/GameMaker live tools use)
function scanRows(text){const out=[];for(const l of String(text).split(/\r?\n/)){if(!l||l[0]==='#')continue;const [p,v,d]=l.split('\t');const n=Number(v);if(!TARGET.test(p)||!Number.isFinite(n))continue;out.push({full:p,node:parentOf(p),path:leaf(p),value:n,depth:Number(d)||0})}return out}
// ---- Groups: the same value on 3+ entries of one list becomes ONE cheat (the tool does this for every game) ----
const SEG=/\.[A-Za-z_][A-Za-z0-9_]*|\[-?\d+\]|\["[^"]*"\]|\[\*\]/g;
const segsOf=p=>String(p).slice(2).match(SEG)||[];
const segName=s=>s.replace(/^\./,'').replace(/^\["?|"?\]$/g,'');
const plural=w=>/s$/i.test(w)?w:/[^aeiou]y$/i.test(w)?w.slice(0,-1)+'ies':w+'s';
// what the group covers, in words: "enemies" for _G.db.entities[*].enemy.gold, else the list's own name
function scopeOf(pattern){const s=segsOf(pattern),i=s.indexOf('[*]');const after=s.slice(i+1,-1).map(segName).filter(x=>/^[A-Za-z_]/.test(x)&&!/^(data|info|stats|props?|values?|config|components?)$/i.test(x));const before=segName(s[i-1]||'');return friendly(plural(after.length?after[after.length-1]:before||'entries')).toLowerCase()}
const median=a=>{const s=a.filter(Number.isFinite).sort((x,y)=>x-y);return s.length?s[Math.floor(s.length/2)]:NaN};
// rows [{full, value, depth}] -> same rows, with every set of 3+ that differ in exactly one step merged into a group row
function groupRows(rows,{min=3}={}){const segs=rows.map(r=>segsOf(r.full)),by=new Map();
 rows.forEach((r,ri)=>{const s=segs[ri];if(s.includes('[*]')||CONTAINER.test(parentOf(r.full)))return;/* 0.10.696: hunger.current / sanity.current are different stats, not one list */if(GENERIC_LEAF.test(leaf(vpath(r.full)))||/\[1\]$/.test(r.full))return;for(let i=2;i<s.length-1;i++){/* 0.10.623: i>=2: _G.GameState[*].Gems would mix a game's resource, lifetime and record tables */const pre='_G'+s.slice(0,i).join('');if(/\.package\.loaded$/.test(pre))continue;const key=pre+'[*]'+s.slice(i+1).join('');let g=by.get(key);if(!g){g={key,rows:[],steps:new Set()};by.set(key,g)}g.rows.push(ri);g.steps.add(s[i])}});
 const groups=[...by.values()].filter(g=>g.steps.size>=min).sort((a,b)=>b.steps.size-a.steps.size||a.key.length-b.key.length);const used=new Set(),made=[];
 for(const g of groups){const free=g.rows.filter(i=>!used.has(i));if(free.length<min||!TARGET.test(g.key))continue;free.forEach(i=>used.add(i));const vals=free.map(i=>rows[i].value);
  made.push({full:g.key,node:parentOf(g.key),path:leaf(g.key),value:median(vals),depth:Math.min(...free.map(i=>rows[i].depth||0)),group:{count:free.length,max:Math.max(...vals.filter(Number.isFinite),0),median:median(vals),scope:scopeOf(g.key)},members:free.map(i=>rows[i])})}
 return [...rows.filter((r,i)=>!used.has(i)),...made]}
function groupRange(g){const md=Number.isFinite(g?.median)?Math.abs(g.median):0,mx=Number.isFinite(g?.max)?Math.abs(g.max):0,whole=!Number.isFinite(g?.median)||Number.isInteger(g.median);
 const max=Math.max(whole?1000:10,whole?Math.ceil(mx*10):Math.round(mx*1000)/100);return {min:0,max,step:whole?1:0.01,default:md>0?Math.min(max,whole?Math.max(1,Math.round(md*3)):Math.round(md*300)/100):Math.min(max,whole?100:1),...(Number.isFinite(g?.median)?{normal:g.median}:{})}}
const SPEED_OPTION={id:'game-speed',name:'Game Speed',category:'World',type:'number',min:0.1,max:10,step:0.1,default:2,description:'Speeds the whole game up or slows it down (1 = normal speed).',implementation:'lua-live-v1',lua:{cheat:SPEED},allowUntested:true};
const isTarget=c=>c===SPEED||TARGET.test(c);
function slotFor(o){if(!o||o.implementation!=='lua-live-v1'||!OPT.test(o.id||''))return null;const c=String(o.lua?.cheat||'');return isTarget(c)?{id:o.id,cheat:c}:null}
function optionFor(c,seen,names){const name=c.path,full=c.node+'.'+name,money=gm.MONEY.test(name),grp=isGroup(full);const g=grp?(c.group||{scope:scopeOf(full)}):null;let label=friendly(grp?name:statOf(full))+(grp?' (all '+g.scope+')':'');if(names){let n=label,k=2;while(names.has(n))n=label+' ('+(k++)+')';names.add(n);label=n}
 let id=((grp?'all-'+g.scope.replace(/[^a-z0-9]+/g,'-'):'set-'+snakeTail(parentOf(vpath(full))))+'-'+(grp?name:leaf(vpath(full))).toLowerCase().replace(/[^a-z0-9]+/g,'-')).replace(/-+/g,'-').replace(/-+$/,'').slice(0,60);while(seen.has(id))id=id.slice(0,56)+'-'+seen.size;seen.add(id);
 const where=parentOf(vpath(full)).replace(/^_G\.?/,'')||'the game';
 return {id,name:label,category:money?'Inventory':/lives|life|health|hp|heart|energy|stamina|mana|hunger|sanity|thirst|oxygen/i.test(statOf(full))?'Player':'Game',type:'number',...(grp?groupRange(g):!money&&COUNTER.test(name)?counterRange:gm.safeRange(money,c.value,name)),description:grp?'Sets “'+name+'” on all '+(g.count?g.count+' ':'')+g.scope+' at once and keeps it there; switching off puts each one’s own value back.':'Sets “'+leaf(vpath(full))+'” (in '+where.slice(0,60)+') and keeps it there while the cheat is on.',implementation:'lua-live-v1',lua:{cheat:full},allowUntested:true}}
// 0.10.701: the game's own true/false switches (Helldivers: entity_manager.components.health.player_invincibility).
// The memory reader reports them as "path\tbool:0|1\tdepth"; each becomes one on/off trick (on = true, off = the game's own value back).
const SWITCH_NAME=/(invincib|invulnerab|god_?mode|immortal|infinite|unlimited|no_?damage|one_?hit|no_?clip)/i;
const SWITCH_DATA=/(^|\.)[A-Za-z]*(Data|Tooltips?|Index|Traits?|Unlocked|Requirements|Codex\w*|Status|Text|Upgrades?|Effects?|Encounters?|Enemies|Enemy\w*|Loot\w*|Gifts?|Weapons?|AI\w*)(\.|$)/;
const SWITCH_NOT=/^(ignore|skip|always|show|hide|allow|can|use|is_?enemy|enemy)|text|tooltip|bubble|trigger|spawns?|shrine|trait|upgrade|frame|min_?damage|_?text$/i;
function switchOptions(text,existing=[]){const have=new Set(existing.map(o=>o?.lua?.cheat)),seen=new Set(existing.map(o=>o.id)),names=new Set(existing.map(o=>o.name)),by=new Map();
 for(const l of String(text||'').split(/\r?\n/)){const [p,v,d]=l.split('\t');if(!/^bool:[01]$/.test(v||'')||!TARGET.test(p||''))continue;const name=leaf(p),parent=parentOf(p);if(!SWITCH_NAME.test(name)||CAPS_TABLE(parent)||NOT_LIVE.test(parent.replace(/^_G/,''))||/\[/.test(parent)||SWITCH_DATA.test(parent)||SWITCH_NOT.test(name))continue;
  const k=name.toLowerCase(),prev=by.get(k);if(!prev||p.length<prev.p.length)by.set(k,{p,depth:Number(d)||0})}
 const out=[];for(const [name0,{p}] of by){if(have.has(p)||out.length>=6)continue;const name=leaf(p);let label=friendly(name),n=label,k=2;while(names.has(n))n=label+' ('+(k++)+')';names.add(n);
  let id=('switch-'+name.toLowerCase().replace(/[^a-z0-9]+/g,'-')).replace(/-+$/,'').slice(0,60);while(seen.has(id))id=id.slice(0,56)+'-'+seen.size;seen.add(id);
  out.push({id,name:n,category:/invincib|invulnerab|god|immortal|damage|one_?hit/i.test(name)?'Player':'Game',type:'toggle',min:0,max:1,step:1,default:1,description:'Turns on the game’s own “'+name+'” switch while the trick is on; switching off puts the game’s own setting back.',implementation:'lua-live-v1',lua:{cheat:p},allowUntested:true})}
 return out}
function snakeTail(node){const segs=node.replace(/\[[^\]]*\]/g,'').split('.').filter(s=>s&&s!=='_G');return (segs.slice(-1)[0]||'game').toLowerCase().replace(/[^a-z0-9]+/g,'-').slice(0,20)}
function aiOption(c,pick,seen,names){const o=optionFor(c,seen,names);const n=String(pick.name||'').replace(/[\u0000-\u001f<>]/g,'').trim().slice(0,40);if(n&&!names.has(n)){names.delete(o.name);o.name=n;names.add(n)}return {...o,category:['Player','Movement','Inventory','World','Combat'].includes(pick.category)?pick.category:o.category,description:String(pick.description||o.description).slice(0,160),aiPicked:true}}
function optionsFor(rows,existing=[]){const seen=new Set(existing.map(o=>o.id)),have=new Set(existing.map(o=>o.lua?.cheat)),names=new Set(existing.map(o=>o.name)),out=[];
 for(const v of rows){const t=v.node+'.'+v.path;if(have.has(t)||!TARGET.test(t))continue;have.add(t);out.push(optionFor(v,seen,names))}return out}
// Scores and points are counters, not things drawn on screen: they get the same wide range as money
const COUNTER=/(^|_)(score|points?|kills|xp|exp|experience)($|_)/i;
const counterRange={min:0,max:99999999,step:1,default:99999};
// One cheat per game value; builds made before the counter rule get the wide range for scores (written back once)
function mergeRepeated(options){const idx=[];options.forEach((o,i)=>{const t=o?.lua?.cheat;if(o?.implementation==='lua-live-v1'&&t&&t!==SPEED&&!isGroup(t)&&!o.dupHidden)idx.push(i)});if(idx.length<3)return options;
 const rows=idx.map(i=>({full:options[i].lua.cheat,value:Number.isFinite(options[i].normal)?options[i].normal:NaN,depth:0,i}));const grouped=groupRows(rows).filter(r=>r.members);if(!grouped.length)return options;
 const out=options.slice(),drop=new Set(),taken=new Set(options.map(o=>o.id)),names=new Set(options.map(o=>o.name));
 for(const g of grouped){const members=g.members.map(m=>options[m.i]);if(options.some(o=>o?.lua?.cheat===g.full))continue;
  const ws=members.map(m=>String(m.name||'').split(/\s+/));let tail=[];for(let k=1;k<=Math.min(...ws.map(w=>w.length));k++){const w=ws[0][ws[0].length-k];if(ws.every(x=>x[x.length-k]===w))tail.unshift(w);else break}
  const o=optionFor(g,new Set(taken),null);taken.add(o.id);if(tail.length&&tail.join(' ').length>2)o.name=tail.join(' ')+' (all '+g.group.scope+')';let n=o.name,k=2;while(names.has(n))n=o.name+' ('+(k++)+')';o.name=n;names.add(n);
  if(members.some(m=>m.aiPicked))o.aiPicked=true;o.category=members[0].category||o.category;o.mergedFrom=members.length;
  out[g.members[0].i]=o;g.members.slice(1).forEach(m=>drop.add(m.i))}
 return out.filter((o,i)=>!drop.has(i))}
function pruneOptions(options){const seen=new Set();return mergeRepeated(options.filter(o=>{const t=o?.lua?.cheat;if(!t)return true;if(seen.has(t))return false;seen.add(t);return true})
 .map(o=>{const t=o?.lua?.cheat;if(!t||t===SPEED||isGroup(t)||!COUNTER.test(leaf(t))||Number(o.max)>=99999999)return o;return {...o,...counterRange}}))}
function profileFor(definition,installed){if(!installed?.installed||!installed.executable)throw Error('Install the game before turning on its trainer.');const slots=(definition.options||[]).map(slotFor).filter(Boolean).slice(0,96);
 let memory=false;try{memory=builtInLua(path.dirname(installed.executable))}catch{}
 return {memory,executable:installed.executable,install:installed.install||path.dirname(installed.executable),name:String(definition.name||'the game').slice(0,120),appId:/^\d{1,10}$/.test(String(definition.steamAppId||''))?String(definition.steamAppId):'',slots}}
// Nothing is kept in the game folder; only the per-process token/port files in %TEMP% (cleaned when the game is gone)
function removeBridge(){try{for(const f of fs.readdirSync(os.tmpdir()))if(/^cheesedigg-lua-\d+\.(token|port)$/.test(f)){const pid=Number(f.split('-')[2].split('.')[0]);try{process.kill(pid,0)}catch{fs.unlinkSync(path.join(os.tmpdir(),f))}}}catch{}}

// ---- Talking to the game ----
const tmp=(pid,ext)=>path.join(os.tmpdir(),'cheesedigg-lua-'+pid+'.'+ext);
function processId(exe){return new Promise(res=>{if(process.platform!=='win32')return res(null);execFile(require('../../lib/system.cjs').tasklist,['/FI','IMAGENAME eq '+path.basename(exe),'/NH','/FO','CSV'],{windowsHide:true,timeout:8000},(e,out)=>{if(e)return res(null);const m=/^"([^"]+)","(\d+)"/m.exec(String(out));res(m&&m[1].toLowerCase()===path.basename(exe).toLowerCase()?Number(m[2]):null)})})}
function readPortFile(pid){try{return fs.readFileSync(tmp(pid,'port'),'utf8').trim()}catch{return null}}
function tokenFor(pid){const f=tmp(pid,'token');try{const t=fs.readFileSync(f,'utf8').trim();if(/^[0-9a-f]{48}$/.test(t))return t}catch{}const t=crypto.randomBytes(24).toString('hex');fs.writeFileSync(f,t);return t}
function request(port,line,{connectImpl=p=>net.connect(p,'127.0.0.1'),timeoutMs=8000}={}){return new Promise((resolve,reject)=>{const s=connectImpl(port);let out='',done=false;const end=(e,v)=>{if(done)return;done=true;clearTimeout(t);try{s.destroy()}catch{}e?reject(e):resolve(v)};const t=setTimeout(()=>end(Error('The game did not answer in time')),timeoutMs);
 s.setEncoding?.('utf8');s.on('connect',()=>s.write(line+'\n'));s.on('data',d=>{out+=d;if(out.length>16*1024*1024)end(Error('Answer too large'))});s.on('end',()=>end(null,out));s.on('close',()=>end(null,out));s.on('error',e=>end(e))})}
function inject(exe,pid,dll){return new Promise((resolve,reject)=>execFile(exe,[String(pid),dll],{windowsHide:true,timeout:30000},(e,out)=>{if(!e)return resolve(String(out).trim());reject(Error(e.code===4?'The game’s program has another bitness than expected':e.code===3?'Windows did not allow CheeseDigg to connect to the game (is it running as administrator?)':'The trainer could not be loaded into the game'+(String(out).trim()?': '+String(out).trim():'')))}))}
const rows=text=>String(text).split(/\r?\n/).filter(Boolean).map(l=>l.split('\t'));
const ERRS={'no-lua':'This game doesn’t use a Lua DLL CheeseDigg can talk to','no-hooks':'CheeseDigg couldn’t hook into this game’s Lua','no-port':'No free local port for the trainer'};

// 0.10.697: the same program in a sibling build folder (bin64\game_x64.exe <-> bin\game.exe, x64 <-> x86)
function altExes(exe){const norm=n=>n.toLowerCase().replace(/\.exe$/,'').replace(/[_-]?(x64|x86|win64|win32|64|32)$/,''),want=norm(path.basename(exe)),dir=path.dirname(exe),parent=path.dirname(dir),out=[];
 let dirs=[];try{dirs=fs.readdirSync(parent,{withFileTypes:true}).filter(e=>e.isDirectory()).map(e=>path.join(parent,e.name))}catch{}
 for(const d of [dir,...dirs]){let fs2=[];try{fs2=fs.readdirSync(d)}catch{continue}for(const f of fs2){const full=path.join(d,f);if(/\.exe$/i.test(f)&&norm(f)===want&&path.resolve(full).toLowerCase()!==path.resolve(exe).toLowerCase())out.push(full)}}
 return out.slice(0,4)}
// 0.10.697: the game's own server programs that are running (an exe with "server" in its name inside the install folder)
function serverPids(install,gameExe){return new Promise(res=>{if(process.platform!=='win32'||!install)return res([]);const names=new Set(),walk=(d,depth)=>{if(depth>3||names.size>8)return;let es;try{es=fs.readdirSync(d,{withFileTypes:true})}catch{return}for(const e of es){if(e.isDirectory())walk(path.join(d,e.name),depth+1);else if(/server.*\.exe$/i.test(e.name)&&e.name.toLowerCase()!==path.basename(gameExe).toLowerCase())names.add(e.name)}};walk(install,0);
 if(!names.size)return res([]);execFile(require('../../lib/system.cjs').tasklist,['/NH','/FO','CSV'],{windowsHide:true,timeout:8000,maxBuffer:8*1024*1024},(e,out)=>{if(e)return res([]);const lower=new Set([...names].map(n=>n.toLowerCase())),pids=[];for(const m of String(out).matchAll(/^"([^"]+)","(\d+)"/gm))if(lower.has(m[1].toLowerCase()))pids.push(Number(m[2]));res(pids)})})}
function createLuaAdapter({label='Game',findPid=processId,findServers=serverPids,send=request,injectImpl=inject,startGame=null,waitMs=120000,freezeMs=FREEZE_MS,timers={setInterval,clearInterval},sleep=ms=>new Promise(r=>setTimeout(r,ms))}={}){
 let port=null,token=null,gamePid=null,slots=[],lastScan=[],lastRaw='',freezer=null,chain=Promise.resolve(),love=false,memCands=[];const on={},saved={},recalc={};
 // how many of the trainer's values one program holds (or, before there are any, how many wanted values its scan finds)
 async function richness(c){const targets=slots.filter(s=>s.cheat!==SPEED);
  if(targets.length){const r=rows(await send(c.port,c.token+' read '+targets.map(s=>s.cheat).join(' '),{timeoutMs:8000}));return r.filter(x=>x[1]&&x[1]!=='-').length}
  return scanRows(await send(c.port,c.token+' scan',{timeoutMs:40000})).filter(v=>wantedPath(v.full,v.value)).length}
 const ask=async(line,opt)=>{if(!port)throw Error('Turn on the '+label+' trainer first');let r;try{r=await send(port,token+' '+line,opt)}catch(e){port=null;stopFreeze();throw Error(label+' closed or stopped answering')}if(/^ERR auth/.test(r)){port=null;throw Error('The trainer lost its connection to '+label+'. Turn it on again.')}if(/^ERR game busy/.test(r))throw Error(label+' is loading or paused. Try again in a moment.');if(/^ERR lua /.test(r))throw Error('The trainer stopped inside '+label+': '+r.slice(8,160).trim());return r};
 const launch=startGame||(profile=>{const env={...process.env};if(profile.appId){env.SteamAppId=profile.appId;env.SteamGameId=profile.appId}const c=spawn(profile.executable,[],{cwd:path.dirname(profile.executable),env,detached:true,stdio:'ignore',windowsHide:false});c.on('error',()=>{});c.unref()});
 async function connect(profile){if(port)return;let exe=profile.executable;
  // 0.10.697: the player may run the game's other build (Don't Starve Together: bin\dontstarve_steam.exe instead of
  // bin64\dontstarve_steam_x64.exe): connect to whichever one runs instead of starting another copy
  let pid=await findPid(exe);if(!pid)for(const alt of altExes(exe)){const p=await findPid(alt);if(p){pid=p;exe=alt;break}}
  const m=gm.machine(exe);let rt=runtimeFor(m),flipped=false;if(!rt)throw Error('The Lua helper is not built yet. Run: npm run build -- lua');
  if(!pid){launch(profile);const until=Date.now()+waitMs;while(Date.now()<until&&!(pid=await findPid(exe)))await sleep(1000);if(!pid)throw Error(label+' did not start. Start it yourself, then turn the trainer on.')}
  const tk=tokenFor(pid);
  if(profile.memory){const helper=memHelper();if(!helper)throw Error('The Lua helper is not built yet. Run: npm run build -- lua');
   // 0.10.697: some games run the world in their own server programs, even offline (Don't Starve Together:
   // dontstarve_dedicated_server_nullrenderer for the surface and the caves); the game window then only holds display
   // copies. The reader also starts on those programs and the trainer uses the one that holds the values.
   const cands=[pid,...(await findServers(profile.install,exe)).filter(p=>p!==pid)].slice(0,4);
   const errMsg=k=>k==='no-lua'?'CheeseDigg could not find the game’s Lua data. Load into your save, then try again.':ERRS[k]||('The trainer could not start ('+k+')');
   const probe=async p=>{const t=tokenFor(p),s=readPortFile(p);if(!s)return null;if(/^ERR /.test(s))return {err:s.slice(4).trim()};const n=Number(s);if(!(n>=47933&&n<47943))return null;let r;try{r=await send(n,t+' ping',{timeoutMs:5000})}catch{return null}return /^OK CheeseDigg-Lua \d+/.test(r)?{pid:p,port:n,token:t}:null};
   const got=new Map();
   for(const p of cands){const r=await probe(p).catch(()=>null);if(r&&!r.err){got.set(p,r);continue}try{fs.unlinkSync(tmp(p,'port'))}catch{}const c=spawn(helper,[String(p)],{detached:true,stdio:'ignore',windowsHide:true});c.on('error',()=>{});c.unref()}
   const until2=Date.now()+150000;let firstOk=got.size?Date.now():0;
   while(got.size<cands.length&&Date.now()<until2&&!(firstOk&&Date.now()-firstOk>20000)){
    for(const p of cands){if(got.has(p))continue;const r=await probe(p).catch(()=>null);if(r){got.set(p,r);if(!r.err&&!firstOk)firstOk=Date.now()}}
    if(got.size>=cands.length)break;if(!(await findPid(exe)))throw Error(label+' closed.');await sleep(1000)}
   const ok=[...got.values()].filter(r=>!r.err);
   if(!ok.length){const e=got.get(pid);throw Error(e?.err?errMsg(e.err):label+' did not connect in time. Load into your save, then try again.')}
   // servers first: on a tie the world's own program wins over the window's copies
   ok.sort((a,b)=>(a.pid===pid)-(b.pid===pid));
   let best=ok[0];if(ok.length>1){let top=-1;for(const c of ok){const n=await richness(c).catch(()=>0);if(n>top){top=n;best=c}}}
   memCands=ok;port=best.port;token=best.token;gamePid=pid;love=false;return}
  const ready=async()=>{const p=readPortFile(pid);if(!p)return false;if(/^ERR /.test(p)){const k=p.slice(4).trim();throw Error(ERRS[k]||('The trainer could not start in '+label+' ('+k+')'))}const n=Number(p);if(!(n>=47933&&n<47943))return false;
   let r;try{r=await send(n,tk+' ping',{timeoutMs:5000})}catch{return false}if(/^OK CheeseDigg-Lua \d+/.test(r)){port=n;token=tk;gamePid=pid;love=/ love\b/.test(r);return true}return false};
  if(await ready().catch(()=>false))return;
  try{fs.unlinkSync(tmp(pid,'port'))}catch{}
  // the game needs its window (and Lua) before the trainer can hook in: retry while it is starting
  const until=Date.now()+waitMs;let injected=false,lastErr=null;
  while(Date.now()<until){if(!injected){try{await injectImpl(rt.inject,pid,rt.dll);injected=true}catch(e){lastErr=e;const other=!flipped&&/bitness/.test(e.message)?runtimeFor(m==='x64'?'x86':'x64'):null;if(other){rt=other;flipped=true;continue}if(/administrator|bitness/.test(e.message))throw e}}
   else if(await ready())return;
   if(!(await findPid(exe)))throw Error(label+' closed.');await sleep(1000)}
  throw lastErr&&!injected?lastErr:Error(label+' did not connect in time. Go to the game’s main menu or into a level, then try again.')}
 async function read(){const values={};let found=false;const targets=slots.filter(s=>s.cheat!==SPEED);
  for(const s of slots)if(s.cheat===SPEED){try{const m=/^speed\t([\d.eE+-]+)/.exec(await ask(SPEED));values[s.id]=m?Number(m[1]):MISSING}catch(e){if(!port)throw e;values[s.id]=MISSING}}
  if(targets.length){const r=rows(await ask('read '+targets.map(s=>s.cheat).join(' ')));const by=new Map(r.map(x=>[x[0],x[1]==='-'?null:Number(x[1])]));for(const s of targets){const v=by.get(s.cheat);values[s.id]=Number.isFinite(v)?v:MISSING;if(Number.isFinite(v))found=true}
   // 0.10.697: the player moved to another of the game's programs (Don't Starve Together: into the caves): follow them
   if(!found&&memCands.length>1)for(const c of memCands){if(c.port===port)continue;let n=0;try{n=await richness(c)}catch{}if(n>0){port=c.port;token=c.token;return read()}}}
  return {values,found}}
 async function status(){const {values,found}=await read();for(const id of Object.keys(recalc))if(on[id]!==undefined)values[id]=recalc[id];return {connected:true,loaded:true,pid:Number.isInteger(gamePid)&&gamePid>0?gamePid:undefined,player:found,paused:false,focused:true,controls:{...on},values}}
 async function setSpeed(value){const r=await ask(SPEED+' '+Math.min(10,Math.max(0.1,Number(value)||1)));if(/^ERR no speed/.test(r))throw Error(label+' can’t change its speed.');if(!/^OK/.test(r))throw Error('The game refused the speed')}
 async function write(s,value){if(s.cheat===SPEED)return setSpeed(value);if(isGroup(s.cheat))return hold(s,value);const r=await ask('write '+s.cheat+' '+Number(value));if(!/^OK/.test(r))throw Error(/missing/.test(r)?'Load into your save or a level first':'The game refused the value')}
 async function hold(s,value){if(s.cheat===SPEED)return setSpeed(value);const r=await ask('hold '+s.cheat+' '+Number(value));if(!/^OK/.test(r))throw Error(/missing/.test(r)?'Load into your save or a level first':'The game refused the value')}
 // A held value the game rebuilds nearly every frame never takes effect: report the game's own value so Check in game hides it
 async function watchHold(s){if(s.cheat===SPEED||isGroup(s.cheat)||gm.timerKind(leaf(s.cheat)))return;await sleep(500);let r;try{r=rows(await ask('holds'))}catch{return}const row=r.find(x=>x[0]===s.cheat);if(!row)return;const frames=Number(row[1]),fights=Number(row[2]),seen=Number(row[3]);if(frames>=6&&fights/frames>=0.3&&Number.isFinite(seen))recalc[s.id]=seen}
 async function unhold(ids){const cheats=ids.map(id=>slots.find(x=>x.id===id)?.cheat).filter(c=>c&&c!==SPEED);if(cheats.length)try{await ask('unhold '+cheats.join(' '))}catch{}}
 function startFreeze(){if(freezer)return;freezer=timers.setInterval(()=>{if(!Object.keys(on).length||!port)return;chain=chain.catch(()=>{}).then(async()=>{for(const id of Object.keys(on)){const s=slots.find(x=>x.id===id);if(s)try{await hold(s,on[id])}catch{}}})},freezeMs)}
 function stopFreeze(){if(freezer){timers.clearInterval(freezer);freezer=null}}
 async function off(id){const s=slots.find(x=>x.id===id);delete on[id];if(!Object.keys(on).length)stopFreeze();await unhold([id]);delete recalc[id];if(s&&saved[id]!==undefined&&!isGroup(s.cheat)){if(s.cheat===SPEED)await setSpeed(1);else await write(s,saved[id])} /* groups: unhold already put every entry's own value back */delete saved[id]}
 async function scanValues(all){const raw=await ask('scan',{timeoutMs:40000});lastRaw=raw;const list=groupRows(scanRows(raw));/* 0.10.697: settings tables in capitals (TUNING) are read when things are made, so they are not offered to the AI either */let pick=all?list.filter(v=>!CAPS_TABLE(parentOf(vpath(v.full)))):list.filter(v=>wantedPath(v.full,v.value));pick.sort((a,b)=>score(b)-score(a));if(!all){const per=new Map();pick=pick.filter(v=>{const k=v.group?v.path:statOf(v.full);const n=(per.get(k)||0)+1;per.set(k,n);return n<=2})}return pick}
 function handle(action,value){const task=chain.catch(()=>{}).then(async()=>{
  if(action==='attach'){if(!value||!Array.isArray(value.slots))throw Error('Missing game profile');slots=value.slots.filter(s=>s&&OPT.test(s.id)&&isTarget(s.cheat)).map(s=>({id:s.id,cheat:s.cheat}));await connect(value);return status()}
  if(!port&&action!=='detach')throw Error('Turn on the '+label+' trainer first');
  if(action==='status')return status();
  if(action==='scan')return lastScan;
  if(action==='discover'||action==='scan-all'){const all=action==='scan-all';const list=await scanValues(all);lastScan=list.slice(0,all?2000:300).map(v=>({node:v.node,path:v.path,value:v.value,...(v.group?{group:{count:v.group.count,max:v.group.max,median:v.group.median,scope:v.group.scope},label:v.path+' (all '+v.group.count+' '+v.group.scope+')'}:{})}));if(all)return lastScan;
   const opts=optionsFor(list.slice(0,40),value?.existing||[]);opts.push(...switchOptions(lastRaw,[...(value?.existing||[]),...opts]));
   if(!(value?.existing||[]).some(o=>o?.lua?.cheat===SPEED)&&love)try{if(/^speed\t/.test(await ask(SPEED)))opts.push({...SPEED_OPTION})}catch{}
   for(const o of opts){const s=slotFor(o);if(s&&!slots.some(x=>x.cheat===s.cheat))slots.push(s)}return opts}
  if(action==='control'){const s=slots.find(x=>x.id===value?.id);if(!s)throw Error('Unknown cheat');
   if(value.enabled){if(saved[s.id]===undefined){const st=await read();if(st.values[s.id]===MISSING)throw Error('Load into your save or a level first');saved[s.id]=st.values[s.id]}const n=Number(value.value),v=Number.isFinite(n)?n:0;await hold(s,v);on[s.id]=v;startFreeze();await watchHold(s)}else await off(s.id);
   return status()}
  // Pause (v0.10.458): love.update gets dt 0 for 5 s; game-pause.cjs renews it while paused
  if(action==='pause'){if(!love)throw Error('Pause isn’t available for this game yet.');const r=await ask('pause '+(value?.paused===true?'on':'off'));if(/^ERR unknown command/.test(r))throw Error('Pause needs the newest CheeseDigg game files. Turn the trainer off and on again.');if(/^ERR no pause/.test(r))throw Error(label+' can’t be paused right now.');const m=/^pause\t([01])/.exec(r);if(!m)throw Error('The game refused to pause');return {paused:m[1]==='1',ours:m[1]==='1'}}
  if(action==='restore'){try{await ask('pause off')}catch{}for(const id of Object.keys(on))await off(id);return status()}
  if(action==='detach'){stopFreeze();try{await ask('pause off')}catch{}try{for(const id of Object.keys(on))await off(id)}catch{}port=null;return {controls:{}}}
  throw Error('Unknown trainer request')});chain=task;return task}
 async function stop(){stopFreeze();if(port)await handle('detach').catch(()=>{})}
 return {handle,stop}}
function moduleFor(id){return {id,generic:true,actions:{},createAdapter:label=>createLuaAdapter({label:label||'Game'}),prepareAttach:(definition,installed)=>profileFor(definition,installed)}}
// Server side (v0.10.798): which (grouped) scan rows become tricks. rows = [{full,node,path,value,depth,group?}]
function pick(list,all){list=(Array.isArray(list)?list:[]).filter(v=>v&&typeof v.full==='string'&&TARGET.test(v.full)&&typeof v.path==='string'&&typeof v.node==='string'&&Number.isFinite(Number(v.value)));let pick=all?list.filter(v=>!CAPS_TABLE(parentOf(vpath(v.full)))):list.filter(v=>wantedPath(v.full,v.value));pick.sort((a,b)=>score(b)-score(a));if(!all){const per=new Map();pick=pick.filter(v=>{const k=v.group?v.path:statOf(v.full);const n=(per.get(k)||0)+1;per.set(k,n);return n<=2})}return pick}
// Server side (v0.10.799): the game's own on/off switches. rows = ['path\tbool:0|1\tdepth', ...]
function switches(rows,existing){const lines=(Array.isArray(rows)?rows:[]).filter(l=>typeof l==='string'&&l.length<400).slice(0,60000);const ex=(Array.isArray(existing)?existing:[]).filter(o=>o&&typeof o==='object').slice(0,2000).map(o=>({id:String(o.id||'').slice(0,80),name:String(o.name||'').slice(0,80),lua:{cheat:String(o.cheat||'').slice(0,400)}}));return switchOptions(lines.join('\n'),ex)}
module.exports={pick,switches,switchOptions,builtInLua,groupRows,mergeRepeated,isGroup,RUNTIME,TARGET,PATH,SPEED,luaDll,gameExecutable,supported,runtimeFor,wantedPath,scanRows,slotFor,optionsFor,aiOption,pruneOptions,profileFor,removeBridge,request,createLuaAdapter,moduleFor};
