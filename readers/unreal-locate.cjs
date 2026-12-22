'use strict';
// Finds an Unreal Engine game's core tables in its executable, without game-specific addresses:
//   objects      - the global object list (FUObjectArray.ObjObjects: chunk table, max, count)
//   names        - the name pool's block list (FNamePool + 0x10), UE 4.23 and later
//   processEvent - UObject::ProcessEvent, the call every Blueprint/UFUNCTION goes through
// Each is found by voting over many code references, so one odd match can't win. Read-only: it only reads the file.
const fs=require('node:fs');
function readPE(buf){
 if(buf.length<0x200||buf.readUInt16LE(0)!==0x5a4d)throw Error('Not a Windows executable');
 const pe=buf.readUInt32LE(0x3c);if(pe+24>buf.length||buf.readUInt32LE(pe)!==0x4550)throw Error('Not a Windows executable');
 if(buf.readUInt16LE(pe+24)!==0x20b)throw Error('Only 64-bit games are supported');
 const n=buf.readUInt16LE(pe+6),opt=buf.readUInt16LE(pe+20),sec=pe+24+opt,base=buf.readBigUInt64LE(pe+24+24);const sections=[];
 for(let i=0;i<n;i++){const o=sec+i*40;sections.push({name:buf.toString('latin1',o,o+8).replace(/\0+$/,''),vsize:buf.readUInt32LE(o+8),rva:buf.readUInt32LE(o+12),rawSize:buf.readUInt32LE(o+16),raw:buf.readUInt32LE(o+20),chars:buf.readUInt32LE(o+36)})}
 const toRva=off=>{for(const s of sections)if(off>=s.raw&&off<s.raw+s.rawSize)return off-s.raw+s.rva;return -1};
 const toOff=rva=>{for(const s of sections)if(rva>=s.rva&&rva<s.rva+s.rawSize)return rva-s.rva+s.raw;return -1};
 return {base,sections,toRva,toOff,code:sections.filter(s=>s.chars&0x20000000&&s.chars&0x20),data:sections.filter(s=>!(s.chars&0x20000000))};
}
const parse=p=>p.trim().split(/\s+/).map(x=>x==='??'?-1:parseInt(x,16));
function find(buf,pe,pattern,limit=5000){const p=parse(pattern);let a=0;while(p[a]===-1)a++;const out=[];
 for(const s of pe.code){const end=s.raw+Math.min(s.rawSize,buf.length-s.raw)-p.length;let i=s.raw;
  while(i<=end){const j=buf.indexOf(p[a],i+a);if(j<0||j-a>end)break;const st=j-a;let ok=true;for(let k=0;k<p.length;k++)if(p[k]!==-1&&buf[st+k]!==p[k]){ok=false;break}if(ok){out.push(st);if(out.length>=limit)return out}i=st+1}}
 return out}
// The target of a RIP-relative operand: 4-byte displacement at match+at, instruction ending at match+next.
const rip=(buf,pe,off,at,next)=>pe.toRva(off)+next+buf.readInt32LE(off+at);
function vote(buf,pe,list,minVotes){const votes=new Map();for(const [pattern,at,next,adjust=0] of list)for(const off of find(buf,pe,pattern)){const t=rip(buf,pe,off,at,next)+adjust;votes.set(t,(votes.get(t)||0)+1)}
 const ranked=[...votes].sort((a,b)=>b[1]-a[1]);if(!ranked.length||ranked[0][1]<minVotes)return null;
 // A clear winner only: the runner-up must have far fewer references.
 if(ranked[1]&&ranked[1][1]*3>ranked[0][1])return null;return {rva:ranked[0][0],votes:ranked[0][1]}}
const OBJECTS=[
 ['48 8B 05 ?? ?? ?? ?? 48 8B 0C C8 48 8D 04 D1',3,7],['48 8B 05 ?? ?? ?? ?? 48 8B 0C C8 4C 8D 04 D1',3,7],
 ['48 8B 05 ?? ?? ?? ?? 4C 8B 04 C8 4D 8D 04 D0',3,7],['48 8B 0D ?? ?? ?? ?? 48 8B 0C C1 48 8D 04 D1',3,7]];
// lea rcx,[NamePoolData]; call FNamePool ctor; mov byte [initialized],1  (and the "already built" branch next to it)
const NAMES=[
 ['48 8D 0D ?? ?? ?? ?? E8 ?? ?? ?? ?? C6 05 ?? ?? ?? ?? 01',3,7,0x10],['48 8D 05 ?? ?? ?? ?? EB ?? 48 8D 0D ?? ?? ?? ?? E8',3,7,0x10],
 ['4C 8D 05 ?? ?? ?? ?? EB ?? 48 8D 0D ?? ?? ?? ?? E8',3,7,0x10]];
function engineVersion(buf){const tag=Buffer.from('++UE','utf16le');let i=buf.indexOf(tag);while(i>=0){const s=buf.slice(i,i+96).toString('utf16le').split('\0')[0];const m=/^\+\+UE([45])\+Release-(\d+)\.(\d+)/.exec(s);if(m)return {major:+m[1],text:m[1]+'.'+m[3],branch:s};i=buf.indexOf(tag,i+2)}return null}
// UObject::ProcessEvent: of the functions that test the "being destroyed" flags (0x60000000 at +8), the one that
// every UObject class vtable points to.
function processEvent(buf,pe){
 const pd=pe.sections.find(s=>s.name==='.pdata');if(!pd)return null;const funcs=[];for(let o=pd.raw;o+12<=pd.raw+Math.min(pd.vsize,pd.rawSize);o+=12){const b=buf.readUInt32LE(o);if(b)funcs.push([b,buf.readUInt32LE(o+4)])}
 const owner=rva=>{let lo=0,hi=funcs.length-1;while(lo<=hi){const m=(lo+hi)>>1;if(funcs[m][1]<=rva)lo=m+1;else if(funcs[m][0]>rva)hi=m-1;else return funcs[m][0]}return null};
 const cands=new Set();for(const off of find(buf,pe,'F7 41 08 00 00 00 60',20000)){const f=owner(pe.toRva(off));if(f)cands.add(f)}if(!cands.size)return null;
 const want=new Map([...cands].map(f=>[pe.base+BigInt(f),f])),refs=new Map();
 for(const s of pe.data){const end=s.raw+Math.min(s.rawSize,buf.length-s.raw)-8;for(let o=s.raw;o<=end;o+=8){const f=want.get(buf.readBigUInt64LE(o));if(f!==undefined)refs.set(f,(refs.get(f)||0)+1)}}
 const ranked=[...refs].sort((a,b)=>b[1]-a[1]);if(!ranked.length||ranked[0][1]<50||(ranked[1]&&ranked[1][1]*3>ranked[0][1]))return null;return {rva:ranked[0][0],votes:ranked[0][1]};
}
function locate(input){
 const buf=Buffer.isBuffer(input)?input:fs.readFileSync(input),pe=readPE(buf),version=engineVersion(buf);
 const objects=vote(buf,pe,OBJECTS,5),names=vote(buf,pe,NAMES,3),pevent=processEvent(buf,pe);
 const missing=[!objects&&'object list',!names&&'name pool',!pevent&&'ProcessEvent'].filter(Boolean);
 return {engine:version?'unreal-'+version.major:'unreal',version:version?.text||null,branch:version?.branch||null,
  addresses:{objects:objects&&'0x'+objects.rva.toString(16),names:names&&'0x'+names.rva.toString(16),processEvent:pevent&&'0x'+pevent.rva.toString(16)},
  evidence:{objects:objects?.votes||0,names:names?.votes||0,processEvent:pevent?.votes||0},/* 0.10.607: the memory-only Unreal bridge needs the object list and name pool; ProcessEvent is optional */complete:!!(objects&&names),missing};
}
module.exports={locate,readPE,find,engineVersion};
// Run in a worker thread by Research (a large executable takes a few seconds to read).
const wt=require('node:worker_threads');if(!wt.isMainThread&&wt.workerData?.unrealLocate){try{wt.parentPort.postMessage({ok:true,data:locate(wt.workerData.unrealLocate)})}catch(e){/* 0.10.767: Xbox / Game Pass lock their program file; the bridge then finds the tables in the running game instead */if(['EPERM','EACCES'].includes(e.code))wt.parentPort.postMessage({ok:true,data:{engine:'unreal',version:null,branch:null,addresses:{objects:null,names:null,processEvent:null},evidence:{objects:0,names:0,processEvent:0},complete:false,missing:['object list','name pool','ProcessEvent'],protectedFile:true}});else wt.parentPort.postMessage({ok:false,error:e.message})}}
function locateInWorker(file,{timeoutMs=120000}={}){return new Promise((resolve,reject)=>{const w=new wt.Worker(__filename,{workerData:{unrealLocate:file}});const t=setTimeout(()=>{w.terminate();reject(Error('Reading the game took too long'))},timeoutMs);w.once('message',m=>{clearTimeout(t);w.terminate();m.ok?resolve(m.data):reject(Error(m.error))});w.once('error',e=>{clearTimeout(t);reject(e)})})}
module.exports.locateInWorker=locateInWorker;
if(require.main===module&&wt.isMainThread){const r=locate(process.argv[2]);console.log(JSON.stringify(r,null,1))}
