require('./lib/brain-local.cjs');
const SRV=require('../rules/live/construct-live.cjs'); // picking rules live on the server
'use strict';
// 0.10.729 Construct 2 live trainer: value rules, picking, game detection and the adapter (fake game connection).
const assert=require('node:assert'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),crypto=require('node:crypto');
const C=require('../engine/construct-live.cjs'),raw=require('../engine/cdp-raw.cjs');
(async()=>{
 // value names: only fixed shapes, never code
 for(const ok of ['i:Player:0:cur_ammo','g:Money','d:t99:0:gold','d:t3:2:Big Gems','b:Platform:maxspeed','b:EightDir:acc','speed'])assert.ok(C.okCheat(ok),ok);
 for(const bad of ['g:Money;alert(1)','g:','x:Money','b:Platform:x','b:Bullet:speed','b:EightDir:jumpStrength','d:t1:0:a:b','d:t1:0:a"b','g:'+'a'.repeat(70),"speed'",'i:Player:0:','i:Pl-ayer:0:hp','i:Player:x:hp'])assert.ok(!C.okCheat(bad),bad);
 // picking named values
 const rows=[['g:Money','Money',20],['g:JuryFavor','JuryFavor',0],['g:CourtPosX1','CourtPosX1',450],['g:MusicVol','MusicVol',0],['g:TextScrollSpeed','TextScrollSpeed',0.02],['g:PlayerHP','PlayerHP',3],['i:Player:0:cur_ammo','cur_ammo',12],['g:next_level','next_level',0],['d:t5:0:gold','gold',7],['b:Platform:maxspeed','Platform maxspeed',330],['speed','Game Speed',1]];
 const list=SRV.pick(rows).map(x=>x.path);assert.deepStrictEqual(list,['g:Money','g:JuryFavor','g:PlayerHP','i:Player:0:cur_ammo','d:t5:0:gold','b:Platform:maxspeed','speed']);assert.strictEqual(C.optionsFor(SRV.pick([['i:Player:0:cur_ammo','cur_ammo',12]]))[0].name,'Ammo');
 const opts=C.optionsFor(SRV.pick(rows));const money=opts.find(o=>o.cs.cheat==='g:Money');assert.strictEqual(money.max,99999999);assert.strictEqual(money.implementation,'construct-live-v1');
 assert.strictEqual(opts.find(o=>o.cs.cheat==='b:Platform:maxspeed').name,'Run Speed');assert.strictEqual(opts.find(o=>o.cs.cheat==='speed').name,'Game Speed');
 assert.strictEqual(C.optionsFor(SRV.pick(rows),opts).length,0,'existing values are not added twice');
 assert.strictEqual(C.slotFor({...money,cs:{cheat:'g:Money);x('}}),null);
 assert.strictEqual(C.pruneOptions([money,{...money,id:'x'}]).length,1);
 // detection: Construct 2 in a package.nw zip (central directory names), Construct 3 refused
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cd-c2-'));fs.writeFileSync(path.join(dir,'nw.exe'),'x');fs.writeFileSync(path.join(dir,'nw.pak'),'x');
 fs.writeFileSync(path.join(dir,'package.nw'),Buffer.concat([crypto.randomBytes(5000),Buffer.from('PK\u0001\u0002....c2runtime.js....data.js')]));
 assert.strictEqual(C.kindOf(dir),'c2');assert.ok(C.isConstruct(dir));assert.strictEqual(C.supported(dir).exe,'nw.exe');
 fs.writeFileSync(path.join(dir,'package.nw'),'PK scripts/c3runtime.js');assert.strictEqual(C.kindOf(dir),'c3');assert.strictEqual(C.supported(dir).kind,'c3');fs.unlinkSync(path.join(dir,'nw.pak'));fs.writeFileSync(path.join(dir,'nw.dll'),'x');assert.ok(C.isConstruct(dir),'newer NW.js has nw.dll instead of nw.pak');
 fs.writeFileSync(path.join(dir,'package.nw'),'PK rpg_core.js');assert.strictEqual(C.kindOf(dir),null,'RPG Maker MV is not Construct');
 // the WebSocket client: local only
 await assert.rejects(raw.connect('ws://example.com:9/x'),/local/);
 // adapter with a fake game page
 const state={Money:20};const sent=[];
 const fakeWs={open:true,on(ev,f){this['_'+ev]=f},close(){this.open=false},send(t){const m=JSON.parse(t);sent.push(m);const e=m.params.expression.slice(C.PAGE.length);let v=true;
  if(/\.ready\(\)/.test(e))v=true;else if(/\.status\(/.test(e))v={'g:Money':state.Money};else if(/\.hold\("g:Money",(\d+)\)/.test(e))state.Money=Number(/\.hold\("g:Money",(\d+)\)/.exec(e)[1]);else if(/\.off\("g:Money"\)/.test(e))state.Money=20;else if(/\.scan\(\)/.test(e))v=[['g:Money','Money',state.Money,'g'],['speed','Game Speed',1,'s'],['g:bad;x','x',1,'g']];
  setImmediate(()=>this._message(JSON.stringify({id:m.id,result:{result:{value:v}}})))}};
 const a=C.createConstructAdapter({label:'Test',findPids:async()=>[],getPort:async()=>1,spawnProcess:()=>({unref(){},on(){}}),fetchImpl:async()=>({json:async()=>[{type:'page',url:'file:///x/index.html',webSocketDebuggerUrl:'ws://127.0.0.1:1/devtools/page/1'}]}),connectWs:async()=>fakeWs});
 await a.handle('attach',{executable:'C:/G/nw.exe',install:'C:/G',slots:[{id:'set-money',cheat:'g:Money'}]});
 let s=await a.handle('control',{id:'set-money',enabled:true,value:4321});assert.strictEqual(s.values['set-money'],4321);assert.strictEqual(s.controls['set-money'],4321);
 s=await a.handle('control',{id:'set-money',enabled:false});assert.strictEqual(s.values['set-money'],20);assert.ok(!('set-money' in s.controls));
 const all=await a.handle('scan-all');assert.deepStrictEqual(all.map(x=>x.path),['g:Money','speed'],'bad names from the page are dropped');
 // every expression sent is the fixed page code plus a call with JSON arguments
 assert.ok(sent.every(m=>m.method==='Runtime.evaluate'&&m.params.expression.startsWith(C.PAGE)));
 // a game started without the trainer
 const b=C.createConstructAdapter({label:'Test',findPids:async()=>[42],fetchImpl:async()=>({json:async()=>[]}),connectWs:async()=>fakeWs});
 await assert.rejects(b.handle('attach',{executable:'C:/G2/nw.exe',install:'C:/G2',slots:[]}),/started without the trainer/);
 fs.rmSync(dir,{recursive:true,force:true});console.log('test-construct-live: all checks passed');process.exit(0)
})().catch(e=>{console.error(e);process.exit(1)});
