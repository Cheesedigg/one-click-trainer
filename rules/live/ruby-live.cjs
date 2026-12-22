// The trick-picking rules for engine/ruby-live.cjs: which scanned values make good tricks.
'use strict';
// RPG Maker XP / VX / VX Ace live trainer (adapter "ruby-live", 0.10.726). These games run their game in Ruby inside the RGSS
// runtime (RGSS1/2/3, always 32-bit). CheeseDigg loads its own bridge (trainer-runtime/ruby/x86/CheeseDiggRuby-<hash>.dll) into
// the RUNNING game with CheeseDiggInject.exe; the bridge loads a fixed Ruby helper into the game once and answers a few commands
// (read, write, hold, scan) on the game's own thread. Nothing CheeseDigg sends is run as code, nothing is written to the game
// folder, saves are untouched. A value: "$game_party.@gold", "$game_actors.@data[1].@hp" ($game_ global + instance variables).
const {spawn,execFile}=require('node:child_process'),path=require('node:path'),fs=require('node:fs'),net=require('node:net'),crypto=require('node:crypto'),os=require('node:os');
const OPT=/^[a-z0-9][a-z0-9-]{0,63}$/,PATH=/^\$game_[a-z_]{1,40}(\.@[A-Za-z_][A-Za-z0-9_]{0,63}(\[\d{1,5}\]){0,3}){1,7}$/,FREEZE_MS=250,MISSING=-99999;
const unpacked=p=>p.replace('app.asar'+path.sep,'app.asar.unpacked'+path.sep);
const RUNTIME=unpacked(path.join(__dirname,'..','trainer-runtime','ruby','x86')),INJECT=unpacked(path.join(__dirname,'..','trainer-runtime','lua','x86','CheeseDiggInject.exe'));
let checked=null;
function runtime(){try{const [name,sha]=fs.readFileSync(path.join(RUNTIME,'current.txt'),'utf8').trim().split(/\s+/);if(!/^CheeseDiggRuby-[0-9a-f]{8}\.dll$/.test(name||'')||!/^[0-9a-f]{64}$/.test(sha||''))return null;
 const dll=path.join(RUNTIME,name),st=fs.statSync(dll),key=dll+'|'+st.size+'|'+st.mtimeMs;if(checked?.key!==key)checked={key,ok:crypto.createHash('sha256').update(fs.readFileSync(dll)).digest('hex')===sha};
 return checked.ok&&fs.existsSync(INJECT)?{dll}:null}catch{return null}}

// ---- The game ----
// RGSS games: Game.ini names the runtime (Library=System\RGSS301.dll), or an RGSS*.dll sits next to Game.exe / in System
function rgssOf(install){try{const ini=fs.readFileSync(path.join(install,'Game.ini'),'latin1');const m=/^\s*Library\s*=\s*(.+?)\s*$/im.exec(ini);if(m&&/rgss\d+\w*\.dll$/i.test(m[1]))return path.basename(m[1])}catch{}
 for(const d of ['','System'])try{const f=fs.readdirSync(path.join(install,d)).find(n=>/^rgss\d+\w*\.dll$/i.test(n));if(f)return f}catch{}return null}
function gameExecutable(install){try{const f=fs.readdirSync(install).find(n=>/^game\.exe$/i.test(n));return f||null}catch{return null}}
const isRgss=install=>!!(rgssOf(install)&&gameExecutable(install));
function supported(install){if(process.platform!=='win32')return {ok:false,reason:'Live RPG Maker cheats need Windows'};if(!isRgss(install))return {ok:false,reason:'Not an RPG Maker XP / VX / VX Ace game'};
 if(!runtime())return {ok:false,reason:'The RPG Maker helper is not built yet. Run: npm run build -- ruby'};return {ok:true,exe:gameExecutable(install),rgss:rgssOf(install)}}

// ---- Cheats ----
const slotFor=o=>o&&o.implementation==='ruby-live-v1'&&OPT.test(o.id||'')&&PATH.test(o.rb?.cheat||'')?{id:o.id,cheat:o.rb.cheat}:null;
const leaf=p=>(/[.]@([A-Za-z_][A-Za-z0-9_]*)$/.exec(p)||[])[1]||'';
// VX Ace keeps an actor's 8 base stats as a list: param_plus[0..7]
const PARAMS=['Max HP','Max MP','Attack','Defense','Magic Attack','Magic Defense','Agility','Luck'];
const VITAL={hp:'HP',mp:'MP',sp:'SP',tp:'TP'};
// XP keeps them as separate values: maxhp_plus, str_plus ...
const PLUS={maxhp_plus:'Max HP',maxsp_plus:'Max SP',str_plus:'Strength',dex_plus:'Dexterity',agi_plus:'Agility',int_plus:'Intelligence'};
function actorPaths(rows){const party=[];
 // VX Ace / VX: $game_party.@actors = actor ids; XP: actor objects listed directly
 for(const [p,k,v] of rows){const m=/^\$game_party\.@actors\[(\d+)\]$/.exec(p);if(m&&k==='n')party.push('$game_actors.@data['+Number(v)+']')}
 for(const [p] of rows){const m=/^(\$game_party\.@actors\[\d+\])\.@/.exec(p);if(m&&!party.includes(m[1]))party.push(m[1])}
 return party.slice(0,8)}
const big={min:0,max:99999999,step:1,default:99999};
// rows: [path, kind, value]; names: path -> actor name
function pick(rows,names){const out=[],byPath=new Map(rows.map(r=>[r[0],r]));const add=(path,label,cat,range,type='number')=>{const r=byPath.get(path);if(!r||r[1]!==(type==='toggle'?'b':'n'))return;out.push({path,label,cat,range,value:Number(r[2])})};
 add('$game_party.@gold','Gold','Inventory',big);
 for(const a of actorPaths(rows)){const who=names.get(a)||'Hero';
  for(const [v,l] of Object.entries(VITAL)){const r=byPath.get(a+'.@'+v);if(!r)continue;const cur=Number(r[2]);
   // TP (VX Ace) always runs 0..100; HP/MP/SP are locked at their value when the trick is built (usually full)
   add(a+'.@'+v,who+' '+l,'Party',v==='tp'?{min:0,max:100,step:1,default:100}:{min:0,max:Math.max(9999,cur),step:1,default:Math.max(cur,1)})}
  const lv=byPath.get(a+'.@level');if(lv)add(a+'.@level',who+' Level','Party',{min:1,max:99,step:1,default:Math.min(99,Number(lv[2])+10)});
  const ex=byPath.get(a+'.@exp');if(ex&&ex[1]==='n')add(a+'.@exp',who+' Experience','Party',big);
  PARAMS.forEach((l,i)=>add(a+'.@param_plus['+i+']',who+' '+l+' Bonus','Party',{min:0,max:9999,step:1,default:i<2?500:50}));
  for(const [v,l] of Object.entries(PLUS))add(a+'.@'+v,who+' '+l+' Bonus','Party',{min:0,max:9999,step:1,default:v.startsWith('max')?500:50})}
 return out}
function optionFor(c,seen,names){let id=('set-'+c.label.toLowerCase().replace(/[^a-z0-9]+/g,'-')).replace(/-+$/,'').slice(0,60);while(seen.has(id))id=id.slice(0,56)+'-'+seen.size;seen.add(id);
 let label=c.label,k=2;while(names.has(label))label=c.label+' ('+(k++)+')';names.add(label);
 return {id,name:label,category:c.cat,type:'number',...c.range,normal:c.value,description:'Sets “'+label+'” in the game and keeps it there while the cheat is on.',implementation:'ruby-live-v1',rb:{cheat:c.path},allowUntested:true}}
function optionsFor(list,existing=[]){const seen=new Set(existing.map(o=>o.id)),have=new Set(existing.map(o=>o.rb?.cheat)),names=new Set(existing.map(o=>o.name)),out=[];
 for(const c of list){if(have.has(c.path)||!PATH.test(c.path))continue;have.add(c.path);out.push(optionFor(c,seen,names))}return out}
// Improve with AI / Add a cheat: a value the player or the AI picked from the full scan
function aiOption(c,pick,seen,names){const base=optionFor({path:c.path,label:String(pick?.name||c.label||leaf(c.path)).replace(/[\u0000-\u001f<>]/g,'').trim().slice(0,40)||'Value',cat:'Game',range:/gold|money|exp/i.test(c.path)?big:{min:0,max:9999,step:1,default:Math.max(1,Number(c.value)||1)},value:c.value},seen,names);
 return {...base,category:['Party','Inventory','Game','World','Combat'].includes(pick?.category)?pick.category:base.category,description:String(pick?.description||base.description).slice(0,160),aiPicked:true}}
function pruneOptions(options){const seen=new Set();return options.filter(o=>{const t=o?.rb?.cheat;if(!t)return true;if(seen.has(t))return false;seen.add(t);return true})}
function profileFor(definition,installed){if(!installed?.installed||!installed.executable)throw Error('Install the game before turning on its trainer.');const slots=(definition.options||[]).map(slotFor).filter(Boolean).slice(0,96);
 return {executable:installed.executable,install:installed.install||path.dirname(installed.executable),name:String(definition.name||'the game').slice(0,120),appId:/^\d{1,10}$/.test(String(definition.steamAppId||''))?String(definition.steamAppId):'',slots}}

// ---- Talking to the game ----
function processId(exe){return new Promise(res=>{if(process.platform!=='win32')return res(null);const want=path.resolve(exe).toLowerCase();
 // every RPG Maker game is called Game.exe, so match the full path, not the name
 execFile(require('../../lib/system.cjs').powershell,['-NoProfile','-Command',"Get-Process -Name game -ErrorAction SilentlyContinue | ForEach-Object { $_.Id.ToString() + '|' + $_.Path }"],{windowsHide:true,timeout:10000},(e,out)=>{if(e)return res(null);
  for(const l of String(out).split(/\r?\n/)){const [id,p]=l.split('|');if(p&&path.resolve(p.trim()).toLowerCase()===want)return res(Number(id))}res(null)})})}
const tmp=(pid,ext)=>path.join(os.tmpdir(),'cheesedigg-rb-'+pid+ext);
function portFor(pid){try{const p=Number(fs.readFileSync(tmp(pid,'.port'),'utf8').trim());return p>=47973&&p<47983?p:null}catch{return null}}
function noteOf(pid){try{const s=fs.readFileSync(tmp(pid,'.port'),'utf8').trim();return /^ERR /.test(s)?s:null}catch{return null}}
function tokenOf(pid){try{const t=fs.readFileSync(tmp(pid,'.token'),'utf8').trim();return /^[0-9a-f]{48}$/.test(t)?t:null}catch{return null}}
function inject(pid){return new Promise((res,rej)=>{const r=runtime();if(!r)return rej(Error('The RPG Maker helper is not built yet. Run: npm run build -- ruby'));const token=crypto.randomBytes(24).toString('hex');fs.writeFileSync(tmp(pid,'.token'),token);try{fs.unlinkSync(tmp(pid,'.port'))}catch{}
 execFile(INJECT,[String(pid),r.dll],{windowsHide:true,timeout:20000},()=>res(token))})}
function request(port,line,{timeoutMs=8000}={}){return new Promise((resolve,reject)=>{const s=net.connect(port,'127.0.0.1');let out='',done=false;const end=(e,v)=>{if(done)return;done=true;clearTimeout(t);try{s.destroy()}catch{}e?reject(e):resolve(v)};const t=setTimeout(()=>end(Error('The game did not answer in time')),timeoutMs);
 s.setEncoding('utf8');s.on('connect',()=>s.write(line+'\n'));s.on('data',d=>{out+=d;if(out.length>8*1024*1024)end(Error('Answer too large'))});s.on('end',()=>end(null,out));s.on('close',()=>end(null,out));s.on('error',e=>end(e))})}
const rows=text=>String(text).split(/\r?\n/).filter(Boolean).map(l=>l.split('\t'));
const ERR={'ERR no-rgss':'This RPG Maker version is not supported live yet.','ERR no-ruby':'The game’s Ruby did not accept CheeseDigg’s helper.','ERR no-window':'The game window did not appear in time.'};

function createRubyAdapter({label='Game',spawnProcess=spawn,findPid=processId,send=request,injectImpl=inject,readPort=portFor,readToken=tokenOf,readNote=noteOf,waitMs=120000,freezeMs=FREEZE_MS,timers={setInterval,clearInterval}}={}){
 let port=null,token=null,gamePid=null,install=null,slots=[],lastScan=[],freezer=null,chain=Promise.resolve();const on={},saved={};
 const ask=async(line,o)=>{if(!port)throw Error('Turn on the '+label+' trainer first');let r;try{r=await send(port,token+' '+line,o)}catch{port=null;stopFreeze();throw Error(label+' closed or stopped answering')}
  if(/^ERR auth/.test(r)){port=null;throw Error('Connect to '+label+' again.')}if(/^ERR game busy/.test(r))throw Error(label+' is loading or paused. Try again in a moment.');return r};
 async function tryConnect(pid,tk){const p=readPort(pid);if(!p||!tk)return false;try{const r=await send(p,tk+' ping',{timeoutMs:4000});if(!/^OK CheeseDigg-Ruby/.test(r))return false;port=p;token=tk;gamePid=pid;return true}catch{return false}}
 async function connect(profile){if(port)return;install=profile.install;const exe=profile.executable;let pid=await findPid(exe);
  if(pid&&await tryConnect(pid,readToken(pid)))return;
  if(!pid){const env={...process.env};if(profile.appId)env.SteamAppId=env.SteamGameId=profile.appId;
   try{const c=spawnProcess(exe,[],{cwd:install,detached:true,stdio:'ignore',env});c.on?.('error',()=>{});c.unref?.()}catch(e){throw Error(label+' could not be started: '+e.message)}
   const until=Date.now()+waitMs;while(!pid&&Date.now()<until){await new Promise(r=>setTimeout(r,800));pid=await findPid(exe)}if(!pid)throw Error(label+' did not start in time.')}
  const tk=await injectImpl(pid);const until=Date.now()+waitMs;
  while(Date.now()<until){await new Promise(r=>setTimeout(r,500));if(await tryConnect(pid,tk))return;const note=readNote(pid);if(note)throw Error(ERR[note]||label+' could not be read live ('+note.slice(4)+').');if(!(await findPid(exe)))throw Error(label+' closed while CheeseDigg was connecting.')}
  throw Error(label+' did not connect in time. Close the game and try again.')}
 async function read(){const values={};let found=false;if(!slots.length)return {values,found};const r=rows(await ask('read '+slots.map(s=>s.cheat).join(' ')));const by=new Map(r.map(x=>[x[0],x[1]==='n'||x[1]==='b'?Number(x[2]):null]));
  for(const s of slots){const v=by.get(s.cheat);values[s.id]=Number.isFinite(v)?v:MISSING;if(Number.isFinite(v)&&/^\$game_(actors|party)/.test(s.cheat))found=true}return {values,found}}
 async function status(){const {values,found}=await read();return {connected:true,loaded:true,pid:gamePid||undefined,player:found,paused:false,focused:true,controls:{...on},values}}
 async function write(s,v){const r=await ask('write '+s.cheat+' '+Number(v));if(!/^OK/.test(r))throw Error(/missing/.test(r)?'Start or load your game first':'The game refused the value')}
 async function hold(s,v){const r=await ask('hold '+s.cheat+' '+Number(v));if(!/^OK/.test(r))throw Error(/missing/.test(r)?'Start or load your game first':'The game refused the value')}
 function startFreeze(){if(freezer)return;freezer=timers.setInterval(()=>{if(!port||!Object.keys(on).length)return;chain=chain.catch(()=>{}).then(async()=>{for(const id of Object.keys(on)){const s=slots.find(x=>x.id===id);if(s)try{await hold(s,on[id])}catch{}}})},freezeMs)}
 function stopFreeze(){if(freezer){timers.clearInterval(freezer);freezer=null}}
 async function off(id){const s=slots.find(x=>x.id===id);delete on[id];if(!Object.keys(on).length)stopFreeze();if(s)try{await ask('unhold '+s.cheat)}catch{}if(s&&saved[id]!==undefined)await write(s,saved[id]);delete saved[id]}
 async function scanRows(){const r=rows(await ask('scan',{timeoutMs:20000}));const names=new Map();const data=[];
  for(const x of r){if(x[0]==='#name'){names.set(x[1],x[2]);continue}if(PATH.test(x[0]||'')&&(x[1]==='n'||x[1]==='b'))data.push(x)}return {data,names}}
 function handle(action,value){const task=chain.catch(()=>{}).then(async()=>{
  if(action==='attach'){if(!value||!Array.isArray(value.slots))throw Error('Missing game profile');slots=value.slots.filter(s=>s&&OPT.test(s.id)&&PATH.test(s.cheat||'')).map(s=>({id:s.id,cheat:s.cheat}));await connect(value);return status()}
  if(!port&&action!=='detach')throw Error('Turn on the '+label+' trainer first');
  if(action==='status')return status();
  if(action==='scan')return lastScan;
  if(action==='discover'){const {data,names}=await scanRows();const list=pick(data,names);lastScan=data.slice(0,300).map(x=>({path:x[0],value:Number(x[2])}));const opts=optionsFor(list,value?.existing||[]);for(const o of opts){const s=slotFor(o);if(s&&!slots.some(x=>x.cheat===s.cheat))slots.push(s)}return opts}
  if(action==='scan-all'){const {data,names}=await scanRows();
   // the AI list: numbers only, the game's own named variables kept with their names; screen/animation bookkeeping left out
   lastScan=data.filter(x=>x[1]==='n'&&!/\.@(display_|real_|anime|pattern|blend|opacity|bush|animation|balloon|jump|stop_count|move_|new_|original_|priority|tile_id|character_index|direction|through|step_anime)/.test(x[0])&&!/^\$game_(message|map|screen|timer|troop|temp)\./.test(x[0])).slice(0,600)
    .map(x=>{const a=/^(\$game_actors\.@data\[\d+\])/.exec(x[0]);return {path:x[0],value:Number(x[2]),label:x[3]||(a&&names.get(a[1])?names.get(a[1])+' '+leaf(x[0]):leaf(x[0]))}});return lastScan}
  if(action==='control'){const s=slots.find(x=>x.id===value?.id);if(!s)throw Error('Unknown cheat');
   if(value.enabled){if(saved[s.id]===undefined){const st=await read();if(st.values[s.id]===MISSING)throw Error('Start or load your game first');saved[s.id]=st.values[s.id]}const n=Number(value.value),v=Number.isFinite(n)?n:0;await hold(s,v);on[s.id]=v;startFreeze()}else await off(s.id);
   return status()}
  if(action==='restore'){for(const id of Object.keys(on))await off(id);return status()}
  if(action==='detach'){stopFreeze();try{for(const id of Object.keys(on))await off(id)}catch{}try{await ask('unholdall')}catch{}port=null;return {controls:{}}}
  throw Error('Unknown trainer request')});chain=task;return task}
 async function stop(){stopFreeze();if(port)await handle('detach').catch(()=>{})}
 return {handle,stop}}
function moduleFor(id){return {id,generic:true,actions:{},createAdapter:l=>createRubyAdapter({label:l||'Game'}),prepareAttach:(definition,installed)=>profileFor(definition,installed)}}
module.exports={PATH,RUNTIME,rgssOf,isRgss,gameExecutable,supported,runtime,slotFor,pick,optionsFor,aiOption,pruneOptions,profileFor,request,createRubyAdapter,moduleFor};
