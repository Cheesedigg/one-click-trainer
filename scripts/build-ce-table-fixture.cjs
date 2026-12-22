'use strict';
// Builds the 64-bit and 32-bit CE table test processes (work/ce-table-fixture/CeTableFixture64.exe / CeTableFixture32.exe).
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const root = path.resolve(__dirname, '..'), out = path.join(root, 'work/ce-table-fixture'); fs.mkdirSync(out, { recursive: true });
const { find } = require('./toolchain.cjs'), MSVC = find('msvc') + '/bin/Hostx64/', KITS = find('sdkLib') + '/um/';
for (const [arch, bits] of [['x64', 64], ['x86', 32]]) {
  const INC = find('sdkInclude') + '/', VCINC = find('msvc') + '/include';
  execFileSync(MSVC + arch + '/cl.exe', ['/nologo', '/GS-', '/Od', '/I' + INC + 'um', '/I' + INC + 'shared', '/I' + INC + 'ucrt', '/I' + VCINC, '/Fo' + path.join(out, 'fixture' + bits + '.obj'), path.join(root, 'test/fixtures/CeTableFixture.cpp'), '/link', '/NODEFAULTLIB', '/ENTRY:mainCRTStartup', '/SUBSYSTEM:CONSOLE', '/LIBPATH:' + KITS + arch, 'kernel32.lib', '/OUT:' + path.join(out, 'CeTableFixture' + bits + '.exe')], { windowsHide: true, stdio: 'inherit' });
}
console.log('Built CE table fixtures in ' + out);
