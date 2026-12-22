require('./lib/brain-local.cjs');
const SRV=require('../rules/live/ruby-live.cjs'); // picking rules live on the server
'use strict';
// RPG Maker XP / VX / VX Ace live adapter (0.10.726): path rules, picking, hold / restore through a fake game.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const rl=require('../engine/ruby-live.cjs');
// path rules: only $game_ globals, instance variables and list entries
for(const ok of ['$game_party.@gold','$game_actors.@data[1].@hp','$game_actors.@data[2].@param_plus[3]'])assert.match(ok,rl.PATH);
for(const bad of ['$game_party','$data_system.@x','$game_party.@gold;exit','$game_party.gold','$game_party.@gold.send','Kernel.@x','$game_party.@g`x`'])assert.doesNotMatch(bad,rl.PATH,bad);
// detection
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cd-rgss-'));fs.writeFileSync(path.join(dir,'Game.exe'),'MZ');fs.mkdirSync(path.join(dir,'System'));fs.writeFileSync(path.join(dir,'System','RGSS301.dll'),'x');
fs.writeFileSync(path.join(dir,'Game.ini'),'[Game]\r\nLibrary=System\\RGSS301.dll\r\n');assert.equal(rl.rgssOf(dir),'RGSS301.dll');assert.ok(rl.isRgss(dir));
const plain=fs.mkdtempSync(path.join(os.tmpdir(),'cd-rgss-no-'));fs.writeFileSync(path.join(plain,'Game.exe'),'MZ');assert.equal(rl.isRgss(plain),false);
// picking: VX Ace party ids, actor names, gold, vitals, base stat bonuses
const rows=[['$game_party.@gold','n','120'],['$game_party.@actors[0]','n','1'],['$game_actors.@data[1].@hp','n','350'],['$game_actors.@data[1].@mp','n','40'],['$game_actors.@data[1].@level','n','3'],['$game_actors.@data[1].@param_plus[2]','n','0'],['$game_actors.@data[2].@hp','n','99']];
const picks=SRV.pick(rows,new Map([['$game_actors.@data[1]','Ralph']]));
assert.deepEqual(picks.map(p=>p.label),['Gold','Ralph HP','Ralph MP','Ralph Level','Ralph Attack Bonus'],'only party members, named');
const opts=rl.optionsFor(picks);assert.equal(opts[0].max,99999999);assert.equal(opts[1].default,350);assert.equal(opts[3].default,13);assert.ok(opts.every(o=>rl.slotFor(o)));
// XP: actor objects listed in the party directly
assert.deepEqual(SRV.pick([['$game_party.@actors[0].@hp','n','80'],['$game_party.@actors[0].@sp','n','20']],new Map()).map(p=>p.label),['Hero HP','Hero SP']);
// adapter: hold while on, original value back when switched off
(async()=>{const vals={'$game_party.@gold':120},sent=[];
 const send=async(port,line)=>{const [tk,cmd,...a]=line.split(' ');sent.push(cmd+' '+a.join(' '));assert.equal(tk,'t'.repeat(48));
  if(cmd==='ping')return 'OK CheeseDigg-Ruby 1 1.9.2';if(cmd==='read')return a.map(p=>p in vals?p+'\tn\t'+vals[p]:p+'\t-').join('\n');
  if(cmd==='write'||cmd==='hold'){if(!(a[0] in vals))return 'ERR missing';vals[a[0]]=Number(a[1]);return 'OK'}if(cmd==='unhold'||cmd==='unholdall')return 'OK';return 'ERR unknown command'};
 const timers={setInterval:()=>1,clearInterval:()=>{}};
 const ad=rl.createRubyAdapter({label:'Test',send,findPid:async()=>4242,readPort:()=>47973,readToken:()=>'t'.repeat(48),injectImpl:async()=>{throw Error('should not inject')},timers});
 const st=await ad.handle('attach',{executable:path.join(dir,'Game.exe'),install:dir,slots:[{id:'set-gold',cheat:'$game_party.@gold'},{id:'bad',cheat:'$game_party.@gold;x'}]});
 assert.equal(st.values['set-gold'],120);assert.equal(st.values.bad,undefined,'invalid path dropped');
 await ad.handle('control',{id:'set-gold',enabled:true,value:5000});assert.equal(vals['$game_party.@gold'],5000);
 await ad.handle('control',{id:'set-gold',enabled:false});assert.equal(vals['$game_party.@gold'],120,'original back');
 await ad.handle('detach');assert.ok(sent.includes('unholdall '));
 console.log('PASS: RPG Maker XP/VX/VX Ace live: path rules, detection, party picking (VX Ace + XP), hold and exact restore');})().catch(e=>{console.error(e);process.exit(1)});
