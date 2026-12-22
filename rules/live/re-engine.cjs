// The trick-picking rules for engine/re-engine.cjs: which scanned values make good tricks.
'use strict';
// 2026-12-04 RE Engine games (Monster Hunter Rise, Resident Evil 2/3/4/7/8, Devil May Cry 5...).
// ReEngineBridge.exe (first-party) reads the game's own type database from outside the game and writes plain values
// reached from the game's singletons. No injection, no game files changed. Paths: "<singleton type>|field.field[0].field".
const {spawn,execFile}=require('node:child_process'),path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto'),readline=require('node:readline');
const gm=require('./gamemaker-live.cjs');
const OPT=/^[a-z0-9][a-z0-9-]{0,63}$/;
// a step is a field (optionally [index]) or "@ns/Type" = the GameObject's component of that type (0.10.707)
const STEP='(?:[A-Za-z_<][A-Za-z0-9_<>]{0,99}(?:\\[\\d{1,3}\\])?|@[A-Za-z_][A-Za-z0-9_/`<>+]{0,159})';
const PATH=new RegExp('^[A-Za-z_][A-Za-z0-9_.`<>+]{0,159}\\|'+STEP+'(?:\\.'+STEP+'){0,7}$');
const MISSING=-99999;
// Safety check: tricks switch off when other players join.
const ONLINE=[{id:'zz-online-0',path:'snow.LobbyManager|currentQuestPlayerCount',bad:v=>v>1}];
const ONLINE_MSG='Tricks are off while other players are with you. CheeseDigg is for single-player only.';
const BRIDGE=path.join(__dirname,'..','trainer-runtime','re-engine','ReEngineBridge.exe').replace('app.asar'+path.sep,'app.asar.unpacked'+path.sep);
const HELPER_EXE=/^(unins\w*|uninstall\w*|crash\w*|.*crashreport.*|setup|vc_?redist.*|dxsetup|.*launcher.*|.*updater.*|.*benchmark.*)\.exe$/i;

function list(dir){try{return fs.readdirSync(dir,{withFileTypes:true})}catch{return []}}
// an RE Engine game keeps its data in re_chunk_000.pak next to its program
function isReGame(install){return list(install).some(e=>e.isFile()&&/^re_chunk_000\.pak$/i.test(e.name))}
function gameExecutable(install){let best=null,size=-1;for(const e of list(install)){if(!e.isFile()||!/\.exe$/i.test(e.name)||HELPER_EXE.test(e.name))continue;let s=0;try{s=fs.statSync(path.join(install,e.name)).size}catch{}if(s>size){size=s;best=e.name}}return best}
function bridgeReady(){try{const sha=fs.readFileSync(BRIDGE+'.sha256','utf8').trim();return crypto.createHash('sha256').update(fs.readFileSync(BRIDGE)).digest('hex')===sha}catch{return false}}
function supported(install){if(!isReGame(install))return {ok:false,reason:'This isn’t an RE Engine game'};if(process.platform!=='win32')return {ok:false,reason:'RE Engine tricks need Windows'};const exe=gameExecutable(install);if(!exe)return {ok:false,reason:'The game’s program was not found'};const m=gm.machine(path.join(install,exe));if(m!=='x64')return {ok:false,reason:'Only 64-bit RE Engine games are supported'};if(!bridgeReady())return {ok:false,reason:'The RE Engine helper is not built yet. Run: npm run build -- re-engine'};return {ok:true,exe,machine:m}}

// ---- picking values ----
const anchorOf=p=>p.slice(0,p.indexOf('|')),stepsOf=p=>p.slice(p.indexOf('|')+1).split('.');
const cleanStep=s=>{s=String(s).replace(/\[\d+\]$/,'');const m=/^<([^>]+)>k__BackingField$/.exec(s);return m?m[1]:s};
const wordName=s=>cleanStep(s).replace(/^(m_|_+)/,'').replace(/^r_/,'');
const GENERIC=/^(value|val|num|count|point|points|amount|now|current|cur)$/i;
// a leaf called "Value" takes its owner's name: _HandMoney._Value -> HandMoney
function nameOf(full){const s=stepsOf(full);const a=wordName(s[s.length-1]||'');if(GENERIC.test(a)&&s.length>1)return wordName(s[s.length-2]).replace(/(.)Data$/,'$1');return a}
const parentOf=p=>{const s=stepsOf(p);return anchorOf(p)+'|'+s.slice(0,-1).join('.')};
const JUNK=/(^|_)(id|ids|index|idx|no|hash|seed|version|frame|frames|timer|time|sec|tick|count|capacity|offset|scale|rate|ratio|speed|angle|rot|rotation|pos|position|dir|vec|size|width|height|alpha|color|layer|flag|flags|mask|type|kind|state|mode|step|phase|request|req|prev|old|last|cache|debug|log|sound|se|bgm|camera|cam|motion|anim|effect|ui|gui|icon|sort|order|max|min|limit|lv|level|cost|backup|distance|navi|per|interval|ec|stock|lost|buff|cache|rand|random|wait|delay|cool|cooldown|group|skin|total|zone|penalty|start|added|u|v|default|save|threshold|threashold|caution|dying|target|attribute|category|radius|depth|menu|minutes|source|validate|rno|length|bits|ik|weight|period|inhibit|priority|ray|check|view|contact|pools|pedometer|distance|moving|hash|number|fps|span|motor|power|bounce|intensity|multipler|iblboost|interpolation|vib|duration|bit|parallel|gimmick|handle|scheduling|cursor|damping|wince|break|acceptable|accept|force|info|list|unit|original|water|head|cnt|clear|counter|used)($|_)/i;
const BAD_PLACE=/(UserData|Param|Setting|Config|Debug|Camera|Sound|Wwise|Gui|Effect|Shell|Fsm|Motion|Anim|Network|Net[A-Z]|Online|Session|Lobby|Steam|Achievement|Trophy|Save[A-Z]|Option|Input|Pad|Graphic|Render|Movie|Event|Tutorial|Quest[A-Z]*Data|Light|Charamake|CharaMake|Makeup|Customize|Face[A-Z_]|Hair|Cache|Conf[A-Z_]|ConfData|Servant|Kitchen|Facility|Shop|Skill|Weapon|Armor[A-Z]|Equip|Enemy|Npc|NPC|Otomo|Monster|Boss|Em\d|Accessib|Optimiz|Terrain|Env[A-Z]|Font|Binder|Resource|Scene|Stream|Partial|Buffer|MapManager|Record|Spawn|Drop|ToneMap|Fog|Bloom|SSAO|RayTrace|Post[A-Z]|Exposure|Volumetric)/;
const PLAYER=/(Player|Hunter|Hero|Character|Chara|Survivor|Leon|Ethan)/;
// "hp" only as its own word (HP, maxHp, _hp), not inside words like crouchProhibition
const VITAL={test:n=>/vital|health|life|stamina|energy|mana|armou?r/i.test(n)||/(^|_|[a-z0-9])(HP|Hp)(?![a-z])|(^|_)hp(?![a-z])/.test(n)};
const MONEY=/money|zenny|gold|coin|cash|point|pts|credit|wallet|ammo|scrap|lei/i;
function snake(n){return String(n).replace(/([a-z0-9])([A-Z])/g,'$1_$2').toLowerCase()}
// "@ns/Type" steps are GameObject components (0.10.707): their class names are not places, but a component holds lots of
// tuning, so only strongly named values (health, money, a god-mode switch) count there
const placeOf=full=>full.replace(/\.@[^.]+/g,'').replace(/\[\d+\]/g,'');
const inComponent=full=>/\.@/.test(full);
function wantedRow(r){if(!PATH.test(r.full))return false;const name=nameOf(r.full);if(!name||name.length<3||!/[a-z]{2}/i.test(name))return false;const st=stepsOf(r.full);if(st.length===1&&GENERIC.test(wordName(st[0])))return false;if(!/(Manager|Holder|Service|Director|System)$/.test(anchorOf(r.full)))return false;if(r.type==='bool')return SWITCH.test(name);if(!Number.isFinite(r.value)||Math.abs(r.value)>1e9)return false;if(BAD_PLACE.test(placeOf(r.full))||/Default/.test(placeOf(r.full)))return false;if(inComponent(r.full)&&!VITAL.test(name)&&!MONEY.test(name))return false;if(/^exp$/i.test(name)&&!Number.isInteger(r.value))return false;if(snake(name).split('_').some(w=>JUNK.test(w)))return /^(vital|health|hp|life|stamina|energy|mana)_?max$|^max_?(vital|health|hp|life|stamina|energy|mana)$/i.test(snake(name).replace(/_/g,''))||/^(vital|health|hp|life|stamina|energy|mana)_max$|^max_(vital|health|hp|life|stamina|energy|mana)$/i.test(snake(name));return true}
const SWITCH=/^(is_?)?(invincib\w*|invulnerab\w*|god_?mode|immortal|no_?damage|infinite\w*|unlimited\w*|muteki)$/i;
function score(r){const name=nameOf(r.full),depth=stepsOf(r.full).filter(s=>!s.startsWith('@')).length-1;return (MONEY.test(name)?6:0)+(VITAL.test(name)?6:0)+(PLAYER.test(r.full)?4:0)+(/\[0\]/.test(r.full)?1:0)+(/Data(Manager)?\|/.test(r.full)?2:0)+(/^max|Max$/i.test(name)?-1:0)-depth*0.8+(r.value===0?-2:0)}
function pick(rows,all){let r;if(all){/* the AI list: wanted values first, then other values outside settings/visual places; one per name and value; kept small (the AI request has a size limit) */r=rows.filter(x=>PATH.test(x.full)&&(x.type!=='bool'||SWITCH.test(nameOf(x.full)))&&!BAD_PLACE.test(placeOf(x.full))&&nameOf(x.full).length>=3);const w=new Set(rows.filter(wantedRow));r.sort((a,b)=>(w.has(b)?20:0)+score(b)-(w.has(a)?20:0)-score(a));const firsts=new Set(r.map(v=>v.full));r=r.filter(v=>{const f=v.full.replace(/\[[1-9]\d*\]/g,'[0]');return f===v.full||!firsts.has(f)});const per=new Map();r=r.filter(v=>{const k=nameOf(v.full).toLowerCase()+'|'+v.value;const n=(per.get(k)||0)+1;per.set(k,n);return n<=1});return r.slice(0,900)}r=rows.filter(wantedRow);r.sort((a,b)=>score(b)-score(a));const firsts=new Set(r.map(v=>v.full));r=r.filter(v=>{const f=v.full.replace(/\[[1-9]\d*\]/g,'[0]');return f===v.full||!firsts.has(f)});const per=new Map();r=r.filter(v=>{const k=nameOf(v.full).toLowerCase()+'|'+v.value;const n=(per.get(k)||0)+1;per.set(k,n);return n<=1});return r}
function scanRows(data){const out=[];for(const x of (data&&Array.isArray(data.rows)?data.rows:[])){const full=String(x.anchor||'')+'|'+String(x.path||'');if(!PATH.test(full))continue;const v=Number(x.value);if(!Number.isFinite(v))continue;out.push({full,node:parentOf(full),path:nameOf(full),value:v,type:String(x.type||''),cls:String(x.class||'')})}return out}

// ---- tricks ----
function slugOf(s){return String(s).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')}
function optionFor(c,seen,names){const full=c.full||(c.node+'.'+c.path);const name=nameOf(full),sw=c.type==='bool'||c.kind==='bool',money=MONEY.test(name);let label=(sw?gm.friendly(name).replace(/^Is /,''):gm.friendly(name)).replace(/\bVital\b/g,'Health').replace(/^Hand Money$/,'Money').replace(/^(Current )?Hit ?Point$/,'Health').replace(/^Rem /,'Remaining ');if(names){let n=label,k=2;while(names.has(n))n=label+' ('+(k++)+')';names.add(n);label=n}
 let id=('set-'+slugOf(name)).slice(0,60);while(seen.has(id))id=id.slice(0,56)+'-'+seen.size;seen.add(id);
 const float=/float/.test(c.type||c.kind||'')||!Number.isInteger(c.value);
 const range=sw?{min:0,max:1,step:1,default:1}:gm.safeRange(money,c.value,name);
 return {id,name:label,category:money?'Inventory':VITAL.test(name)?'Player':'Game',type:sw?'toggle':'number',...range,...(!sw&&float&&range.step>=1?{step:0.1}:{}),description:sw?'Switches “'+name+'” on while the trick is on.':'Sets “'+name+'” and keeps it there while the trick is on.',implementation:'re-engine-v1',re:{path:full},allowUntested:true}}
function aiOption(c,p,seen,names){const o=optionFor(c,seen,names);const n=String(p.name||'').replace(/[\u0000-\u001f<>]/g,'').trim().slice(0,40);if(n&&!names.has(n)){names.delete(o.name);o.name=n;names.add(n)}return {...o,category:['Player','Movement','Inventory','World','Combat'].includes(p.category)?p.category:o.category,description:String(p.description||o.description).slice(0,160),aiPicked:true}}
function optionsFor(rows,existing=[]){const seen=new Set(existing.map(o=>o.id)),have=new Set(existing.map(o=>o.re?.path)),names=new Set(existing.map(o=>o.name)),out=[];for(const r of rows){if(have.has(r.full))continue;have.add(r.full);out.push(optionFor(r,seen,names))}return out}
function slotFor(o){if(!o||o.implementation!=='re-engine-v1'||!OPT.test(o.id||''))return null;const p=String(o.re?.path||'');if(!PATH.test(p))return null;const min=Number(o.min),max=Number(o.max);return {id:o.id,path:p,min:Number.isFinite(min)?min:-1e9,max:Number.isFinite(max)?max:1e9}}
// one trick per game value; a copy in another list entry ([1], [2]: usually another player or a spare slot) is dropped when the same value exists at [0]
function pruneOptions(options){const paths=new Set(options.map(o=>o?.re?.path).filter(Boolean));const seen=new Set();return options.filter(o=>{const t=o?.re?.path;if(!t)return true;if(seen.has(t))return false;seen.add(t);const first=t.replace(/\[[1-9]\d*\]/g,'[0]');if(first!==t&&paths.has(first))return false;return true})}
function profileFor(definition,installed){if(!installed?.installed||!installed.executable)throw Error('Install the game first.');const slots=(definition.options||[]).map(slotFor).filter(Boolean).slice(0,96);
 return {executable:installed.executable,install:installed.install||path.dirname(installed.executable),name:String(definition.name||'the game').slice(0,120),appId:/^\d{1,10}$/.test(String(definition.steamAppId||''))?String(definition.steamAppId):'',slots}}
function removeBridge(){}

// ---- talking to the bridge ----
function processId(exe){return new Promise(res=>{if(process.platform!=='win32')return res(null);execFile(require('../../lib/system.cjs').tasklist,['/FI','IMAGENAME eq '+path.basename(exe),'/NH','/FO','CSV'],{windowsHide:true,timeout:8000},(e,out)=>{if(e)return res(null);const m=/^"([^"]+)","(\d+)"/m.exec(String(out));res(m&&m[1].toLowerCase()===path.basename(exe).toLowerCase()?Number(m[2]):null)})})}
function createReAdapter({label='Game',spawnProcess=spawn,findPid=processId,startGame=null,waitMs=150000,sleep=ms=>new Promise(r=>setTimeout(r,ms))}={}){
 let child=null,pending=null,slots=[],lastScan=[],chain=Promise.resolve(),profile=null;
 function startBridge(){if(child)return;if(!bridgeReady())throw Error('The RE Engine helper is not built yet. Run: npm run build -- re-engine');const c=spawnProcess(BRIDGE,[],{windowsHide:true,stdio:['pipe','pipe','pipe']});child=c;c.stderr?.resume();
  readline.createInterface({input:c.stdout}).on('line',line=>{if(child!==c||!pending)return;const p=pending;pending=null;clearTimeout(p.timer);let r;try{r=JSON.parse(line)}catch{return p.reject(Error('Invalid trainer answer'))}r.ok?p.resolve(r.data):p.reject(Error(r.error||'Request failed'))});
  const gone=()=>{if(child!==c)return;child=null;if(pending){clearTimeout(pending.timer);pending.reject(Error(label+' trainer closed'));pending=null}};c.on('error',gone);c.on('exit',gone);c.stdin.on('error',()=>{})}
 function send(action,value,timeoutMs=15000){return new Promise((resolve,reject)=>{if(!child)return reject(Error('Turn on the '+label+' trainer first'));const p={resolve,reject,timer:setTimeout(()=>{if(pending===p){pending=null;reject(Error(label+' did not answer in time'))}},timeoutMs)};pending=p;child.stdin.write(JSON.stringify({action,value})+'\n')})}
 const launch=startGame||(pr=>{const env={...process.env};if(pr.appId){env.SteamAppId=pr.appId;env.SteamGameId=pr.appId}const c=spawn(pr.executable,[],{cwd:path.dirname(pr.executable),env,detached:true,stdio:'ignore',windowsHide:false});c.on('error',()=>{});c.unref()});
 // Offline only: values that show other players are with you. Tricks refuse to turn on, and switch off, while one says so.
 const guardOn=st=>ONLINE.some(g=>Number.isFinite(st?.values?.[g.id])&&g.bad(st.values[g.id]));
 const toBridge=()=>slots.concat(ONLINE.map(g=>({id:g.id,path:g.path,min:-1e9,max:1e9}))).map(s=>({id:s.id,path:s.path,min:s.min,max:s.max}));
 const fill=st=>{const online=guardOn(st);const values={...(st?.values||{})};for(const g of ONLINE)delete values[g.id];for(const s of slots)if(!Number.isFinite(values[s.id]))values[s.id]=MISSING;return {...st,online,connected:!!st?.connected,player:Object.values(values).some(v=>v!==MISSING),paused:false,focused:true,controls:{...(st?.controls||{})},values}};
 async function connect(pr){startBridge();let pid=await findPid(pr.executable);if(!pid){launch(pr);const until=Date.now()+waitMs;while(Date.now()<until&&!(pid=await findPid(pr.executable)))await sleep(1000);if(!pid)throw Error(label+' did not start. Start it yourself, then try again.')}
  const until=Date.now()+waitMs;let last;while(Date.now()<until){try{return await send('attach',{executable:pr.executable,slots:toBridge()},60000)}catch(e){last=e;if(/version|isn.t supported/i.test(e.message))throw e;if(!(await findPid(pr.executable)))throw Error(label+' closed.')}await sleep(2500)}
  throw Error(label+' did not get ready in time'+(last?': '+last.message:''))}
 async function scanValues(all){return pick(scanRows(await send('scan',{max:12000},90000)),all)}
 function handle(action,value){const task=chain.catch(()=>{}).then(async()=>{
  if(action==='attach'){if(!value||!Array.isArray(value.slots))throw Error('Missing game profile');profile=value;slots=value.slots.filter(s=>s&&OPT.test(s.id)&&PATH.test(s.path));return fill(await connect(value))}
  if(!child&&action==='detach')return {controls:{}};
  if(!child)throw Error('Turn on the '+label+' trainer first');
  if(action==='status'){const st=await send('status');if(guardOn(st)&&Object.keys(st.controls||{}).length)return {...fill(await send('restore')),online:true};return fill(st)}
  if(action==='scan')return lastScan;
  if(action==='discover'||action==='scan-all'){const all=action==='scan-all';const found=await scanValues(all);lastScan=found.slice(0,all?3000:300).map(v=>({node:v.node,path:v.path,value:v.value,full:v.full,kind:v.type}));if(all)return lastScan;
   const opts=optionsFor(found.slice(0,30),value?.existing||[]);const add=opts.map(slotFor).filter(Boolean).filter(s=>!slots.some(x=>x.path===s.path));if(add.length){slots.push(...add);await send('attach',{executable:profile.executable,slots:toBridge()},60000)}return opts}
  if(action==='control'){const s=slots.find(x=>x.id===value?.id);if(!s)throw Error('Unknown trick');if(value.enabled===true&&guardOn(await send('status')))throw Error(ONLINE_MSG);return fill(await send('control',{id:s.id,enabled:value.enabled===true,value:Number(value.value)}))}
  if(action==='pause')throw Error('Pause isn’t available for this game yet.');
  if(action==='restore')return fill(await send('restore'));
  if(action==='detach'){try{await send('detach')}catch{}try{child.stdin.end()}catch{}child=null;return {controls:{}}}
  throw Error('Unknown trainer request')});chain=task;return task}
 async function stop(){if(child)await handle('detach').catch(()=>{})}
 return {handle,stop}}
function moduleFor(id){return {id,generic:true,actions:{},createAdapter:label=>createReAdapter({label:label||'Game'}),prepareAttach:(definition,installed)=>profileFor(definition,installed)}}
module.exports={PATH,BRIDGE,isReGame,gameExecutable,supported,bridgeReady,nameOf,scanRows,wantedRow,pick,slotFor,optionFor,optionsFor,aiOption,pruneOptions,profileFor,removeBridge,createReAdapter,moduleFor};
