'use strict';
// 0.10.728 IL2CPP games whose code files no reader understands (Unity 6000.6+: metadata version 108): CheeseDigg's Unity helper
// lists the game's classes from the RUNNING game (op 132, see native/UnityGenericCommands.cpp) into a text file. This turns that
// list into the same class model the file readers produce (unity-metadata.cjs readAssembly + unity-assemblies.cjs merge), so the
// same research/picking code works. No method bodies exist at runtime, the same as Il2CppDumper's stand-in assemblies.
// Lines: C ns name parentNs parentName declaring image | F name flags kind ns class elemNs elemClass | M name flags params ret pkinds
const ELEMENT={0x02:'bool',0x03:'char',0x04:'sbyte',0x05:'byte',0x06:'short',0x07:'ushort',0x08:'int',0x09:'uint',0x0A:'long',0x0B:'ulong',0x0C:'float',0x0D:'double',0x0E:'string',0x18:'nint',0x19:'nuint',0x1C:'object'};
// System primitive classes, for array elements (the list only names the element class)
const PRIM={Boolean:'bool',Char:'char',SByte:'sbyte',Byte:'byte',Int16:'short',UInt16:'ushort',Int32:'int',UInt32:'uint',Int64:'long',UInt64:'ulong',Single:'float',Double:'double',String:'string',Object:'object'};
function model(text){
 const types=[],byName=new Map();let cur=null,fieldCount=0,methodCount=0,fi=0,mi=0;
 for(const line of String(text).split(/\r?\n/)){if(!line)continue;const c=line.split('\t');
  if(c[0]==='C'){cur={index:types.length+1,flags:0,namespace:c[1]||'',name:c[2]||'',extendsName:c[4]?{name:c[4],namespace:c[3]||''}:null,declaringType:c[5]||null,assembly:(c[6]||'').replace(/\.dll$/i,''),fields:[],methods:[]};types.push(cur);const k=cur.namespace+'.'+cur.name;if(!byName.has(k))byName.set(k,[]);byName.get(k).push(cur.index);continue}
  if(!cur)continue;
  if(c[0]==='F'){const flags=Number(c[2])||0,kind=Number(c[3])||0;cur.fields.push({index:++fi,flags,name:c[1]||'',type:typeOf(kind,c[4],c[5],c[6],c[7]),static:!!(flags&0x10),literal:!!(flags&0x40)||((flags&0x30)===0x30)||(!!(flags&0x10)&&/^[A-Z][A-Z0-9_]{1,}$/.test(c[1]||'')),value:undefined});/* static read-only (0x10|0x20) and ALL_CAPS statics are ids/constants (shader ids, animation hashes), never game values */fieldCount++;continue}
  if(c[0]==='M'){const flags=Number(c[2])||0,params=Number(c[3]);const paramTypes=String(c[5]||'').split(',').filter(Boolean).map(p=>{const [k,n]=p.split(':');return typeOf(Number(k)||0,'',n||'')});
   cur.methods.push({index:++mi,flags,name:c[1]||'',static:!!(flags&0x10),params:Number.isFinite(params)?params:-1,returns:retOf(Number(c[4])||0),rva:0,paramTypes,paramNames:[]});methodCount++}}
 const ref=r=>{if(!r||typeof r!=='object')return r;const out={...r};if(r.name){const m=byName.get((r.namespace||'')+'.'+r.name);if(m?.length===1)out.def=m[0]}if(r.of)out.of=ref(r.of);if(r.base)out.base=ref(r.base);return out};
 for(const t of types){t.extends=t.extendsName?ref(t.extendsName):null;delete t.extendsName;for(const f of t.fields)f.type=ref(f.type)}
 return {types,typeCount:types.length,fieldCount,methodCount,il:()=>null,live:true}}
function typeOf(kind,ns,name,elemNs,elemName){
 if(ELEMENT[kind])return {kind:ELEMENT[kind]};
 if(kind===0x12)return {kind:'class',name:name||'',namespace:ns||''};
 if(kind===0x11)return {kind:'valuetype',name:name||'',namespace:ns||''};
 if(kind===0x15){const base=String(name||'');return {kind:'generic',base:{kind:'class',name:base,namespace:ns||''},args:[]}}
 if(kind===0x1D||kind===0x14){const prim=elemNs==='System'&&PRIM[elemName];return {kind:'array',of:prim?{kind:prim}:{kind:'class',name:elemName||'',namespace:elemNs||''}}}
 if(kind===0x13||kind===0x1E)return {kind:'genericparam'};
 return {kind:'other'}}
function retOf(kind){if(kind===0x01)return {kind:'void'};if(ELEMENT[kind])return {kind:ELEMENT[kind]};if(kind===0x12)return {kind:'class'};if(kind===0x11)return {kind:'valuetype'};return {kind:'other'}}
module.exports={model};
