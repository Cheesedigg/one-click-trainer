'use strict';
// Builds native/source/SourceBridge.cs -> trainer-runtime/source/SourceBridge.exe (+ .sha256) with the Windows .NET Framework csc.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..'), out = path.join(root, 'trainer-runtime', 'source'), exe = path.join(out, 'SourceBridge.exe');
fs.mkdirSync(out, { recursive: true });
execFileSync('C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe', ['/nologo', '/optimize+', '/platform:x64', '/target:exe', '/out:' + exe, path.join(root, 'native', 'source', 'SourceBridge.cs')], { stdio: 'inherit' });
fs.writeFileSync(exe + '.sha256', crypto.createHash('sha256').update(fs.readFileSync(exe)).digest('hex') + '\n');
console.log('built', exe);
