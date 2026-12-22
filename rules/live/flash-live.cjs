// The trick-picking rules for engine/flash-live.cjs: which scanned values make good tricks.
'use strict';
// Flash games, adapter "flash-live" (0.10.775 ActionScript 2; 0.10.778 ActionScript 3 through flash-abc.cjs).
// FlashBridge.exe (first-party) finds the running game's ActionScript 2 variables from outside and changes them: no injection,
// no game files changed. Every timeline variable carries its full path ("_level0/defs:gold"), objects keep named properties
// ("_level0/defs:player3.HP"), so tricks keep working in every session. Works with games packed with Adobe AIR (captive
// runtime) and with Flash projectors, 32-bit. ActionScript 3 values: "@Class.var", read with the game's own class list.
const {spawn,execFile}=require('node:child_process'),path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto'),readline=require('node:readline'),zlib=require('node:zlib');
const OPT=/^[a-z0-9][a-z0-9-]{0,63}$/,MISSING=-99999;
// "_level0/clip/clip:var" then up to two ".property" steps; never prototype/constructor internals
// Older Flash players (about 2012) keep a clip's values in its own property list instead: "#<anchor>:var", where the anchor
// is one of that object's own member names no other object has (FlashBridge picks it), e.g. "#bArray:levelsCompleted".
// ActionScript 3 (0.10.778): "@Class.var[.var[.var]]" (the one live object of that class) or "@Class$.var" (a static variable)
const CHEAT=/^((_level\d{1,3}(\/[A-Za-z_$][\w$]{0,63}){0,8}|#[A-Za-z_$][\w$]{0,63}):[A-Za-z_$][\w$]{0,63}(\.[A-Za-z0-9_$][\w$]{0,63}){0,2}|@[A-Za-z_$][\w$]{0,79}(\.[A-Za-z_$][\w$]{0,63}){1,3})$/;
const okCheat=c=>{const s=String(c||'');return s.length<=220&&CHEAT.test(s)&&!/(^|[.:/@])(__\w*|constructor|prototype)(\.|$)/.test(s)};
const isAs3=p=>String(p).startsWith('@');
const abc=require('../../engine/flash-abc.cjs');
const BRIDGE=path.join(__dirname,'..','trainer-runtime','flash','FlashBridge.exe').replace('app.asar'+path.sep,'app.asar.unpacked'+path.sep);
const HELPER=/^(unins\w*|uninstall\w*|crash\w*|setup|vc_?redist.*|dxsetup|dxwebsetup|.*updater.*|notification_helper|captive.*)\.exe$/i;

// ---- the game ----
function peMachine(file){try{const fd=fs.openSync(file,'r');try{const h=Buffer.alloc(512);fs.readSync(fd,h,0,512,0);if(h.readUInt16LE(0)!==0x5a4d)return 0;const pe=h.readUInt32LE(0x3c);if(pe>400)return 0;return h.readUInt16LE(pe+4)}finally{fs.closeSync(fd)}}catch{return 0}}
// A Flash file's code kind: 'as2' (ActionScript 1/2), 'as3' or null. Version 8 and older is always ActionScript 2; newer files
// say in their first tag (FileAttributes) whether they hold ActionScript 3. Only the start of the file is read.
function swfKind(buf){if(!buf||buf.length<8)return null;const sig=buf.toString('latin1',0,3);let body;
 if(sig==='FWS')body=buf;else if(sig==='CWS'){try{body=Buffer.concat([buf.subarray(0,8),zlib.inflateSync(buf.subarray(8),{finishFlush:zlib.constants.Z_SYNC_FLUSH})])}catch{return null}}else return sig==='ZWS'?'unknown':null;
 const ver=body[3];if(ver<=8)return 'as2';const nb=body[8]>>3,rect=Math.ceil((5+nb*4)/8);let p=8+rect+4;if(p+2>body.length)return null;
 const h=body.readUInt16LE(p);const code=h>>6;let l=h&63;p+=2;if(l===63){l=body.readUInt32LE(p);p+=4}if(code!==69||p>=body.length)return 'as2';return body[p]&8?'as3':'as2'}
function headOf(file,n=65536){try{const fd=fs.openSync(file,'r');try{const b=Buffer.alloc(n);const r=fs.readSync(fd,b,0,n,0);return b.subarray(0,r)}finally{fs.closeSync(fd)}}catch{return null}}
// a Flash projector carries its movie at the end of the program: ... movie, 0xFA123456, movie size
function projectorMovie(file){try{const st=fs.statSync(file);if(st.size<1e5||st.size>2e9)return null;const fd=fs.openSync(file,'r');try{const t=Buffer.alloc(8);fs.readSync(fd,t,0,8,st.size-8);if(t.readUInt32LE(0)!==0xFA123456)return null;const n=t.readUInt32LE(4);if(n<8||n>st.size-8)return null;
 const b=Buffer.alloc(Math.min(n,65536));fs.readSync(fd,b,0,b.length,st.size-8-n);return b}finally{fs.closeSync(fd)}}catch{return null}}
function files(dir,depth=0,out=[]){let list=[];try{list=fs.readdirSync(dir,{withFileTypes:true})}catch{return out}
 for(const e of list){const p=path.join(dir,e.name);if(e.isFile())out.push(p);else if(e.isDirectory()&&depth<2&&!/^(adobe air|meta-inf|redist|_commonredist|directx|vcredist|support)$/i.test(e.name))files(p,depth+1,out)}return out}
// {exe (relative), kind 'air'|'projector', code 'as2'|'as3'|'unknown'} or null
function flashGame(install){const all=files(install);let exe=null,kind=null,content=null;
 const app=path.join(install,'META-INF','AIR','application.xml');
 if(fs.existsSync(app)&&fs.existsSync(path.join(install,'Adobe AIR'))){try{const x=fs.readFileSync(app,'utf8');const fn=(x.match(/<filename>\s*([^<]{1,120}?)\s*<\/filename>/)||[])[1];if(fn&&fs.existsSync(path.join(install,fn+'.exe')))exe=fn+'.exe';const ct=(x.match(/<content>\s*([^<]{1,200}?)\s*<\/content>/)||[])[1];if(ct)content=path.join(install,ct)}catch{}
  if(!exe){const e=all.find(p=>path.dirname(p)===install&&/\.exe$/i.test(p)&&!HELPER.test(path.basename(p)));if(e)exe=path.basename(e)}if(exe)kind='air'}
 let movies=[];
 if(!exe){for(const p of all.filter(p=>/\.exe$/i.test(p)&&!HELPER.test(path.basename(p))).slice(0,12)){const m=projectorMovie(p);if(m){exe=path.relative(install,p);kind='projector';movies.push(m);break}}}
 if(!exe)return null;
 const swfs=all.filter(p=>/\.swf$/i.test(p)).slice(0,40);const swfKinds=new Map();for(const p of swfs){const h=headOf(p);movies.push(h);swfKinds.set(p,swfKind(h))}
 const kinds=movies.map(swfKind).filter(Boolean);const code=kinds.includes('as2')?'as2':kinds.includes('unknown')?'unknown':kinds.includes('as3')?'as3':'unknown';
 // older games inside an ActionScript 3 menu: named after their files, biggest first, one name per family (meatboy, not meatboymappack)
 let older=[];if(content&&swfKinds.get(content)==='as3'){const as2=swfs.filter(p=>swfKinds.get(p)==='as2'&&path.dirname(p)===path.dirname(content)).sort((a,b)=>{try{return fs.statSync(b).size-fs.statSync(a).size}catch{return 0}}).map(p=>path.basename(p,path.extname(p)));
  for(const n of as2.slice().sort((a,b)=>a.length-b.length))if(!older.some(o=>n.toLowerCase().startsWith(o.toLowerCase())))older.push(n);older=older.slice(0,3).map(n=>n.charAt(0).toUpperCase()+n.slice(1))}
 return {exe:exe.split(path.sep).join('/'),kind,code,machine:peMachine(path.join(install,exe)),older}}
// What to tell the player while CheeseDigg waits for the game's values (a collection opens on a menu that cannot be read)
function waitNote(install,name){const g=flashGame(install);if(g&&g.older&&g.older.length)return 'Open one of the older games inside '+name+' (for example '+g.older.join(' or ')+') and start playing. The check starts by itself.';return 'Start playing '+name+' (past the menu). The check starts by itself.'}
const isFlash=install=>!!flashGame(install);
function bridgeReady(){try{const sha=fs.readFileSync(BRIDGE+'.sha256','utf8').trim();return crypto.createHash('sha256').update(fs.readFileSync(BRIDGE)).digest('hex')===sha}catch{return false}}
function supported(install){if(process.platform!=='win32')return {ok:false,reason:'Flash tricks need Windows'};const g=flashGame(install);if(!g)return {ok:false,reason:'Not a Flash game'};
 if(g.machine&&g.machine!==0x14c)return {ok:false,reason:'Only 32-bit Flash games are supported for now.'};
 if(!bridgeReady())return {ok:false,reason:'The Flash helper is not built yet. Run: npm run build -- flash'};return {ok:true,exe:g.exe,kind:g.kind}}

// ---- picking values ----
const WANT=/\b(money|gold|coins?|cash|credits?|gems?|diamonds?|crystals?|health|hp|lives|life|score|points?|ammo|bullets|energy|mana|mp|xp|exp|experience|level|keys?|stamina|bombs?|potions?|hearts?|shield|armou?r|souls?|tokens?|stars?|shards?|fuel|oxygen|arrows?|scrap|treasures?|rupees?|ap|ability points?|skill points?|quantity)\b/i;
const NOT=/\b(timer|time|vol|volume|music|sound|fx|sfx|x|y|pos|camera|scroll|angle|alpha|frame|anim|graphic|icon|dress|depth|scale|debug|menu|option|button|temp|tmp|old|last|prev|length|cost|power|degree|bonus|buff|base|type|grade|create|cast|enhancement|multiplier|mult|pct|percent|chance|index|id|mode|state)\b/i;
const BIG=/\b(money|gold|coins?|cash|credits?|score|points?|xp|exp|experience|souls?|gems?|diamonds?|crystals?|treasures?|rupees?)\b/i;
const words=s=>String(s).replace(/([a-z0-9])(?=[A-Z][a-z])/g,'$1 ').replace(/([a-z])([A-Z]{2,})/g,'$1 $2').replace(/[_\-$]+/g,' ').replace(/\s+/g,' ').trim();
const cap=s=>s.replace(/\b[a-z]/g,x=>x.toUpperCase());
const leafOf=p=>{const s=String(p);const d=s.lastIndexOf('.');return d>s.lastIndexOf(':')?s.slice(d+1):s.slice(s.lastIndexOf(':')+1)};
// steps below the variable that holds the value: "_level0/x:a.b" = 1, "@Main.a.b" = 1
const depthOf=p=>{const s=String(p);if(isAs3(s))return Math.max(0,(s.match(/\./g)||[]).length-1);return (s.slice(s.lastIndexOf(':')).match(/\./g)||[]).length};
function labelOf(r){const leaf=leafOf(r.path);const own=r.owner&&/^[\w '\-.!&]{1,30}$/.test(r.owner)?r.owner:null;
 let lab=cap(words(leaf));if(/^\d+$/.test(leaf)){const parent=String(r.path).split(/[.:]/).slice(-2,-1)[0]||'';lab=cap(words(parent))+' '+leaf}
 // ActionScript 3: a value inside an object is named after the variable holding that object ("Gravity Y")
 else if(isAs3(r.path)&&depthOf(r.path)>0&&!own){const parent=String(r.path).split('.').slice(-2,-1)[0]||'';if(!/^(player|hero|game|main|stats?|data)$/i.test(parent))lab=cap(words(parent))+' '+lab}
 if(own&&depthOf(r.path)>0)lab=own+' '+lab;return lab.slice(0,40)}
// Clip names Flash made up itself ("instance1554") change every session, so values under them are never offered.
const UNSTABLE=/\/instance\d+(\/|:)/;
// The Flash player's own settings objects (security, sound, menus) are not part of the game
const INTERNAL=/^#(trustedPaths|gain|defaultklimit|secureCrossDomainCacheSize|exactSettings|useCodepage):|(^|[:.])(defaultklimit|secureCrossDomainCacheSize|exactSettings|useCodepage|_listeners)(\.|$)/;
function rowsFrom(data){const out=[];for(const x of (data&&Array.isArray(data.rows)?data.rows:[])){if(!okCheat(x.path)||UNSTABLE.test(x.path)||INTERNAL.test(x.path))continue;const v=Number(x.value);if(!Number.isFinite(v)||Math.abs(v)>1e12)continue;
 out.push({path:x.path,value:v,type:x.type==='float'?'float':'int',bool:x.bool===true,owner:typeof x.owner==='string'?x.owner.slice(0,40):null,obj:/^[0-9A-F]{8}$/.test(x.obj||'')?x.obj:null})}return stable(out)}
// The same object is often reachable from several variables: a loop variable ("pp", "player") and its real home ("player3").
// Keep one path per object value: not a 1-2 letter name, and a name with a numbered family (player1, player2...) first.
function boxName(p){const s=String(p);if(isAs3(s))return s.slice(1,s.indexOf('.'));const c=s.lastIndexOf(':');const d=s.indexOf('.',c);return s.slice(c+1,d<0?undefined:d)}
function stable(rows){const names=new Set(rows.map(r=>boxName(r.path)));
 const family=n=>{const m=n.match(/^(.*?)(\d+)$/);if(!m)return false;for(const x of names)if(x!==n&&x.startsWith(m[1])&&/^\d+$/.test(x.slice(m[1].length)))return true;return false};
 const rank=r=>{const n=boxName(r.path);return (n.length<=2?-5:0)+(family(n)?3:0)-String(r.path).length/1000};
 const best=new Map();for(const r of rows){if(!r.obj){best.set('p:'+r.path,r);continue}const k=r.obj+'|'+leafOf(r.path);const o=best.get(k);if(!o||rank(r)>rank(o))best.set(k,r)}
 const keep=new Set(best.values());return rows.filter(r=>keep.has(r))}
function score(r){const leaf=words(leafOf(r.path));return (WANT.test(leaf)?6:0)-(NOT.test(leaf)?5:0)+(r.owner?2:0)+(r.value!==0?1:0)-depthOf(r.path)-(/^\d+$/.test(leafOf(r.path))?3:0)-(boxName(r.path).length<=2?4:0)-(r.bool?2:0)}
// Default tricks: whole numbers with a telling name on a timeline variable or one object step below it (party members,
// the player); deeper values and everything else go to the AI list.
function pick(rows,all){
 if(all)return rows.filter(r=>!/\.length$/.test(r.path)).sort((a,b)=>score(b)-score(a)).slice(0,900);
 const out=[],seen=new Set();for(const r of rows){const leaf=words(leafOf(r.path));if(r.bool||depthOf(r.path)>1||boxName(r.path).length<=2||!WANT.test(leaf)||NOT.test(leaf)||r.type!=='int'||/^max/i.test(leafOf(r.path))&&!/^max(hp|mp|health|mana)$/i.test(leafOf(r.path)))continue;
  const key=labelOf(r).toLowerCase();if(seen.has(key))continue;seen.add(key);out.push(r)}
 return out.slice(0,30)}
function range(r,label){if(r.bool)return {min:0,max:1,step:1,default:1};if(BIG.test(label))return {min:0,max:99999999,step:1,default:99999};const cur=Math.abs(r.value)||0;
 return {min:Math.min(0,Math.floor(r.value)),max:Math.max(9999,Math.ceil(cur*10)),step:1,default:cur?Math.round(cur*2):10}}
function optionFor(r,seen,names,given){const lab=(given||labelOf(r)).slice(0,40);let id=('set-'+lab.toLowerCase().replace(/[^a-z0-9]+/g,'-')).replace(/-+$/,'').slice(0,60);while(seen.has(id))id=id.slice(0,56)+'-'+seen.size;seen.add(id);
 let name=lab,k=2;while(names.has(name))name=lab+' ('+(k++)+')';names.add(name);
 return {id,name,category:/\b(hp|mp|health|mana|level|exp|xp|ap)\b/i.test(lab)?'Player':'Game',type:'number',...range(r,lab),normal:r.value,description:'Sets “'+name+'” in the game and keeps it there while the trick is on.',implementation:'flash-live-v1',fl:{cheat:r.path},allowUntested:true}}
function optionsFor(rows,existing=[]){const seen=new Set(existing.map(o=>o.id)),have=new Set(existing.map(o=>o.fl?.cheat)),names=new Set(existing.map(o=>o.name)),out=[];for(const r of rows){if(have.has(r.path))continue;have.add(r.path);out.push(optionFor(r,seen,names))}return out}
function aiOption(c,pk,seen,names){const given=String(pk?.name||'').replace(/[\u0000-\u001f<>]/g,'').trim().slice(0,40)||null;const r={path:c.path,value:Number(c.value)||0,type:Number.isInteger(Number(c.value))?'int':'float',bool:c.bool===true,owner:null};
 const o=optionFor(r,seen,names,given||c.label);return {...o,category:['Player','Inventory','Game','World','Combat','Movement'].includes(pk?.category)?pk.category:o.category,description:String(pk?.description||o.description).slice(0,160),aiPicked:true}}
const slotFor=o=>o&&o.implementation==='flash-live-v1'&&OPT.test(o.id||'')&&okCheat(o.fl?.cheat)?{id:o.id,path:o.fl.cheat,min:Number.isFinite(Number(o.min))?Number(o.min):-1e9,max:Number.isFinite(Number(o.max))?Number(o.max):1e9}:null;
function pruneOptions(options){const seen=new Set();return options.filter(o=>{const t=o?.fl?.cheat;if(!t)return true;if(seen.has(t))return false;seen.add(t);return true})}
function profileFor(definition,installed){if(!installed?.installed||!installed.executable)throw Error('Install the game first.');const slots=(definition.options||[]).map(slotFor).filter(Boolean).slice(0,96);
 return {executable:installed.executable,install:installed.install||path.dirname(installed.executable),name:String(definition.name||'the game').slice(0,120),appId:/^\d{1,10}$/.test(String(definition.steamAppId||''))?String(definition.steamAppId):'',slots,as3:as3File(installed.install||path.dirname(installed.executable),installed.executable),as2:hasAs2(installed.install||path.dirname(installed.executable))}}
// games with no ActionScript 2 code skip that search when connecting (0.10.780: it took seconds on big games)
function hasAs2(install){try{const g=flashGame(install);return !g||g.code!=='as3'}catch{return true}}
// the game's ActionScript 3 class list for the bridge (null when the game has none)
function as3File(install,exe){try{const r=abc.layoutFile(install,exe);return r.count>0?r.file:null}catch{return null}}

// ---- give items: a list of objects that each have a name and a quantity ----
const QTY=/^(quantity|qty|amount|count|owned|have|num|number)$/i;
function itemsFrom(rows){const groups=new Map();
 for(const r of rows){const m=String(r.path).match(/^(.*)\.(\d{1,4})\.([A-Za-z_$][\w$]*)$/);if(!m||!QTY.test(m[3])||!r.owner||r.type!=='int')continue;const g=groups.get(m[1])||[];g.push({key:m[1]+'.'+m[2]+'.'+m[3],name:r.owner,count:r.value});groups.set(m[1],g)}
 // every list of 3 or more named items counts (games keep consumables, materials and key items in separate lists)
 const seen=new Set(),out=[];for(const g of [...groups.values()].filter(g=>g.length>=3).sort((a,b)=>b.length-a.length))for(const x of g)if(!seen.has(x.name)){seen.add(x.name);out.push(x)}return out.slice(0,5000)}

// ---- talking to the bridge ----
function pidsOf(exe){return new Promise(res=>{if(process.platform!=='win32')return res([]);const want=path.resolve(exe).toLowerCase(),name=path.basename(exe,path.extname(exe)).replace(/'/g,'');
 execFile(require('../../lib/system.cjs').powershell,['-NoProfile','-Command',"Get-Process -Name '"+name+"' -ErrorAction SilentlyContinue | ForEach-Object { $_.Id.ToString() + '|' + $_.Path }"],{windowsHide:true,timeout:10000},(e,out)=>{if(e)return res([]);
  const ids=[];for(const l of String(out).split(/\r?\n/)){const [id,p]=l.split('|');if(p&&path.resolve(p.trim()).toLowerCase()===want)ids.push(Number(id))}res(ids)})})}
function createFlashAdapter({label='Game',spawnProcess=spawn,findPids=pidsOf,startGame=null,waitMs=120000,sleep=ms=>new Promise(r=>setTimeout(r,ms))}={}){
 let child=null,pending=null,slots=[],lastScan=[],chain=Promise.resolve(),gamePid=null,itemCache=null,as3=null,as2=true;
 function startBridge(){if(child)return;if(!bridgeReady())throw Error('The Flash helper is not built yet. Run: npm run build -- flash');const c=spawnProcess(BRIDGE,[],{windowsHide:true,stdio:['pipe','pipe','pipe']});child=c;c.stderr?.resume();
  readline.createInterface({input:c.stdout}).on('line',line=>{if(child!==c||!pending)return;const p=pending;pending=null;clearTimeout(p.timer);let r;try{r=JSON.parse(line)}catch{return p.reject(Error('Invalid trainer answer'))}r.ok?p.resolve(r.data):p.reject(Error(r.error||'Request failed'))});
  const gone=()=>{if(child!==c)return;child=null;if(pending){clearTimeout(pending.timer);pending.reject(Error(label+' trainer closed'));pending=null}};c.on('error',gone);c.on('exit',gone);c.stdin.on('error',()=>{})}
 function send(action,value,timeoutMs=15000){return new Promise((resolve,reject)=>{if(!child)return reject(Error('Turn on the '+label+' trainer first'));const p={resolve,reject,timer:setTimeout(()=>{if(pending===p){pending=null;reject(Error(label+' did not answer in time'))}},timeoutMs)};pending=p;child.stdin.write(JSON.stringify({action,value})+'\n')})}
 const launch=startGame||(pr=>{const env={...process.env};if(pr.appId){env.SteamAppId=pr.appId;env.SteamGameId=pr.appId}const c=spawn(pr.executable,[],{cwd:path.dirname(pr.executable),env,detached:true,stdio:'ignore',windowsHide:false});c.on('error',()=>{});c.unref()});
 const fill=st=>{const values={...(st?.values||{})};for(const s of slots)if(!Number.isFinite(values[s.id]))values[s.id]=MISSING;return {connected:!!st?.connected,loaded:true,pid:st?.pid||gamePid||undefined,paused:false,focused:true,controls:{...(st?.controls||{})},values}};
 const toBridge=()=>slots.map(s=>({id:s.id,path:s.path,min:s.min,max:s.max}));
 async function connect(pr){startBridge();let pids=await findPids(pr.executable);if(!pids.length){launch(pr);const until=Date.now()+waitMs;while(Date.now()<until&&!(pids=await findPids(pr.executable)).length)await sleep(1000);if(!pids.length)throw Error(label+' did not start. Start it yourself, then try again.')}
  gamePid=pids[0];const until=Date.now()+waitMs;let last;
  while(Date.now()<until){try{return await send('attach',{pid:gamePid,slots:toBridge(),as3:pr.as3||null,as2:pr.as2!==false},90000)}catch(e){last=e;if(/32-bit|could not open|ActionScript 3/i.test(e.message))throw e;if(!(await findPids(pr.executable)).length)throw Error(label+' closed.')}await sleep(2500)}
  throw Error(label+' did not get ready in time'+(last?': '+last.message:''))}
 async function scanRows(){return rowsFrom(await send('scan',{max:12000},60000))}
 function handle(action,value){const task=chain.catch(()=>{}).then(async()=>{
  if(action==='attach'){if(!value||!Array.isArray(value.slots))throw Error('Missing game profile');slots=value.slots.filter(s=>s&&OPT.test(s.id)&&okCheat(s.path));itemCache=null;as3=typeof value.as3==='string'?value.as3:null;as2=value.as2!==false;return fill(await connect(value))}
  if(!child&&action==='detach')return {controls:{}};
  if(!child)throw Error('Turn on the '+label+' trainer first');
  if(action==='status')return fill(await send('status'));
  if(action==='scan')return lastScan;
  if(action==='discover'||action==='scan-all'){const all=action==='scan-all';const rows=await scanRows();const found=pick(rows,all);lastScan=found.map(r=>({path:r.path,value:r.value,label:labelOf(r),...(r.bool?{bool:true}:{})}));if(all)return lastScan;
   const opts=optionsFor(found,value?.existing||[]);const add=opts.map(slotFor).filter(Boolean).filter(s=>!slots.some(x=>x.path===s.path));if(add.length){slots.push(...add);await send('attach',{pid:gamePid,slots:toBridge(),as3,as2},60000)}return opts}
  if(action==='items-flash'){itemCache=itemsFrom(await scanRows());return {items:itemCache.map((x,i)=>({id:i,key:x.key,name:x.name,count:x.count}))}}
  if(action==='give-item-flash'){const key=String(value?.key||'');const n=Math.max(1,Math.min(9999,Math.floor(Number(value?.amount)||1)));if(!okCheat(key))throw Error('Unknown item');
   const before=await send('read',{path:key});const r=await send('set',{path:key,value:Math.min(99999,before+n)});return {before,after:r,given:r-before}}
  if(action==='control'){const s=slots.find(x=>x.id===value?.id);if(!s)throw Error('Unknown trick');return fill(await send('control',{id:s.id,enabled:value.enabled===true,value:Number(value.value)}))}
  if(action==='pause')throw Error('Pause isn’t available for this game yet.');
  if(action==='restore')return fill(await send('restore'));
  if(action==='detach'){try{await send('detach')}catch{}try{child.stdin.end()}catch{}child=null;return {controls:{}}}
  throw Error('Unknown trainer request')});chain=task;return task}
 async function stop(){if(child)await handle('detach').catch(()=>{})}
 return {handle,stop}}
function moduleFor(id){return {id,generic:true,actions:{},createAdapter:l=>createFlashAdapter({label:l||'Game'}),prepareAttach:(definition,installed)=>profileFor(definition,installed)}}
module.exports={waitNote,INTERNAL,CHEAT,okCheat,BRIDGE,swfKind,projectorMovie,flashGame,isFlash,supported,bridgeReady,labelOf,rowsFrom,pick,optionFor,optionsFor,aiOption,itemsFrom,slotFor,pruneOptions,profileFor,createFlashAdapter,moduleFor};
