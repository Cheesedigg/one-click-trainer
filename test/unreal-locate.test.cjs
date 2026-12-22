'use strict';
// Unreal locator: on a small synthetic 64-bit executable with the same code shapes as a real UE5 game, it finds the
// object list, name pool and ProcessEvent by voting, ignores decoys, and reads the engine version. (Checked against
// Palworld's real executable during development: all three matched the hand-found addresses.)
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {locate}=require('../readers/unreal-locate.cjs');
function build({objectsRefs=12,nameRefs=4,vtables=80,decoyVtables=5,version='++UE5+Release-5.1'}={}){
 const TEXT=0x1000,RDATA=0x40000,PDATA=0x60000,size=0x70000,buf=Buffer.alloc(size),base=0x140000000n;
 buf.write('MZ',0);buf.writeUInt32LE(0x80,0x3c);const pe=0x80;buf.writeUInt32LE(0x4550,pe);buf.writeUInt16LE(0x8664,pe+4);buf.writeUInt16LE(3,pe+6);buf.writeUInt16LE(0xf0,pe+20);
 buf.writeUInt16LE(0x20b,pe+24);buf.writeBigUInt64LE(base,pe+24+24);const sec=pe+24+0xf0;
 const S=(i,name,rva,len,chars)=>{const o=sec+i*40;buf.write(name,o,'latin1');buf.writeUInt32LE(len,o+8);buf.writeUInt32LE(rva,o+12);buf.writeUInt32LE(len,o+16);buf.writeUInt32LE(rva,o+20);buf.writeUInt32LE(chars,o+36)};
 S(0,'.text',TEXT,RDATA-TEXT,0x60000020);S(1,'.rdata',RDATA,PDATA-RDATA,0x40000040);S(2,'.pdata',PDATA,size-PDATA,0x40000040);
 let at=TEXT;const put=bytes=>{Buffer.from(bytes).copy(buf,at);const s=at;at+=bytes.length;return s};
 const rel=(start,len,disp,target)=>buf.writeInt32LE(target-(start+len),start+disp);
 const OBJ=0x30000,POOL=0x31000,DECOY=0x32000;
 for(let i=0;i<objectsRefs;i++){const s=put([0x48,0x8B,0x05,0,0,0,0,0x48,0x8B,0x0C,0xC8,0x48,0x8D,0x04,0xD1,0x90]);rel(s,7,3,OBJ)}
 {const s=put([0x48,0x8B,0x05,0,0,0,0,0x48,0x8B,0x0C,0xC8,0x48,0x8D,0x04,0xD1,0x90]);rel(s,7,3,DECOY)}             // one stray reference
 for(let i=0;i<nameRefs;i++){const s=put([0x48,0x8D,0x0D,0,0,0,0,0xE8,0,0,0,0,0xC6,0x05,0,0,0,0,0x01,0x90]);rel(s,7,3,POOL)}
 const funcs=[];const fn=body=>{at=(at+15)&~15;const s=put([0x40,0x55,0x56,0x57,...body,0xC3]);funcs.push([s,at]);return s};
 const pe1=fn([0x48,0x89,0xCB,0xF7,0x41,0x08,0x00,0x00,0x00,0x60,0x0F,0x85,1,0,0,0,0x90]);                         // ProcessEvent
 const other=fn([0xF7,0x41,0x08,0x00,0x00,0x00,0x60,0x75,0x01,0x90]);                                                // another flag test, few vtables
 let v=RDATA;const slot=rva=>{buf.writeBigUInt64LE(base+BigInt(rva),v);v+=8};for(let i=0;i<vtables;i++){slot(pe1);slot(TEXT)}for(let i=0;i<decoyVtables;i++)slot(other);
 if(version)Buffer.from(version+'\0','utf16le').copy(buf,RDATA+0x8000);
 let p=PDATA;for(const [b,e] of funcs.sort((a,b)=>a[0]-b[0])){buf.writeUInt32LE(b,p);buf.writeUInt32LE(e,p+4);p+=12}
 return {buf,OBJ,POOL,pe1};
}
const g=build(),r=locate(g.buf);
assert.equal(r.complete,true,JSON.stringify(r));assert.equal(r.addresses.objects,'0x'+g.OBJ.toString(16),'the object list wins the vote over a stray reference');
assert.equal(r.addresses.names,'0x'+(g.POOL+0x10).toString(16),'name pool block list is pool + 0x10');assert.equal(r.addresses.processEvent,'0x'+g.pe1.toString(16),'ProcessEvent is the function every vtable points to');
assert.equal(r.version,'5.1');assert.equal(r.engine,'unreal-5');
const weak=locate(build({objectsRefs:2,vtables:10}).buf);assert.equal(weak.complete,false,'too little evidence is reported, never guessed');assert.deepEqual(weak.missing,['object list','ProcessEvent']);
assert.equal(locate(build({version:null}).buf).version,null);
assert.throws(()=>locate(Buffer.from('not a game')),/Not a Windows executable/);
// research-folder: an Unreal folder is located automatically
const root=fs.mkdtempSync(path.join(os.tmpdir(),'cd-ue-')),game=path.join(root,'MyGame'),bin=path.join(game,'MyGame','Binaries','Win64');fs.mkdirSync(bin,{recursive:true});fs.mkdirSync(path.join(game,'Engine'));
fs.writeFileSync(path.join(bin,'MyGame-Win64-Shipping.exe'),g.buf);fs.writeFileSync(path.join(game,'MyGame.exe'),'launcher');
require('../readers/research-folder.cjs').researchFolder(game,{outDir:path.join(root,'scans')}).then(res=>{
 assert.equal(res.engine,'unreal-5');assert.equal(res.unreal.addresses.processEvent,'0x'+g.pe1.toString(16));assert.equal(res.unreal.executable,'MyGame/Binaries/Win64/MyGame-Win64-Shipping.exe');assert.match(res.message,/Unreal Engine 5\.1/);assert.ok(fs.existsSync(res.saved));
 console.log('PASS: Unreal locator (object list, name pool, ProcessEvent by voting; decoys ignored; weak evidence reported; engine version) and Research on an Unreal folder.');
}).catch(e=>{console.error(e);process.exitCode=1});
