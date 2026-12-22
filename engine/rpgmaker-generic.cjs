'use strict';
// RPG Maker MV / MZ trainer (adapter "rpgmaker-generic"). These games run on NW.js (Chromium + JavaScript), so
// CheeseDigg starts the game with a local-only debug port and changes values through the engine's own objects
// ($gameParty, $gameVariables, ...). No game files are changed. All in-game code is fixed in this file: a
// definition (or a community share) can only pick cheats from CHEATS and give numbers, never code.
const {spawn,execFile}=require('node:child_process'),path=require('node:path'),fs=require('node:fs'),net=require('node:net');
const CHEATS={
 'set-gold':{name:'Set Gold',category:'Inventory',kind:'currency',type:'number',min:0,max:99999999,step:1,default:99999,description:'Sets your party’s gold.'},
 'god-mode':{name:'God Mode',category:'Player',kind:'toggle',type:'toggle',description:'Your party takes no HP damage.'},
 'infinite-mp':{name:'Free Skills (no MP/TP cost)',category:'Player',kind:'toggle',type:'toggle',description:'Skills cost no MP or TP for your party.'},
 'move-speed':{name:'Walk Speed',category:'Movement',kind:'multiplier',type:'number',min:1,max:2,step:0.1,default:1.5,description:'How fast you walk on the map.'},
 'no-encounters':{name:'No Random Encounters',category:'World',kind:'toggle',type:'toggle',description:'No random battles while walking.'},
 'walk-through-walls':{name:'Walk Through Walls',category:'Movement',kind:'toggle',type:'toggle',description:'Walk through walls and objects. Turn it off before entering doors or events if you get stuck.'},
 'exp-multiplier':{name:'EXP Multiplier',category:'Player',kind:'multiplier',type:'number',min:1,max:10,step:0.5,default:2,description:'Multiplies the EXP your party earns.'},
 'gold-multiplier':{name:'Gold Multiplier',category:'Inventory',kind:'multiplier',type:'number',min:1,max:10,step:0.5,default:2,description:'Multiplies the gold from battles.'}};
const OPT=/^[a-z0-9][a-z0-9-]{0,63}$/,VAR=/^variable:(\d{1,5})$/,SW=/^switch:(\d{1,5})$/;
function slotFor(o){if(!o||o.implementation!=='rpgmaker-generic-v1'||!OPT.test(o.id||''))return null;const c=String(o.rpgmaker?.cheat||'');if(CHEATS[c])return {id:o.id,cheat:c};const v=VAR.exec(c)||SW.exec(c);if(v&&Number(v[1])>0)return {id:o.id,cheat:c};return null}
function optionsFor(ids){return ids.filter(id=>CHEATS[id]).map(id=>{const c=CHEATS[id];return {id,name:c.name,category:c.category,type:c.type,...(c.type==='number'?{min:c.min,max:c.max,step:c.step,default:c.default}:{}),description:c.description,implementation:'rpgmaker-generic-v1',rpgmaker:{cheat:id},allowUntested:true}})}
function profileFor(definition,installed){if(!installed?.installed||!installed.executable)throw Error('Install the game before turning on its trainer.');const slots=(definition.options||[]).map(slotFor).filter(Boolean).slice(0,64);if(!slots.length)throw Error('This game has no cheats the trainer can run yet.');return {executable:installed.executable,install:installed.install||path.dirname(installed.executable),name:String(definition.name||'the game').slice(0,120),slots}}
// Runs inside the game. Installed once per page; every patch keeps the original and is undone on restore.
const PAGE=String.raw`(function(){if(window.__cheesedigg)return true;var hooks={},on={},saved={};
function hook(id,proto,name,make){var had=Object.prototype.hasOwnProperty.call(proto,name),old=proto[name];(hooks[id]=hooks[id]||[]).push(function(){if(had)proto[name]=old;else delete proto[name]});proto[name]=make(old)}
function unhook(id){(hooks[id]||[]).reverse().forEach(function(f){f()});delete hooks[id]}
function ready(){try{return typeof $gameParty!=='undefined'&&$gameParty&&$gameParty._actors&&$gameParty._actors.length>0&&SceneManager._scene&&!(SceneManager._scene instanceof Scene_Boot)&&!(SceneManager._scene instanceof Scene_Title)}catch(e){return false}}
var mult={};
var P={'god-mode':function(){hook('god-mode',Game_Battler.prototype,'gainHp',function(o){return function(v){if(this.isActor()&&v<0)return;return o.call(this,v)}})},
 'infinite-mp':function(){hook('infinite-mp',Game_BattlerBase.prototype,'paySkillCost',function(o){return function(s){if(this.isActor&&this.isActor())return;return o.call(this,s)}})},
 'no-encounters':function(){hook('no-encounters',Game_Player.prototype,'canEncounter',function(){return function(){return false}})},
 'walk-through-walls':function(){hook('walk-through-walls',Game_Player.prototype,'isThrough',function(){return function(){return true}})},
 'move-speed':function(){hook('move-speed',Game_Player.prototype,'realMoveSpeed',function(o){return function(){return Math.min(7,o.call(this)*(mult['move-speed']||1))}})},
 'exp-multiplier':function(){hook('exp-multiplier',Game_Actor.prototype,'finalExpRate',function(o){return function(){return o.call(this)*(mult['exp-multiplier']||1)}})},
 'gold-multiplier':function(){hook('gold-multiplier',Game_Troop.prototype,'goldTotal',function(o){return function(){return Math.round(o.call(this)*(mult['gold-multiplier']||1))}})}};
function read(c){if(c==='set-gold')return $gameParty.gold();var m=/^variable:(\d+)$/.exec(c);if(m)return Number($gameVariables.value(+m[1]))||0;m=/^switch:(\d+)$/.exec(c);if(m)return $gameSwitches.value(+m[1])?1:0;return null}
function write(c,v){if(c==='set-gold'){$gameParty._gold=Math.max(0,Math.min($gameParty.maxGold(),Math.round(v)));return}var m=/^variable:(\d+)$/.exec(c);if(m){$gameVariables.setValue(+m[1],Math.round(v));return}m=/^switch:(\d+)$/.exec(c);if(m)$gameSwitches.setValue(+m[1],!!v)}
window.__cheesedigg={status:function(slots){var r={loaded:ready(),values:{},controls:{}};slots.forEach(function(s){var c=s.cheat;if(on[s.id]!==undefined)r.controls[s.id]=on[s.id];if(P[c])r.values[s.id]=on[s.id]!==undefined?on[s.id]:(mult[c]===undefined&&CHE_KIND[c]==='toggle'?0:1);else r.values[s.id]=r.loaded?read(c):-99999});return r},
 control:function(slot,enabled,value){var c=slot.cheat;if(!ready())throw new Error('Load into your save game first');
  if(P[c]){if(enabled){if(!hooks[c])P[c]();if(CHE_KIND[c]==='multiplier')mult[c]=Math.max(1,Math.min(10,+value||1));on[slot.id]=CHE_KIND[c]==='toggle'?1:mult[c]}else{unhook(c);delete mult[c];delete on[slot.id]}return}
  if(enabled){if(saved[slot.id]===undefined)saved[slot.id]=read(c);write(c,CHE_KIND[c]==='toggle'||/^switch:/.test(c)?1:+value);on[slot.id]=CHE_KIND[c]==='toggle'||/^switch:/.test(c)?1:+value}else{if(saved[slot.id]!==undefined)write(c,saved[slot.id]);delete saved[slot.id];delete on[slot.id]}},
 restore:function(slots){slots.forEach(function(s){if(on[s.id]!==undefined)try{window.__cheesedigg.control(s,false)}catch(e){}});Object.keys(hooks).forEach(unhook)}};
var CHE_KIND=__KINDS__;return true})()`.replace('__KINDS__',JSON.stringify(Object.fromEntries(Object.entries(CHEATS).map(([k,v])=>[k,v.kind]))));
function freePort(){return new Promise((res,rej)=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>res(p))});s.on('error',rej)})}
function running(exe){return new Promise(res=>{if(process.platform!=='win32')return res(false);execFile(require('../lib/system.cjs').tasklist,['/FI','IMAGENAME eq '+path.basename(exe),'/NH','/FO','CSV'],{windowsHide:true},(e,out)=>res(!e&&String(out).toLowerCase().includes('"'+path.basename(exe).toLowerCase()+'"')))})}
// Debug ports of games CheeseDigg started (per executable), shared by the builder check and the trainer
const PORTS=new Map();
function createRpgMakerAdapter({label='Game',spawnProcess=spawn,fetchImpl=globalThis.fetch,WS=globalThis.WebSocket,isRunning=running,getPort=freePort,waitMs=90000}={}){
 let ws=null,port=null,slots=[],seq=0,chain=Promise.resolve();const waiting=new Map();
 async function connect(profile){if(ws&&ws.readyState===1)return;
  port=port||PORTS.get(String(profile.executable).toLowerCase())||null;
  const tryList=async()=>{if(!port)return null;try{const r=await fetchImpl('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(2000)});const list=await r.json();return list.find(t=>t.type==='page'&&/^ws:\/\/127\.0\.0\.1:/.test(t.webSocketDebuggerUrl||''))||null}catch{return null}};
  let target=await tryList();
  if(!target){if(await isRunning(profile.executable))throw Error('Close '+label+' first. CheeseDigg needs to start RPG Maker games itself so it can connect, then load your save.');
   port=await getPort();PORTS.set(String(profile.executable).toLowerCase(),port);const c=spawnProcess(profile.executable,['--remote-debugging-port='+port,'--remote-debugging-address=127.0.0.1'],{cwd:profile.install,detached:true,stdio:'ignore',windowsHide:false});c.unref?.();
   const until=Date.now()+waitMs;while(!(target=await tryList())){if(Date.now()>until)throw Error(label+' did not open in time. Close it, then try again.');await new Promise(r=>setTimeout(r,700))}}
  await new Promise((res,rej)=>{const s=new WS(target.webSocketDebuggerUrl);s.onopen=()=>{ws=s;res()};s.onerror=()=>rej(Error('Could not connect to '+label));s.onclose=()=>{if(ws===s)ws=null;for(const [,w] of waiting)w.reject(Error(label+' closed'));waiting.clear()};s.onmessage=ev=>{let m;try{m=JSON.parse(String(ev.data))}catch{return}const w=waiting.get(m.id);if(!w)return;waiting.delete(m.id);if(m.error)w.reject(Error(m.error.message));else if(m.result?.exceptionDetails)w.reject(Error(String(m.result.exceptionDetails.exception?.description||m.result.exceptionDetails.text||'Game error').split('\n')[0].replace(/^Error: /,'')));else w.resolve(m.result?.result?.value)}})}
 function evaluate(expression){return new Promise((resolve,reject)=>{if(!ws)return reject(Error('Turn on the '+label+' trainer first'));const id=++seq,t=setTimeout(()=>{waiting.delete(id);reject(Error(label+' did not answer in time'))},10000);waiting.set(id,{resolve:v=>{clearTimeout(t);resolve(v)},reject:e=>{clearTimeout(t);reject(e)}});ws.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression,returnByValue:true}}))})}
 const run=code=>evaluate(PAGE+';'+code);
 async function status(){const r=await run('window.__cheesedigg.status('+JSON.stringify(slots)+')');return {connected:true,loaded:!!r?.loaded,controls:r?.controls||{},values:r?.values||{}}}
 function handle(action,value){const task=chain.catch(()=>{}).then(async()=>{
  if(action==='attach'){if(!value||!Array.isArray(value.slots))throw Error('Missing game profile');slots=value.slots.filter(s=>s&&OPT.test(s.id)&&(CHEATS[s.cheat]||VAR.test(s.cheat)||SW.test(s.cheat))).map(s=>({id:s.id,cheat:s.cheat}));await connect(value);return status()}
  if(!ws)throw Error('Turn on the '+label+' trainer first');
  if(action==='status')return status();
  if(action==='control'){const s=slots.find(x=>x.id===value?.id);if(!s)throw Error('Unknown cheat');await run('window.__cheesedigg.control('+JSON.stringify(s)+','+(value.enabled?'true':'false')+','+JSON.stringify(Number(value.value)||0)+')');return status()}
  if(action==='restore'){await run('window.__cheesedigg.restore('+JSON.stringify(slots)+')');return status()}
  if(action==='detach'){try{await run('window.__cheesedigg.restore('+JSON.stringify(slots)+')')}catch{}try{ws.close()}catch{}ws=null;return {controls:{}}}
  throw Error('Unknown trainer request')});chain=task;return task}
 async function stop(){if(ws)await handle('detach').catch(()=>{})}
 return {handle,stop}}
function moduleFor(id){return {id,generic:true,actions:{},createAdapter:label=>createRpgMakerAdapter({label:label||'Game'}),prepareAttach:(definition,installed)=>profileFor(definition,installed)}}
// The game's NW.js program in the install folder (Game.exe for MV/MZ)
function gameExecutable(install){let names=[];try{names=fs.readdirSync(install)}catch{return null}const exes=names.filter(n=>/\.exe$/i.test(n)&&!/^(notification_helper|nwjc|unins\d*|crashpad_handler|UnityCrashHandler)/i.test(n));return exes.find(n=>/^game\.exe$/i.test(n))||exes.find(n=>/^nw\.exe$/i.test(n))||(exes.length===1?exes[0]:null)}
module.exports={gameExecutable,CHEATS,slotFor,optionsFor,profileFor,createRpgMakerAdapter,moduleFor,PAGE};
