'use strict';
// Builds the first-party CE table runtime (native/ce-table/CeTableRuntime.cs) with the .NET Framework compiler.
// 64-bit, so it can read both 32-bit (WOW64) and 64-bit games. Writes a .sha256 next to it for the integrity check.
const fs = require('node:fs'), path = require('node:path'), { execFileSync } = require('node:child_process'), crypto = require('node:crypto');
const root = path.resolve(__dirname, '..'), file = path.join(root, 'trainer-runtime', 'CeTableRuntime.exe');
execFileSync(path.join(process.env.WINDIR, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'), ['/nologo', '/platform:x64', '/optimize+', '/r:System.Web.Extensions.dll', '/out:' + file, path.join(root, 'native/ce-table/CeTableRuntime.cs')], { windowsHide: true, stdio: 'inherit' });
fs.writeFileSync(file + '.sha256', crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') + '\n');
console.log('Built first-party CE table runtime: ' + file);
