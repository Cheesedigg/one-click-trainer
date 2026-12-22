'use strict';
// Builds native/re-engine/ReEngineBridge.cs -> trainer-runtime/re-engine/ReEngineBridge.exe (+ .sha256) with the Windows .NET Framework csc.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..'), out = path.join(root, 'trainer-runtime', 're-engine'), exe = path.join(out, 'ReEngineBridge.exe');
fs.mkdirSync(out, { recursive: true });
execFileSync('C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe', ['/nologo', '/optimize+', '/platform:x64', '/target:exe', '/r:System.Core.dll', '/r:System.Web.Extensions.dll', '/out:' + exe, path.join(root, 'native', 're-engine', 'ReEngineBridge.cs')], { stdio: 'inherit' });
fs.writeFileSync(exe + '.sha256', crypto.createHash('sha256').update(fs.readFileSync(exe)).digest('hex') + '\n');
console.log('built', exe);
