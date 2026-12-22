'use strict';
// Runs every test file. Usage: node test/run.cjs [part of a name]
const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process');
const files = fs.readdirSync(__dirname).filter(f => f.endsWith('.test.cjs') && f.includes(process.argv[2] || ''));
const have = f => fs.existsSync(path.join(__dirname, '..', f));
// Cheat Engine table tests need two extra builds (docs/BUILDING.md)
const NEEDS = { 'ce-import': 1, 'ce-repair': 1, 'ce-table-cave': 1, 'ce-table-patch': 1 };
const tables = have('trainer-runtime/CeAsm.exe') && have('work/ce-table-fixture/CeTableFixture64.exe');
const python = ['python3', 'python', 'py'].find(c => { const r = spawnSync(c, ['--version'], { encoding: 'utf8' }); return r.status === 0 && /Python 3/.test(r.stdout + r.stderr); });
if (python) process.env.CHEESEDIGG_PYTHON = python;
let failed = 0, skipped = 0;
for (const f of files) {
  if (NEEDS[f.replace('.test.cjs', '')] && !tables) { skipped++; console.log('SKIP ' + f + ' (needs ce-asm and the test program, see docs/BUILDING.md)'); continue; }
  if (f === 'renpy-generic.test.cjs' && !python) { skipped++; console.log('SKIP ' + f + ' (needs Python 3)'); continue; }
  const r = spawnSync(process.execPath, [path.join(__dirname, f)], { encoding: 'utf8', timeout: 180000 });
  console.log((r.status === 0 ? 'PASS ' : 'FAIL ') + f);
  if (r.status !== 0) { failed++; console.log(String(r.stdout + r.stderr).trim().split('\n').slice(-15).join('\n')); }
}
console.log(`${files.length - failed - skipped} of ${files.length} passed` + (skipped ? `, ${skipped} skipped` : ''));
process.exit(failed ? 1 : 0);
