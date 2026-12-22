'use strict';
// Builds every engine helper into trainer-runtime/. Usage: node scripts/build-all.cjs [name ...]   (no names = everything)
const path = require('node:path'), fs = require('node:fs'), { spawnSync } = require('node:child_process');
const STEPS = {
  unity: 'build-unity-native.ps1', unreal: 'build-unreal-native.ps1', gamemaker: 'build-gamemaker-own.cjs', lua: 'build-lua-bridge.cjs', 'lua-mem': 'build-lua-mem.cjs',
  dotnet: 'build-dotnet-bridge.cjs', java: 'build-java-bridge.cjs', ruby: 'build-ruby-bridge.cjs', ags: 'build-ags-bridge.cjs', clickteam: 'build-clickteam.cjs', flash: 'build-flash-bridge.cjs',
  source: 'build-source-bridge.cjs', creation: 'build-creation-bridge.cjs', 're-engine': 'build-re-engine.cjs', 'portable-numeric': 'build-portable-numeric.cjs', scan: 'build-scan.cjs', macro: 'build-macro.cjs', 'screen-text': 'build-screen-text.cjs', 'ce-table': 'build-ce-table-runtime.cjs', 'ce-asm': 'build-ce-asm.cjs'
};
const names = process.argv.slice(2), failed = [];
for (const n of names) if (!STEPS[n]) { console.error('Unknown helper: ' + n + '. Choose from: ' + Object.keys(STEPS).join(', ')); process.exit(1); }
// these load their bridge with the injector that the Lua build makes
if (names.some(n => ['gamemaker', 'dotnet', 'ruby', 'ags'].includes(n)) && !names.includes('lua')) names.push('lua');
const noAsm = !names.length && !fs.existsSync(path.join(__dirname, '..', 'work/vendor/asmjit-c878-src'));
fs.mkdirSync(path.join(__dirname, '..', 'trainer-runtime'), { recursive: true });
for (const n of names.length ? names : Object.keys(STEPS)) {
  if (n === 'ce-asm' && noAsm) { console.log('== ce-asm: skipped (optional, see docs/BUILDING.md)'); continue; }
  const file = path.join(__dirname, STEPS[n]); console.log('== ' + n);
  const r = file.endsWith('.ps1') ? spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file], { stdio: 'inherit' }) : spawnSync(process.execPath, [file], { stdio: 'inherit' });
  if (r.status !== 0) failed.push(n);
}
console.log(failed.length ? 'Not built: ' + failed.join(', ') + ' (see docs/BUILDING.md; fine if you do not need them)' : 'Done.');
process.exit(failed.length ? 1 : 0);
