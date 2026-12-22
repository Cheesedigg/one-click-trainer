'use strict';
// 0.10.726 Builds the CheeseDigg bridge for RPG Maker XP / VX / VX Ace games (native/ruby: CheeseDiggRuby.cpp + bridge.rb built in)
// into trainer-runtime/ruby/x86/CheeseDiggRuby-<hash>.dll; current.txt names it with its SHA-256. RGSS games are always 32-bit.
// The DLL name changes with every build because a running game keeps the one it loaded. Needs MSVC (Visual Studio C++ tools).
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const root=path.join(__dirname,'..'),src=path.join(root,'native','ruby'),work=path.join(root,'work','ruby-bridge');
fs.mkdirSync(work,{recursive:true});
const rb=fs.readFileSync(path.join(src,'bridge.rb'));
const bytes=[...rb].map(b=>'0x'+b.toString(16).padStart(2,'0'));const lines=[];for(let i=0;i<bytes.length;i+=24)lines.push(bytes.slice(i,i+24).join(','));
fs.writeFileSync(path.join(work,'bridge_rb.h'),'// generated from native/ruby/bridge.rb by scripts/build-ruby-bridge.cjs\nstatic const unsigned char kBridge[]={\n'+lines.join(',\n')+'\n};\nstatic const size_t kBridgeLen=sizeof(kBridge);\n');
const vs=require('./toolchain.cjs').find('vs');
const out=path.join(work,'x86');fs.mkdirSync(out,{recursive:true});
const cmd=`call "${path.join(vs,'VC','Auxiliary','Build','vcvars32.bat')}" >nul && cd /d "${out}" && `+
 `cl /nologo /LD /EHsc /std:c++17 /O2 /MT /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS /I"${work}" "${path.join(src,'CheeseDiggRuby.cpp')}" /Fe:CheeseDiggRuby.dll`;
execFileSync('cmd.exe',['/d','/s','/c',cmd],{stdio:'inherit',windowsVerbatimArguments:true});
const data=fs.readFileSync(path.join(out,'CheeseDiggRuby.dll')),sha=crypto.createHash('sha256').update(data).digest('hex'),name='CheeseDiggRuby-'+sha.slice(0,8)+'.dll';
const dest=path.join(root,'trainer-runtime','ruby','x86');fs.mkdirSync(dest,{recursive:true});
for(const f of fs.readdirSync(dest))if(/^CheeseDiggRuby-[0-9a-f]{8}\.dll$/.test(f)&&f!==name)try{fs.unlinkSync(path.join(dest,f))}catch{console.log('  (kept '+f+': a running game still uses it)')}
if(!fs.existsSync(path.join(dest,name)))fs.writeFileSync(path.join(dest,name),data);
fs.writeFileSync(path.join(dest,'current.txt'),name+' '+sha+'\n');
console.log('Built trainer-runtime/ruby/x86/'+name);
