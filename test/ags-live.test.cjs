require('./lib/brain-local.cjs');
const SRV=require('../rules/live/ags-live.cjs'); // picking rules live on the server
'use strict';
// 0.10.773 Adventure Game Studio live tricks (engine/ags-live.cjs): game detection, trick picking, value paths, a fake bridge.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const al=require('../engine/ags-live.cjs');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'cd-ags-'));
// a fake AGS game: 32-bit program + <name>.ags data file + acsetup.cfg; a setup program that must never be picked
const pe=m=>{const b=Buffer.alloc(512);b.write('MZ',0);b.writeUInt32LE(0x80,0x3c);b.write('PE\0\0',0x80,'latin1');b.writeUInt16LE(m,0x84);return b};
fs.writeFileSync(path.join(tmp,'Quest.exe'),pe(0x14c));fs.writeFileSync(path.join(tmp,'winsetup.exe'),pe(0x14c));fs.writeFileSync(path.join(tmp,'Quest.ags'),'x');fs.writeFileSync(path.join(tmp,'acsetup.cfg'),'[misc]');
assert.equal(al.gameExecutable(tmp),'Quest.exe');assert.equal(al.isAgs(tmp),true);assert.equal(al.machineOf(path.join(tmp,'Quest.exe')),'x86');
const other=fs.mkdtempSync(path.join(os.tmpdir(),'cd-notags-'));fs.writeFileSync(path.join(other,'Game.exe'),pe(0x8664));assert.equal(al.isAgs(other),false);
// value paths: the game's own names only
for(const ok of ['v:hp','f:speed','v:skill[3]','score','speed'])assert.ok(al.PATH.test(ok),ok);
for(const bad of ['v:','v:hp;x','v:a b','x:hp','v:hp[99999]','v:'+'a'.repeat(70)])assert.ok(!al.PATH.test(bad),bad);
// picking: named player values, the score and Game Speed; lists and screen bookkeeping are left for Improve with AI
const rows=[['v:hp','n','14','1'],['v:mp','n','0','1'],['v:sp','n','13','1'],['v:food','n','3','1'],['v:clickx','n','93','1'],['v:skill[1]','n','99','256'],['v:playerGold','n','250','1'],['v:max_hp','n','30','1'],['score','n','0','1']];
const pick=SRV.pick(rows),labels=pick.map(p=>p.label);
assert.deepEqual(labels,['Health','Magic','Stamina','Food','Money','Score','Game Speed']);
assert.equal(pick.find(p=>p.label==='Money').range.max,99999999);
const opts=al.optionsFor(pick);assert.ok(opts.every(o=>al.slotFor(o)));assert.equal(opts.find(o=>o.ags.cheat==='speed').id,'game-speed');
// pruning drops broken paths and repeats
assert.equal(al.pruneOptions([...opts,{...opts[0],id:'dup'},{implementation:'ags-live-v1',id:'bad',ags:{cheat:'v:a b'}}]).length,opts.length);
// fake bridge: hold, off puts the old value back, speed, items
(async()=>{const vals={'v:hp':14},sent=[];let speed=0;
 const send=async(port,line)=>{const cmd=line.slice(line.indexOf(' ')+1);sent.push(cmd);const w=cmd.split(' ');
  if(w[0]==='ping')return 'OK CheeseDigg-AGS 1\n';if(w[0]==='read')return w.slice(1).map(p=>p+'\tn\t'+(vals[p]??0)).join('\n')+'\n';
  if(w[0]==='hold'||w[0]==='write'){vals[w[1]]=Number(w[2]);return 'OK\n'}if(w[0]==='unhold'||w[0]==='unholdall')return 'OK\n';if(w[0]==='speed'){speed=Number(w[1]);return 'OK\t100\t50\n'}
  if(w[0]==='items')return '1\tiPouch\tmoney pouch\t15\n';if(w[0]==='give')return 'OK\t15\t20\n';return 'ERR unknown\n'};
 const a=al.createAgsAdapter({label:'Quest',send,findPid:async()=>4242,readPort:()=>48013,readToken:()=>'a'.repeat(48),injectImpl:async()=>'a'.repeat(48),timers:{setInterval:()=>1,clearInterval:()=>{}}});
 const hp=opts.find(o=>o.ags.cheat==='v:hp'),gs=opts.find(o=>o.ags.cheat==='speed');
 await a.handle('attach',{executable:path.join(tmp,'Quest.exe'),install:tmp,arch:'x86',slots:[al.slotFor(hp),al.slotFor(gs)]});
 let st=await a.handle('control',{id:hp.id,enabled:true,value:99});assert.equal(st.values[hp.id],99);
 st=await a.handle('control',{id:hp.id,enabled:false});assert.equal(st.values[hp.id],14);
 await a.handle('control',{id:gs.id,enabled:true,value:2});assert.equal(speed,2);await a.handle('control',{id:gs.id,enabled:false});assert.equal(speed,0);
 const it=await a.handle('items-ags');assert.equal(it.items[0].name,'money pouch');assert.deepEqual(await a.handle('give-item-ags',{id:1,amount:5}),{before:15,after:20});
 await assert.rejects(a.handle('give-item-ags',{id:0,amount:1}));
 await a.handle('detach');assert.ok(sent.includes('unholdall'));
 fs.rmSync(tmp,{recursive:true,force:true});fs.rmSync(other,{recursive:true,force:true});console.log('test-ags-live: all checks passed');
})().catch(e=>{console.error(e);process.exit(1)});
