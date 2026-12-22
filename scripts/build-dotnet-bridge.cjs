'use strict';
// Builds the CheeseDigg .NET bridge (native/dotnet/CheeseDiggNet.cs) for .NET 5+ games:
//   trainer-runtime/dotnet/CheeseDiggNet.dll (+ .sha256)
// Compiled with the SDK's own C# compiler against the .NET 6 shared framework, so the DLL loads in any .NET 6+ game.
const { execFileSync } = require('node:child_process'), fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const root = path.join(__dirname, '..');
const dotnet = 'C:\\Program Files\\dotnet';
const sdk = fs.readdirSync(path.join(dotnet, 'sdk')).filter(n => /^\d+\.\d+\.\d+$/.test(n)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
const csc = path.join(dotnet, 'sdk', sdk, 'Roslyn', 'bincore', 'csc.dll');
const fx = fs.readdirSync(path.join(dotnet, 'shared', 'Microsoft.NETCore.App')).filter(n => /^6\.0\.\d+$/.test(n)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
if (!fx) throw Error('The .NET 6 runtime is needed to build the bridge (references).');
const fxDir = path.join(dotnet, 'shared', 'Microsoft.NETCore.App', fx);
const refs = ['System.Private.CoreLib', 'System.Runtime', 'System.Collections', 'System.Net.Sockets', 'System.Net.Primitives', 'System.Threading', 'System.Threading.Thread', 'System.Diagnostics.Process', 'System.Runtime.Extensions', 'System.ComponentModel.Primitives', 'System.Linq']
  .map(n => '/reference:' + path.join(fxDir, n + '.dll'));
const outDir = path.join(root, 'trainer-runtime', 'dotnet');
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, 'CheeseDiggNet.dll');
execFileSync(path.join(dotnet, 'dotnet.exe'), ['exec', csc, '/nologo', '/noconfig', '/nostdlib+', '/target:library', '/optimize+', '/deterministic+', '/langversion:9', '/out:' + out, ...refs, path.join(root, 'native', 'dotnet', 'CheeseDiggNet.cs')], { stdio: 'inherit' });
const stamp = f => { const sha = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); fs.writeFileSync(f + '.sha256', sha); console.log('Built ' + f + ' (' + sha.slice(0, 12) + ')'); };
stamp(out);

// .NET Framework 4 games (Terraria...): the same bridge compiled for the Framework (C# 5 compiler that ships with Windows)
// plus a small native loader per bitness that starts it through the CLR hosting API.
const fxCsc = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
const fwDir = path.join(outDir, 'fx'); fs.mkdirSync(fwDir, { recursive: true });
const hash8 = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').slice(0, 8);
// Each build gets its own file name (a running game keeps the file it loaded locked); older unlocked copies are removed.
const tidy = (dir, re, keep) => { for (const n of fs.readdirSync(dir)) if (re.test(n) && !n.startsWith(keep)) try { fs.rmSync(path.join(dir, n)) } catch {} };
const fxTmp = path.join(work0(), 'CheeseDiggNet.dll');
function work0() { const w = path.join(root, 'work', 'dotnet-host'); fs.mkdirSync(w, { recursive: true }); return w; }
execFileSync(fxCsc, ['/nologo', '/target:library', '/optimize+', '/platform:anycpu', '/out:' + fxTmp, path.join(root, 'native', 'dotnet', 'CheeseDiggNet.cs')], { stdio: 'inherit' });
const fxName = 'CheeseDiggNet-' + hash8(fxTmp) + '.dll', fxOut = path.join(fwDir, fxName);
// compiled again under its own name: .NET Framework treats two builds with the same assembly name as one
if (!fs.existsSync(fxOut)) execFileSync(fxCsc, ['/nologo', '/target:library', '/optimize+', '/platform:anycpu', '/out:' + fxOut, path.join(root, 'native', 'dotnet', 'CheeseDiggNet.cs')], { stdio: 'inherit' });
fs.writeFileSync(path.join(fwDir, 'current.txt'), fxName); stamp(fxOut);
tidy(fwDir, /^CheeseDiggNet(-[0-9a-f]{8})?\.dll(\.sha256)?$/, fxName);
const vc = path.join(require('./toolchain.cjs').find('vs'), 'VC', 'Auxiliary', 'Build') + '\\';
const work = work0();
for (const [arch, bat] of [['x86', 'vcvars32.bat'], ['x64', 'vcvars64.bat']]) {
  const dir = path.join(outDir, arch); fs.mkdirSync(dir, { recursive: true });
  const tmpDll = path.join(work, 'CheeseDiggNetHost-' + arch + '.dll');
  const cmd = `call "${vc + bat}" >nul && cd /d "${work}" && cl /nologo /LD /O2 /MT /W3 "${path.join(root, 'native', 'dotnet', 'CheeseDiggNetHost.cpp')}" /Fe:"${tmpDll}" /link mscoree.lib user32.lib`;
  execFileSync('cmd.exe', ['/d', '/s', '/c', '"' + cmd + '"'], { stdio: 'inherit', windowsVerbatimArguments: true });
  const name = 'CheeseDiggNetHost-' + hash8(tmpDll) + '.dll', dll = path.join(dir, name);
  if (!fs.existsSync(dll)) fs.copyFileSync(tmpDll, dll);
  fs.writeFileSync(path.join(dir, 'current.txt'), name); stamp(dll);
  tidy(dir, /^CheeseDiggNetHost(-[0-9a-f]{8})?\.(dll|exp|lib)(\.sha256)?$/, name);
}
