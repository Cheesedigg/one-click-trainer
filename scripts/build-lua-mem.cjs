// Builds the built-in Lua trainer helper (first-party): native/lua-mem/CheeseDiggLuaMem.cs -> trainer-runtime/lua/CheeseDiggLuaMem.exe
// node scripts/build-lua-mem.cjs
const { execFileSync } = require('node:child_process'), path = require('node:path'), fs = require('node:fs'), crypto = require('node:crypto');
const root = path.join(__dirname, '..'), src = path.join(root, 'native', 'lua-mem', 'CheeseDiggLuaMem.cs'), out = path.join(root, 'trainer-runtime', 'lua', 'CheeseDiggLuaMem.exe');
const csc = 'C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe';
fs.mkdirSync(path.dirname(out), { recursive: true });
execFileSync(csc, ['/nologo', '/optimize+', '/platform:x64', '/target:winexe', '/r:System.Core.dll', '/out:' + out, src], { stdio: 'inherit' });
fs.writeFileSync(out + '.sha256', crypto.createHash('sha256').update(fs.readFileSync(out)).digest('hex'));
console.log('Built ' + out + ' (' + fs.statSync(out).size + ' bytes)');
