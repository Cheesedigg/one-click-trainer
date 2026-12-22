'use strict';
// Builds the CheeseDigg bridge for Adventure Game Studio games (native/ags/CheeseDiggAgs.cpp) for 32- and 64-bit games
// into trainer-runtime/ags/<x86|x64>/CheeseDiggAgs-<hash>.dll; current.txt names it with its SHA-256.
// The DLL name changes with every build because a running game keeps the one it loaded. Needs MSVC (Visual Studio C++ tools).
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const root=path.join(__dirname,'..'),src=path.join(root,'native','ags','CheeseDiggAgs.cpp'),work=path.join(root,'work','ags-bridge');
const vs=require('./toolchain.cjs').find('vs');
for(const [arch,bat] of [['x86','vcvars32.bat'],['x64','vcvars64.bat']]){
 const out=path.join(work,arch);fs.mkdirSync(out,{recursive:true});
 const cmd=`call "${path.join(vs,'VC','Auxiliary','Build',bat)}" >nul && cd /d "${out}" && cl /nologo /LD /EHsc /std:c++17 /O2 /MT /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS "${src}" /Fe:CheeseDiggAgs.dll`;
 execFileSync('cmd.exe',['/d','/s','/c',cmd],{stdio:'inherit',windowsVerbatimArguments:true});
 const data=fs.readFileSync(path.join(out,'CheeseDiggAgs.dll')),sha=crypto.createHash('sha256').update(data).digest('hex'),name='CheeseDiggAgs-'+sha.slice(0,8)+'.dll';
 const dest=path.join(root,'trainer-runtime','ags',arch);fs.mkdirSync(dest,{recursive:true});
 for(const f of fs.readdirSync(dest))if(/^CheeseDiggAgs-[0-9a-f]{8}\.dll$/.test(f)&&f!==name)try{fs.unlinkSync(path.join(dest,f))}catch{console.log('  (kept '+f+': a running game still uses it)')}
 if(!fs.existsSync(path.join(dest,name)))fs.writeFileSync(path.join(dest,name),data);
 fs.writeFileSync(path.join(dest,'current.txt'),name+' '+sha+'\n');
 console.log('Built trainer-runtime/ags/'+arch+'/'+name);
}
