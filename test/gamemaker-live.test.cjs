require('./lib/brain-local.cjs');
const SRV=require('../rules/live/gamemaker-live.cjs'); // picking rules live on the server
'use strict';
// GameMaker live trainer: protocol, token, freeze, restore, discovery filtering, game-folder files. Uses a fake game.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const gl=require('../engine/gamemaker-live.cjs');
const wait=ms=>new Promise(r=>setTimeout(r,ms));

// A fake game that speaks the bridge protocol
function fakeGame(token){
 const g={'bankCoins':0,'water_amplitude':0.2,'damageNumbers':0},p={coins:5,hp:3,maxHp:3,hpMax:3,hpLast:3,energy:50,energyMax:72,energyDmg:4,x:120,y:80,dodgeY:0,name:'"Bob"'},log=[];
 const fmt=v=>typeof v==='string'?'1\t'+v:'0\t'+v;
 const answer=line=>{log.push(line);const [tk,cmd,...a]=line.split(' ');if(tk!==token)return 'ERR auth\n';
  if(cmd==='ping')return 'OK CheeseDigg-Legacy 2 YYC 1234\n';
  if(cmd==='globals')return Object.entries(g).map(([k,v])=>k+'\t'+fmt(v)).join('\n')+'\n';
  if(cmd==='objs')return 'objPlayer\t1\t100\nobjMenuButton\t4\t5\nobjPlayerShadow\t1\t7\n';
  if(cmd==='inst')return a[0]==='100'?'#object\tobjPlayer\n'+Object.entries(p).map(([k,v])=>k+'\t'+fmt(v)).join('\n')+'\n':'#object\t?\n';
  const get=t=>{let m=/^g:(\w+)$/.exec(t);if(m)return m[1] in g?[g,m[1]]:null;m=/^o:objPlayer\.(\w+)$/.exec(t);return m&&m[1] in p?[p,m[1]]:null};
  if(cmd==='read')return a.map(t=>{const r=get(t);return r&&typeof r[0][r[1]]==='number'?t+'\t0\t'+r[0][r[1]]:t+'\t-'}).join('\n')+'\n';
  if(cmd==='write'){const r=get(a[0]);if(!r)return 'ERR missing\n';r[0][r[1]]=Number(a[1]);return 'OK\n'}
  return 'ERR unknown command\n'};
 return {g,p,log,send:async(port,line)=>{assert.equal(port,47913);return answer(line)}};
}

(async()=>{
 // Cheat helpers
 assert.equal(gl.slotFor({id:'a',implementation:'gamemaker-live-v1',gml:{cheat:'o:objPlayer.coins'}}).cheat,'o:objPlayer.coins');
 assert.equal(gl.slotFor({id:'a',implementation:'gamemaker-live-v1',gml:{cheat:'o:objPlayer.x'}}),null,'built-in variables are never cheats');
 assert.equal(gl.slotFor({id:'a',implementation:'gamemaker-live-v1',gml:{cheat:'o:obj;rm.coins'}}),null);
 assert.equal(gl.slotFor({id:'a',implementation:'godot-generic-v1',gml:{cheat:'g:bankCoins'}}),null);
 for(const n of ['coins','hp','hpMax','maxHp','energy','bankCoins','gold'])assert.ok(SRV.wanted(n),n+' should be wanted');
 for(const n of ['hpLast','hpAlpha','energyDmg','coinGain','dodgeY','water_amplitude','damageNumbers','x','image_index','f_coins'])assert.ok(!SRV.wanted(n),n+' should be skipped');
 assert.equal(gl.friendly('hpMax'),'HP Max');

 // Files in the game folder: plugin + token, removed again
 const install=fs.mkdtempSync(path.join(os.tmpdir(),'gml-live-'));
 if(gl.runtimeReady()){const tk=gl.placeBridge(install);assert.match(tk,/^[0-9a-f]{48}$/);assert.equal(gl.placeBridge(install),tk,'existing token is kept');assert.ok(fs.existsSync(path.join(install,'autoexec','CheeseDigg.dll')));
  gl.removeBridge(install);assert.ok(!fs.existsSync(path.join(install,'autoexec')),'autoexec folder removed when empty')}
 else console.log('(runtime files missing: placement test skipped)');
 fs.mkdirSync(path.join(install,'autoexec'),{recursive:true});const token='ab'.repeat(24);fs.writeFileSync(path.join(install,'autoexec','CheeseDigg.token'),token);fs.writeFileSync(path.join(install,'autoexec','Other.dll'),'x');
 assert.equal(gl.readToken(install),token);

 // Connecting to a game that already runs with the trainer, reading, freezing, restoring
 const game=fakeGame(token);let spawned=0;
 const a=gl.createGameMakerAdapter({label:'Fake',findPid:async()=>1234,readPort:()=>47913,send:game.send,spawnProcess:()=>{spawned++;return {}},freezeMs:20});
 const st=await a.handle('attach',{executable:path.join(install,'Game.exe'),install,slots:[{id:'coins',cheat:'o:objPlayer.coins'},{id:'energy',cheat:'o:objPlayer.energy'},{id:'gone',cheat:'o:objPlayer.missing'},{id:'bad',cheat:'o:x;y'}]});
 assert.equal(spawned,0,'a running game with the trainer is not started again');assert.equal(st.values.coins,5);assert.equal(st.values.gone,-99999);assert.ok(!('bad' in st.values),'invalid targets are dropped');assert.equal(st.player,true);assert.equal(st.pid,1234,'status carries the game pid (the overlay follows that window)');
 assert.ok(game.log.every(l=>l.startsWith(token+' ')),'every request carries the token');
 await a.handle('control',{id:'energy',enabled:true,value:72});game.p.energy=10; /* the game drains it */await wait(80);assert.equal(game.p.energy,72,'frozen value is written again');
 await assert.rejects(a.handle('control',{id:'gone',enabled:true,value:1}),/Load into your save/);
 await a.handle('control',{id:'energy',enabled:false,value:72});assert.equal(game.p.energy,50,'original value restored');game.p.energy=33;await wait(60);assert.equal(game.p.energy,33,'freezing stopped');
 await a.handle('control',{id:'coins',enabled:true,value:999});await a.handle('restore');assert.equal(game.p.coins,5);

 // Discovery: player + global money/vitals, no display copies, built-ins or settings
 const found=await a.handle('discover',{existing:[]});const cheats=found.map(o=>o.gml.cheat).sort();
 assert.deepEqual(cheats,['g:bankCoins','o:objPlayer.coins','o:objPlayer.energy','o:objPlayer.energyMax','o:objPlayer.hp','o:objPlayer.hpMax'].sort());
 assert.ok(found.every(o=>o.implementation==='gamemaker-live-v1'&&o.allowUntested&&o.type==='number'&&o.max>=o.min));
 assert.equal(found.find(o=>o.gml.cheat==='o:objPlayer.coins').category,'Inventory');
 // Safe limits: GameMaker games draw/spawn per unit, so values stay near the game's own (99999 max HP crashed Forager)
 const hpo=found.find(o=>o.gml.cheat==='o:objPlayer.hpMax');assert.equal(hpo.max,15,'HP max 3 -> limit 15');assert.equal(hpo.default,6);
 assert.equal(found.find(o=>o.gml.cheat==='o:objPlayer.coins').max,99999999,'money can go high');
 const old={id:'x',name:'Max HP',implementation:'gamemaker-live-v1',gml:{cheat:'o:objPlayer.hpMax'},type:'number',min:0,max:99999,step:1,default:6,normal:3};
 assert.equal(gl.pruneOptions([old])[0].max,15,'older builds are clamped');assert.equal(gl.pruneOptions([{...old,normal:undefined}])[0].max,9999,'unknown normal: hard cap');
 const ps=gl.pruneOptions([{id:'p',name:'No Poison',implementation:'gamemaker-live-v1',gml:{cheat:'o:objPlayer.poison'},type:'number',min:0,max:1000,step:1,default:10,normal:0}])[0];assert.equal(ps.default,0,'status timers default to 0');assert.equal(ps.max,10);
 const again=await a.handle('discover',{existing:found});assert.equal(again.length,0,'known values are not added twice');
 const all=await a.handle('scan-all');assert.ok(all.some(v=>v.path==='hpLast')&&!all.some(v=>v.path==='x'),'scan-all keeps every non-built-in number for the AI');
 const ai=gl.aiOption({node:'objPlayer',path:'hpLast',value:3},{name:'Health Display',category:'Player',description:'x'},new Set(),new Set());assert.equal(ai.gml.cheat,'o:objPlayer.hpLast');assert.equal(ai.name,'Health Display');
 assert.equal(gl.pruneOptions([...found,found[0]]).length,found.length);
 // Word-order copies of one stat ("maxHp" / "hpMax"): discovery keeps the one named like the object's other values ("energyMax")
 assert.ok(!cheats.includes('o:objPlayer.maxHp'),'maxHp is a copy of hpMax');
 const opt=(t)=>({id:t.replace(/\W/g,'-').toLowerCase(),implementation:'gamemaker-live-v1',gml:{cheat:t}});
 const pruned=gl.pruneOptions([opt('o:objPlayer.maxHp'),opt('o:objPlayer.hpMax'),opt('o:objPlayer.energyMax'),opt('o:objPlayer.levelMax'),opt('g:maxDroids'),opt('o:objPlayer.coins')]).map(o=>o.gml.cheat);
 assert.deepEqual(pruned,['o:objPlayer.hpMax','o:objPlayer.energyMax','o:objPlayer.levelMax','g:maxDroids','o:objPlayer.coins'],'existing builds lose the copy; other objects are separate');
 assert.deepEqual(gl.pruneOptions([opt('o:objHero.max_mana'),opt('o:objHero.mana_max'),opt('o:objHero.max_speed')]).map(o=>o.gml.cheat),['o:objHero.max_mana','o:objHero.max_speed'],'prefix style wins when the object uses it');

 // Wrong token = trainer files changed
 const b=gl.createGameMakerAdapter({label:'Fake',findPid:async()=>1234,readPort:()=>47913,send:fakeGame('cd'.repeat(24)).send,spawnProcess:()=>({}),waitMs:100});
 await assert.rejects(b.handle('attach',{executable:path.join(install,'Game.exe'),install,slots:[]}),/without its trainer/);
 await a.stop();
 // Removing the build keeps other plugins in autoexec
 gl.removeBridge(install);assert.ok(fs.existsSync(path.join(install,'autoexec','Other.dll')));assert.ok(!fs.existsSync(path.join(install,'autoexec','CheeseDigg.token')));
 fs.rmSync(install,{recursive:true,force:true});
 console.log('gamemaker-live tests passed');
})().catch(e=>{console.error(e);process.exit(1)});
