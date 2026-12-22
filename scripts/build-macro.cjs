'use strict';
// Builds the first-party macros helper (native/CheeseDiggMacro.cs) with the .NET Framework compiler: trainer-runtime/CheeseDiggMacro.exe
const fs = require('node:fs'), path = require('node:path'), { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..'), file = path.join(root, 'trainer-runtime', 'CheeseDiggMacro.exe');
execFileSync(path.join(process.env.WINDIR, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'), ['/nologo', '/platform:x64', '/optimize+', '/out:' + file, path.join(root, 'native', 'CheeseDiggMacro.cs')], { stdio: 'inherit' });
console.log('Built ' + file + ' (' + fs.statSync(file).size + ' bytes)');
