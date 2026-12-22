'use strict';
const fs=require('node:fs'),path=require('node:path');
const {readAssembly}=require('./unity-metadata.cjs');
// Exclude runtime/framework assemblies, not game assemblies with custom names.
const framework=n=>/^(?:mscorlib|netstandard|System(?:\..*)?|Microsoft\..*|Unity(?:Engine|Editor)?\..*|UnityEngine|UnityEditor|Il2CppDummyDll|Newtonsoft\..*|Mono\..*|Rewired.*|PlayFab.*|Photon.*)\.dll$/i.test(n);
function filesIn(dir){const files=fs.readdirSync(dir,{withFileTypes:true}).filter(e=>e.isFile()&&/\.dll$/i.test(e.name)&&!framework(e.name)).map(e=>e.name).sort();if(files.length>512)throw Error('Too many game assemblies to scan; choose a narrower code folder.');return files.map(name=>path.join(dir,name));}
function primaryFile(dir){const files=filesIn(dir);return files.find(f=>/^Assembly-CSharp\.dll$/i.test(path.basename(f)))||files[0]||null;}
function loadAssemblies(primary){const dir=path.dirname(primary),files=filesIn(dir);let total=0;return files.map(file=>{const st=fs.statSync(file);total+=st.size;if(st.size>64*1024*1024||total>256*1024*1024)throw Error('Game assemblies exceed the research scan size limit.');return {name:path.basename(file),buffer:fs.readFileSync(file)};});}
function mergeAssemblies(inputs){
 /* 2026-12-10: native DLLs sometimes sit in the Managed folder (Against the Storm: CgSDK.x64_2019.dll); skip anything that is not a .NET assembly instead of failing the whole game */const assemblies=inputs.map(a=>{let r;try{r=readAssembly(a.buffer)}catch(e){if(/not a \.net assembly/i.test(String(e&&e.message))&&inputs.length>1)return null;throw e}try{const use=require('./il-usage.cjs').analyze(r);// IL2CPP dummy assemblies have placeholder bodies that read nothing: only real code (some field reads) counts.
 const bodies=[...use.values()].filter(u=>u.reads>0).length>=20;if(bodies)for(const t of r.types)for(const f of t.fields)f.use=use.get(f)||{reads:0,frameOverwrite:0,modified:0,mirror:null,additive:0};}catch{}return {...r,name:a.name}}).filter(Boolean),types=[],byName=new Map();let next=1;
 for(const a of assemblies){a.remap=new Map();for(const t of a.types){const index=next++;a.remap.set(t.index,index);const key=t.namespace+'.'+t.name;if(!byName.has(key))byName.set(key,[]);byName.get(key).push(index);}}
 function ref(r,a){if(!r||typeof r!=='object')return r;const out={...r};if(r.def)out.def=a.remap.get(r.def);else if(r.name&&r.name!=='<Module>'){const matches=byName.get((r.namespace||'')+'.'+r.name);if(matches?.length===1)out.def=matches[0];}if(r.of)out.of=ref(r.of,a);if(r.base)out.base=ref(r.base,a);if(r.args)out.args=r.args.map(x=>ref(x,a));return out;}
 for(const a of assemblies)for(const t of a.types)types.push({...t,index:a.remap.get(t.index),assembly:a.name,extends:ref(t.extends,a),fields:t.fields.map(f=>({...f,type:ref(f.type,a)})),methods:t.methods.map(m=>({...m,returns:ref(m.returns,a)}))});
 return {types,typeCount:types.length,fieldCount:assemblies.reduce((n,a)=>n+a.fieldCount,0),methodCount:assemblies.reduce((n,a)=>n+a.methodCount,0)};
}
module.exports={framework,filesIn,primaryFile,loadAssemblies,mergeAssemblies};
