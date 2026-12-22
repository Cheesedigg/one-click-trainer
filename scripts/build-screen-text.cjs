'use strict';
// Builds native/CheeseDiggScreenText.cs -> trainer-runtime/CheeseDiggScreenText.exe (+ .sha256) with the Windows .NET Framework
// csc. It uses Windows' built-in text recognition (Windows.Media.Ocr): Windows SDK metadata + .NET facades (as the Creation bridge).
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..'), exe = path.join(root, 'trainer-runtime', 'CheeseDiggScreenText.exe');
const fw = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319';
const refRoot = 'C:\\Program Files (x86)\\Reference Assemblies\\Microsoft\\Framework\\.NETFramework';
const facades = ['v4.8.1', 'v4.8', 'v4.7.2', 'v4.7.1', 'v4.6.2'].map(v => path.join(refRoot, v, 'Facades')).find(d => fs.existsSync(path.join(d, 'System.Runtime.dll')));
const kits = 'C:\\Program Files (x86)\\Windows Kits\\10\\UnionMetadata';
const winmd = fs.readdirSync(kits).filter(n => /^10\./.test(n)).sort().reverse().map(n => path.join(kits, n, 'Windows.winmd')).find(f => fs.existsSync(f));
if (!facades || !winmd) throw Error('Needs the .NET Framework 4.7+ reference assemblies and the Windows 10 SDK');
execFileSync(path.join(fw, 'csc.exe'), ['/nologo', '/optimize+', '/nowarn:1701', '/platform:x64', '/target:exe', '/out:' + exe, '/r:System.Drawing.dll', '/r:System.Core.dll',
  '/r:' + path.join(fw, 'System.Runtime.WindowsRuntime.dll'), ...['System.Runtime.dll', 'System.Threading.Tasks.dll', 'System.IO.dll', 'System.Runtime.InteropServices.WindowsRuntime.dll'].map(f => '/r:' + path.join(facades, f)),
  '/r:' + winmd, path.join(root, 'native', 'CheeseDiggScreenText.cs')], { stdio: 'inherit' });
fs.writeFileSync(exe + '.sha256', crypto.createHash('sha256').update(fs.readFileSync(exe)).digest('hex') + '\n');
console.log('built', exe);
