'use strict';
// RPG Maker MV/MZ trainer: fixed in-game code against a mock engine (cheats work, everything restores), the adapter
// starts the game with a local debug port and refuses a game it didn't start, and definitions can't inject code.
const assert=require('node:assert/strict'),vm=require('node:vm');const rm=require('../engine/rpgmaker-generic.cjs');
function engine(){const ctx={};vm.createContext(ctx);vm.runInContext(`
 class Game_BattlerBase{paySkillCost(s){this.mp-=s}}class Game_Battler extends Game_BattlerBase{constructor(){super();this.hp=100;this.mp=50}gainHp(v){this.hp+=v}isActor(){return false}}
 class Game_Actor extends Game_Battler{isActor(){return true}finalExpRate(){return 1}}class Game_Enemy extends Game_Battler{}
 class Game_CharacterBase{isThrough(){return false}realMoveSpeed(){return 4}}class Game_Player extends Game_CharacterBase{canEncounter(){return true}}
 class Game_Troop{goldTotal(){return 30}}class Scene_Boot{}class Scene_Title{}class Scene_Map{}
 var SceneManager={_scene:new Scene_Title()},$gameParty={_actors:[1],_gold:10,gold(){return this._gold},maxGold(){return 99999999}},$gameVariables={v:{},value(i){return this.v[i]||0},setValue(i,x){this.v[i]=x}},$gameSwitches={s:{},value(i){return !!this.s[i]},setValue(i,x){this.s[i]=x}},window=this;
 var actor=new Game_Actor(),enemy=new Game_Enemy(),player=new Game_Player(),troop=new Game_Troop();`,ctx);return ctx}
const g=engine(),run=code=>vm.runInContext(rm.PAGE+';'+code,g);
const slots=[{id:'set-gold',cheat:'set-gold'},{id:'god-mode',cheat:'god-mode'},{id:'infinite-mp',cheat:'infinite-mp'},{id:'move-speed',cheat:'move-speed'},{id:'no-encounters',cheat:'no-encounters'},{id:'walk-through-walls',cheat:'walk-through-walls'},{id:'exp-multiplier',cheat:'exp-multiplier'},{id:'gold-multiplier',cheat:'gold-multiplier'},{id:'v12',cheat:'variable:12'},{id:'sw3',cheat:'switch:3'}];
const S=JSON.stringify(slots),ctl=(id,on,v=0)=>run('window.__cheesedigg.control('+JSON.stringify(slots.find(s=>s.id===id))+','+on+','+v+')');
assert.equal(run('window.__cheesedigg.status('+S+').values["set-gold"]'),-99999,'title screen = not loaded');assert.throws(()=>ctl('set-gold',true,5),/Load into your save/);
vm.runInContext('SceneManager._scene=new Scene_Map()',g);
ctl('set-gold',true,99999);assert.equal(g.$gameParty.gold(),99999);ctl('god-mode',true);vm.runInContext('actor.gainHp(-50);enemy.gainHp(-50)',g);assert.equal(g.actor.hp,100,'party takes no damage');assert.equal(g.enemy.hp,50,'enemies still do');
ctl('infinite-mp',true);vm.runInContext('actor.paySkillCost(10)',g);assert.equal(g.actor.mp,50);ctl('move-speed',true,1.5);assert.equal(g.player.realMoveSpeed(),6);ctl('no-encounters',true);assert.equal(g.player.canEncounter(),false);ctl('walk-through-walls',true);assert.equal(g.player.isThrough(),true);
ctl('exp-multiplier',true,3);assert.equal(g.actor.finalExpRate(),3);ctl('gold-multiplier',true,2);assert.equal(g.troop.goldTotal(),60);ctl('v12',true,7);assert.equal(g.$gameVariables.value(12),7);ctl('sw3',true);assert.equal(g.$gameSwitches.value(3),true);
const st=run('window.__cheesedigg.status('+S+')');assert.equal(st.values['move-speed'],1.5);assert.equal(st.controls['god-mode'],1);
run('window.__cheesedigg.restore('+S+')');assert.equal(g.$gameParty.gold(),10,'gold restored');assert.equal(g.player.realMoveSpeed(),4);assert.equal(g.player.canEncounter(),true);assert.equal(g.player.isThrough(),false);assert.equal(g.actor.finalExpRate(),1);assert.equal(g.troop.goldTotal(),30);assert.equal(g.$gameVariables.value(12),0);assert.equal(g.$gameSwitches.value(3),false);
assert.equal(vm.runInContext("Object.prototype.hasOwnProperty.call(Game_Player.prototype,'isThrough')",g),false,'no leftover patches');vm.runInContext('actor.gainHp(-5)',g);assert.equal(g.actor.hp,95);
assert.equal(Object.keys(run('window.__cheesedigg.status('+S+')').controls).length,0);
// definitions can only pick fixed cheats
assert.equal(rm.slotFor({id:'x',implementation:'rpgmaker-generic-v1',rpgmaker:{cheat:'alert(1)'}}),null);assert.equal(rm.slotFor({id:'x',implementation:'rpgmaker-generic-v1',rpgmaker:{cheat:'variable:0'}}),null);assert(rm.slotFor({id:'x',implementation:'rpgmaker-generic-v1',rpgmaker:{cheat:'god-mode'}}));
// adapter: starts the game with a local debug port, evaluates through the debug connection
(async()=>{let spawned=null,up=false;const page=engine();vm.runInContext('SceneManager._scene=new Scene_Map()',page);
 class FakeWS{constructor(url){assert.match(url,/^ws:\/\/127\.0\.0\.1:/);setTimeout(()=>{this.readyState=1;this.onopen()},1)}send(raw){const m=JSON.parse(raw);let value,err;try{value=vm.runInContext(m.params.expression,page)}catch(e){err=e}setTimeout(()=>this.onmessage({data:JSON.stringify(err?{id:m.id,result:{exceptionDetails:{exception:{description:'Error: '+err.message}}}}:{id:m.id,result:{result:{value}}})}),1)}close(){this.onclose?.()}}
 const fetchImpl=async()=>{if(!up)throw Error('no');return {json:async()=>[{type:'page',webSocketDebuggerUrl:'ws://127.0.0.1:5555/devtools/page/1'}]}};
 const busy=rm.createRpgMakerAdapter({label:'Test RPG',isRunning:async()=>true,fetchImpl,WS:FakeWS,getPort:async()=>5555});await assert.rejects(busy.handle('attach',{executable:'C:/G/Game.exe',install:'C:/G',slots}),/Close Test RPG first/);
 const a=rm.createRpgMakerAdapter({label:'Test RPG',isRunning:async()=>false,fetchImpl,WS:FakeWS,getPort:async()=>5555,spawnProcess:(exe,args,opt)=>{spawned={exe,args,opt};setTimeout(()=>up=true,20);return {unref(){}}}});
 const s1=await a.handle('attach',{executable:'C:/G/Game.exe',install:'C:/G',slots});assert.deepEqual(spawned.args,['--remote-debugging-port=5555','--remote-debugging-address=127.0.0.1']);assert.equal(s1.loaded,true);
 const s2=await a.handle('control',{id:'set-gold',enabled:true,value:500});assert.equal(s2.values['set-gold'],500);const s3=await a.handle('restore');assert.equal(s3.values['set-gold'],10);
 await assert.rejects(a.handle('control',{id:'nope',enabled:true}),/Unknown cheat/);await a.handle('detach');
 // builder: an RPG Maker MV game in a Steam library becomes a trainer with the fixed cheats
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'cdrm-'));try{
  const lib=path.join(tmp,'lib'),inst=path.join(lib,'steamapps','common','Tiny Quest');fs.mkdirSync(path.join(inst,'www','js'),{recursive:true});fs.writeFileSync(path.join(inst,'www','js','rpg_core.js'),'//');fs.mkdirSync(path.join(inst,'www','data'),{recursive:true});fs.writeFileSync(path.join(inst,'www','data','System.json'),'{"variables":["","Gold Found"],"switches":[""]}');fs.writeFileSync(path.join(inst,'Game.exe'),'MZ');fs.writeFileSync(path.join(inst,'notification_helper.exe'),'x');
  fs.writeFileSync(path.join(lib,'steamapps','appmanifest_424242.acf'),'"AppState"\n{\n\t"appid"\t\t"424242"\n\t"name"\t\t"Tiny Quest"\n\t"buildid"\t\t"99"\n\t"installdir"\t\t"Tiny Quest"\n}\n');
  const b=require('../engine/game-builder.cjs').create({profile:path.join(tmp,'p'),plans:{status:()=>({features:['builder'],name:'Builder'})},store:async()=>null,guard:{check:async()=>({allowed:true}),message:()=>''}});
  const r=await b.build({folder:inst});assert.equal(r.cheats,8);const d=JSON.parse(fs.readFileSync(path.join(tmp,'p','my-builds','my-424242.json'),'utf8'));assert.equal(d.adapter,'rpgmaker-generic');assert.equal(d.observedBuild.executable,'Game.exe');assert(d.options.every(o=>rm.slotFor(o)),'all options are runnable');
  const live=require('../engine/catalog-policy.cjs').privateDefinition(d);assert.equal(live.options.length,8,'options survive the player-build filter');
 }finally{fs.rmSync(tmp,{recursive:true,force:true})}
 console.log('PASS: RPG Maker MV/MZ trainer: cheats work and fully restore, starts game with local debug port, fixed code only');})().catch(e=>{console.error(e);process.exit(1)});
