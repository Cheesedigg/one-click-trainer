require('./lib/brain-local.cjs');
const SRV=require('../rules/live/re-engine.cjs'); // picking rules live on the server
// RE Engine adapter (0.10.706): value picking, trick options and the offline guard, with a fake bridge.
const assert=require('node:assert');const {EventEmitter}=require('node:events');const {PassThrough}=require('node:stream');
const re=require('../engine/re-engine.cjs');
const P='snow.player.PlayerManager|<PlayerData>k__BackingField[0].';
const rows=re.scanRows({rows:[
 {anchor:'snow.player.PlayerManager',path:'<PlayerData>k__BackingField[0]._r_Vital',type:'int32',value:100},
 {anchor:'snow.player.PlayerManager',path:'<PlayerData>k__BackingField[0]._stamina',type:'float32',value:3000},
 {anchor:'snow.player.PlayerManager',path:'<PlayerData>k__BackingField[0]._vitalMax',type:'int32',value:100},
 {anchor:'snow.data.DataManager',path:'_HandMoney._Value',type:'int32',value:50000},
 {anchor:'snow.player.PlayerManager',path:'<PlayerBaseData>k__BackingField[0]._CharamakeData._Age',type:'int32',value:19},
 {anchor:'snow.player.PlayerUserDataIG_Insect',path:'_Speed',type:'float32',value:2},
 {anchor:'snow.player.PlayerManager',path:'<PlayerData>k__BackingField[0]._staminaMaxDownIntervalTimer',type:'float32',value:5},
 {anchor:'snow.player.PlayerManager',path:'<PlayerData>k__BackingField[0]._isInvincible',type:'bool',value:0}]});
assert.equal(re.nameOf('snow.data.DataManager|_HandMoney._Value'),'HandMoney','a generic leaf takes its owner name');
const picked=SRV.pick(rows).map(r=>r.full);
assert(picked.includes(P+'_r_Vital')&&picked.includes('snow.data.DataManager|_HandMoney._Value'),'health and money picked');
assert(!picked.some(p=>/Charamake|UserData|IntervalTimer/.test(p)),'character creator, settings and timers left out');
const opts=re.optionsFor(SRV.pick(rows));const money=opts.find(o=>o.re.path.includes('HandMoney')),hp=opts.find(o=>o.re.path.endsWith('_r_Vital')),sw=opts.find(o=>o.type==='toggle');
assert.equal(money.name,'Money');assert.equal(hp.name,'Health');assert.equal(hp.category,'Player');assert(sw&&sw.max===1,'invincible switch becomes a toggle');
assert.deepEqual(re.slotFor(hp),{id:hp.id,path:hp.re.path,min:hp.min,max:hp.max});
assert.equal(re.slotFor({...hp,re:{path:'bad path'}}),null,'bad paths refused');
assert.equal(re.pruneOptions([hp,{...hp,id:'x'}]).length,1,'same value kept once');
// 0.10.707: GameObject component steps, word-only "hp", manager holders only, enum constants left out
const C='app.PropsManager|<Player>k__BackingField.@app/PlayerConfigureFPS.<order>k__BackingField.DamageController.HealthInfo.Health';
const rows2=re.scanRows({rows:[{anchor:'app.PropsManager',path:C.split('|')[1],type:'float32',value:1000},
 {anchor:'app.PropsManager',path:'<Player>k__BackingField.@app/PlayerHandTouch.PalmRadius',type:'float32',value:0.03},
 {anchor:'app.PropsManager',path:'<Player>k__BackingField.@app/PlayerConfigureFPS.CrouchProhibitionWaterDepth',type:'float32',value:0.7},
 {anchor:'app.Pl4000.PlayerDefine.Mode',path:'Value',type:'int32',value:8},
 {anchor:'SpecUnit',path:'Trade.SellPrice',type:'int32',value:0},
 {anchor:'app.InventoryManager',path:'<activeInventory>k__BackingField.<money>k__BackingField',type:'int32',value:5000}]});
const p2=SRV.pick(rows2).map(r=>r.full);
assert(p2.includes(C),'health inside a component picked');assert(p2.some(p=>p.endsWith('<money>k__BackingField')),'money picked');
assert(!p2.some(p=>/PalmRadius|CrouchProhibition|Mode\||SpecUnit/.test(p)),'component tuning, hp inside words, enum constants and non-manager holders left out');
assert.equal(re.slotFor(re.optionsFor(SRV.pick(rows2)).find(o=>o.re.path===C)).path,C,'component path accepted as a trick');// fake bridge: offline guard
function fakeBridge(state){return()=>{const c=new EventEmitter();c.stdin=new PassThrough();c.stdout=new PassThrough();c.stderr=new PassThrough();
 c.stdin.on('data',d=>{for(const line of String(d).split('\n').filter(Boolean)){const {action,value}=JSON.parse(line);let data;
  if(action==='attach'){state.slots=value.slots;data={connected:true,controls:{},values:{}}}
  else if(action==='control'){if(value.enabled)state.on[value.id]=value.value;else delete state.on[value.id];data={connected:true,controls:{...state.on},values:{}}}
  else if(action==='restore'){state.on={};state.restored++;data={connected:true,controls:{},values:{}}}
  else data={connected:true,controls:{...state.on},values:{'zz-online-0':state.players,[hp.id]:100}};
  c.stdout.write(JSON.stringify({ok:true,data})+'\n')}});return c}}
(async()=>{const st={on:{},players:1,restored:0};const fs=require('node:fs'),orig=fs.readFileSync;
 const a=re.createReAdapter({label:'Game',spawnProcess:fakeBridge(st),findPid:async()=>1});
 // bridgeReady checks the real file: only run the adapter part when the bridge is built
 if(!re.bridgeReady()){console.log('re-engine picking tests passed (bridge not built, adapter part skipped)');return}
 await a.handle('attach',{executable:'C:\\game.exe',slots:[re.slotFor(hp)]});
 assert(st.slots.some(s=>s.id==='zz-online-0'),'guard value sent to the bridge');
 let s=await a.handle('control',{id:hp.id,enabled:true,value:200});assert.equal(s.controls[hp.id],200);assert(!('zz-online-0' in s.values),'guard value hidden');
 st.players=2;s=await a.handle('status');assert.equal(st.restored,1,'tricks switched off when other players join');assert.equal(s.online,true);
 await assert.rejects(a.handle('control',{id:hp.id,enabled:true,value:200}),/single-player/);
 st.players=1;s=await a.handle('control',{id:hp.id,enabled:true,value:150});assert.equal(s.controls[hp.id],150);
 await a.stop();console.log('re-engine tests passed')})().catch(e=>{console.error(e);process.exit(1)});
