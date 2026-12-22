'use strict';
// 0.10.725 Builds CheeseDigg's OWN 64-bit GameMaker bridge (first-party code only: native/gamemaker/legacy-plugin/CheeseDiggLegacy.cpp
// with native/gamemaker/own/own-shim.hpp, no third-party toolkit) into trainer-runtime/gamemaker/own/x64/CheeseDiggGM-<hash>.dll.
// current.txt names the DLL and its SHA-256; the app checks that hash before loading it into a game. Each build has its own file
// name because a running game keeps the DLL it loaded. Needs MSVC (Visual Studio C++ tools).
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const root=path.join(__dirname,'..'),gm=path.join(root,'native','gamemaker');
execFileSync('cmd.exe',['/d','/s','/c','""'+path.join(gm,'build-own.cmd')+'""'],{stdio:'inherit',windowsVerbatimArguments:true});
const built=path.join(root,'work','gamemaker-own','x64','CheeseDiggGM.dll'),bytes=fs.readFileSync(built);
const sha=crypto.createHash('sha256').update(bytes).digest('hex'),name='CheeseDiggGM-'+sha.slice(0,8)+'.dll';
const dest=path.join(root,'trainer-runtime','gamemaker','own','x64');fs.mkdirSync(dest,{recursive:true});
for(const f of fs.readdirSync(dest))if(/^CheeseDiggGM-[0-9a-f]{8}\.dll$/.test(f)&&f!==name)try{fs.unlinkSync(path.join(dest,f))}catch{console.log('  (kept '+f+': a running game still uses it)')}
if(!fs.existsSync(path.join(dest,name)))fs.copyFileSync(built,path.join(dest,name));
fs.writeFileSync(path.join(dest,'current.txt'),name+' '+sha+'\n');
console.log('Built trainer-runtime/gamemaker/own/x64/'+name);
