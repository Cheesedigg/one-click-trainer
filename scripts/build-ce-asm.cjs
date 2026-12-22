'use strict';
// Builds trainer-runtime/CeAsm.exe (native/ce-asm/CeAsm.cpp) with MSVC x64, statically linked with AsmJit + AsmTK
// (zlib license; sources: asmjit commit c87860217e43 in work/vendor/asmjit-c878-src, matching asmtk master in asmtk-src). Copies both licenses next to it and writes
// a .sha256 for the runtime's integrity check.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const JIT = path.join(root, 'work/vendor/asmjit-c878-src/asmjit-c87860217e43'), TK = path.join(root, 'work/vendor/asmtk-src/asmtk-master');
const { find } = require('./toolchain.cjs'), MSVC = find('msvc') + '/', KITS_INC = find('sdkInclude') + '/', KITS_LIB = find('sdkLib') + '/';
if (!fs.existsSync(JIT) || !fs.existsSync(TK)) { console.error('Put the AsmJit and AsmTK sources in work/vendor first (see docs/BUILDING.md).'); process.exit(1); }
const obj = path.join(root, 'work/ce-asm-obj'); fs.mkdirSync(obj, { recursive: true });
const list = dir => fs.readdirSync(dir).filter(f => f.endsWith('.cpp') && !/_test\.cpp$/.test(f)).map(f => path.join(dir, f));
const sources = [...fs.readdirSync(path.join(JIT, 'asmjit'), { withFileTypes: true }).filter(d => d.isDirectory() && !/^(arm|a64|ujit)$/i.test(d.name)).flatMap(d => list(path.join(JIT, 'asmjit', d.name))), ...list(path.join(TK, 'src/asmtk')), path.join(root, 'native/ce-asm/CeAsm.cpp')];
const out = path.join(root, 'trainer-runtime/CeAsm.exe');
const env = { ...process.env, INCLUDE: [MSVC + 'include', KITS_INC + 'ucrt', KITS_INC + 'um', KITS_INC + 'shared'].join(';'), LIB: [MSVC + 'lib/x64', KITS_LIB + 'ucrt/x64', KITS_LIB + 'um/x64'].join(';') };
try { execFileSync(MSVC + 'bin/Hostx64/x64/cl.exe', ['/nologo', '/std:c++20', '/O2', '/EHsc', '/MT', '/GS', '/DASMJIT_STATIC', '/DASMTK_STATIC', '/DASMJIT_NO_AARCH64', '/DASMJIT_NO_COMPILER', '/DASMJIT_NO_UJIT', '/DASMJIT_NO_JIT', '/DNDEBUG',
  '/I' + JIT, '/I' + path.join(TK, 'src'), '/Fo' + obj + path.sep, ...sources, '/link', '/OUT:' + out, '/SUBSYSTEM:CONSOLE'], { cwd: obj, env, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 << 20 }); } catch (e) { console.error(String(e.stdout || '').split('\n').filter(l => /error|fatal/i.test(l)).slice(0, 25).join('\n')); process.exit(1); }
fs.writeFileSync(out + '.sha256', crypto.createHash('sha256').update(fs.readFileSync(out)).digest('hex') + '\n');
const lic = path.join(root, 'trainer-runtime/licenses'); fs.mkdirSync(lic, { recursive: true });
fs.copyFileSync(path.join(JIT, 'LICENSE.md'), path.join(lic, 'asmjit-LICENSE.md'));
fs.copyFileSync(path.join(TK, 'LICENSE.md'), path.join(lic, 'asmtk-LICENSE.md'));
console.log('Built CeAsm.exe (' + fs.statSync(out).size + ' bytes): ' + out);
