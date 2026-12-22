'use strict';
// Builds the CheeseDigg Lua bridge (native/lua) for 64-bit and 32-bit games into trainer-runtime/lua/<x64|x86>:
// CheeseDiggLua.dll (bridge.lua built in) + CheeseDiggInject.exe. Needs MSVC (Visual Studio C++ tools).
// The DLL name carries a short hash of its contents, so a game that still has an older bridge loaded gets the new one.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const root=path.join(__dirname,'..'),src=path.join(root,'native','lua'),work=path.join(root,'work','lua-bridge');
const lua=fs.readFileSync(path.join(src,'bridge.lua'));
fs.mkdirSync(work,{recursive:true});
const bytes=[...lua].map(b=>'0x'+b.toString(16).padStart(2,'0'));const lines=[];for(let i=0;i<bytes.length;i+=24)lines.push(bytes.slice(i,i+24).join(','));
fs.writeFileSync(path.join(work,'bridge_lua.h'),'// generated from native/lua/bridge.lua by scripts/build-lua-bridge.cjs\nstatic const unsigned char kBridge[]={\n'+lines.join(',\n')+'\n};\nstatic const size_t kBridgeLen=sizeof(kBridge);\n'+
 /* each bridge.lua version lives under its own registry key, so a newer one loads even if an older one ran in this game */
 'static const char kBridgeKey[]="cheesedigg.bridge.'+crypto.createHash('sha256').update(lua).digest('hex').slice(0,12)+'";\n');
const vs=require('./toolchain.cjs').find('vs');
const hash=crypto.createHash('sha256').update(lua).update(fs.readFileSync(path.join(src,'CheeseDiggLua.cpp'))).digest('hex').slice(0,8);
const dllName='CheeseDiggLua-'+hash+'.dll';
for(const [arch,bat] of [['x64','vcvars64.bat'],['x86','vcvars32.bat']]){
 const out=path.join(work,arch);fs.mkdirSync(out,{recursive:true});
 const cmd=`call "${path.join(vs,'VC','Auxiliary','Build',bat)}" >nul && cd /d "${out}" && `+
  `cl /nologo /LD /EHsc /std:c++17 /O2 /MT /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS /I"${work}" "${path.join(src,'CheeseDiggLua.cpp')}" /Fe:${dllName} /link ws2_32.lib user32.lib && `+
  `cl /nologo /EHsc /std:c++17 /O2 /MT /DUNICODE /D_UNICODE "${path.join(src,'CheeseDiggInject.cpp')}" /Fe:CheeseDiggInject.exe`;
 execFileSync('cmd.exe',['/d','/s','/c',cmd],{stdio:'inherit',windowsVerbatimArguments:true});
 const dest=path.join(root,'trainer-runtime','lua',arch);fs.mkdirSync(dest,{recursive:true});
 for(const f of fs.readdirSync(dest))if(/^CheeseDiggLua(-[0-9a-f]{8})?\.dll$/.test(f)&&f!==dllName)try{fs.unlinkSync(path.join(dest,f))}catch{console.log('  (kept '+f+': a running game still uses it)')}
 const same=(a,b)=>{try{return fs.readFileSync(a).equals(fs.readFileSync(b))}catch{return false}};
 // same name = same source (the name is a hash of it); a running game may hold that file open
 if(!fs.existsSync(path.join(dest,dllName)))fs.copyFileSync(path.join(out,dllName),path.join(dest,dllName));
 if(!same(path.join(out,'CheeseDiggInject.exe'),path.join(dest,'CheeseDiggInject.exe')))fs.copyFileSync(path.join(out,'CheeseDiggInject.exe'),path.join(dest,'CheeseDiggInject.exe'));
 console.log('Built trainer-runtime/lua/'+arch+'/'+dllName+' + CheeseDiggInject.exe');
}
// the app loads the DLL named here (older ones may still sit next to it while a running game uses them)
fs.writeFileSync(path.join(root,'trainer-runtime','lua','current.txt'),dllName+'\n');
