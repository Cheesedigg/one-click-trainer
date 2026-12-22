// The trick-picking rules for engine/java-live.cjs: which scanned values make good tricks.
'use strict';
// Java live trainer (adapter "java-live", 0.10.735) for games written in Java that bring their own Java runtime (Slay the Spire and
// other libGDX / LWJGL games). CheeseDigg starts the game with Java's own JAVA_TOOL_OPTIONS=-javaagent:... setting pointing at its
// bridge (trainer-runtime/java/CheeseDiggJava.jar): no game file is changed and nothing is injected. The bridge only runs a fixed set
// of commands (same as the .NET bridge): list the numbers reachable from the game's own static fields, read them, change numbers that
// already exist and keep them there. A secret token (%TEMP%\cheesedigg-java-<pid>.token) protects the local connection.
// Games started without CheeseDigg (from Steam) have no bridge: "Restart with Cheese" closes them normally and starts them again.
const {spawn,execFile}=require('node:child_process'),path=require('node:path'),fs=require('node:fs'),net=require('node:net'),crypto=require('node:crypto'),os=require('node:os');
const gm=require('./gamemaker-live.cjs');
const OPT=/^[a-z0-9][a-z0-9-]{0,63}$/;
// A value path: full.class.Name::field.field (1-8 steps); inner classes use $ (Outer$Inner)
const STEP='[A-Za-z_$][A-Za-z0-9_$]{0,79}(?:\\[\\d{1,4}\\])?';
const PATH=new RegExp('^[A-Za-z_][A-Za-z0-9_.$]{0,159}::'+STEP+'(?:\\.'+STEP+'){0,7}$');
const TARGET={test:c=>typeof c==='string'&&c.length<=400&&PATH.test(c)};
const FREEZE_MS=250,MISSING=-99999,PORT0=47993,PORTS=10;
const RUNTIME=path.join(__dirname,'..','trainer-runtime','java').replace('app.asar'+path.sep,'app.asar.unpacked'+path.sep);
// the current bridge jar (named by trainer-runtime/java/current.txt; a running game keeps older ones open)
const jarName=()=>{try{const n=fs.readFileSync(path.join(RUNTIME,'current.txt'),'utf8').trim();return /^CheeseDiggJava-[0-9a-f]{8}\.jar$/.test(n)?n:null}catch{return null}};
const DLL=path.join(RUNTIME,jarName()||'CheeseDiggJava.jar');
const HELPER_EXE=/^(unins\w*|uninstall\w*|crash\w*|setup|vc_?redist.*|dxsetup|.*launcher.*|.*updater.*|.*server.*|java|javaw|jabswitch|jjs|keytool|kinit|klist|ktab|orbd|pack200|policytool|rmid|rmiregistry|servertool|tnameserv|unpack200|jp2launcher|ssvagent)\.exe$/i;

// ---- The game ----
function list(dir){try{return fs.readdirSync(dir,{withFileTypes:true})}catch{return []}}
function readJson(f){try{return JSON.parse(fs.readFileSync(f,'utf8'))}catch{return null}}
// A Java game with its own runtime: a launcher exe next to a packr-style settings file (config.json or <exe>.json with
// "mainClass" and "classPath") and a bundled Java runtime (jre / jre64 folder with bin/java.exe or a JVM dll).
function hasJre(dir){return list(dir).some(e=>e.isDirectory()&&/^(jre|jre64|jdk|java|runtime)$/i.test(e.name)&&(fs.existsSync(path.join(dir,e.name,'bin','java.exe'))||fs.existsSync(path.join(dir,e.name,'bin','server','jvm.dll'))))}
function packrConfig(dir,exe){for(const f of [exe.replace(/\.exe$/i,'.json'),'config.json']){const j=readJson(path.join(dir,f));if(j&&typeof j.mainClass==='string'&&Array.isArray(j.classPath))return {file:f,mainClass:j.mainClass,classPath:j.classPath}}return null}
function gameExecutable(install){if(!hasJre(install))return null;const exes=list(install).filter(e=>e.isFile()&&/\.exe$/i.test(e.name)&&!HELPER_EXE.test(e.name)).map(e=>e.name);
 const ok=exes.filter(n=>packrConfig(install,n));if(!ok.length)return null;const size=n=>{try{return fs.statSync(path.join(install,n)).size}catch{return 0}};
 // 64-bit launcher first (Project Zomboid64.exe), then the biggest
 return ok.sort((a,b)=>(/64/.test(b)-/64/.test(a))||size(b)-size(a))[0]}
const isJavaGame=install=>!!gameExecutable(install);
function bridgeReady(){try{const sha=fs.readFileSync(DLL+'.sha256','utf8').trim();return crypto.createHash('sha256').update(fs.readFileSync(DLL)).digest('hex')===sha}catch{return false}}
function supported(install,exe){exe=exe||gameExecutable(install);if(!exe)return {ok:false,reason:'This isn’t a Java game with its own Java runtime'};if(process.platform!=='win32')return {ok:false,reason:'Live Java cheats need Windows'};
 const m=gm.machine(path.join(install,exe));if(m!=='x64'&&m!=='x86')return {ok:false,reason:'Unknown program format'};if(!bridgeReady())return {ok:false,reason:'The Java helper is not built yet. Run: npm run build -- java'};return {ok:true,exe,machine:m}}

// ---- Cheats ----
const typeOf=p=>p.slice(0,p.indexOf('::')),stepsOf=p=>p.slice(p.indexOf('::')+2).split('.');
const cleanStep=s=>String(s).replace(/\[\d+\]$/,'');
// netStamina -> stamina, _money -> money, m_Health -> Health
const wordName=s=>cleanStep(s).replace(/^(m_|_+)/,'').replace(/^(net|stat)(?=[A-Z])/,'');
const leaf=p=>wordName(stepsOf(p).slice(-1)[0]||'');
const parentOf=p=>{const s=stepsOf(p);return typeOf(p)+'::'+s.slice(0,-1).join('.')};
// game plumbing: networking, timing, drawing and menus are never cheats
const JUNK=/^(jitter\w*|dirty|ticks?|interpolat\w*|xml\w*|mutex|owner|prev\w*|last\w*|old\w*|frames?|sprite\w*|width|height|offset\w*|timer|timers|shake\w*|alpha|scale|rotation|layer\w*|depth|color|colour|index|idx|id|ids|hash|seed|version|count|capacity|needs\w*|child\w*|delta\w*|aggregate\w*|clock|local\w*|remote\w*|sync\w*|network\w*|tick\w*|cursor|mouse|button\w*|menu\w*|cached?|blink\w*|anim\w*|frame\w*|sound\w*|music\w*|volume|zoom|viewport|screen\w*|window\w*|starting|highest|lowest|best|initial|original|this|gained|loss|lost|used|bought|spent)$/i;
const JUNK_PARENT=/(^|[.:])(menu|menus|ui|hud|display|draw|render\w*|sprite\w*|texture\w*|sound\w*|audio\w*|music\w*|options|settings|config\w*|debug\w*|input\w*|camera|viewport|event\w*|mutex\w*|status\w*|kart\w*|minigame\w*|tooltip\w*|dialogue\w*|font\w*|cache\w*|net[A-Z]?Fields|.*Mutex|.*Event|.*Box|.*Menu|.*Screen|.*Display|.*Status|.*Animation\w*|minigames?|recently\w*|rumble\w*|zlib|ionic|newtonsoft\w*|json\w*|xml\w*|compression\w*)($|[.:])/i;
const PLAYER=/(^|[.:_])(player|players|_player|farmer|hero|character|avatar|me|localplayer|stats|wallet|inventory|team|teamroot|save|savegame|game|state|world)($|[.])/i;
const snakeW=n=>String(n).replace(/([a-z0-9])([A-Z])/g,'$1_$2').toLowerCase();
// entries of lists are the same as the list for these rules: player[0] -> player
const bare=p=>p.replace(/\[\d+\]/g,'');
// ID tables, world generation, placeholders and previews are never the live game
const NOT_LIVE=/(^|[.:+])(\w*ID|\w*IDs|\w*Id|IDs?|\w*Vars|GenVars|WorldBuilding|WorldGen\w*|\w*Generator|_?dummy\w*|_?temp\w*|_?tmp\w*|_?template\w*|_?preview\w*|_?fake\w*|_?default\w*|_?prototype\w*|_?sample\w*|\w*Settings|\w*Config\w*|\w*Defaults|_?mouse\w*|_?camera\w*|_?npcs?|_?enem(y|ies)|_?mobs?|_?monsters?|\w*popup\w*|_?guide\w*|\w*Metrics|\w*Revenge\w*|\w*Pool|\w*Library|\w*Popup|\w*Tracker|\w*Action|\w*Stats?|\w*Effect\w*|\w*Screen|\w*Tip\w*|\w*Panel|_?save\w*|\w*SaveFile|lb\w*|\w*Leaderboard\w*|\w*Integration)($|[.:+])/;
function wantedRow(r){const name=leaf(r.full),parent=bare(parentOf(r.full));if(NOT_LIVE.test(parent))return false;if(/^[A-Z0-9_]+$/.test(cleanStep(stepsOf(r.full).slice(-1)[0]||'')))return false;if(/^(Ionic|Newtonsoft|ICSharpCode|SharpDX|NLog|log4net|Serilog|MessagePack|ProtoBuf|YamlDotNet)\./.test(typeOf(r.full)))return false;if(r.kind&&r.kind[0]==='b')return false;if(!name||JUNK.test(name)||snakeW(name).split('_').some(w=>JUNK.test(w)))return false;if(JUNK_PARENT.test(parent))return false;if(!gm.wanted(name))return false;if(Math.abs(r.value)>1e12)return false;return true}
function score(r){const name=leaf(r.full),parent=bare(parentOf(r.full));return (r.depth===0?-3:0)+(/\[0\]/.test(r.full)?2:0)+ (gm.MONEY.test(name)?6:0)+(/lives|life|health|hp|heart|energy|stamina|mana/i.test(name)?5:0)+(PLAYER.test(parent)?4:0)-(r.depth||0)*1.2-(/^max|_max|Max/.test(cleanStep(stepsOf(r.full).slice(-1)[0]))?1:0)}
const friendly=n=>gm.friendly(n);
// scan text -> rows [{full, node, path, value, depth, kind}]
function scanRows(text){const out=[];for(const l of String(text).split(/\r?\n/)){if(!l||l[0]==='#')continue;const [p,v,d,k]=l.split('\t');const n=Number(v);if(!TARGET.test(p)||!Number.isFinite(n))continue;out.push({full:p,node:parentOf(p),path:leaf(p),value:n,depth:Number(d)||0,kind:k||'i'})}return out}
const COUNTER=/(^|_)(score|points?|kills|xp|exp|experience)($|_)/i;
const counterRange={min:0,max:99999999,step:1,default:99999};
function slugOf(s){return String(s).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')}
function optionFor(c,seen,names){const full=c.full||(c.node+'.'+c.path);const name=leaf(full),money=gm.MONEY.test(name);let label=friendly(name);if(names){let n=label,k=2;while(names.has(n))n=label+' ('+(k++)+')';names.add(n);label=n}
 const owner=wordName(stepsOf(full).slice(-2,-1)[0]||typeOf(full).split('.').pop());let id=('set-'+slugOf(owner).slice(0,20)+'-'+slugOf(name)).replace(/-+/g,'-').slice(0,60);while(seen.has(id))id=id.slice(0,56)+'-'+seen.size;seen.add(id);
 const float=c.kind?c.kind[0]==='f':!Number.isInteger(c.value);const range=!money&&COUNTER.test(name)?counterRange:gm.safeRange(money,c.value,name);
 return {id,name:label,category:money?'Inventory':/lives|life|health|hp|heart|energy|stamina|mana/i.test(name)?'Player':'Game',type:'number',...range,...(float&&range.step>=1?{step:0.1}:{}),description:'Sets “'+name+'” and keeps it there while the trick is on.',implementation:'java-live-v1',java:{cheat:full},allowUntested:true}}
function aiOption(c,pick,seen,names){const o=optionFor(c,seen,names);const n=String(pick.name||'').replace(/[\u0000-\u001f<>]/g,'').trim().slice(0,40);if(n&&!names.has(n)){names.delete(o.name);o.name=n;names.add(n)}return {...o,category:['Player','Movement','Inventory','World','Combat'].includes(pick.category)?pick.category:o.category,description:String(pick.description||o.description).slice(0,160),aiPicked:true}}
function optionsFor(rows,existing=[]){const seen=new Set(existing.map(o=>o.id)),have=new Set(existing.map(o=>o.java?.cheat)),names=new Set(existing.map(o=>o.name)),out=[];
 for(const r of rows){if(have.has(r.full)||!TARGET.test(r.full))continue;have.add(r.full);out.push(optionFor(r,seen,names))}return out}
function slotFor(o){if(!o||o.implementation!=='java-live-v1'||!OPT.test(o.id||''))return null;const c=String(o.java?.cheat||'');return TARGET.test(c)?{id:o.id,cheat:c}:null}
// one trick per game value; the same value under two names (maxHp / hpMax style) is kept once
function pruneOptions(options){const seen=new Set();return options.filter(o=>{const t=o?.java?.cheat;if(!t)return true;if(seen.has(t))return false;seen.add(t);return true})}
// the best values first, at most two per name (a value reachable from two places is the same value)
/* the player's own values win: when a value is reached through a field named like the player, copies of the same name elsewhere (templates, other characters) are dropped; list entries other than [0] are dropped when [0] has the same value name */
const viaPlayer=p=>/::(player|hero|character|localPlayer)\./i.test(p);
function pick(rows,all){let r=all?rows.slice():rows.filter(wantedRow);if(!all){const mine=new Set(r.filter(x=>viaPlayer(x.full)).map(x=>x.path.toLowerCase()));if(mine.size)r=r.filter(x=>viaPlayer(x.full)||!mine.has(x.path.toLowerCase()));const firsts=new Set(r.map(x=>x.full));r=r.filter(x=>{const f=x.full.replace(/\[[1-9]\d*\]/g,'[0]');return f===x.full||!firsts.has(f)})}r.sort((a,b)=>score(b)-score(a));if(!all){const per=new Map();r=r.filter(v=>{const k=v.path.toLowerCase()+'|'+v.value;const n=(per.get(k)||0)+1;per.set(k,n);return n<=1})}return r}
function profileFor(definition,installed){if(!installed?.installed||!installed.executable)throw Error('Install the game first.');const slots=(definition.options||[]).map(slotFor).filter(Boolean).slice(0,96);
 let machine='x64';try{machine=gm.machine(installed.executable)||'x64'}catch{}
 return {machine,executable:installed.executable,install:installed.install||path.dirname(installed.executable),name:String(definition.name||'the game').slice(0,120),appId:/^\d{1,10}$/.test(String(definition.steamAppId||''))?String(definition.steamAppId):'',slots}}
// Nothing is kept in the game folder; only the per-process token/port files in %TEMP% (cleaned when the game is gone)
function removeBridge(){try{for(const f of fs.readdirSync(os.tmpdir()))if(/^cheesedigg-java-\d+\.(token|port)$/.test(f)){const pid=Number(f.split('-')[2].split('.')[0]);try{process.kill(pid,0)}catch{fs.unlinkSync(path.join(os.tmpdir(),f))}}}catch{}}

// ---- Talking to the game ----
const tmp=(pid,ext)=>path.join(os.tmpdir(),'cheesedigg-java-'+pid+'.'+ext);
function processId(exe){return new Promise(res=>{if(process.platform!=='win32')return res(null);execFile(require('../../lib/system.cjs').tasklist,['/FI','IMAGENAME eq '+path.basename(exe),'/NH','/FO','CSV'],{windowsHide:true,timeout:8000},(e,out)=>{if(e)return res(null);const m=/^"([^"]+)","(\d+)"/m.exec(String(out));res(m&&m[1].toLowerCase()===path.basename(exe).toLowerCase()?Number(m[2]):null)})})}
function readFile(f){try{return fs.readFileSync(f,'utf8').trim()}catch{return null}}
function request(port,line,{connectImpl=p=>net.connect(p,'127.0.0.1'),timeoutMs=8000}={}){return new Promise((resolve,reject)=>{const s=connectImpl(port);let out='',done=false;const end=(e,v)=>{if(done)return;done=true;clearTimeout(t);try{s.destroy()}catch{}e?reject(e):resolve(v)};const t=setTimeout(()=>end(Error('The game did not answer in time')),timeoutMs);
 s.setEncoding?.('utf8');s.on('connect',()=>s.write(line+'\n'));s.on('data',d=>{out+=d;if(out.length>16*1024*1024)end(Error('Answer too large'))});s.on('end',()=>end(null,out));s.on('close',()=>end(null,out));s.on('error',e=>end(e))})}
const rows=text=>String(text).split(/\r?\n/).filter(Boolean).map(l=>l.split('\t'));
// The next connection (within a minute) may close a game that was started without its Cheese and start it again
let restartUntil=0;const restartNext=()=>{restartUntil=Date.now()+60000};
function closeNormally(pid){return new Promise(res=>{if(process.platform!=='win32'||!(pid>0))return res();execFile(require('../../lib/system.cjs').taskkill,['/PID',String(pid)],{windowsHide:true,timeout:8000},()=>res())})}

function createJavaAdapter({label='Game',findPid=processId,send=request,startGame=null,waitMs=120000,freezeMs=FREEZE_MS,timers={setInterval,clearInterval},sleep=ms=>new Promise(r=>setTimeout(r,ms))}={}){
 let port=null,token=null,gamePid=null,slots=[],lastScan=[],freezer=null,chain=Promise.resolve();const on={},saved={},recalc={};
 const ask=async(line,opt)=>{if(!port)throw Error('Turn on the '+label+' trainer first');let r;try{r=await send(port,token+' '+line,opt)}catch(e){/* a slow answer (the game is busy loading) keeps the connection; only a closed game drops it */if(!/did not answer in time/.test(e.message)){port=null;stopFreeze();throw Error(label+' closed or stopped answering')}throw Error(label+' is busy. Try again in a moment.')}if(/^ERR game busy/.test(r))throw Error(label+' is still loading. Try again in a moment.');if(/^ERR auth/.test(r)){port=null;throw Error('The trainer lost its connection to '+label+'. Turn it on again.')}if(/^ERR java /.test(r))throw Error('The trainer stopped inside '+label+': '+r.slice(8,160).trim());return r};
 const launch=startGame||((profile,tk)=>{const env={...process.env,JAVA_TOOL_OPTIONS:'-javaagent:"'+DLL+'"',CHEESEDIGG_JAVA_TOKEN:tk};if(profile.appId){env.SteamAppId=profile.appId;env.SteamGameId=profile.appId}const c=spawn(profile.executable,[],{cwd:path.dirname(profile.executable),env,detached:true,stdio:'ignore',windowsHide:false});c.on('error',()=>{});c.unref()});
 async function tryConnect(pid){const tk=readFile(tmp(pid,'token')),p=Number(readFile(tmp(pid,'port')));if(!/^[0-9a-f]{48}$/.test(tk||'')||!(p>=PORT0&&p<PORT0+PORTS))return false;let r;try{r=await send(p,tk+' ping',{timeoutMs:4000})}catch{return false}if(!/^OK CheeseDigg-Java \d+/.test(r))return false;port=p;token=tk;gamePid=pid;return true}
 async function connect(profile){if(port)return;const exe=profile.executable;if(!bridgeReady())throw Error('The Java helper is not built yet. Run: npm run build -- java');let pid=await findPid(exe);
  if(pid&&await tryConnect(pid))return;
  if(pid&&restartUntil>Date.now()){restartUntil=0;await closeNormally(pid);for(let t=0;t<15&&(pid=await findPid(exe));t++)await sleep(1000);if(pid)throw Error(label+' did not close. Close it yourself (it may be asking something), then try again.')}
  if(pid){if(profile.waitForClose)for(let t=0;t<15&&(pid=await findPid(exe));t++)await sleep(2000);
   if(pid)throw Error(profile.waitForClose?'Close '+label+' completely, then try again. The tool starts it with the trainer.':label+' was started without the trainer. Close the game, then try again.')}
  const tk=crypto.randomBytes(24).toString('hex');launch(profile,tk);
  const until=Date.now()+waitMs;while(Date.now()<until){pid=await findPid(exe);if(pid){try{fs.writeFileSync(tmp(pid,'token'),tk,{flag:'wx'})}catch{}if(await tryConnect(pid))return}await sleep(1000)}
  throw Error(label+' did not connect in time. Close it, then try again.')}
 // after starting the game: wait until it has finished loading (its window is up), so the first search finds its values
 async function waitReady(){const until=Date.now()+90000;while(Date.now()<until){let r='';try{r=await send(port,token+' ping',{timeoutMs:4000})}catch{}if(/ ready\s*$/.test(r)||!r)return;await sleep(1500)}}
 async function read(){const values={};let found=false;if(slots.length){const r=rows(await ask('read '+slots.map(s=>s.cheat).join(' ')));const by=new Map(r.map(x=>[x[0],x[1]==='-'?null:Number(x[1])]));for(const s of slots){const v=by.get(s.cheat);values[s.id]=Number.isFinite(v)?v:MISSING;if(Number.isFinite(v))found=true}}return {values,found}}
 async function status(){const {values,found}=await read();for(const id of Object.keys(recalc))if(on[id]!==undefined)values[id]=recalc[id];return {connected:true,loaded:true,pid:Number.isInteger(gamePid)&&gamePid>0?gamePid:undefined,player:found,paused:false,focused:true,controls:{...on},values}}
 async function write(s,value){const r=await ask('write '+s.cheat+' '+Number(value));if(!/^OK/.test(r))throw Error(/missing/.test(r)?'Load into your save first':'The game refused the value')}
 async function hold(s,value){const r=await ask('hold '+s.cheat+' '+Number(value));if(!/^OK/.test(r))throw Error(/missing/.test(r)?'Load into your save first':'The game refused the value')}
 // A held value the game rebuilds nearly every frame never takes effect: report the game's own value so Check in game hides it
 async function watchHold(s){if(gm.timerKind(leaf(s.cheat)))return;await sleep(500);let r;try{r=rows(await ask('holds'))}catch{return}const row=r.find(x=>x[0]===s.cheat);if(!row)return;const frames=Number(row[1]),fights=Number(row[2]),seen=Number(row[3]);if(frames>=6&&fights/frames>=0.3&&Number.isFinite(seen))recalc[s.id]=seen}
 async function unhold(ids){const cheats=ids.map(id=>slots.find(x=>x.id===id)?.cheat).filter(Boolean);if(cheats.length)try{await ask('unhold '+cheats.join(' '))}catch{}}
 function startFreeze(){if(freezer)return;freezer=timers.setInterval(()=>{if(!Object.keys(on).length||!port)return;chain=chain.catch(()=>{}).then(async()=>{for(const id of Object.keys(on)){const s=slots.find(x=>x.id===id);if(s)try{await hold(s,on[id])}catch{}}})},freezeMs)}
 function stopFreeze(){if(freezer){timers.clearInterval(freezer);freezer=null}}
 async function off(id){const s=slots.find(x=>x.id===id);delete on[id];if(!Object.keys(on).length)stopFreeze();await unhold([id]);delete recalc[id];if(s&&saved[id]!==undefined)try{await write(s,saved[id])}catch{}delete saved[id]}
 async function scanValues(all){return pick(scanRows(await ask('scan',{timeoutMs:40000})),all)}
 function handle(action,value){const task=chain.catch(()=>{}).then(async()=>{
  if(action==='attach'){if(!value||!Array.isArray(value.slots))throw Error('Missing game profile');slots=value.slots.filter(s=>s&&OPT.test(s.id)&&TARGET.test(s.cheat)).map(s=>({id:s.id,cheat:s.cheat}));await connect(value);await waitReady();return status()}
  if(!port&&action!=='detach')throw Error('Turn on the '+label+' trainer first');
  if(action==='status')return status();
  if(action==='scan')return lastScan;
  if(action==='discover'||action==='scan-all'){const all=action==='scan-all';const found=await scanValues(all);lastScan=found.slice(0,all?2000:300).map(v=>({node:v.node,path:v.path,value:v.value,full:v.full,kind:v.kind}));if(all)return lastScan;
   const opts=optionsFor(found.slice(0,30),value?.existing||[]);for(const o of opts){const s=slotFor(o);if(s&&!slots.some(x=>x.cheat===s.cheat))slots.push(s)}return opts}
  if(action==='control'){const s=slots.find(x=>x.id===value?.id);if(!s)throw Error('Unknown trick');
   if(value.enabled){if(saved[s.id]===undefined){const st=await read();if(st.values[s.id]===MISSING)throw Error('Load into your save first');saved[s.id]=st.values[s.id]}const n=Number(value.value),v=Number.isFinite(n)?n:0;await hold(s,v);on[s.id]=v;startFreeze();await watchHold(s)}else await off(s.id);
   return status()}
  if(action==='pause')throw Error('Pause isn’t available for this game yet.');
  if(action==='restore'){for(const id of Object.keys(on))await off(id);return status()}
  if(action==='detach'){stopFreeze();try{for(const id of Object.keys(on))await off(id)}catch{}try{await ask('unholdall')}catch{}port=null;return {controls:{}}}
  throw Error('Unknown trainer request')});chain=task;return task}
 async function stop(){stopFreeze();if(port)await handle('detach').catch(()=>{})}
 return {handle,stop}}
function moduleFor(id){return {id,generic:true,actions:{},createAdapter:label=>createJavaAdapter({label:label||'Game'}),prepareAttach:(definition,installed)=>profileFor(definition,installed)}}
module.exports={PATH,TARGET,DLL,RUNTIME,restartNext,gameExecutable,isJavaGame,hasJre,packrConfig,supported,bridgeReady,scanRows,wantedRow,pick,slotFor,optionFor,optionsFor,aiOption,pruneOptions,profileFor,removeBridge,request,createJavaAdapter,moduleFor};
