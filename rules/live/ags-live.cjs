// The trick-picking rules for engine/ags-live.cjs: which scanned values make good tricks.
'use strict';
// Adventure Game Studio live trainer (adapter "ags-live", 0.10.773). AGS games (3.4 and newer engines, 32- and 64-bit)
// keep a list of every named game variable and every engine function. CheeseDigg loads its own bridge
// (trainer-runtime/ags/<arch>/CheeseDiggAgs-<hash>.dll) into the RUNNING game with CheeseDiggInject.exe; the bridge answers a
// few fixed commands: read/write/hold the game's own variables by name, the score, inventory (list and give), the player's
// position and room, pause and game speed. Nothing CheeseDigg sends is run as code, nothing is written to the game folder.
// A value: "v:hp" (whole number), "f:speed" (decimal), "v:skill[3]" (one entry of a list), "score".
const {spawn,execFile}=require('node:child_process'),path=require('node:path'),fs=require('node:fs'),net=require('node:net'),crypto=require('node:crypto'),os=require('node:os');
const OPT=/^[a-z0-9][a-z0-9-]{0,63}$/,PATH=/^(score|speed|[vf]:[A-Za-z_][A-Za-z0-9_]{0,63}(\[\d{1,4}\])?)$/,FREEZE_MS=250,MISSING=-99999;
const unpacked=p=>p.replace('app.asar'+path.sep,'app.asar.unpacked'+path.sep);
const RT=path.join(__dirname,'..','trainer-runtime');
const checked=new Map();
function runtime(arch){try{const dir=unpacked(path.join(RT,'ags',arch)),inj=unpacked(path.join(RT,'lua',arch,'CheeseDiggInject.exe'));
 const [name,sha]=fs.readFileSync(path.join(dir,'current.txt'),'utf8').trim().split(/\s+/);if(!/^CheeseDiggAgs-[0-9a-f]{8}\.dll$/.test(name||'')||!/^[0-9a-f]{64}$/.test(sha||''))return null;
 const dll=path.join(dir,name),st=fs.statSync(dll),key=dll+'|'+st.size+'|'+st.mtimeMs;if(checked.get(arch)?.key!==key)checked.set(arch,{key,ok:crypto.createHash('sha256').update(fs.readFileSync(dll)).digest('hex')===sha});
 return checked.get(arch).ok&&fs.existsSync(inj)?{dll,inject:inj}:null}catch{return null}}

// ---- The game ----
const NOT_GAME=/^(winsetup|setup|unins\w*|crashpad\w*|ags_shell|dxsetup|vcredist\w*|unitycrashhandler\w*)\.exe$/i;
function machineOf(file){try{const fd=fs.openSync(file,'r');try{const h=Buffer.alloc(4096);fs.readSync(fd,h,0,4096,0);if(h.readUInt16LE(0)!==0x5a4d)return null;const pe=h.readUInt32LE(0x3c);if(pe+6>4096||h.readUInt32LE(pe)!==0x4550)return null;const m=h.readUInt16LE(pe+4);return m===0x14c?'x86':m===0x8664?'x64':null}finally{fs.closeSync(fd)}}catch{return null}}
// the game data either sits next to the program (<name>.ags, AGS 3.5+) or is appended to it ("Adventure Creator Game File")
function hasGameData(file){try{const fd=fs.openSync(file,'r');try{const st=fs.fstatSync(fd),n=Math.min(st.size,1<<20),b=Buffer.alloc(n);fs.readSync(fd,b,0,n,st.size-n);return b.includes('CLIB\x1a')||b.includes('Adventure Creator Game File')}finally{fs.closeSync(fd)}}catch{return false}}
function gameExecutable(install){let files;try{files=fs.readdirSync(install)}catch{return null}
 const exes=files.filter(n=>/\.exe$/i.test(n)&&!NOT_GAME.test(n));if(!exes.length)return null;
 const ags=files.filter(n=>/\.ags$/i.test(n)),cfg=files.some(n=>/^acsetup\.cfg$/i.test(n));
 if(ags.length){const base=ags[0].replace(/\.ags$/i,'').toLowerCase();const same=exes.find(e=>e.replace(/\.exe$/i,'').toLowerCase()===base);if(same)return same}
 if(ags.length||cfg){const sized=exes.map(e=>{try{return [e,fs.statSync(path.join(install,e)).size]}catch{return [e,0]}}).sort((a,b)=>b[1]-a[1]);
  // a .ags data file: the engine program is the one that starts it (usually the only large one); otherwise the program carries the data
  for(const [e] of sized)if(ags.length||hasGameData(path.join(install,e)))return e}
 for(const e of exes)if(hasGameData(path.join(install,e)))return e;return null}
const isAgs=install=>{const e=gameExecutable(install);return !!e&&(fs.existsSync(path.join(install,'acsetup.cfg'))||fs.readdirSync(install).some(n=>/\.ags$/i.test(n))||hasGameData(path.join(install,e)))};
function supported(install){if(process.platform!=='win32')return {ok:false,reason:'Live Adventure Game Studio tricks need Windows'};let exe=null;try{exe=gameExecutable(install)}catch{}
 if(!exe||!isAgs(install))return {ok:false,reason:'Not an Adventure Game Studio game'};const arch=machineOf(path.join(install,exe));if(!arch)return {ok:false,reason:'The game program could not be read'};
 if(!runtime(arch))return {ok:false,reason:'The Adventure Game Studio helper is not built yet. Run: npm run build -- ags'};return {ok:true,exe,arch}}

// ---- Tricks ----
const slotFor=o=>o&&o.implementation==='ags-live-v1'&&OPT.test(o.id||'')&&PATH.test(o.ags?.cheat||'')?{id:o.id,cheat:o.ags.cheat}:null;
const nameOf=p=>p==='score'?'score':p==='speed'?'speed':p.slice(2);
const words=n=>String(n).replace(/\[\d+\]$/,'').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/_/g,' ').trim().toLowerCase().split(/\s+/).filter(Boolean);
const big={min:0,max:99999999,step:1,default:99999};
// the game's own variable names: a whole word (hp, player_gold, PlayerHealth) decides what it is
const KIND=[[/^(hp|health|hitpoints|hit|life|lives|vitality)$/,'Health','Player'],[/^(mp|mana|magic)$/,'Magic','Player'],[/^(sp|stamina|energy)$/,'Stamina','Player'],
 [/^(food|hunger|rations?)$/,'Food','Player'],[/^(gold|money|coins?|cash|silver|dollars|bucks|funds|wealth)$/,'Money','Inventory'],[/^(xp|exp|experience)$/,'Experience','Player']];
const JUNK=/^(max|min|old|prev|last|tmp|temp|debug|click|mouse|cursor|timer|count|counter|i|j|k|n|x|y|dx|dy)$/;
function kindOf(name){const w=words(name);if(!w.length||w.some(x=>JUNK.test(x)))return null;for(const [re,label,cat] of KIND)if(w.some(x=>re.test(x)))return {label,cat};return null}
// some games use a whole description sentence as the item's name; the script name (iScissors) is then shorter and clearer
const itemName=(name,script)=>{const n=String(name||'').trim();const s=/^i([A-Z0-9]\w*)$/.exec(script||'');if(s&&(!n||n.length>32||/[.!?]\s|[.!?]$/.test(n)))return s[1].replace(/([a-z])([A-Z0-9])/g,'$1 $2');return n||String(script||'')};
const titled=n=>words(n).map(x=>x[0].toUpperCase()+x.slice(1)).join(' ')+(/\[(\d+)\]$/.exec(n)?' '+(Number(/\[(\d+)\]$/.exec(n)[1])+1):'');
// rows: [path, kind n|f, value, count]
function pick(rows){const out=[],seen=new Set();for(const [p,k,v,count] of rows){if(!PATH.test(p)||Number(count)!==1||p==='score')continue;const kind=kindOf(nameOf(p));if(!kind)continue;
  const label=kind.label==='Health'&&/^(lives?)$/.test(nameOf(p).toLowerCase())?'Lives':kind.label;if(seen.has(label+'|'+p))continue;seen.add(label+'|'+p);const cur=Number(v)||0;
  out.push({path:p,label:label+(out.some(o=>o.label.startsWith(label))?' ('+titled(nameOf(p))+')':''),cat:kind.cat,range:kind.label==='Money'||kind.label==='Experience'?big:{min:0,max:Math.max(9999,cur*10),step:k==='f'?0.1:1,default:Math.max(cur,1)},value:cur,type:k})}
 const score=rows.find(r=>r[0]==='score');if(score)out.push({path:'score',label:'Score',cat:'Game',range:{min:0,max:999999,step:1,default:Math.max(Number(score[2])||0,100)},value:Number(score[2])||0});
 out.push({path:'speed',label:'Game Speed',cat:'Game',range:{min:0.25,max:5,step:0.25,default:2},value:1});return out}
function optionFor(c,seen,names){let id=(c.path==='speed'?'game-speed':'set-'+c.label.toLowerCase().replace(/[^a-z0-9]+/g,'-')).replace(/-+$/,'').slice(0,60);while(seen.has(id))id=id.slice(0,56)+'-'+seen.size;seen.add(id);
 let label=c.label,k=2;while(names.has(label))label=c.label+' ('+(k++)+')';names.add(label);
 const desc=c.path==='speed'?'Makes the whole game run faster or slower. Turning it off puts the normal speed back.':'Sets “'+label+'” in the game and keeps it there while the trick is on. Turning it off puts the game’s own value back.';
 return {id,name:label,category:c.cat,type:'number',...c.range,normal:c.value,description:desc,implementation:'ags-live-v1',ags:{cheat:c.path},allowUntested:true}}
function optionsFor(list,existing=[]){const seen=new Set(existing.map(o=>o.id)),have=new Set(existing.map(o=>o.ags?.cheat)),names=new Set(existing.map(o=>o.name)),out=[];
 for(const c of list){if(have.has(c.path)||!PATH.test(c.path))continue;have.add(c.path);out.push(optionFor(c,seen,names))}return out}
// Improve with AI / Add a trick: a value the player or the AI picked from the full list
function aiOption(c,pick,seen,names){const nm=nameOf(c.path),k=kindOf(nm);const base=optionFor({path:c.path,label:String(pick?.name||c.label||titled(nm)).replace(/[\u0000-\u001f<>]/g,'').trim().slice(0,40)||'Value',cat:'Game',
  range:k&&(k.label==='Money'||k.label==='Experience')?big:/^f:/.test(c.path)?{min:-9999,max:9999,step:0.1,default:Number(c.value)||1}:{min:0,max:Math.max(9999,Math.abs(Number(c.value)||0)*10),step:1,default:Math.max(1,Number(c.value)||1)},value:c.value},seen,names);
 return {...base,category:['Player','Inventory','Game','World','Combat'].includes(pick?.category)?pick.category:base.category,description:String(pick?.description||base.description).slice(0,160),aiPicked:true}}
function pruneOptions(options){const seen=new Set();return options.filter(o=>{const t=o?.ags?.cheat;if(!t)return true;if(o.implementation==='ags-live-v1'&&!PATH.test(t))return false;if(seen.has(t))return false;seen.add(t);return true})}
function profileFor(definition,installed){if(!installed?.installed||!installed.executable)throw Error('Install the game before turning on its trainer.');const slots=(definition.options||[]).map(slotFor).filter(Boolean).slice(0,96);
 const exe=installed.executable,arch=machineOf(exe)||'x86';
 return {executable:exe,install:installed.install||path.dirname(exe),arch,name:String(definition.name||'the game').slice(0,120),appId:/^\d{1,10}$/.test(String(definition.steamAppId||''))?String(definition.steamAppId):'',slots}}

// ---- Talking to the game ----
function processId(exe){return new Promise(res=>{if(process.platform!=='win32')return res(null);const want=path.resolve(exe).toLowerCase(),name=path.basename(exe).replace(/\.exe$/i,'');
 if(!/^[\w .'()&+,!-]{1,80}$/.test(name))return res(null);
 execFile(require('../../lib/system.cjs').powershell,['-NoProfile','-Command',"Get-Process -Name '"+name.replace(/'/g,"''")+"' -ErrorAction SilentlyContinue | ForEach-Object { $_.Id.ToString() + '|' + $_.Path }"],{windowsHide:true,timeout:10000},(e,out)=>{if(e)return res(null);
  for(const l of String(out).split(/\r?\n/)){const [id,p]=l.split('|');if(p&&path.resolve(p.trim()).toLowerCase()===want)return res(Number(id))}res(null)})})}
const tmp=(pid,ext)=>path.join(os.tmpdir(),'cheesedigg-ags-'+pid+ext);
function portFor(pid){try{const p=Number(fs.readFileSync(tmp(pid,'.port'),'utf8').trim());return p>=48013&&p<48023?p:null}catch{return null}}
function noteOf(pid){try{const s=fs.readFileSync(tmp(pid,'.port'),'utf8').trim();return /^ERR /.test(s)?s:null}catch{return null}}
function tokenOf(pid){try{const t=fs.readFileSync(tmp(pid,'.token'),'utf8').trim();return /^[0-9a-f]{48}$/.test(t)?t:null}catch{return null}}
function inject(pid,arch){return new Promise((res,rej)=>{const r=runtime(arch);if(!r)return rej(Error('The Adventure Game Studio helper is not built yet. Run: npm run build -- ags'));const token=crypto.randomBytes(24).toString('hex');fs.writeFileSync(tmp(pid,'.token'),token);try{fs.unlinkSync(tmp(pid,'.port'))}catch{}
 execFile(r.inject,[String(pid),r.dll],{windowsHide:true,timeout:20000},()=>res(token))})}
function request(port,line,{timeoutMs=8000}={}){return new Promise((resolve,reject)=>{const s=net.connect(port,'127.0.0.1');let out='',done=false;const end=(e,v)=>{if(done)return;done=true;clearTimeout(t);try{s.destroy()}catch{}e?reject(e):resolve(v)};const t=setTimeout(()=>end(Error('The game did not answer in time')),timeoutMs);
 s.setEncoding('utf8');s.on('connect',()=>s.write(line+'\n'));s.on('data',d=>{out+=d;if(out.length>8*1024*1024)end(Error('Answer too large'))});s.on('end',()=>end(null,out));s.on('close',()=>end(null,out));s.on('error',e=>end(e))})}
const rows=text=>String(text).split(/\r?\n/).filter(Boolean).map(l=>l.split('\t'));
const ERR={'ERR no-ags':'This game uses an Adventure Game Studio version CheeseDigg can’t read yet (3.4 or newer works).','ERR no-window':'The game window did not appear in time.'};

function createAgsAdapter({label='Game',spawnProcess=spawn,findPid=processId,send=request,injectImpl=inject,readPort=portFor,readToken=tokenOf,readNote=noteOf,waitMs=120000,freezeMs=FREEZE_MS,timers={setInterval,clearInterval}}={}){
 let port=null,token=null,gamePid=null,slots=[],lastScan=[],freezer=null,chain=Promise.resolve();const on={},saved={};
 const ask=async(line,o)=>{if(!port)throw Error('Turn on the '+label+' trainer first');let r;try{r=await send(port,token+' '+line,o)}catch{port=null;stopFreeze();throw Error(label+' closed or stopped answering')}
  if(/^ERR auth/.test(r)){port=null;throw Error('Connect to '+label+' again.')}if(/^ERR game busy/.test(r))throw Error(label+' is loading or busy. Try again in a moment.');return r};
 async function tryConnect(pid,tk){const p=readPort(pid);if(!p||!tk)return false;try{const r=await send(p,tk+' ping',{timeoutMs:4000});if(!/^OK CheeseDigg-AGS/.test(r))return false;port=p;token=tk;gamePid=pid;return true}catch{return false}}
 async function connect(profile){if(port)return;const exe=profile.executable;let pid=await findPid(exe);
  if(pid&&await tryConnect(pid,readToken(pid)))return;
  if(!pid){const env={...process.env};if(profile.appId)env.SteamAppId=env.SteamGameId=profile.appId;
   try{const c=spawnProcess(exe,[],{cwd:profile.install,detached:true,stdio:'ignore',env});c.on?.('error',()=>{});c.unref?.()}catch(e){throw Error(label+' could not be started: '+e.message)}
   const until=Date.now()+waitMs;while(!pid&&Date.now()<until){await new Promise(r=>setTimeout(r,800));pid=await findPid(exe)}if(!pid)throw Error(label+' did not start in time.')}
  const tk=await injectImpl(pid,profile.arch||'x86');const until=Date.now()+waitMs;
  while(Date.now()<until){await new Promise(r=>setTimeout(r,500));if(await tryConnect(pid,tk))return;const note=readNote(pid);if(note)throw Error(ERR[note]||label+' could not be read live ('+note.slice(4)+').');if(!(await findPid(exe)))throw Error(label+' closed while CheeseDigg was connecting.')}
  throw Error(label+' did not connect in time. Close the game and try again.')}
 async function read(){const values={};let found=false;const paths=slots.filter(s=>s.cheat!=='speed');
  if(paths.length){const r=rows(await ask('read '+paths.map(s=>s.cheat).join(' ')));const by=new Map(r.map(x=>[x[0],x[1]==='n'||x[1]==='f'?Number(x[2]):null]));
   for(const s of paths){const v=by.get(s.cheat);values[s.id]=Number.isFinite(v)?v:MISSING;if(Number.isFinite(v))found=true}}
  for(const s of slots)if(s.cheat==='speed')values[s.id]=on[s.id]!==undefined?on[s.id]:1;return {values,found}}
 async function status(){const {values,found}=await read();return {connected:true,loaded:true,pid:gamePid||undefined,player:found,paused:false,focused:true,controls:{...on},values}}
 async function write(s,v){const r=await ask('write '+s.cheat+' '+Number(v));if(!/^OK/.test(r))throw Error(/missing/.test(r)?'Start or load your game first':'The game refused the value')}
 async function hold(s,v){if(s.cheat==='speed'){const r=await ask('speed '+Number(v));if(!/^OK/.test(r))throw Error('The game refused the speed');return}
  const r=await ask('hold '+s.cheat+' '+Number(v));if(!/^OK/.test(r))throw Error(/missing/.test(r)?'Start or load your game first':'The game refused the value')}
 function startFreeze(){if(freezer)return;freezer=timers.setInterval(()=>{if(!port||!Object.keys(on).length)return;chain=chain.catch(()=>{}).then(async()=>{for(const id of Object.keys(on)){const s=slots.find(x=>x.id===id);if(s&&s.cheat!=='speed')try{await hold(s,on[id])}catch{}}})},freezeMs)}
 function stopFreeze(){if(freezer){timers.clearInterval(freezer);freezer=null}}
 async function off(id){const s=slots.find(x=>x.id===id);delete on[id];if(!Object.keys(on).length)stopFreeze();if(!s)return;
  if(s.cheat==='speed'){try{await ask('speed 0')}catch{}return}
  try{await ask('unhold '+s.cheat)}catch{}if(saved[id]!==undefined)await write(s,saved[id]);delete saved[id]}
 async function scanRows(){return rows(await ask('scan',{timeoutMs:25000})).filter(x=>PATH.test(x[0]||'')&&(x[1]==='n'||x[1]==='f'))}
 function handle(action,value){const task=chain.catch(()=>{}).then(async()=>{
  if(action==='attach'){if(!value||!Array.isArray(value.slots))throw Error('Missing game profile');slots=value.slots.filter(s=>s&&OPT.test(s.id)&&PATH.test(s.cheat||'')).map(s=>({id:s.id,cheat:s.cheat}));await connect(value);return status()}
  if(!port&&action!=='detach')throw Error('Turn on the '+label+' trainer first');
  if(action==='status')return status();
  if(action==='scan')return lastScan;
  if(action==='discover'){const data=await scanRows();lastScan=data.slice(0,300).map(x=>({path:x[0],value:Number(x[2])}));const opts=optionsFor(pick(data),value?.existing||[]);for(const o of opts){const s=slotFor(o);if(s&&!slots.some(x=>x.cheat===s.cheat))slots.push(s)}return opts}
  if(action==='scan-all'){const data=await scanRows();
   // the AI list: the game's own named values; single values first, then entries of lists
   lastScan=data.filter(x=>!kindOf(nameOf(x[0]))?!/^(v|f):(click|mouse|cursor|debug|tmp|temp)/i.test(x[0]):true).sort((a,b)=>(Number(a[3])===1?0:1)-(Number(b[3])===1?0:1)).slice(0,900)
    .map(x=>({path:x[0],value:Number(x[2]),label:titled(nameOf(x[0]))}));return lastScan}
  if(action==='control'){const s=slots.find(x=>x.id===value?.id);if(!s)throw Error('Unknown trick');
   if(value.enabled){if(s.cheat!=='speed'&&saved[s.id]===undefined){const st=await read();if(st.values[s.id]===MISSING)throw Error('Start or load your game first');saved[s.id]=st.values[s.id]}const n=Number(value.value),v=Number.isFinite(n)?n:0;await hold(s,v);on[s.id]=v;startFreeze()}else await off(s.id);
   return status()}
  if(action==='position'){const r=rows(await ask('pos'))[0]||[];if(r[0]!=='OK')throw Error('Start or load your game first');return {x:Number(r[1]),y:Number(r[2]),z:0,dims:2,scene:'room '+Number(r[3])}}
  if(action==='teleport'){const x=Math.round(Number(value?.x)),y=Math.round(Number(value?.y));if(!Number.isFinite(x)||!Number.isFinite(y)||Math.abs(x)>100000||Math.abs(y)>100000)throw Error('Bad position');const r=await ask('tp '+x+' '+y);if(!/^OK/.test(r))throw Error('The game refused the move');return {ok:true}}
  if(action==='pause'){const r=rows(await ask('pause '+(value?.paused?'on':'off')))[0]||[];if(r[0]!=='OK')throw Error('The game refused to pause');return {paused:r[1]==='1',ours:r[2]==='1'}}
  if(action==='items-ags'){const r=await ask('items',{timeoutMs:25000});if(/^ERR/.test(r))throw Error('Start or load your game first');return {items:rows(r).filter(x=>/^\d{1,4}$/.test(x[0])).map(x=>({id:Number(x[0]),script:x[1]||'',name:itemName(x[2],x[1]),count:Number(x[3])||0}))}}
  if(action==='give-item-ags'){const id=Number(value?.id),n=Math.max(-9999,Math.min(9999,Math.round(Number(value?.amount)||1)));if(!Number.isInteger(id)||id<1||id>999)throw Error('Choose an item');const r=rows(await ask('give '+id+' '+n))[0]||[];
   if(r[0]!=='OK')throw Error(/missing/.test(r.join(' '))?'Start or load your game first':'The game refused the item');return {before:Number(r[1]),after:Number(r[2])}}
  if(action==='restore'){for(const id of Object.keys(on))await off(id);return status()}
  if(action==='detach'){stopFreeze();try{for(const id of Object.keys(on))await off(id)}catch{}try{await ask('unholdall')}catch{}port=null;return {controls:{}}}
  throw Error('Unknown trainer request')});chain=task;return task}
 async function stop(){stopFreeze();if(port)await handle('detach').catch(()=>{})}
 return {handle,stop}}
function moduleFor(id){return {id,generic:true,actions:{},createAdapter:l=>createAgsAdapter({label:l||'Game'}),prepareAttach:(definition,installed)=>profileFor(definition,installed)}}
module.exports={PATH,machineOf,isAgs,gameExecutable,supported,runtime,slotFor,kindOf,pick,optionsFor,aiOption,pruneOptions,profileFor,request,createAgsAdapter,moduleFor};
