'use strict';
// Builds native/creation/CreationBridge.cs -> trainer-runtime/creation/CreationBridge.exe (+ .sha256) with the Windows .NET Framework csc.
// It uses Windows' built-in text recognition (Windows.Media.Ocr), so it references the Windows SDK metadata and the .NET facades.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..'), out = path.join(root, 'trainer-runtime', 'creation'), exe = path.join(out, 'CreationBridge.exe');
const fw = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319';
const refRoot = 'C:\\Program Files (x86)\\Reference Assemblies\\Microsoft\\Framework\\.NETFramework';
const facades = ['v4.8.1', 'v4.8', 'v4.7.2', 'v4.7.1', 'v4.6.2'].map(v => path.join(refRoot, v, 'Facades')).find(d => fs.existsSync(path.join(d, 'System.Runtime.dll')));
const kits = 'C:\\Program Files (x86)\\Windows Kits\\10\\UnionMetadata';
const winmd = fs.readdirSync(kits).filter(n => /^10\./.test(n)).sort().reverse().map(n => path.join(kits, n, 'Windows.winmd')).find(f => fs.existsSync(f));
if (!facades || !winmd) throw Error('Needs the .NET Framework 4.7+ reference assemblies and the Windows 10 SDK');
fs.mkdirSync(out, { recursive: true });
// 0.10.758: the game-thread runner for Fallout 4's console (no C runtime, like UnrealGameThread.dll)
const cl = path.join(require('./toolchain.cjs').find('msvc'), 'bin', 'Hostx64', 'x64', 'cl.exe');
const sdkLib = path.join(require('./toolchain.cjs').find('sdkLib'), 'um', 'x64');
const work = path.join(root, 'work', 'creation-build'); fs.mkdirSync(work, { recursive: true });
const dll = path.join(out, 'CreationGameThread.dll');
execFileSync(cl, ['/nologo', '/LD', '/GS-', '/O1', '/Fo' + path.join(work, 'CreationGameThread.obj'), path.join(root, 'native', 'creation', 'CreationGameThread.cpp'), '/link', '/NODEFAULTLIB', '/ENTRY:DllMain', '/LIBPATH:' + sdkLib, 'kernel32.lib', 'user32.lib', '/OUT:' + dll, '/IMPLIB:' + path.join(work, 'CreationGameThread.lib')], { stdio: 'inherit' });
fs.writeFileSync(dll + '.sha256', crypto.createHash('sha256').update(fs.readFileSync(dll)).digest('hex') + '\n');
execFileSync(path.join(fw, 'csc.exe'), ['/nologo', '/optimize+', '/unsafe', '/nowarn:1701', '/platform:x64', '/target:exe', '/out:' + exe, '/r:System.Drawing.dll', '/r:System.Core.dll',
  '/r:' + path.join(fw, 'System.Runtime.WindowsRuntime.dll'), ...['System.Runtime.dll', 'System.Threading.Tasks.dll', 'System.IO.dll', 'System.Runtime.InteropServices.WindowsRuntime.dll'].map(f => '/r:' + path.join(facades, f)),
  '/r:' + winmd, path.join(root, 'native', 'creation', 'CreationBridge.cs')], { stdio: 'inherit' });
fs.writeFileSync(exe + '.sha256', crypto.createHash('sha256').update(fs.readFileSync(exe)).digest('hex') + '\n');
console.log('built', exe);
