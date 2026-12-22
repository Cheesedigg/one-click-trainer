'use strict';
// How a game's own code uses each field (Mono games ship their code as IL). Read-only, no game code runs.
//   reads         - how many times the code reads the field
//   frameOverwrite- the field is replaced every frame (Update/FixedUpdate/LateUpdate) by a value that does not
//                   come from itself, e.g. "wallet = walletSlot.stack" or "speed = Lerp(...)": writing it does nothing
//   mirror        - the field is a copy of another field path ("wallet = walletSlot.stack" -> ['walletSlot','stack'])
//   additive      - the field is added to something ("9 + runBuff + landSpeedBase"): multiplying it does nothing at 0
// IL2CPP dummy assemblies have no method bodies, so nothing is reported for them.
// Operand sizes of one-byte opcodes 0x00-0xE0 (-1 = switch).
const S1=new Int8Array(256).fill(0);
for(const [a,b,n] of [[0x0e,0x13,1],[0x1f,0x1f,1],[0x20,0x20,4],[0x21,0x21,8],[0x22,0x22,4],[0x23,0x23,8],[0x27,0x29,4],[0x2b,0x37,1],[0x38,0x44,4],[0x45,0x45,-1],[0x6f,0x75,4],[0x79,0x79,4],[0x7b,0x81,4],[0x8c,0x8d,4],[0x8f,0x8f,4],[0xa3,0xa5,4],[0xc2,0xc2,4],[0xc6,0xc6,4],[0xd0,0xd0,4],[0xdd,0xdd,4],[0xde,0xde,1]])for(let i=a;i<=b;i++)S1[i]=n;
const S2={0x06:4,0x07:4,0x09:2,0x0a:2,0x0b:2,0x0c:2,0x0d:2,0x0e:2,0x12:1,0x15:4,0x16:4,0x19:1,0x1c:4,0x1d:0};
function* ops(code){let i=0;while(i<code.length){const at=i;let op=code[i++],size;if(op===0xfe){const o2=code[i++];op=0xfe00|o2;size=S2[o2]??0}else size=S1[op];let arg=0;if(size===-1){const n=code.readUInt32LE(i);i+=4+n*4}else{if(size===1)arg=code[i];else if(size===2)arg=code.readUInt16LE(i);else if(size===4)arg=code.readUInt32LE(i);i+=size}yield {at,op,arg}}}
const FRAME=/^(Update|FixedUpdate|LateUpdate|OnGUI|Tick|.*Update)$/;
const END=new Set([0x0a,0x0b,0x0c,0x0d,0x13,0x26,0x2a,0x7d,0x80,0x81,0x38,0x2b,0x28]);// stloc/pop/ret/stfld/stsfld/stobj/br/call ends a statement
function analyze(asm){
 if(!asm?.il)return new Map();const byIndex=new Map();for(const t of asm.types)for(const f of t.fields||[])byIndex.set(f.index,f);
 const use=new Map(),get=i=>{if(!use.has(i))use.set(i,{reads:0,frameOverwrite:0,modified:0,mirror:null,additive:0});return use.get(i)};
 for(const t of asm.types)for(const m of t.methods||[]){const code=asm.il(m.rva);if(!code)continue;const frame=FRAME.test(m.name);let stmt=[];
  try{for(const o of ops(code)){const fieldTok=(o.op===0x7b||o.op===0x7c||o.op===0x7d||o.op===0x7e||o.op===0x80)&&(o.arg>>>24)===0x04?o.arg&0xffffff:0;
   if((o.op===0x7b||o.op===0x7e)&&fieldTok)get(fieldTok).reads++;
   if(o.op===0x58&&stmt.length){const prev=stmt[stmt.length-1];if(prev.f)get(prev.f).additive++;const p2=stmt[stmt.length-2];if(p2?.f)get(p2.f).additive++}
   if((o.op===0x7d||o.op===0x80)&&fieldTok){const u=get(fieldTok),self=stmt.some(s=>s.f===fieldTok&&s.load);if(self)u.modified++;else{if(frame)u.frameOverwrite++;
     // "this.x = this.a.b" (two field loads straight from this) -> x mirrors a.b
     const loads=stmt.filter(s=>s.f&&s.load),only=stmt.every(s=>s.f&&s.load||s.op===0x02||s.op===0x7d);if(only&&loads.length===2&&!u.mirror){const a=byIndex.get(loads[0].f),b=byIndex.get(loads[1].f);if(a&&b)u.mirror=[a.name,b.name]}}}
   stmt.push({op:o.op,f:fieldTok,load:o.op===0x7b||o.op===0x7e});if(END.has(o.op))stmt=[];}}catch{}}
 const out=new Map();for(const [i,u] of use){const f=byIndex.get(i);if(f)out.set(f,u)}return out;}
module.exports={analyze,ops};
