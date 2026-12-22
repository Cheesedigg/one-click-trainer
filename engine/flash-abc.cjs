'use strict';
// ActionScript 3 class list of a Flash game (0.10.778), read from the game's own .swf files (DoABC tags). Read-only.
// The Flash bridge needs it to find ActionScript 3 values in memory: the player keeps a class's variables right after its
// own engine part, in a fixed order (32-bit numbers, then object links, then 8-byte numbers), and the order and types come
// from this list. Nothing from the game is run.
const fs=require('node:fs'),zlib=require('node:zlib'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');

function swfBody(buf){if(!buf||buf.length<8)return null;const sig=buf.toString('latin1',0,3);
 if(sig==='FWS')return buf;if(sig==='CWS'){try{return Buffer.concat([buf.subarray(0,8),zlib.inflateSync(buf.subarray(8),{finishFlush:zlib.constants.Z_SYNC_FLUSH})])}catch{return null}}return null}
function tags(b){const out=[];const nb=b[8]>>3,rect=Math.ceil((5+nb*4)/8);let p=8+rect+4;
 while(p+2<=b.length){const h=b.readUInt16LE(p);p+=2;const code=h>>6;let l=h&63;if(l===63){if(p+4>b.length)break;l=b.readUInt32LE(p);p+=4}if(p+l>b.length)break;out.push({code,start:p,len:l});p+=l;if(code===0)break}return out}
// kind of a variable's storage: i int, u uint, b Boolean, d Number (8 bytes), a any value (* or Object), p link to an object
const kindOf=t=>t==='int'?'i':t==='uint'?'u':t==='Boolean'?'b':t==='Number'?'d':(t==='*'||t==='Object'||!t)?'a':'p';
function abc(buf){let p=0;
 const u8=()=>buf[p++];
 const u30=()=>{let r=0,s=0;for(let i=0;i<5;i++){const x=buf[p++];r|=(x&0x7f)<<s;if(!(x&0x80))break;s+=7}return r>>>0};
 p+=4;let n=u30();for(let i=1;i<n;i++)u30();n=u30();for(let i=1;i<n;i++)u30();n=u30();p+=Math.max(0,n-1)*8;
 const str=[''];n=u30();for(let i=1;i<n;i++){const l=u30();str.push(buf.toString('utf8',p,p+l));p+=l}
 const ns=[{name:''}];n=u30();for(let i=1;i<n;i++){u8();ns.push({name:str[u30()]})}
 n=u30();for(let i=1;i<n;i++){const c=u30();for(let j=0;j<c;j++)u30()}
 const mn=[null];n=u30();
 for(let i=1;i<n;i++){const k=u8();
  if(k===0x07||k===0x0D){const a=u30(),nm=u30();mn.push({name:str[nm],ns:ns[a]?.name||''})}
  else if(k===0x0F||k===0x10)mn.push({name:str[u30()]});
  else if(k===0x11||k===0x12)mn.push({name:'*rt'});
  else if(k===0x09||k===0x0E){const nm=u30();u30();mn.push({name:str[nm]})}
  else if(k===0x1B||k===0x1C){u30();mn.push({name:'*late'})}
  else if(k===0x1D){const base=u30(),c=u30();const ps=[];for(let j=0;j<c;j++)ps.push(u30());mn.push({name:(mn[base]?.name||'?')+'.<'+ps.map(x=>mn[x]?.name).join(',')+'>'})}
  else throw Error('ABC name kind '+k)}
 const mname=i=>(mn[i]&&mn[i].name)||'*';
 n=u30();for(let i=0;i<n;i++){const pc=u30();u30();for(let j=0;j<pc;j++)u30();u30();const f=u8();if(f&0x08){const oc=u30();for(let j=0;j<oc;j++){u30();u8()}}if(f&0x80)for(let j=0;j<pc;j++)u30()}
 n=u30();for(let i=0;i<n;i++){u30();const c=u30();for(let j=0;j<c;j++){u30();u30()}}
 const traits=()=>{const out=[];const c=u30();for(let j=0;j<c;j++){const name=mname(u30());const kb=u8(),kind=kb&15,attr=kb>>4;
   if(kind===0||kind===6){const slot=u30(),type=mname(u30()),vi=u30();if(vi)u8();out.push({name,slot,type})}else{u30();u30()}
   if(attr&4){const mc=u30();for(let k=0;k<mc;k++)u30()}}
  // the player places variables by slot number when the compiler gave them one
  if(out.length&&out.every(x=>x.slot>0))out.sort((a,b)=>a.slot-b.slot);return out.map(x=>[x.name,x.type])};
 const count=u30();const inst=[];
 for(let i=0;i<count;i++){const nm=mn[u30()];const sup=mname(u30());const f=u8();if(f&8)u30();const ic=u30();for(let j=0;j<ic;j++)u30();u30();inst.push({n:(nm&&nm.name)||'?',s:sup,i:traits()})}
 for(let i=0;i<count;i++){u30();inst[i].c=traits()}
 return inst}
// games inside a collection are often whole .swf files packed into the main one (DefineBinaryData), so those are read too
function classesOfSwf(buf,depth=0){const b=swfBody(buf);if(!b)return [];const out=[];
 for(const t of tags(b)){
  if(t.code===82||t.code===72){let s=t.start;if(t.code===82){s+=4;while(s<t.start+t.len&&b[s])s++;s++}try{out.push(...abc(b.subarray(s,t.start+t.len)))}catch{}}
  else if(t.code===87&&depth<2&&t.len>14){const d=b.subarray(t.start+6,t.start+t.len);const sig=d.toString('latin1',0,3);if(sig==='CWS'||sig==='FWS')out.push(...classesOfSwf(d,depth+1))}}
 return out}
// a Flash projector carries its movie at the end of the program
function projectorSwf(file){try{const st=fs.statSync(file);if(st.size<1e5||st.size>2e9)return null;const fd=fs.openSync(file,'r');try{const t=Buffer.alloc(8);fs.readSync(fd,t,0,8,st.size-8);if(t.readUInt32LE(0)!==0xFA123456)return null;const n=t.readUInt32LE(4);if(n<8||n>st.size-8||n>256e6)return null;
 const b=Buffer.alloc(n);fs.readSync(fd,b,0,n,st.size-8-n);return b}finally{fs.closeSync(fd)}}catch{return null}}
function filesOf(dir,depth=0,out=[]){let list=[];try{list=fs.readdirSync(dir,{withFileTypes:true})}catch{return out}
 for(const e of list){const p=path.join(dir,e.name);if(e.isFile())out.push(p);else if(e.isDirectory()&&depth<2&&!/^(adobe air|meta-inf|redist|_commonredist|directx|vcredist|support)$/i.test(e.name))filesOf(p,depth+1,out)}return out}
const OKNAME=/^[A-Za-z_$][\w$]{0,79}$/;
// every class of the game (all its .swf files and a projector's own movie), merged; names that are not plain identifiers are left out
function classesOf(install,exe){const out=[];const seen=new Set();
 const add=list=>{for(const c of list){if(!OKNAME.test(c.n))continue;const i=c.i.filter(x=>OKNAME.test(x[0])),cs=(c.c||[]).filter(x=>OKNAME.test(x[0]));const key=c.n+'|'+i.map(x=>x.join(':')).join(',')+'|'+cs.map(x=>x.join(':')).join(',');if(seen.has(key))continue;seen.add(key);out.push({n:c.n,s:c.s,i,c:cs})}};
 if(exe){const m=projectorSwf(path.isAbsolute(exe)?exe:path.join(install,exe));if(m)add(classesOfSwf(m))}
 for(const f of filesOf(install).filter(p=>/\.swf$/i.test(p)).slice(0,60)){try{const st=fs.statSync(f);if(st.size>400e6)continue;add(classesOfSwf(fs.readFileSync(f)))}catch{}}
 return out.slice(0,20000)}
// written once per game version to a temp file the bridge reads
const cache=new Map();
function layoutFile(install,exe){let stamp='';try{for(const f of filesOf(install).filter(p=>/\.(swf|exe)$/i.test(p)).slice(0,80)){const st=fs.statSync(f);stamp+=f+st.size+st.mtimeMs}}catch{}
 const key=crypto.createHash('sha256').update(install+'|'+stamp).digest('hex').slice(0,20);const hit=cache.get(key);if(hit&&fs.existsSync(hit.file))return hit;
 const classes=classesOf(install,exe);const file=path.join(os.tmpdir(),'cheesedigg-flash-as3-'+key+'.json');
 fs.writeFileSync(file,JSON.stringify({classes}));const r={file,count:classes.length};cache.set(key,r);return r}
module.exports={kindOf,classesOfSwf,classesOf,layoutFile,projectorSwf};
