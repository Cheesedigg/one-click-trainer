'use strict';
// Read-only reader for .NET assemblies (Unity Mono games: Assembly-CSharp.dll). It reads names and types from
// the metadata tables only; no code is loaded or run. Format: ECMA-335 partition II.
const T={Module:0x00,TypeRef:0x01,TypeDef:0x02,FieldPtr:0x03,Field:0x04,MethodPtr:0x05,MethodDef:0x06,ParamPtr:0x07,Param:0x08,InterfaceImpl:0x09,MemberRef:0x0A,Constant:0x0B,CustomAttribute:0x0C,FieldMarshal:0x0D,DeclSecurity:0x0E,ClassLayout:0x0F,FieldLayout:0x10,StandAloneSig:0x11,EventMap:0x12,EventPtr:0x13,Event:0x14,PropertyMap:0x15,PropertyPtr:0x16,Property:0x17,MethodSemantics:0x18,MethodImpl:0x19,ModuleRef:0x1A,TypeSpec:0x1B,ImplMap:0x1C,FieldRVA:0x1D,EncLog:0x1E,EncMap:0x1F,Assembly:0x20,AssemblyProcessor:0x21,AssemblyOS:0x22,AssemblyRef:0x23,AssemblyRefProcessor:0x24,AssemblyRefOS:0x25,File:0x26,ExportedType:0x27,ManifestResource:0x28,NestedClass:0x29,GenericParam:0x2A,MethodSpec:0x2B,GenericParamConstraint:0x2C};
const CODED={TypeDefOrRef:[2,[T.TypeDef,T.TypeRef,T.TypeSpec]],HasConstant:[2,[T.Field,T.Param,T.Property]],HasCustomAttribute:[5,[T.MethodDef,T.Field,T.TypeRef,T.TypeDef,T.Param,T.InterfaceImpl,T.MemberRef,T.Module,T.DeclSecurity,T.Property,T.Event,T.StandAloneSig,T.ModuleRef,T.TypeSpec,T.Assembly,T.AssemblyRef,T.File,T.ExportedType,T.ManifestResource,T.GenericParam,T.GenericParamConstraint,T.MethodSpec]],HasFieldMarshal:[1,[T.Field,T.Param]],HasDeclSecurity:[2,[T.TypeDef,T.MethodDef,T.Assembly]],MemberRefParent:[3,[T.TypeDef,T.TypeRef,T.ModuleRef,T.MethodDef,T.TypeSpec]],HasSemantics:[1,[T.Event,T.Property]],MethodDefOrRef:[1,[T.MethodDef,T.MemberRef]],MemberForwarded:[1,[T.Field,T.MethodDef]],Implementation:[2,[T.File,T.AssemblyRef,T.ExportedType]],CustomAttributeType:[3,[0,0,T.MethodDef,T.MemberRef,0]],ResolutionScope:[2,[T.Module,T.ModuleRef,T.AssemblyRef,T.TypeRef]],TypeOrMethodDef:[1,[T.TypeDef,T.MethodDef]]};
// column kinds: 1/2/4 fixed, 's' string, 'g' guid, 'b' blob, ['t',table] index, ['c',coded]
const S='s',G='g',B='b',t=x=>['t',x],c=x=>['c',x];
const SCHEMA={
 [T.Module]:[2,S,G,G,G],[T.TypeRef]:[c('ResolutionScope'),S,S],[T.TypeDef]:[4,S,S,c('TypeDefOrRef'),t(T.Field),t(T.MethodDef)],[T.FieldPtr]:[t(T.Field)],[T.Field]:[2,S,B],[T.MethodPtr]:[t(T.MethodDef)],[T.MethodDef]:[4,2,2,S,B,t(T.Param)],[T.ParamPtr]:[t(T.Param)],[T.Param]:[2,2,S],[T.InterfaceImpl]:[t(T.TypeDef),c('TypeDefOrRef')],[T.MemberRef]:[c('MemberRefParent'),S,B],[T.Constant]:[1,1,c('HasConstant'),B],[T.CustomAttribute]:[c('HasCustomAttribute'),c('CustomAttributeType'),B],[T.FieldMarshal]:[c('HasFieldMarshal'),B],[T.DeclSecurity]:[2,c('HasDeclSecurity'),B],[T.ClassLayout]:[2,4,t(T.TypeDef)],[T.FieldLayout]:[4,t(T.Field)],[T.StandAloneSig]:[B],[T.EventMap]:[t(T.TypeDef),t(T.Event)],[T.EventPtr]:[t(T.Event)],[T.Event]:[2,S,c('TypeDefOrRef')],[T.PropertyMap]:[t(T.TypeDef),t(T.Property)],[T.PropertyPtr]:[t(T.Property)],[T.Property]:[2,S,B],[T.MethodSemantics]:[2,t(T.MethodDef),c('HasSemantics')],[T.MethodImpl]:[t(T.TypeDef),c('MethodDefOrRef'),c('MethodDefOrRef')],[T.ModuleRef]:[S],[T.TypeSpec]:[B],[T.ImplMap]:[2,c('MemberForwarded'),S,t(T.ModuleRef)],[T.FieldRVA]:[4,t(T.Field)],[T.EncLog]:[4,4],[T.EncMap]:[4],[T.Assembly]:[4,2,2,2,2,4,B,S,S],[T.AssemblyProcessor]:[4],[T.AssemblyOS]:[4,4,4],[T.AssemblyRef]:[2,2,2,2,4,B,S,S,B],[T.AssemblyRefProcessor]:[4,t(T.AssemblyRef)],[T.AssemblyRefOS]:[4,4,4,t(T.AssemblyRef)],[T.File]:[4,S,B],[T.ExportedType]:[4,4,S,S,c('Implementation')],[T.ManifestResource]:[4,4,S,c('Implementation')],[T.NestedClass]:[t(T.TypeDef),t(T.TypeDef)],[T.GenericParam]:[2,2,c('TypeOrMethodDef'),S],[T.MethodSpec]:[c('MethodDefOrRef'),B],[T.GenericParamConstraint]:[t(T.GenericParam),c('TypeDefOrRef')]
};
const ELEMENT={0x02:'bool',0x03:'char',0x04:'sbyte',0x05:'byte',0x06:'short',0x07:'ushort',0x08:'int',0x09:'uint',0x0A:'long',0x0B:'ulong',0x0C:'float',0x0D:'double',0x0E:'string',0x18:'nint',0x19:'nuint',0x1C:'object'};

function readAssembly(buf){
 if(!Buffer.isBuffer(buf)||buf.length<0x200||buf.readUInt16LE(0)!==0x5A4D)throw Error('Not a Windows executable file');
 const pe=buf.readUInt32LE(0x3c);if(pe+24>buf.length||buf.readUInt32LE(pe)!==0x4550)throw Error('Not a PE file');
 const sections=buf.readUInt16LE(pe+6),optSize=buf.readUInt16LE(pe+20),opt=pe+24,magic=buf.readUInt16LE(opt);
 const dirs=opt+(magic===0x20b?112:96),cliRva=buf.readUInt32LE(dirs+14*8);if(!cliRva)throw Error('Not a .NET assembly');
 const secTable=opt+optSize,secs=[];for(let i=0;i<sections;i++){const s=secTable+i*40;secs.push({va:buf.readUInt32LE(s+12),vsize:buf.readUInt32LE(s+8),raw:buf.readUInt32LE(s+20),rsize:buf.readUInt32LE(s+16)})}
 const off=rva=>{for(const s of secs)if(rva>=s.va&&rva<s.va+Math.max(s.vsize,s.rsize))return rva-s.va+s.raw;throw Error('Bad metadata address')};
 const cli=off(cliRva),mdOff=off(buf.readUInt32LE(cli+8));if(buf.readUInt32LE(mdOff)!==0x424A5342)throw Error('Missing .NET metadata');
 const verLen=buf.readUInt32LE(mdOff+12);let p=mdOff+16+verLen+2;const nStreams=buf.readUInt16LE(p);p+=2;const streams={};
 for(let i=0;i<nStreams;i++){const o=buf.readUInt32LE(p),size=buf.readUInt32LE(p+4);p+=8;const start=p;let name='';while(buf[p]&&p-start<32){name+=String.fromCharCode(buf[p]);p++}p=start+((name.length+1+3)&~3);streams[name]={off:mdOff+o,size}}
 const tables=streams['#~']||streams['#-'];if(!tables||!streams['#Strings'])throw Error('Missing metadata streams');
 const heap=buf[tables.off+6],strW=heap&1?4:2,guidW=heap&2?4:2,blobW=heap&4?4:2;
 const valid=buf.readBigUInt64LE(tables.off+8);const rows=new Array(64).fill(0);let q=tables.off+24;
 for(let i=0;i<64;i++)if(valid&(1n<<BigInt(i))){rows[i]=buf.readUInt32LE(q);q+=4}
 const idxW=tab=>rows[tab]>0xFFFF?4:2;
 const codedW=name=>{const [bits,tabs]=CODED[name];const max=Math.max(...tabs.map(x=>rows[x]||0));return max<(1<<(16-bits))?2:4};
 const width=col=>typeof col==='number'?col:col===S?strW:col===G?guidW:col===B?blobW:col[0]==='t'?idxW(col[1]):codedW(col[1]);
 const tableAt={};let pos=q;
 for(let i=0;i<64;i++){if(!rows[i])continue;const schema=SCHEMA[i];if(!schema)throw Error('Unsupported metadata table '+i);const ws=schema.map(width),rowSize=ws.reduce((a,b)=>a+b,0);tableAt[i]={pos,rowSize,ws,schema};pos+=rows[i]*rowSize}
 const rd=(o,w)=>w===1?buf[o]:w===2?buf.readUInt16LE(o):buf.readUInt32LE(o);
 function row(tab,i){const t=tableAt[tab];if(!t||i<1||i>rows[tab])return null;let o=t.pos+(i-1)*t.rowSize;const out=[];for(let k=0;k<t.ws.length;k++){out.push(rd(o,t.ws[k]));o+=t.ws[k]}return out}
 const strCache=new Map();
 function str(i){if(!i)return '';if(strCache.has(i))return strCache.get(i);const s0=streams['#Strings'].off+i;let e=s0;while(buf[e])e++;const s=buf.toString('utf8',s0,e);strCache.set(i,s);return s}
 function blob(i){const b=streams['#Blob'];let o=b.off+i,len=buf[o];if((len&0x80)===0)o+=1;else if((len&0xC0)===0x80){len=((len&0x3f)<<8)|buf[o+1];o+=2}else{len=((len&0x1f)<<24)|(buf[o+1]<<16)|(buf[o+2]<<8)|buf[o+3];o+=4}return buf.subarray(o,o+len)}
 function decodeCoded(name,v){const [bits,tabs]=CODED[name];return {table:tabs[v&((1<<bits)-1)],index:v>>bits}}
 // types
 const types=[];const nT=rows[T.TypeDef],nF=rows[T.Field],nM=rows[T.MethodDef];
 for(let i=1;i<=nT;i++){const r=row(T.TypeDef,i);types.push({index:i,flags:r[0],name:str(r[1]),namespace:str(r[2]),extendsRaw:r[3],fieldStart:r[4],methodStart:r[5]})}
 types.forEach((ty,k)=>{const next=types[k+1];ty.fieldEnd=next?next.fieldStart:nF+1;ty.methodEnd=next?next.methodStart:nM+1});
 const nested=new Map();for(let i=1;i<=rows[T.NestedClass];i++){const r=row(T.NestedClass,i);nested.set(r[0],r[1])}
 function typeRefName(idx){const r=row(T.TypeRef,idx);return r?{name:str(r[1]),namespace:str(r[2])}:{name:'?',namespace:''}}
 function typeName(coded,depth=0){if(!coded)return null;const d=decodeCoded('TypeDefOrRef',coded);if(d.table===T.TypeDef){const ty=types[d.index-1];return ty?{name:ty.name,namespace:ty.namespace,def:d.index}:null}if(d.table===T.TypeRef)return typeRefName(d.index);
  // A generic base like SRSingleton<SceneContext>: keep the generic type and its arguments.
  if(d.table===T.TypeSpec&&depth<4){try{const r=row(T.TypeSpec,d.index);const [g]=sigType(blob(r[0]),0,depth+1);if(g.kind==='generic'&&g.base)return {name:g.base.name||'(generic)',namespace:g.base.namespace||'',def:g.base.def,generic:true,args:g.args.map(a=>({kind:a.kind,name:a.name,namespace:a.namespace,def:a.def}))}}catch{}}
  return {name:'(generic)',namespace:''}}
 types.forEach(ty=>{ty.extends=typeName(ty.extendsRaw)});
 function readCompressed(b,o){const x=b[o];if((x&0x80)===0)return [x,o+1];if((x&0xC0)===0x80)return [((x&0x3f)<<8)|b[o+1],o+2];return [((x&0x1f)<<24)|(b[o+1]<<16)|(b[o+2]<<8)|b[o+3],o+4]}
 function sigType(b,o,depth=0){const e=b[o];o++;if(e===0x01)return [{kind:'void'},o];if(ELEMENT[e])return [{kind:ELEMENT[e]},o];
  if(e===0x11||e===0x12){const [v,o2]=readCompressed(b,o);const n=typeName(v,depth);return [{kind:e===0x11?'valuetype':'class',name:n?.name,namespace:n?.namespace,def:n?.def},o2]}
  if(e===0x1D){const [inner,o2]=sigType(b,o);return [{kind:'array',of:inner},o2]}
  if(e===0x15){const [gen,o2]=sigType(b,o,depth);let [n,o3]=readCompressed(b,o2);const args=[];for(let k=0;k<n&&k<8;k++){const [a,o4]=sigType(b,o3,depth);args.push(a);o3=o4}return [{kind:'generic',base:gen,args},o3]}
  if(e===0x13||e===0x1E){const [n,o2]=readCompressed(b,o);return [{kind:'genericparam',method:e===0x1E,number:n},o2]}
  if(e===0x0F||e===0x10){const [inner,o2]=sigType(b,o);return [{kind:'pointer',of:inner},o2]}
  if(e===0x1F||e===0x20){const [,o2]=readCompressed(b,o);return sigType(b,o2)}
  return [{kind:'other'},o]}
 const fields=[];for(let i=1;i<=nF;i++){const r=row(T.Field,i);let type={kind:'other'};try{const b=blob(r[2]);if(b[0]===0x06)type=sigType(b,1)[0]}catch{}fields.push({index:i,flags:r[0],name:str(r[1]),type,static:!!(r[0]&0x10),literal:!!(r[0]&0x40)})}
 const methods=[];for(let i=1;i<=nM;i++){const r=row(T.MethodDef,i);let params=-1,returns={kind:'other'},paramTypes=[];try{const b=blob(r[4]);let o=1;if(b[0]&0x10)o=readCompressed(b,o)[1];let p;[p,o]=readCompressed(b,o);params=p;let rt;[rt,o]=sigType(b,o);returns=rt;for(let k=0;k<p&&k<16;k++){const [pt,o2]=sigType(b,o);paramTypes.push(pt);o=o2}}catch{}methods.push({index:i,flags:r[3],name:str(r[3]),static:!!(r[2]&0x10),params,returns,rva:r[0],paramTypes,paramStart:r[5]})}
 methods.forEach((m,k)=>{const r=row(T.MethodDef,k+1);m.flags=r[2];m.name=str(r[3]);m.static=!!(r[2]&0x10)});
 const constants=new Map();for(let i=1;i<=rows[T.Constant];i++){const r=row(T.Constant,i);const d=decodeCoded('HasConstant',r[2]);if(d.table===T.Field){const b=blob(r[3]);constants.set(d.index,r[0]===0x08&&b.length>=4?b.readInt32LE(0):r[0]===0x05?b[0]:r[0]===0x06&&b.length>=2?b.readInt16LE(0):null)}}
 types.forEach(ty=>{ty.fields=fields.slice(ty.fieldStart-1,ty.fieldEnd-1).map(f=>({...f,value:constants.get(f.index)}));ty.methods=methods.slice(ty.methodStart-1,ty.methodEnd-1);ty.declaringType=nested.has(ty.index)?types[nested.get(ty.index)-1]?.name:null});
 // Method code (IL) by address, for the field-usage analysis; empty when the assembly has no bodies (IL2CPP dummy DLLs).
 const il=rva=>{try{if(!rva)return null;const o=off(rva),h=buf[o];if((h&3)===2)return buf.subarray(o+1,o+1+(h>>2));if((h&3)===3){const size=buf.readUInt32LE(o+4),hs=(buf.readUInt16LE(o)>>12)*4;return buf.subarray(o+hs,o+hs+size)}}catch{}return null};
 methods.forEach((m,k)=>{const next=methods[k+1];const end=next?next.paramStart:rows[T.Param]+1;m.paramNames=[];for(let j=m.paramStart;j<end&&j<m.paramStart+20;j++){const pr=row(T.Param,j);if(pr&&pr[1]>0&&pr[1]<=16)m.paramNames[pr[1]-1]=str(pr[2])}});
 return {types,typeCount:nT,fieldCount:nF,methodCount:nM,il};
}
module.exports={readAssembly};
