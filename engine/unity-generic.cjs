'use strict';
// One trainer for every Unity game whose cheats came from automatic research (definitions with adapter
// "unity-generic"). The cheats are data: each option's research.target names a static field, or a field reached
// from a static singleton. UnityGenericBridge.exe + UnityGenericCommands.dll apply them inside the game, keep them
// in place, and put every original value back.
const {spawn}=require('node:child_process'),readline=require('node:readline'),path=require('node:path'),fs=require('node:fs');
// reduce runs as a multiplier below 1 (cooldowns, costs); drain keeps a bad meter from rising (radiation).
const KINDS={toggle:1,flag:2,multiplier:3,vital:4,currency:5,bonus:5,reduce:3,drain:6};
// STEP: a path step, which may end in [] to cover every element of an array or List<T>, or [N] for element N only (2026-12-14).
const NAME=/^[A-Za-z0-9_<>.`$|-]{1,120}$/,STEP=/^[A-Za-z0-9_<>.`$|-]{1,118}(\[[0-9]{0,2}\])?$/,NS=/^[A-Za-z0-9_<>.`$|-]{0,120}$/,OPT=/^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_SLOTS=128;
// The part of an option the bridge runs, or null if the option is not a valid generic cheat.
function slotFor(option){
 if(!option||option.implementation!=='unity-generic-v1'||!OPT.test(option.id||''))return null;
 const r=option.research,t=r?.target,kind=KINDS[r?.kind];if(!kind||!t||!NAME.test(t.class||'')||!NAME.test(t.field||'')||!NS.test(t.namespace||''))return null;
 const slot={id:option.id,kind,class:t.class,namespace:t.namespace||'',field:t.field,static:t.static===true};const sc=Number(option.valueScale);if(Number.isFinite(sc)&&sc>0&&sc!==1&&sc<=1e6&&kind===5)slot.scale=sc;
 if(kind===2){if(!Number.isInteger(t.mask)||t.mask<=0||t.mask>0x7fffffff)return null;slot.mask=t.mask}
 if(!slot.static){const a=t.anchor,via=Array.isArray(t.via)?t.via:[];if(!a||!NAME.test(a.class||'')||!NAME.test(a.field||'')||!NS.test(a.namespace||'')||via.length>4||via.some(v=>typeof v!=='string'||!STEP.test(v))||via.filter(v=>v.endsWith('[]')).length>1)return null;slot.anchor={class:a.class,namespace:a.namespace||'',field:a.field};slot.via=via.slice()}
 return slot;
}
// What the bridge needs on attach: which process, which exact executable, and the cheat targets.
function profileFor(definition,installed){
 const relative=definition?.observedBuild?.executable;const exe=typeof relative==='string'?relative.split('/').pop():'';
 if(!/\.exe$/i.test(exe||''))throw Error('This game has no tested executable yet.');
 const sha=String(installed?.sha256||definition.observedBuild?.sha256||'').toUpperCase();if(!/^[A-F0-9]{64}$/.test(sha))throw Error('Install the game before turning on its trainer.');
 // research.also (0.10.563): more on/off fields that belong to the same switch. Each gets its own slot; the adapter switches them with the cheat.
 const slots=[],links={};for(const o of definition.options||[]){const s=slotFor(o),act=!s&&callFor(o);if(!s&&!act)continue;const extra=[];/* an action may need switches set first (0.10.566): they get slots too */if((act||s.kind===1)&&Array.isArray(o.research?.also))o.research.also.slice(0,4).forEach((t,n)=>{const m=slotFor({implementation:'unity-generic-v1',id:o.id.slice(0,56)+'-also'+n,research:{kind:'toggle',target:t}});if(m)extra.push(m)});if(slots.length+1+extra.length>MAX_SLOTS)break;if(s)slots.push(s);slots.push(...extra);if(extra.length)links[o.id]=extra.map(m=>m.id)}if(!slots.length&&!(definition.options||[]).some(callFor))throw Error('This game has no cheats the trainer can run yet.');
 return {process:exe,name:String(definition.name||'the game').slice(0,120),sha256:sha,playerHints:playerHints(definition),buildId:(b=>/^\d{1,12}$/.test(b)?b:'')(String(installed?.build||definition.observedBuild?.steamBuildId||'')), /* other stores: 'hash-…' builds are identified by sha256 alone (the bridge only accepts Steam build numbers) */runtime:definition.engine==='unity-il2cpp'?'il2cpp':'mono',machine:installed?.executable?require('./gamemaker-live.cjs').machine(installed.executable)||'x64':'x64',slots,links};
}
const BASE_ACTIONS=['attach','status','control','restore','detach','observe','position','teleport','pause','call','call-off','photo','items','give-item','count-item','item-icon','item-debug','count-debug','classes'];
// Action cheats (0.10.565): research.kind 'action' + research.call {namespace,class,field,method} = one no-argument game
// function on a manager object. Switching the cheat on runs it once; there is nothing to hold or restore.
const CALL_CLASS=/^[A-Za-z0-9_`$]{1,100}$/,CALL_NS=/^[A-Za-z0-9_.`$-]{0,100}$/,CALL_FIELD=/^(<find>|<find-loaded>|[A-Za-z0-9_]{0,60})$/,CALL_METHOD=/^[A-Za-z][A-Za-z0-9_]{2,79}$/;
function callFor(option){if(!option||option.implementation!=='unity-generic-v1'||option.research?.kind!=='action')return null;const c=option.research.call||{};if(!CALL_CLASS.test(c.class||'')||!CALL_NS.test(c.namespace||'')||!CALL_FIELD.test(c.field||'')||!CALL_METHOD.test(c.method||''))return null;const text=(c.namespace||'')+'|'+c.class+'|'+(c.field||'')+'|'+c.method;return text.length<=299?text:null}
// Teleport (v0.10.456): where to look for the player after Unity's "Player" tag. The game's own player classes from its
// cheats first (with the singleton field they use), then common names. "ns|Class|field;…", at most 299 characters.
const PLAYER_NAME=/player|hero|character|avatar/i,COMMON_PLAYERS=['|Player|<find>','|PlayerController|<find>','|PlayerMovement|<find>','|PlayerCharacter|<find>','|FirstPersonController|<find>','|ThirdPersonController|<find>','|Hero|<find>','UnityEngine|CharacterController|<find>'];
function playerHints(definition){const out=[];const add=h=>{if(!out.includes(h)&&out.join(';').length+h.length+1<=299)out.push(h)};
 for(const o of definition?.options||[]){const t=o?.research?.target;if(!t)continue;for(const c of [t.anchor,t.static?{namespace:t.namespace,class:t.class,field:'<find>'}:null]){if(!c||!PLAYER_NAME.test(c.class||'')||!NS.test(c.namespace||'')||!/^[A-Za-z0-9_]{1,80}$/.test(c.class||''))continue;const f=/^(<find>|<find-loaded>|[A-Za-z0-9_]{1,60})$/.test(c.field||'')?c.field:'<find>';add((c.namespace||'')+'|'+c.class+'|'+f)}}
 for(const h of COMMON_PLAYERS)add(h);return out.join(';')}
// bridge/actions/missing let the Unreal trainer reuse this process handling with its own bridge program.
function createUnityGenericAdapter({label='Game',spawnProcess=spawn,timeoutMs=12000,actions=BASE_ACTIONS,missing='The Unity trainer is not built yet. Run: npm run build -- unity (scripts\\build-unity-native.ps1)',bridge=path.join(__dirname,'../trainer-runtime/UnityGenericBridge.exe')}={}){
 let child=null,pending=null,chain=Promise.resolve(),closing=null,scales=new Map(),hints='',links=new Map(),members=new Set(),called=new Set();/* actions that were run show as on until switched off (0.10.566) */const visible=data=>{if(!data||typeof data!=='object'||(!members.size&&!called.size))return data;const out={...data};for(const key of ['controls','values','ran'])if(out[key]&&typeof out[key]==='object'&&!Array.isArray(out[key])){const m={...out[key]};for(const id of members)delete m[id];out[key]=m}if(called.size){out.controls={...(out.controls&&typeof out.controls==='object'?out.controls:{})};out.values={...(out.values&&typeof out.values==='object'?out.values:{})};for(const id of called){out.controls[id]=true;out.values[id]=1}}return out};
 const unscale=data=>{if(!data||typeof data!=='object'||!scales.size)return data;const out={...data};for(const key of ['controls','values'])if(out[key]&&typeof out[key]==='object'){const m={...out[key]};for(const [id,s] of scales)if(typeof m[id]==='number'&&m[id]>-99999)m[id]=m[id]/s;out[key]=m;}return out;};const retiring=new Set(),exited=new WeakSet();
 const file=bridge.replace('app.asar'+path.sep,'app.asar.unpacked'+path.sep);
 // 32-bit games (some GOG and older builds) need the 32-bit bridge + helper in trainer-runtime\x86: a 64-bit hook cannot load into them
 const fileFor=machine=>{if(machine!=='x86')return file;const x86=path.join(path.dirname(file),'x86',path.basename(file));return fs.existsSync(x86)?x86:file};let running=null;
 function retire(c){if(child===c)child=null;if(!c||exited.has(c))return;retiring.add(c);try{c.stdin.end()}catch{}/* 2026-12-16 (SULFUR): a helper still busy inside the game never saw the end of its input and stayed attached next to the Cheese's own helper; after 8 s it is closed for sure */const t=setTimeout(()=>{if(!exited.has(c)){try{c.kill()}catch{}}},8000);t.unref?.()}
 function fail(c,message){if(child!==c)return;if(pending?.child===c){clearTimeout(pending.timer);pending.reject(Error(message));pending=null}retire(c)}
 // A completed detach can precede process close. Wait through the existing 8s retirement deadline.
 async function waitForCleanup(){
  await Promise.all([...retiring].map(c=>new Promise(resolve=>{
   const done=()=>{clearTimeout(timer);c.removeListener('close',done);resolve()};
   const timer=setTimeout(done,9000);
   c.once('close',done);
  })));
  if(closing)throw Error(label+' trainer is closing');
 }
 function start(machine){const want=fileFor(machine);if(child&&running===want)return;if(child)throw Error('Turn off the other '+label+' trainer first');if(retiring.size)throw Error('The previous '+label+' trainer is still cleaning up; try again in a moment');const c=spawnProcess(want,[],{windowsHide:true,stdio:['pipe','pipe','pipe']});running=want;child=c;c.stderr?.resume();
  c.stdin.on('error',()=>fail(c,label+' trainer input closed'));
  readline.createInterface({input:c.stdout}).on('line',line=>{if(child!==c||pending?.child!==c)return;let r;try{r=JSON.parse(line);if(typeof r.ok!=='boolean')throw Error()}catch{fail(c,'Invalid trainer response; reconnect before continuing');return}const p=pending;pending=null;clearTimeout(p.timer);r.ok?p.resolve(r.data):p.reject(Error(r.error||label+' request failed'))});
  c.on('error',e=>fail(c,e.code==='ENOENT'?missing:e.message));c.on('exit',()=>fail(c,label+' trainer closed'));c.on('close',()=>{exited.add(c);retiring.delete(c);fail(c,label+' trainer closed')})}
 function send(action,value){return new Promise((resolve,reject)=>{if(!child)return reject(Error('Turn on the '+label+' trainer first'));const c=child,p={child:c,resolve,reject,timer:null};pending=p;
  p.timer=setTimeout(()=>{if(pending===p)fail(c,label+' did not answer in time; the trainer closed to restore your game')},/* 0.10.885: connecting to a big game, pressing its Continue (the save loads) and listing its classes take longer than a normal request */['attach','probe','call','classes'].includes(action)?Math.max(timeoutMs,120000):timeoutMs);c.stdin.write(JSON.stringify({action,value})+'\n',e=>{if(e&&pending===p)fail(c,label+' request could not be sent')})})}
 function handle(action,value){if(!actions.includes(action))return Promise.reject(Error('Unknown trainer request'));const task=chain.catch(()=>{}).then(async()=>{if(closing)throw Error(label+' trainer is closing');if(action==='attach'||action==='probe'){if(!value||!Array.isArray(value.slots))throw Error('Missing game profile');if(retiring.size)await waitForCleanup();start(value.machine);scales=new Map(value.slots.filter(s=>s&&Number(s.scale)>0&&s.scale!==1).map(s=>[s.id,Number(s.scale)]));hints=typeof value.playerHints==='string'?value.playerHints:'';links=new Map(Object.entries(value.links&&typeof value.links==='object'?value.links:{}).filter(([,v])=>Array.isArray(v)));members=new Set([...links.values()].flat());value={...value};delete value.links;called=new Set();value={...value,slots:value.slots.map(s=>{if(!s||s.scale===undefined)return s;const {scale,...rest}=s;return rest;})};delete value.machine;delete value.playerHints;}
  if(action==='position')value={hints};
  if(action==='pause')value={paused:value?.paused===true};
  if(action==='photo')return send('photo',{on:value?.on===true});
  // 0.10.628 item giver (specs from engine/item-giver.cjs)
  // 0.10.728 the game's classes from the running game (written to a temp file by the helper)
  if(action==='classes')return send('classes',{});
  if(action==='item-icon'){const spec=String(value?.spec||'');const pos=Number(value?.pos);if(spec.length<3||spec.length>299||!Number.isInteger(pos)||pos<0||pos>200000)throw Error('Invalid icon request');return send('icon',{spec,pos,size:64})}
  if(action==='items'||action==='give-item'||action==='count-item'){const spec=String(value?.spec||'');if(spec.length<3||spec.length>299)throw Error('Invalid item request');if(action==='items')return send('items',{spec});const id=Number(value?.id);if(!Number.isInteger(id)||id<-2147483648||id>2147483647)throw Error('Choose an item');const key=String(value?.key||'');if(key&&!/^[A-Za-z0-9_.:' ()-]{1,100}$/.test(key))throw Error('Choose an item');if(action==='count-item')return send('count',key?{spec,id,key}:{spec,id});return send('give',{spec,id,amount:Math.max(1,Math.min(9999,Math.round(Number(value?.amount)||1))),...(key?{key}:{})})}
  if(action==='restore'||action==='detach')called=new Set();
  // switches the action needs are set (and held) first, then the game function runs once; off puts the switches back
  if(action==='call'){if(typeof value?.call!=='string'||value.call.length>299)throw Error('Unknown game action');const id=typeof value.id==='string'?value.id:'';for(const m of links.get(id)||[]){try{await send('control',{id:m,enabled:true,value:1})}catch(e){if(!child)throw e}}await send('call',{call:value.call});/* 0.10.613: an action that keeps switches on stays ON; a plain one-shot action (a dash, a heal) runs once and its switch drops back, so the next press runs it again */if(id&&(links.get(id)||[]).length)called.add(id);return visible(unscale(await send('status')))}
  if(action==='call-off'){const id=typeof value?.id==='string'?value.id:'';for(const m of links.get(id)||[]){try{await send('control',{id:m,enabled:false,value:1})}catch(e){if(!child)throw e}}called.delete(id);return visible(unscale(await send('status')))}
  if(action==='teleport'){const p=require('./teleport.cjs').cleanPos({...value,dims:3});value={hints,x:p.x,y:p.y,z:p.z}}
  if(action==='control'&&value&&scales.has(value.id)&&typeof value.value==='number')value={...value,value:Math.round(value.value*scales.get(value.id))};
  let out;
  for(let attempt=0;;attempt++){
   try{out=await send(action,value);break}
   catch(e){
    if(attempt>=2||closing||!child||action!=='control'||value?.enabled!==true||!/^This (cheat|trick)'s target is not loaded right now/i.test(e.message))throw e;
    await new Promise(resolve=>setTimeout(resolve,250*(attempt+1)));
    if(closing||!child)throw e;
   }
  }/* linked switches follow their cheat; one that the game does not have is skipped */if(action==='control'&&value&&links.has(value.id))for(const id of links.get(value.id)){try{out=await send('control',{id,enabled:value.enabled,value:1})}catch(e){if(!child)throw e}}
  return visible(unscale(out))});chain=task;return task}
 function stop(){if(closing)return closing;closing=chain.catch(()=>{}).then(async()=>{if(!child)return;const c=child;try{await send('detach')}finally{retire(c)}}).finally(()=>closing=null);return closing}
 return {handle,stop};
}
// A trainer-host module for one generic game id.
function moduleFor(id,{createAdapter=createUnityGenericAdapter}={}){
 return {id,generic:true,actions:{},
  createAdapter:label=>createAdapter({label:label||'Game'}),
  prepareAttach:(definition,installed)=>profileFor(definition,installed),
  // an action cheat: on = run its game function once (then it shows off again); off = nothing to undo
  prepareControl:(payload,option)=>{if(option?.research?.kind!=='action')return null;if(!payload.enabled)return {action:'call-off',value:{id:payload.id}};const call=callFor(option);if(!call)throw Error('This action cheat is not valid.');return {action:'call',value:{call,id:payload.id}}}};
}
module.exports={slotFor,profileFor,callFor,createUnityGenericAdapter,moduleFor,KINDS,MAX_SLOTS};
