'use strict';
// Money/XP kept inside a one-number wrapper (PrimaryCurrency { int Value }) is found by the builder as
// "Outer.Inner", validated by the app/bridge, and written by the native helper inside the live object.
const assert=require('node:assert/strict'),fs=require('node:fs');
const src=fs.readFileSync(require.resolve('../readers/unity-research.cjs'),'utf8'),cpp=fs.readFileSync(require.resolve('../native/UnityGenericCommands.cpp'),'utf8');
const u=require('../readers/unity-research.cjs');
assert(src.includes("f.type.kind==='valuetype'&&f.type.def!=null")&&src.includes("name:f.name+'.'+nums[0].name"),'wrapped numbers become Outer.Inner targets');
assert(src.includes("core.length===2&&!W.noise.test(core[0])"),'two-word money names (Muck Coins, Primary Currency)');
assert(src.includes("!r.via.some(v=>v.endsWith('[]')))wj=null"),'single-item prices are skipped');
assert.equal(u.optionName('currency','Primary Currency'),'Set Money');assert.equal(u.optionName('currency','Muck Coins'),'Set Muck Coins');
const NAME=/^[A-Za-z0-9_<>.`$|-]{1,120}$/;assert(NAME.test('<PrimaryCurrency>k__BackingField.<Value>k__BackingField'),'app accepts dotted targets');
assert(cpp.includes('OPT(fieldOffset,"il2cpp_field_get_offset")')&&cpp.includes('OPT(fieldOffset,"mono_field_get_offset")'),'helper loads field offsets for both runtimes');
assert(cpp.includes('shift=off-16')&&cpp.includes('if(o&&r.shift)o=(BYTE*)o+r.shift;')&&cpp.includes('r.shift=located.shift'),'helper reads/writes inside the struct and keeps the shift');
assert(cpp.includes("else if(ch=='.'&&!depth"),'only a dot outside <...> splits a field name');
// Money kept in cents (ToDecimal = Value / 100): the customer types 99,999 and the game gets 9,999,900.
assert(src.includes("out[out.length-1].valueScale=100"),'cents-style wrappers are marked with a x100 scale');
{const {createUnityGenericAdapter,slotFor}=require('../engine/unity-generic.cjs');assert.equal(slotFor({id:'m',implementation:'unity-generic-v1',valueScale:100,research:{kind:'currency',target:{class:'P',namespace:'',field:'<A>k__BackingField.<Value>k__BackingField',static:true}}}).scale,100,'slot carries the scale');
const {EventEmitter}=require('node:events'),{PassThrough}=require('node:stream');let stored=0,leaked=false;const spawn=()=>{const c=new EventEmitter();c.stdin=new PassThrough();c.stdout=new PassThrough();c.stderr=new PassThrough();require('node:readline').createInterface({input:c.stdin}).on('line',l=>{const m=JSON.parse(l);let data={};if(m.action==='attach'){leaked=m.value.slots.some(s=>'scale' in s);data={controls:{},values:{m:1570000}}}if(m.action==='control'){stored=m.value.value;data={controls:{m:stored},values:{m:stored}}}c.stdout.write(JSON.stringify({ok:true,data})+'\n')});return c};
const a=createUnityGenericAdapter({spawnProcess:spawn});global.__scaleCheck=(async()=>{const r1=await a.handle('attach',{slots:[{id:'m',kind:5,scale:100}]});assert.equal(r1.values.m,15700);assert(!leaked,'scale stays out of the bridge profile');const r2=await a.handle('control',{id:'m',enabled:true,value:99999});assert.equal(stored,9999900);assert.equal(r2.values.m,99999);})();}
global.__scaleCheck.then(()=>{console.log('PASS: wrapped money/XP values found, accepted and written inside live objects; cents-style money shown in game units');process.exit(0);}).catch(e=>{console.error(e);process.exit(1);});
