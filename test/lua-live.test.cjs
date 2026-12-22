require('./lib/brain-local.cjs');
const SRV=require('../rules/live/lua-live.cjs'); // picking rules live on the server
'use strict';
// Lua live trainer: path rules, cheat discovery filters, attach (inject + token + port file), hold/restore, Game Speed,
// recalculated values reported as the game's own, errors from the bridge. Uses a simulated game (no real process).
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const L=require('../engine/lua-live.cjs');
// ---- paths: same grammar as bridge.lua, always ending in a plain name ----
for(const ok of ['_G.game.store.player_gold','_G.a["b.c"].lives','_G.list[3].hp'])assert.ok(L.TARGET.test(ok),ok);
for(const bad of ['game.store.gold','_G.a["x y"].b','_G.a[1]','_G.a.b;os.exit()','_G.a..b','_G'])assert.ok(!L.TARGET.test(bad),bad);
// ---- discovery: live values kept, templates/settings/constants/levels/lists dropped ----
const scan=['_G.game.store.player_gold\t151\t2','_G.game.store.lives\t13\t2','_G.MAX_GOLD\t999\t0','_G.package.loaded.entity_db.entities.wolf.health.hp_max\t350\t6',
 '_G.game.store.level_difficulty\t2\t2','_G.screen_map.hero_data[1].available_level\t8\t3','_G.package.loaded.upgrades.list.x.damage_increase\t80\t5','_G.player.level\t4\t1','#tables\t1\t0\t0'].join('\n');
const rows=L.scanRows(scan);assert.equal(rows.length,8);
const keep=rows.filter(v=>SRV.wantedPath(v.full,v.value)).map(v=>v.full);assert.deepEqual(keep.sort(),['_G.game.store.lives','_G.game.store.player_gold','_G.player.level']);
const opts=L.optionsFor(rows.filter(v=>SRV.wantedPath(v.full,v.value)));const gold=opts.find(o=>o.lua.cheat==='_G.game.store.player_gold');
assert.equal(gold.name,'Player Gold');assert.equal(gold.category,'Inventory');assert.equal(gold.implementation,'lua-live-v1');assert.ok(L.slotFor(gold));
assert.equal(L.slotFor({...gold,lua:{cheat:'_G.x;y'}}),null);assert.equal(L.pruneOptions([gold,{...gold,id:'dup'}]).length,1);
 // ---- groups: 3+ values that differ in one step become one cheat; existing builds merge repeated cheats ----
 {assert.ok(L.TARGET.test('_G.db.entities[*].enemy.gold'));assert.ok(!L.TARGET.test('_G.a[*].b[*].c'));assert.ok(!L.TARGET.test('_G.a.b[*]'));
  const rs=L.scanRows(['wolf','ogre','bandit','troll'].map((e,i)=>'_G.db.entities.enemy_'+e+'.enemy.gold\t'+(5+i*5)+'\t4').join('\n')+'\n_G.game.store.player_gold\t10\t2\n');
  const g=L.groupRows(rs);assert.equal(g.length,2);const grp=g.find(r=>r.group);assert.equal(grp.full,'_G.db.entities[*].enemy.gold');assert.equal(grp.group.count,4);assert.equal(grp.group.scope,'enemies');
  const [o]=L.optionsFor([grp]);assert.equal(o.name,'Gold (all enemies)');assert.equal(o.lua.cheat,'_G.db.entities[*].enemy.gold');assert.ok(o.max>=1000&&o.default<=o.max&&o.default>=1,'sensible range, not 99,999 per kill');assert.ok(L.slotFor(o));
  const old=['Bandit','Wolf','Ogre'].map(e=>({id:'ai-'+e.toLowerCase(),name:e+' Gold Reward',category:'Inventory',type:'number',min:0,max:99999999,default:99999,implementation:'lua-live-v1',lua:{cheat:'_G.db.entities.enemy_'+e.toLowerCase()+'.enemy.gold'},aiPicked:true,check:{status:'passed'}}));
  const keepGold={id:'set-gold',name:'Player Gold',implementation:'lua-live-v1',lua:{cheat:'_G.game.store.player_gold'},check:{status:'passed'}};
  const merged=L.pruneOptions([keepGold,...old]);assert.equal(merged.length,2);assert.equal(merged[0].check.status,'passed','other cheats untouched');assert.equal(merged[1].name,'Gold Reward (all enemies)');assert.equal(merged[1].lua.cheat,'_G.db.entities[*].enemy.gold');assert.equal(merged[1].check,undefined,'the group needs its own check');assert.equal(merged[1].aiPicked,true);
  assert.deepEqual(L.pruneOptions(merged),merged,'merging twice changes nothing')}
// ---- a simulated game ----
(async()=>{
 const pid=424242,tok=path.join(os.tmpdir(),'cheesedigg-lua-'+pid+'.token'),portF=path.join(os.tmpdir(),'cheesedigg-lua-'+pid+'.port');for(const f of [tok,portF])try{fs.unlinkSync(f)}catch{}
 const game={'_G.game.store.player_gold':151,'_G.game.store.lives':13,'_G.game.store.dmg':1},holds={};let speed=1,injected=0,sent=[],fightDmg=false;
 const send=async(port,line)=>{assert.equal(port,47933);const [t,cmd,...a]=line.split(' ');assert.equal(t,fs.readFileSync(tok,'utf8').trim());sent.push(cmd);
  if(cmd==='ping')return 'OK CheeseDigg-Lua 1 LuaJIT_2.0.4 '+pid+' love\n';
  if(cmd==='scan')return Object.entries(game).map(([k,v])=>k+'\t'+v+'\t2').join('\n')+'\n#tables\t3\t0\t1\n';
  if(cmd==='read')return a.map(p=>p+'\t'+(p in game?game[p]:'-')).join('\n')+'\n';
  if(cmd==='write'||cmd==='hold'){if(!(a[0] in game))return 'ERR missing\n';game[a[0]]=Number(a[1]);if(cmd==='hold')holds[a[0]]={v:Number(a[1])};return 'OK\n'}
  if(cmd==='unhold'){for(const p of a)delete holds[p];return 'OK\n'}
  if(cmd==='holds')return Object.keys(holds).map(p=>p+'\t60\t'+(p==='_G.game.store.dmg'&&fightDmg?50:0)+'\t1').join('\n')+'\n';
  if(cmd==='speed'){if(!a.length)return 'speed\t'+speed+'\n';speed=Number(a[0]);return 'OK\n'}
  return 'ERR unknown command\n'};
 const injectImpl=async(exe,p,dll)=>{assert.equal(p,pid);assert.match(path.basename(dll),/^CheeseDiggLua-[0-9a-f]{8}\.dll$/);injected++;fs.writeFileSync(portF,'47933\n');return 'Loaded'};
 const exe=process.execPath;// any real x64 program stands in for the game
 const a=L.createLuaAdapter({label:'Test Game',findPid:async()=>pid,send,injectImpl,sleep:async()=>{},timers:{setInterval:()=>1,clearInterval:()=>{}}});
 let s=await a.handle('attach',{executable:exe,install:path.dirname(exe),slots:[]});assert.equal(injected,1);assert.equal(s.connected,true);assert.equal(s.pid,pid);
 assert.match(fs.readFileSync(tok,'utf8'),/^[0-9a-f]{48}$/);
 // discover: live values become cheats, LÖVE game gets Game Speed
 const found=await a.handle('discover',{existing:[]});assert.ok(found.some(o=>o.name==='Player Gold'));assert.ok(found.some(o=>o.lua.cheat==='speed'&&o.name==='Game Speed'));
 const goldId=found.find(o=>o.name==='Player Gold').id,speedId=found.find(o=>o.lua.cheat==='speed').id;
 // on: held; off: exact original back
 s=await a.handle('control',{id:goldId,enabled:true,value:5000});assert.equal(s.values[goldId],5000);assert.equal(holds['_G.game.store.player_gold'].v,5000);
 s=await a.handle('control',{id:goldId,enabled:false});assert.equal(s.values[goldId],151);assert.equal(holds['_G.game.store.player_gold'],undefined);
 // Game Speed on/off
 s=await a.handle('control',{id:speedId,enabled:true,value:3});assert.equal(speed,3);s=await a.handle('control',{id:speedId,enabled:false});assert.equal(speed,1);
 // a value the game rebuilds every frame is reported as the game's own value (so Check in game hides it)
 const all=await a.handle('discover',{existing:found});fightDmg=true;
 // second attach with the same game keeps the token and does not inject again
 const b=L.createLuaAdapter({label:'Test Game',findPid:async()=>pid,send,injectImpl,sleep:async()=>{},timers:{setInterval:()=>1,clearInterval:()=>{}}});
 await b.handle('attach',{executable:exe,install:path.dirname(exe),slots:[{id:'d',cheat:'_G.game.store.dmg'}]});assert.equal(injected,1);
 s=await b.handle('control',{id:'d',enabled:true,value:9});assert.equal(s.values.d,1,'recalculated value shows the game value');await b.handle('restore');
 // a group cheat: on = every entry held, off = the bridge puts each one back (no plain write)
 {game['_G.db.e[*].enemy.gold']=25;const gs=L.createLuaAdapter({label:'Test Game',findPid:async()=>pid,send,injectImpl,sleep:async()=>{},timers:{setInterval:()=>1,clearInterval:()=>{}}});
  await gs.handle('attach',{executable:exe,install:path.dirname(exe),slots:[{id:'g',cheat:'_G.db.e[*].enemy.gold'}]});const before=sent.length;
  s=await gs.handle('control',{id:'g',enabled:true,value:500});assert.equal(s.values.g,500);s=await gs.handle('control',{id:'g',enabled:false});
  const cmds=sent.slice(before);assert.ok(cmds.includes('unhold'));assert.ok(!cmds.includes('write'),'groups are never restored with a plain write');delete game['_G.db.e[*].enemy.gold']}
 // bridge problems become clear messages
 fs.writeFileSync(portF,'ERR no-lua\n');const c=L.createLuaAdapter({label:'Test Game',findPid:async()=>pid,send,injectImpl:async()=>'Loaded',sleep:async()=>{},waitMs:50});
 await assert.rejects(c.handle('attach',{executable:exe,install:path.dirname(exe),slots:[]}),/Lua DLL|connect in time/);
 for(const f of [tok,portF])try{fs.unlinkSync(f)}catch{}
 // 0.10.701: game switches (true/false) become on/off tricks; settings, capitals tables and ordinary flags are left out
 {const sw=SRV.switchOptions('_G.a.state.health.player_invincibility\tbool:0\t3\n_G.DEBUG.god_mode\tbool:0\t1\n_G.a.state.visible\tbool:1\t2\n_G.b.infinite_ammo\tbool:1\t2\n_G.a.state.infinite_ammo\tbool:0\t2\n_G.a.settings.unlimited_x\tbool:0\t3\n_G.a.x\t5\t1');
  assert.deepStrictEqual(sw.map(o=>o.lua.cheat),['_G.a.state.health.player_invincibility','_G.b.infinite_ammo']);assert.ok(sw.every(o=>o.type==='toggle'&&o.default===1&&L.slotFor(o)));
  assert.strictEqual(SRV.switchOptions('_G.b.infinite_ammo\tbool:1\t2',[{id:'x',lua:{cheat:'_G.b.infinite_ammo'}}]).length,0,'an existing switch is not offered twice');
  assert.ok(!SRV.wantedPath('_G.Boot.state.hud.arrow_blink',1)&&!SRV.wantedPath('_G.Boot.state.component_manager.component_name_to_index.health',6)&&!SRV.wantedPath('_G.Boot.state.wave_manager.spawn_point',3),'bookkeeping numbers are left out');}
 console.log('PASS: Lua live: paths, groups (scan + merge of old builds + bridge restore), discovery filters, attach/inject/token, hold + exact restore, Game Speed, recalculated values, bridge errors');
})().catch(e=>{console.error(e);process.exit(1)});
