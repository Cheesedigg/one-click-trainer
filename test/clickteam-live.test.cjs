require('./lib/brain-local.cjs');
const SRV=require('../rules/live/clickteam-live.cjs'); // picking rules live on the server
'use strict';
// 0.10.731 Clickteam live trainer: value names, game detection, picking and the adapter (fake bridge).
const assert=require('node:assert'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{EventEmitter}=require('node:events'),{PassThrough}=require('node:stream');
const C=require('../engine/clickteam-live.cjs');
(async()=>{
 for(const ok of ['g:2','g:141','o:Kid Player:0:0','o:Kid Player:3:25','o:Mr. Bones (2):0:7','c:Coins Counter:0'])assert.ok(C.okCheat(ok),ok);
 for(const bad of ['g:','g:x','o:Kid:0:26','o:Kid:0:','o::0:1','c:Coins:x','o:a;b:0:1','o:Kid Player:0:1:2','g:2;x','o:'+'a'.repeat(41)+':0:1'])assert.ok(!C.okCheat(bad),bad);
 // a 32-bit program with the Clickteam pack after its last section
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cd-ct-'));fs.mkdirSync(path.join(dir,'files'));
 const pe=Buffer.alloc(0x400);pe.writeUInt16LE(0x5a4d,0);pe.writeUInt32LE(0x80,0x3c);pe.writeUInt16LE(0x14c,0x84);pe.writeUInt16LE(1,0x86);pe.writeUInt16LE(0xe0,0x94);const sec=0x80+24+0xe0;pe.writeUInt32LE(0x200,sec+16);pe.writeUInt32LE(0x200,sec+20);
 const pack=Buffer.alloc(300000);pack.writeUInt32LE(0x77777777,0);fs.writeFileSync(path.join(dir,'files','game.exe'),Buffer.concat([pe,pack]));
 fs.writeFileSync(path.join(dir,'launcher.exe'),Buffer.concat([pe,Buffer.alloc(300000)]));
 assert.strictEqual(C.gameExecutable(dir),'files/game.exe','sub-folder program with forward slashes');assert.ok(C.isClickteam(dir));
 const x64=Buffer.from(pe);x64.writeUInt16LE(0x8664,0x84);fs.writeFileSync(path.join(dir,'files','game.exe'),Buffer.concat([x64,pack]));assert.strictEqual(C.gameExecutable(dir),null,'only 32-bit Clickteam programs');
 fs.rmSync(dir,{recursive:true,force:true});
 // picking: whole-number global values by default, object values only for the AI list
 const rows=C.rowsFrom({rows:[{path:'g:2',kind:'global',index:2,value:6,type:'int'},{path:'g:5',kind:'global',index:5,value:0,type:'int'},{path:'g:7',kind:'global',index:7,value:1.5,type:'float'},{path:'o:Kid Player:0:3',kind:'alt',object:'Kid Player',index:3,value:4,type:'int'},{path:'o:Cloud:0:0',kind:'alt',object:'Cloud',index:0,value:0,type:'int'},{path:'bad;x',kind:'global',value:1}]});
 assert.strictEqual(rows.length,5,'bad paths are dropped');
 assert.deepStrictEqual(SRV.pick(rows).map(r=>r.path),['g:2']);
 const ai=SRV.pick(rows,true).map(r=>r.path);assert.ok(ai.includes('o:Kid Player:0:3')&&ai.includes('g:5')&&!ai.includes('o:Cloud:0:0'));
 const opts=C.optionsFor(SRV.pick(rows));assert.strictEqual(opts[0].name,'Global value 2');assert.strictEqual(opts[0].implementation,'clickteam-live-v1');assert.strictEqual(opts[0].ct.cheat,'g:2');
 assert.strictEqual(C.labelOf({kind:'alt',object:'Kid Player',index:3}),'Kid Player value D');
 assert.strictEqual(C.optionsFor(SRV.pick(rows),opts).length,0,'no duplicates');assert.strictEqual(C.pruneOptions([opts[0],{...opts[0],id:'x'}]).length,1);
 assert.strictEqual(C.slotFor({...opts[0],ct:{cheat:'g:2;x'}}),null);
 const named=C.aiOption({path:'g:2',value:6},{name:'Hearts',category:'Player',description:'Health blocks'},new Set(),new Set());assert.strictEqual(named.name,'Hearts');assert.strictEqual(named.category,'Player');
 // adapter with a fake bridge
 const sent=[];let val=6;
 const fake=()=>{const c=new EventEmitter();c.stdin=new PassThrough();c.stdout=new PassThrough();c.stderr=new PassThrough();let buf='';
  c.stdin.on('data',d=>{buf+=d;let i;while((i=buf.indexOf('\n'))>=0){const m=JSON.parse(buf.slice(0,i));buf=buf.slice(i+1);sent.push(m);let data;
   if(m.action==='attach'||m.action==='status')data={connected:true,pid:42,values:{h:val},controls:{}};
   else if(m.action==='control'){if(m.value.enabled)val=m.value.value;else val=6;data={connected:true,pid:42,values:{h:val},controls:m.value.enabled?{h:val}:{}}}
   else if(m.action==='scan')data={rows:[{path:'g:2',kind:'global',index:2,value:val,type:'int'}]};else data=true;
   c.stdout.write(JSON.stringify({ok:true,data})+'\n')}});return c};
 const real=fs.readFileSync;fs.readFileSync=(f,...a)=>String(f).startsWith(C.BRIDGE)?(String(f).endsWith('.sha256')?require('node:crypto').createHash('sha256').update('x').digest('hex'):Buffer.from('x')):real(f,...a);
 try{
  const a=C.createClickteamAdapter({label:'Test',spawnProcess:fake,findPids:async()=>[42]});
  let s=await a.handle('attach',{executable:'C:/G/files/game.exe',slots:[{id:'h',path:'g:2',min:0,max:99}]});assert.strictEqual(s.values.h,6);assert.strictEqual(sent[0].value.pid,42);
  s=await a.handle('control',{id:'h',enabled:true,value:3});assert.strictEqual(s.values.h,3);assert.strictEqual(s.controls.h,3);
  s=await a.handle('control',{id:'h',enabled:false});assert.strictEqual(s.values.h,6);
  const found=await a.handle('discover',{existing:[]});assert.strictEqual(found.length,1);
  await assert.rejects(a.handle('pause'),/isn’t available/);await a.handle('detach');
 }finally{fs.readFileSync=real}
 console.log('test-clickteam-live: all checks passed');process.exit(0)
})().catch(e=>{console.error(e);process.exit(1)});
