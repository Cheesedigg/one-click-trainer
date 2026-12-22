'use strict';
// Identify the engine player, never launch or attach to a process during discovery.
const fs=require('node:fs'),path=require('node:path');
const helper=name=>/unins|crash|launcher|redist|setup|battleye|easyanticheat|(?:^|[_-])BE(?:64)?\.exe$/i.test(name);
// Several programs next to each other (e.g. Brotato.exe + GodotWorkshopUtility.exe): pick the game itself when it's clear.
const sideTool=/workshop|utility|editor|config|settings|tool|server|dedicated|benchmark|report|modding|sdk|uploader|patcher|updater|helper|bootstrap|console|debug|vc_?redist|dxsetup|ue4prereq/i;
const squash=s=>String(s).toLowerCase().replace(/[^a-z0-9]/g,'');
function pickMain(root,exes){let files=[];try{files=fs.readdirSync(root)}catch{}const lower=new Set(files.map(f=>f.toLowerCase()));
 // 1. the program that has the game's data next to it (Godot .pck, GameMaker data.win is shared so not used here)
 const withPack=exes.filter(e=>lower.has(e.replace(/\.exe$/i,'.pck').toLowerCase()));if(withPack.length===1)return withPack[0];
 // 2. leave out side tools (workshop uploaders, editors, settings programs...)
 const games=exes.filter(e=>!sideTool.test(e));if(games.length===1)return games[0];
 // 3. the program named like the game folder
 const folder=squash(path.basename(root)),named=(games.length?games:exes).filter(e=>{const n=squash(e.replace(/\.exe$/i,''));return n&&(n===folder||folder.startsWith(n)||n.startsWith(folder))});if(named.length===1)return named[0];
 return null}
function selectExecutable(folder,{executable}={}){
 const root=fs.realpathSync(folder);
 function file(relative){
  if(typeof relative!=='string'||!relative||/[\\:]/.test(relative)||relative.split('/').some(p=>!p||p==='.'||p==='..'))return null;
  const full=path.resolve(root,...relative.split('/'));
  try{const real=fs.realpathSync(full),rel=path.relative(root,real);if(rel.startsWith('..'+path.sep)||path.isAbsolute(rel)||!fs.statSync(real).isFile())return null;return relative;}catch{return null;}
 }
 if(executable!==undefined){if(!/\.exe$/i.test(executable)||helper(path.basename(executable))||!file(executable))throw Error('Choose the game executable inside its install folder, rather than a launcher or helper.');return executable;}
 const unity=[],shipping=[],queue=[{dir:root,depth:0}];let visited=0,incomplete=false;
 while(queue.length){if(++visited>250){incomplete=true;break;}const {dir,depth}=queue.shift();let entries;try{entries=fs.readdirSync(dir,{withFileTypes:true});}catch{incomplete=true;continue;}
  const names=new Map(entries.filter(e=>e.isFile()).map(e=>[e.name.toLowerCase(),e.name]));
  for(const e of entries){
   if(e.isDirectory()&&/_Data$/i.test(e.name)){const exe=names.get(e.name.replace(/_Data$/i,'').toLowerCase()+'.exe');if(exe&&!helper(exe)){const rel=path.relative(root,path.join(dir,exe)).split(path.sep).join('/');if(file(rel))unity.push(rel);}}
   if(e.isFile()&&/-(Win64|WinGDK)-Shipping\.exe$/i.test(e.name)&&!helper(e.name)){const rel=path.relative(root,path.join(dir,e.name)).split(path.sep).join('/');if(file(rel))shipping.push(rel);}
   if(e.isDirectory()&&!e.isSymbolicLink()&&!/_Data$/i.test(e.name)&&!/^Engine$|^node_modules$|^redist$|^BattlEye$|^EasyAntiCheat$/i.test(e.name)&&depth<4)queue.push({dir:path.join(dir,e.name),depth:depth+1});
  }
 }
 const matches=[...new Set([...unity,...shipping])];
 if(matches.length>1)throw Error('Multiple game executables found. Choose the game executable explicitly; launchers will not be guessed.');
 if(incomplete)throw Error('Executable discovery was incomplete. Choose the game executable explicitly.');
 if(matches.length===1)return matches[0];
 // Unreal projects that do not use the -Win64-Shipping name (e.g. MafiaTheOldCountry/Binaries/Win64/MafiaTheOldCountry.exe):
 // a top-level project folder with Content/Paks and exactly one non-helper exe in Binaries/Win64 (preferring the folder-named one).
 const unrealProject=[];for(const e of fs.readdirSync(root,{withFileTypes:true})){if(!e.isDirectory()||e.isSymbolicLink()||/^Engine$/i.test(e.name))continue;try{if(!fs.statSync(path.join(root,e.name,'Content','Paks')).isDirectory())continue;}catch{continue;}for(const plat of ['Win64','WinGDK']){let list;try{list=fs.readdirSync(path.join(root,e.name,'Binaries',plat),{withFileTypes:true}).filter(f=>f.isFile()&&/\.exe$/i.test(f.name)&&!helper(f.name)).map(f=>f.name);}catch{continue;}const named=list.filter(x=>x.toLowerCase().startsWith(e.name.toLowerCase()));for(const x of named.length===1?named:list.length===1?list:[]){const rel=[e.name,'Binaries',plat,x].join('/');if(file(rel))unrealProject.push(rel);}break;}}
 if(unrealProject.length>1)throw Error('Multiple game executables found. Choose the game executable explicitly; launchers will not be guessed.');
 if(unrealProject.length===1)return unrealProject[0];
 const exes=fs.readdirSync(root,{withFileTypes:true}).filter(e=>e.isFile()&&/\.exe$/i.test(e.name)&&!helper(e.name)&&file(e.name)).map(e=>e.name);
 if(exes.length>1){const pick=pickMain(root,exes);if(pick)return pick;throw Error('Multiple executables found. Choose the game executable explicitly.')}
 return exes[0]||null;
}
module.exports={selectExecutable,helper,pickMain};
