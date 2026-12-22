// The trick-picking rules for engine/clickteam-live.cjs: which scanned values make good tricks.
'use strict';
// Clickteam games (Multimedia Fusion 2 / Clickteam Fusion 2.5), adapter "clickteam-live" (0.10.731).
// ClickteamBridge.exe (first-party) finds the game's objects, alterable values, counters and global values in the running
// game from outside and changes them. No injection, no game files changed. The layout is found by checks on the game's own
// memory, not fixed addresses. Values: "o:<object>:<n>:<0-25>" alterable value A..Z, "c:<object>:<n>" counter, "g:<n>" global value.
const {spawn,execFile}=require('node:child_process'),path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto'),readline=require('node:readline');
const OPT=/^[a-z0-9][a-z0-9-]{0,63}$/,MISSING=-99999;
const NAME='[A-Za-z0-9 _.\\-#()\'!&+]{1,40}';
const CHEAT=new RegExp('^(o:'+NAME+':\\d{1,3}:(\\d|1\\d|2[0-5])|c:'+NAME+':\\d{1,3}|g:\\d{1,4})$');
const okCheat=c=>CHEAT.test(String(c||''));
const BRIDGE=path.join(__dirname,'..','trainer-runtime','clickteam','ClickteamBridge.exe').replace('app.asar'+path.sep,'app.asar.unpacked'+path.sep);
const HELPER=/^(unins\w*|uninstall\w*|crash\w*|setup|vc_?redist.*|dxsetup|dxwebsetup|.*updater.*|notification_helper)\.exe$/i;
const LETTER=k=>String.fromCharCode(65+Number(k));

// ---- the game ----
// A Clickteam program carries its runtime and game data in a pack after the PE image; the pack starts with 0x77777777.
function packedClickteam(file){try{const fd=fs.openSync(file,'r');try{const h=Buffer.alloc(4096);fs.readSync(fd,h,0,4096,0);if(h.readUInt16LE(0)!==0x5a4d)return false;const pe=h.readUInt32LE(0x3c);if(pe>4000)return false;
 const machine=h.readUInt16LE(pe+4);if(machine!==0x14c)return false;const nsec=h.readUInt16LE(pe+6),opt=h.readUInt16LE(pe+20);let end=0;
 for(let i=0;i<nsec;i++){const s=pe+24+opt+i*40;if(s+40>h.length)return false;end=Math.max(end,h.readUInt32LE(s+16)+h.readUInt32LE(s+20))}
 const m=Buffer.alloc(4);if(fs.readSync(fd,m,0,4,end)!==4)return false;return m.readUInt32LE(0)===0x77777777}finally{fs.closeSync(fd)}}catch{return false}}
function exes(dir,depth=0,out=[]){let list=[];try{list=fs.readdirSync(dir,{withFileTypes:true})}catch{return out}
 for(const e of list){const p=path.join(dir,e.name);if(e.isFile()&&/\.exe$/i.test(e.name)&&!HELPER.test(e.name))out.push(p);else if(e.isDirectory()&&depth<2&&!/^(redist|_commonredist|directx|vcredist|support)$/i.test(e.name))exes(p,depth+1,out)}return out}
// the program with the Clickteam pack (biggest first); relative to the install folder
function gameExecutable(install){const found=exes(install).map(p=>{let s=0;try{s=fs.statSync(p).size}catch{}return {p,s}}).filter(x=>x.s>200000).sort((a,b)=>b.s-a.s);
 for(const x of found.slice(0,8))if(packedClickteam(x.p))return path.relative(install,x.p).split(path.sep).join('/');return null}
const isClickteam=install=>!!gameExecutable(install);
function bridgeReady(){try{const sha=fs.readFileSync(BRIDGE+'.sha256','utf8').trim();return crypto.createHash('sha256').update(fs.readFileSync(BRIDGE)).digest('hex')===sha}catch{return false}}
function supported(install){if(process.platform!=='win32')return {ok:false,reason:'Clickteam tricks need Windows'};const exe=gameExecutable(install);if(!exe)return {ok:false,reason:'Not a Clickteam game'};if(!bridgeReady())return {ok:false,reason:'The Clickteam helper is not built yet. Run: npm run build -- clickteam'};return {ok:true,exe}}

// ---- picking values ----
const WANT=/\b(money|gold|coins?|cash|credits?|gems?|diamonds?|crystals?|health|hp|lives|life|score|points?|ammo|bullets|energy|mana|mp|xp|exp|experience|level|keys?|stamina|bombs?|potions?|hearts?|shield|armou?r|souls?|tokens?|stars?|shards?|fuel|oxygen|arrows?|scrap|treasures?|rupees?|lockpicks?|collectibles?|relics?|orbs?|fragments?)\b/i;
const NOT=/\b(timer|time|vol|volume|music|sound|fx|sfx|x|y|pos|camera|scroll|angle|alpha|frame|anim|debug|menu|option|button|temp|tmp|old|last|prev)\b/i;
const BIG=/\b(money|gold|coins?|cash|credits?|score|points?|xp|exp|experience|souls?|gems?|diamonds?|crystals?|treasures?|rupees?)\b/i;
const words=s=>String(s).replace(/([a-z0-9])([A-Z])/g,'$1 $2').replace(/[_\-.]+/g,' ').replace(/\s+/g,' ').trim();
function labelOf(r){if(r.kind==='counter')return words(r.object).replace(/\s*\bcounter\b\s*/i,' ').trim().replace(/\b\w/g,x=>x.toUpperCase()).slice(0,40)||'Counter';
 if(r.kind==='global')return 'Global value '+r.index;return (words(r.object).slice(0,30)+' value '+LETTER(r.index)).trim()}
function rowsFrom(data){const out=[];for(const x of (data&&Array.isArray(data.rows)?data.rows:[])){if(!okCheat(x.path))continue;const v=Number(x.value);if(!Number.isFinite(v)||Math.abs(v)>1e12)continue;
 const lim=Number.isFinite(Number(x.min))&&Number.isFinite(Number(x.max))&&Number(x.min)<Number(x.max)?{min:Number(x.min),max:Number(x.max)}:null;out.push({path:x.path,kind:String(x.kind||''),object:String(x.object||''),index:Number(x.index)||0,value:v,type:x.type==='float'?'float':'int',...(lim?{lim}:{})})}return out}
// Default tricks: counters with a telling name, plus global values that hold a whole number (Clickteam games keep most
// game state there; their names are not kept in the game file, so the trick says which number it is).
function pick(rows,all){
 if(all){const score=r=>(r.kind==='counter'?6:0)+(r.kind==='global'?4:0)+(r.value!==0?2:0)+(WANT.test(r.object)?3:0);return rows.filter(r=>r.kind!=='alt'||r.value!==0||WANT.test(r.object)||/player|hero/i.test(r.object)).sort((a,b)=>score(b)-score(a)).slice(0,900)}
 const out=[];for(const r of rows)if(r.kind==='counter'&&WANT.test(words(r.object))&&!NOT.test(words(r.object)))out.push(r);
 const g=rows.filter(r=>r.kind==='global'&&r.type==='int'&&r.value>0&&r.value<=99999).slice(0,8);return out.concat(g).slice(0,24)}
function range(r,label){/* a counter has its own limits (the game's counter would refuse more) */if(r.lim){const mx=Math.min(r.lim.max,99999999),mn=Math.max(r.lim.min,0);return {min:mn,max:mx,step:1,default:BIG.test(label)?mx:Math.min(mx,Math.max(mn,(Math.abs(r.value)||5)*2))}}if(BIG.test(label))return {min:0,max:99999999,step:1,default:99999};const cur=Math.abs(r.value)||0;
 return {min:Math.min(0,Math.floor(r.value)),max:Math.max(9999,Math.ceil(cur*10)),step:r.type==='int'?1:0.1,default:cur?cur*2:10}}
function optionFor(r,seen,names,given){const lab=(given||labelOf(r)).slice(0,40);let id=('set-'+lab.toLowerCase().replace(/[^a-z0-9]+/g,'-')).replace(/-+$/,'').slice(0,60);while(seen.has(id))id=id.slice(0,56)+'-'+seen.size;seen.add(id);
 let name=lab,k=2;while(names.has(name))name=lab+' ('+(k++)+')';names.add(name);
 const desc=r.kind==='global'&&!given?'Global value '+r.index+' of the game (it was '+r.value+' when this was built). Switch it on and watch which number changes in the game.':'Sets “'+name+'” in the game and keeps it there while the trick is on.';
 return {id,name,category:r.kind==='counter'?'Inventory':'Game',type:'number',...range(r,lab),normal:r.value,description:desc,implementation:'clickteam-live-v1',ct:{cheat:r.path},allowUntested:true}}
function optionsFor(rows,existing=[]){const seen=new Set(existing.map(o=>o.id)),have=new Set(existing.map(o=>o.ct?.cheat)),names=new Set(existing.map(o=>o.name)),out=[];for(const r of rows){if(have.has(r.path))continue;have.add(r.path);out.push(optionFor(r,seen,names))}return out}
function aiOption(c,pk,seen,names){const given=String(pk?.name||'').replace(/[\u0000-\u001f<>]/g,'').trim().slice(0,40)||null;const r={path:c.path,kind:/^c:/.test(c.path)?'counter':/^g:/.test(c.path)?'global':'alt',object:'',index:0,value:Number(c.value)||0,type:Number.isInteger(Number(c.value))?'int':'float'};
 const o=optionFor(r,seen,names,given||c.label);return {...o,category:['Player','Inventory','Game','World','Combat','Movement'].includes(pk?.category)?pk.category:o.category,description:String(pk?.description||o.description).slice(0,160),aiPicked:true}}
const slotFor=o=>o&&o.implementation==='clickteam-live-v1'&&OPT.test(o.id||'')&&okCheat(o.ct?.cheat)?{id:o.id,path:o.ct.cheat,min:Number.isFinite(Number(o.min))?Number(o.min):-1e9,max:Number.isFinite(Number(o.max))?Number(o.max):1e9}:null;
function pruneOptions(options){const seen=new Set();return options.filter(o=>{const t=o?.ct?.cheat;if(!t)return true;if(seen.has(t))return false;seen.add(t);return true})}
function profileFor(definition,installed){if(!installed?.installed||!installed.executable)throw Error('Install the game first.');const slots=(definition.options||[]).map(slotFor).filter(Boolean).slice(0,96);
 return {executable:installed.executable,install:installed.install||path.dirname(installed.executable),name:String(definition.name||'the game').slice(0,120),appId:/^\d{1,10}$/.test(String(definition.steamAppId||''))?String(definition.steamAppId):'',slots}}

// ---- talking to the bridge ----
function pidsOf(exe){return new Promise(res=>{if(process.platform!=='win32')return res([]);const want=path.resolve(exe).toLowerCase(),name=path.basename(exe,path.extname(exe)).replace(/'/g,'');
 execFile(require('../../lib/system.cjs').powershell,['-NoProfile','-Command',"Get-Process -Name '"+name+"' -ErrorAction SilentlyContinue | ForEach-Object { $_.Id.ToString() + '|' + $_.Path }"],{windowsHide:true,timeout:10000},(e,out)=>{if(e)return res([]);
  const ids=[];for(const l of String(out).split(/\r?\n/)){const [id,p]=l.split('|');if(p&&path.resolve(p.trim()).toLowerCase()===want)ids.push(Number(id))}res(ids)})})}
function createClickteamAdapter({label='Game',spawnProcess=spawn,findPids=pidsOf,startGame=null,waitMs=120000,sleep=ms=>new Promise(r=>setTimeout(r,ms))}={}){
 let child=null,pending=null,slots=[],lastScan=[],chain=Promise.resolve(),profile=null,gamePid=null;
 function startBridge(){if(child)return;if(!bridgeReady())throw Error('The Clickteam helper is not built yet. Run: npm run build -- clickteam');const c=spawnProcess(BRIDGE,[],{windowsHide:true,stdio:['pipe','pipe','pipe']});child=c;c.stderr?.resume();
  readline.createInterface({input:c.stdout}).on('line',line=>{if(child!==c||!pending)return;const p=pending;pending=null;clearTimeout(p.timer);let r;try{r=JSON.parse(line)}catch{return p.reject(Error('Invalid trainer answer'))}r.ok?p.resolve(r.data):p.reject(Error(r.error||'Request failed'))});
  const gone=()=>{if(child!==c)return;child=null;if(pending){clearTimeout(pending.timer);pending.reject(Error(label+' trainer closed'));pending=null}};c.on('error',gone);c.on('exit',gone);c.stdin.on('error',()=>{})}
 function send(action,value,timeoutMs=15000){return new Promise((resolve,reject)=>{if(!child)return reject(Error('Turn on the '+label+' trainer first'));const p={resolve,reject,timer:setTimeout(()=>{if(pending===p){pending=null;reject(Error(label+' did not answer in time'))}},timeoutMs)};pending=p;child.stdin.write(JSON.stringify({action,value})+'\n')})}
 const launch=startGame||(pr=>{const env={...process.env};if(pr.appId){env.SteamAppId=pr.appId;env.SteamGameId=pr.appId}const c=spawn(pr.executable,[],{cwd:path.dirname(pr.executable),env,detached:true,stdio:'ignore',windowsHide:false});c.on('error',()=>{});c.unref()});
 const fill=st=>{const values={...(st?.values||{})};for(const s of slots)if(!Number.isFinite(values[s.id]))values[s.id]=MISSING;return {connected:!!st?.connected,loaded:true,pid:st?.pid||gamePid||undefined,paused:false,focused:true,controls:{...(st?.controls||{})},values}};
 const toBridge=()=>slots.map(s=>({id:s.id,path:s.path,min:s.min,max:s.max}));
 async function connect(pr){startBridge();let pids=await findPids(pr.executable);if(!pids.length){launch(pr);const until=Date.now()+waitMs;while(Date.now()<until&&!(pids=await findPids(pr.executable)).length)await sleep(1000);if(!pids.length)throw Error(label+' did not start. Start it yourself, then try again.')}
  gamePid=pids[0];const until=Date.now()+waitMs;let last;
  while(Date.now()<until){try{return await send('attach',{pid:gamePid,slots:toBridge()},60000)}catch(e){last=e;if(/32-bit|could not open/i.test(e.message))throw e;if(!(await findPids(pr.executable)).length)throw Error(label+' closed.')}await sleep(2500)}
  throw Error(label+' did not get ready in time'+(last?': '+last.message:''))}
 async function scanRows(){return rowsFrom(await send('scan',{max:12000},60000))}
 function handle(action,value){const task=chain.catch(()=>{}).then(async()=>{
  if(action==='attach'){if(!value||!Array.isArray(value.slots))throw Error('Missing game profile');profile=value;slots=value.slots.filter(s=>s&&OPT.test(s.id)&&okCheat(s.path));return fill(await connect(value))}
  if(!child&&action==='detach')return {controls:{}};
  if(!child)throw Error('Turn on the '+label+' trainer first');
  if(action==='status')return fill(await send('status'));
  if(action==='scan')return lastScan;
  if(action==='discover'||action==='scan-all'){const all=action==='scan-all';const rows=await scanRows();const found=pick(rows,all);lastScan=found.map(r=>({path:r.path,value:r.value,label:labelOf(r)}));if(all)return lastScan;
   const opts=optionsFor(found,value?.existing||[]);const add=opts.map(slotFor).filter(Boolean).filter(s=>!slots.some(x=>x.path===s.path));if(add.length){slots.push(...add);await send('attach',{pid:gamePid,slots:toBridge()},60000)}return opts}
  if(action==='control'){const s=slots.find(x=>x.id===value?.id);if(!s)throw Error('Unknown trick');return fill(await send('control',{id:s.id,enabled:value.enabled===true,value:Number(value.value)}))}
  if(action==='pause')throw Error('Pause isn’t available for this game yet.');
  if(action==='restore')return fill(await send('restore'));
  if(action==='detach'){try{await send('detach')}catch{}try{child.stdin.end()}catch{}child=null;return {controls:{}}}
  throw Error('Unknown trainer request')});chain=task;return task}
 async function stop(){if(child)await handle('detach').catch(()=>{})}
 return {handle,stop}}
function moduleFor(id){return {id,generic:true,actions:{},createAdapter:l=>createClickteamAdapter({label:l||'Game'}),prepareAttach:(definition,installed)=>profileFor(definition,installed)}}
module.exports={CHEAT,okCheat,BRIDGE,packedClickteam,gameExecutable,isClickteam,supported,bridgeReady,labelOf,rowsFrom,pick,optionFor,optionsFor,aiOption,slotFor,pruneOptions,profileFor,createClickteamAdapter,moduleFor};
