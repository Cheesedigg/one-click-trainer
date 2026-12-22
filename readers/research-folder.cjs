'use strict';
// Research one game install folder: detect the engine and scan the game's code for cheats.
//  - Unity Mono: reads Managed/Assembly-CSharp.dll directly.
//  - Unity IL2CPP: the code is compiled to native, but all names live in global-metadata.dat. Il2CppDumper
//    (open source, MIT) rebuilds stand-in .NET files from it, which the same scanner then reads.
// Used by the builder.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawn}=require('node:child_process');
function detectRoot(folder){
 const entries=fs.readdirSync(folder,{withFileTypes:true}),has=p=>fs.existsSync(path.join(folder,p));
 /* 0.10.784: with several Unity programs (TheForest, TheForest32, TheForestVR) take the one named like the folder, never a 32-bit / VR variant when another exists */const dataRank=n=>{const b=String(n).replace(/_Data$/i,''),sq=s=>String(s).toLowerCase().replace(/[^a-z0-9]/g,'');return (sq(b)===sq(path.basename(folder))?5:0)-(/(32|x86|vr|_?legacy|dx9|dx10|server|launcher|demo)$/i.test(b)?10:0)-b.length/100};const dataDir=entries.filter(e=>e.isDirectory()&&/_Data$/i.test(e.name)).sort((x,y)=>dataRank(y.name)-dataRank(x.name))[0];
 if(dataDir&&fs.existsSync(path.join(folder,dataDir.name,'Managed','Assembly-CSharp.dll')))return {engine:'unity-mono',assembly:path.join(folder,dataDir.name,'Managed','Assembly-CSharp.dll')};
 if(has('GameAssembly.dll')){const metadata=dataDir&&path.join(folder,dataDir.name,'il2cpp_data','Metadata','global-metadata.dat');return {engine:'unity-il2cpp',binary:path.join(folder,'GameAssembly.dll'),metadata:metadata&&fs.existsSync(metadata)?metadata:null,dataDir:dataDir?path.join(folder,dataDir.name):null}}
 // Unreal Engine 3 (v0.10.684): the game program sits in <root>/Binaries/Win32 or Win64 next to a <Name>Game folder with
 // cooked content (Borderlands 2: Binaries/Win32/Borderlands2.exe + WillowGame/CookedPCConsole). Newer Unreal games keep
 // Binaries inside the project folder instead.
 const ue3=detectUe3(folder,entries);if(ue3)return ue3;
 /* 0.10.695: an Unreal Engine folder holds Binaries/Content/Config; CryEngine games (Prey) also have an Engine folder, with .pak files */if(has('Engine/Binaries')||has('Engine/Content')||has('Engine/Config')||entries.some(e=>e.isDirectory()&&['Win64','WinGDK'].some(p=>fs.existsSync(path.join(folder,e.name,'Binaries',p))))){
  // The real game is <Project>/Binaries/Win64/<Project>-Win64-Shipping.exe; the top-level .exe is only a launcher.
  // 0.10.767: Game Pass builds (Microsoft GDK) use Binaries/WinGDK and may name the program without -Shipping (Hi-Fi RUSH: Hibiki/Binaries/WinGDK/Hi-Fi-RUSH.exe)
  let best=null;for(const e of entries){if(!e.isDirectory()||e.name==='Engine')continue;for(const plat of ['Win64','WinGDK']){const bin=path.join(folder,e.name,'Binaries',plat);let files=[];try{files=fs.readdirSync(bin)}catch{continue}
   for(const f of files){if(!/-(Win64|WinGDK)-Shipping\.exe$/i.test(f))continue;const full=path.join(bin,f),size=fs.statSync(full).size;if(!best||size>best.size)best={full,size,rel:[e.name,'Binaries',plat,f].join('/')}}}}
  if(!best){try{const rel=require('../engine/game-executable.cjs').selectExecutable(folder);if(rel&&/(^|\/)Binaries\/(Win64|WinGDK)\/[^/]+\.exe$/i.test(rel)){const full=path.join(folder,...rel.split('/'));best={full,size:fs.statSync(full).size,rel};}}catch{}}return {engine:'unreal',executable:best?.full||null,relative:best?.rel||null}}
 if(has('www/js/rpg_core.js')||has('js/rmmz_core.js')||has('www/js/rmmz_core.js'))return {engine:'rpg-maker'};
 return {engine:'unknown'};
}

function detectUe3(folder,entries){
 const bin=path.join(folder,'Binaries');if(!fs.existsSync(bin))return null;
 /* 2026-12-19: cooked folders can carry a suffix (BioShock Infinite: XGame/CookedPCConsole_FR) */const cooked=entries.some(e=>{if(!e.isDirectory())return false;try{return fs.readdirSync(path.join(folder,e.name)).some(c=>/^Cooked(PC|PCConsole|PCServer|Win64|Win32)(_\w+)?$/i.test(c))}catch{return false}});if(!cooked)return null;
 /* 2026-12-11: the oldest Unreal Engine 3 games (Batman: Arkham Asylum, 2009) keep the program right in Binaries */let best=null;for(const arch of ['Win64','Win32','']){let files=[];try{files=fs.readdirSync(path.join(bin,arch)).filter(f=>arch||/^ShippingPC-|Game\.exe$/i.test(f)||fs.existsSync(path.join(folder,f.replace(/\.exe$/i,'').replace(/^ShippingPC-/i,''))))}catch{continue}
  for(const f of files){if(!/\.exe$/i.test(f)||/launcher|crash|redist|setup|uninst|updat|bench|editor|server|report|helper|ue3redist|dxsetup/i.test(f))continue;const full=path.join(bin,arch,f),size=fs.statSync(full).size;if(!best||size>best.size)best={full,size,rel:['Binaries',arch,f].filter(Boolean).join('/')}}if(best)break}
 return best?{engine:'unreal3',executable:best.full,relative:best.rel}:null;
}
function detect(folder){
 const first=detectRoot(folder);if(['unity-mono','unity-il2cpp','unreal','unreal3'].includes(first.engine))return {...first,engineRoot:folder};
 const provider=require('./engine-research.cjs'),inventory=provider.collect(folder),found=provider.detect(folder,inventory.files);
 if(found)return {...found,engineRoot:folder,inventory};
 const parents=[...new Set(inventory.files.filter(f=>/^(?:UnityPlayer|GameAssembly|Assembly-CSharp)\.dll$/i.test(path.basename(f))).map(f=>{const full=path.join(folder,f);return /Assembly-CSharp/i.test(f)?path.dirname(path.dirname(path.dirname(full))):path.dirname(full);}))].slice(0,30);
 const nested=parents.map(candidate=>({...detectRoot(candidate),engineRoot:candidate})).filter(x=>x.engine!=='unknown');if(nested.length===1)return nested[0];
 return require('./native-research.cjs').detect(folder,inventory.files)||first;
}

const NOTES={'unreal':'Unreal Engine game: it will use the Unreal module (coming next).','rpg-maker':'RPG Maker game: not supported by the scanner yet.','unknown':'Engine not recognised. Choose the game’s main install folder (the one with the game .exe).'};
class NeedsDumper extends Error{constructor(){super('IL2CPP game: put Il2CppDumper in trainer-runtime/tools/Il2CppDumper (see docs/BUILDING.md).');this.code='NEEDS_IL2CPPDUMPER'}}
// Runs Il2CppDumper into a private temp folder and returns the stand-in Assembly-CSharp.dll.
function dumpIl2cpp(dumper,binary,metadata,options){if(!dumper||!/Il2CppDumper\.exe$/i.test(dumper)||!fs.existsSync(dumper))return Promise.reject(new NeedsDumper());return require('./dumper-runner.cjs').runDumper(dumper,binary,metadata,options);}

async function researchFolder(folder,{outDir,dumper,findDumper,findCpp2IL,memoryDir,liveClasses}={}){
 if(typeof folder!=='string'||!folder.trim())throw Error('Choose a game folder');
 const dir=path.resolve(folder.trim().replace(/^"|"$/g,''));
 if(!fs.existsSync(dir)||!fs.statSync(dir).isDirectory())throw Error('Folder not found: '+dir);
 const game=path.basename(dir),found=detect(dir);
 if(['native-insomniac','native-windows'].includes(found.engine))return require('./native-research.cjs').researchWorker(dir,{outDir});
 if(found.engine==='unknown'&&memoryDir)return require('./engine-learning.cjs').scanWorker(dir,{memoryDir,outDir,engineHint:'unknown'});
 if(require('./engine-research.cjs').engines[found.engine])return require('./engine-research.cjs').research(dir,found,{outDir,inventory:found.inventory});
 let assembly=found.assembly,cleanup=null,reader=null,liveText=null;
 if(found.engine==='unity-il2cpp'){
  /* When global-metadata.dat is not in its usual place, the classes are read from the running game, the same way as
     for the newest Unity versions. */
  if(!found.metadata){if(!liveClasses||!found.dataDir)throw Error('IL2CPP game, but its global-metadata.dat was not found.');liveText=await liveClasses({folder:dir,binary:found.binary,metadata:null,dataDir:found.dataDir});if(!liveText)throw Error('The running game did not list its classes.');reader={name:'the running game',metadataVersion:0};}
  else {
  const version=require('./dumper-runner.cjs').metadataVersion(found.metadata);
  /* 0.10.728 newest Unity (metadata 108 and later) is beyond every file reader: then the classes are read from the running game (liveClasses) */
  // Il2CppDumper is used when it is there (a path chosen by hand wins); without it Cpp2IL reads these games too.
  let exe=dumper&&fs.existsSync(dumper)?dumper:null,why=null;if(!exe&&findDumper&&version<=31){try{exe=await findDumper()}catch(e){why=e}}
  if(!exe&&!findCpp2IL&&version<=31)throw Object.assign(new NeedsDumper(),why?{detail:why.message,cause:why}:{});
  if(version>31||!exe){let fileErr=null;try{if(!findCpp2IL)throw Object.assign(Error('Metadata version '+version+' needs the Cpp2IL reader.'),{code:'CPP2IL_UNAVAILABLE'});const exe=await findCpp2IL();const d=await require('./cpp2il-reader.cjs').runCpp2IL(exe,{gameRoot:found.engineRoot||dir,metadata:found.metadata});assembly=d.dll;cleanup=d.out;reader={...d.reader,metadataVersion:version};}catch(e){fileErr=e}
   if(fileErr){if(!liveClasses)throw fileErr;liveText=await liveClasses({folder:dir,binary:found.binary,metadata:found.metadata});if(!liveText)throw fileErr;reader={name:'the running game',metadataVersion:version};}}
  else {
  const d=await dumpIl2cpp(exe,found.binary,found.metadata);assembly=d.dll;cleanup=d.out;reader={name:'Il2CppDumper',metadataVersion:version};}
  }
 }else if(found.engine==='unreal'){
  if(!found.executable)return {game,folder:dir,engine:'unreal',message:'Unreal Engine game, but its *-Win64-Shipping.exe was not found. Choose the game\'s main install folder.',candidates:[],consoleCommands:[],drafts:0};
  const t0=Date.now(),u=await require('./unreal-locate.cjs').locateInWorker(found.executable),ms=Date.now()-t0;const unreal={...u,executable:found.relative};
  const saved=path.join(outDir,game.replace(/[^\w.-]+/g,'_')+'.json');fs.mkdirSync(outDir,{recursive:true});fs.writeFileSync(saved,JSON.stringify({game,folder:dir,engine:u.engine,scannedAt:new Date().toISOString(),unreal},null,2));
  /* v0.10.723: older engines (before 4.23) keep their tables in a shape this file search cannot point at. The
     trainer finds them in the running game instead, so the standard cheats are still offered either way. */
  const what=u.complete?'found the object list, name pool and ProcessEvent automatically':'could not find '+u.missing.join(', ')+' in the file, so the trainer will look for them in the running game';
  const candidates=require('../engine/unreal-generic.cjs').standardCandidates().map(c=>({...c,description:require('../engine/option-descriptions.cjs').usageDescription(c,{draft:true})}));
  return {game,folder:dir,engine:u.engine,unreal,ms,saved,candidates,consoleCommands:[],drafts:candidates.length,message:`Unreal Engine ${u.version||'(version unknown)'} game: ${what} in ${Math.round(ms/100)/10} s. The standard Unreal candidates below still require this game’s runtime checks and gameplay verification. Start the game and use "Check live game" to confirm it reads this game correctly.`};
 }else if(found.engine==='unreal3'){
  // Unreal Engine 3: nothing to look up in the files; the trainer finds the engine's tables in the running game itself.
  const unreal={engine:3,executable:found.relative,complete:true};
  const candidates=require('../engine/unreal-generic.cjs').standardCandidates(3).map(c=>({...c,description:require('../engine/option-descriptions.cjs').usageDescription(c,{draft:true})}));
  return {game,folder:dir,engine:'unreal3',unreal,ms:0,candidates,consoleCommands:[],drafts:candidates.length,message:'Unreal Engine 3 game: CheeseDigg reads its engine tables while the game runs. Use "Check in game" to find and test its tricks.'};
 }else if(found.engine!=='unity-mono')return {game,folder:dir,engine:found.engine,message:NOTES[found.engine],candidates:[],consoleCommands:[],drafts:0};
 try{
  const {research,draftOptions}=require('./unity-research.cjs');let inputs;
  if(liveText){const m=require('./unity-live-classes.cjs').model(liveText);m.source=liveText.length;if(m.typeCount<20)throw Error('The running game listed too few classes to research');inputs=[...new Set(m.types.map(x=>x.assembly))].map(name=>({name,buffer:Buffer.alloc(0)}));inputs.model=m}
  else{const st=fs.statSync(assembly);if(st.size>64*1024*1024)throw Error('The game code file is too large to scan');inputs=require('./unity-assemblies.cjs').loadAssemblies(assembly);if(!inputs.length)throw Error('No game assemblies found to research');}
  const t0=Date.now(),result=research(inputs.model||inputs),ms=Date.now()-t0,drafts=draftOptions(result);const wide=result.wide||[];delete result.wide;const actions=result.actions||[];delete result.actions;result.assemblies=inputs.map(a=>({name:a.name,bytes:a.buffer.length}));
  const saved=path.join(outDir,game.replace(/[^\w.-]+/g,'_')+'.json');
  fs.mkdirSync(outDir,{recursive:true});
  fs.writeFileSync(saved,JSON.stringify({game,folder:dir,engine:found.engine,scannedAt:new Date().toISOString(),...result,engineDetail:found.engine,reader,draftOptions:drafts},null,2));
  return {game,folder:dir,engine:found.engine,ms,reader,assemblies:result.assemblies,stats:result.stats,candidates:result.candidates,consoleCommands:result.consoleCommands,flagEnums:result.flagEnums,drafts:drafts.length,saved,wide,actions,
   message:`${found.engine==='unity-il2cpp'?'Unity IL2CPP game read through '+reader.name+(reader.metadataVersion?' (metadata '+reader.metadataVersion+')':'')+'. ':''}Scanned ${inputs.length} game assemblies (${result.stats.types} classes) in ${ms} ms: ${result.candidates.length} candidates, ${drafts.length} draft cheats, ${result.consoleCommands.length} console commands.`};
 }finally{if(cleanup)try{fs.rmSync(cleanup,{recursive:true,force:true})}catch{}}
}
module.exports={detect,researchFolder,dumpIl2cpp,NeedsDumper};
