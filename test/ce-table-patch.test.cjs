'use strict';
// 0.10.530 live test: Cheat Engine script cheats (code patches) against the controlled 64-bit and 32-bit test processes
// (work/ce-table-fixture, build with scripts/build-ce-table-fixture.cjs). The fixture spends 7 "ammo" every 100 ms in its
// own function; the table's script NOPs that instruction. Checks: table parsing (supported + code cave refused), unique
// byte pattern, wrong game version refused, pattern not found, overlapping cheats refused, exact restore (also on detach).
const assert = require('node:assert/strict'), path = require('node:path'), { spawn } = require('node:child_process'), fs = require('node:fs');
const root = path.resolve(__dirname, '..'), { parse } = require('../engine/ce-table.cjs'), { slotFor } = require('../engine/ce-table-live.cjs');
const RUNTIME = path.join(root, 'trainer-runtime/CeTableRuntime.exe');
const sleep = ms => new Promise(r => setTimeout(r, ms));
function runtime() {
  const p = spawn(RUNTIME, [], { windowsHide: true }); let buf = '', waiters = [];
  p.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); const w = waiters.shift(); if (w) w(JSON.parse(line)); } });
  const call = (action, value) => new Promise(res => { waiters.push(res); p.stdin.write(JSON.stringify({ action, value }) + '\n'); });
  return { call, end: () => new Promise(res => { p.on('exit', res); p.stdin.end(); setTimeout(() => { try { p.kill(); } catch {} res(); }, 4000); }) };
}
function fixture(bits) {
  const exe = path.join(root, `work/ce-table-fixture/CeTableFixture${bits}.exe`);
  return new Promise((res, rej) => { const p = spawn(exe, [], { windowsHide: true }); let out = ''; p.stdout.on('data', d => { out += d; const m = /ammo=([0-9a-f]+) mana=([0-9a-f]+)/.exec(out); if (m) res({ p, exe, ammo: parseInt(m[1], 16), mana: parseInt(m[2], 16) }); }); p.on('error', rej); setTimeout(() => rej(Error('fixture did not start')), 8000); });
}
const PAT = { 64: { find: '83 E8 07 48 8B 4C 24 08 89 01', orig: '83 E8 07', heal: 'C', sub3: '83 E8 03', nib: '8x 00 83 E8 03 48 8B' }, 32: { find: '83 E9 07 8B 55 08 89 0A', orig: '83 E9 07', heal: '8', sub3: '83 E9 03', nib: '8x 08 83 E9 03 8B 55' } };
const entry = (id, name, type, body) => `<CheatEntry><ID>${id}</ID><Description>"${name}"</Description><VariableType>${type}</VariableType>${body}</CheatEntry>`;
const script = s => `<AssemblerScript>${s.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</AssemblerScript>`;

async function suite(bits) {
  const f = await fixture(bits), mod = path.basename(f.exe), bare = path.basename(f.exe, '.exe'), P = PAT[bits], rt = runtime();
  const ct = `<?xml version="1.0"?><CheatTable CheatEngineTableVersion="45"><CheatEntries>
${entry(1, 'Ammo', '4 Bytes', `<Address>${mod}+${f.ammo.toString(16)}</Address>`)}
${entry(2, 'Infinite ammo', 'Auto Assembler Script', script(`[ENABLE]\naobscanmodule(INJECT,${mod},${P.find}) // spend\nregistersymbol(INJECT)\nINJECT:\n  nop 3\n[DISABLE]\nINJECT:\n  db ${P.orig}\nunregistersymbol(INJECT)`))}
${entry(3, 'Wrong version', 'Auto Assembler Script', script(`[ENABLE]\naobscanmodule(X,${mod},${P.find})\nX+1:\n  db 90\n[DISABLE]\nX+1:\n  db 00`))}
${entry(4, 'Not found', 'Auto Assembler Script', script(`[ENABLE]\naobscanmodule(Y,${mod},DE AD BE EF 11 22)\nY:\n  db 90\n[DISABLE]\nY:\n  db DE`))}
${entry(5, 'Overlap', 'Auto Assembler Script', script(`[ENABLE]\naobscanmodule(Z,${mod},${P.find})\nZ:\n  db 90 90 90\n[DISABLE]\nZ:\n  db ${P.orig}`))}
${entry(7, 'Mana', '4 Bytes', `<Address>${mod}+${f.mana.toString(16)}</Address>`)}
${entry(8, 'Mana by name', 'Auto Assembler Script', script(`[ENABLE]\n${bare}.GAME::Character::Heal+${P.heal}:\n  nop 3\n[DISABLE]\n${bare}.GAME::Character::Heal+${P.heal}:\n  db ${P.sub3}`))}
${entry(9, 'Mana by region', 'Auto Assembler Script', script(`[ENABLE]\naobscanregion(M,${bare}.GAME::Character::Heal,${bare}.GAME::Character::Heal+1F,${P.sub3})\nM:\n  nop 3\n[DISABLE]\nM:\n  db ${P.sub3}`))}
${entry(10, 'Mana by half-byte pattern', 'Auto Assembler Script', script(`[ENABLE]\naobscanmodule(N,${mod},${P.nib.replace(/ /g, '')})\nN+2:\n  nop 3\n[DISABLE]\nN+2:\n  db ${P.sub3}`))}
${entry(11, 'Missing function', 'Auto Assembler Script', script(`[ENABLE]\nGAME::Character::Nope+2:\n  db 90\n[DISABLE]\nGAME::Character::Nope+2:\n  db 00`))}
${entry(6, 'Code cave', 'Auto Assembler Script', script(`[ENABLE]\nalloc(newmem,64)\nnewmem:\n  mov eax,1\n[DISABLE]\ndealloc(newmem)`))}
</CheatEntries></CheatTable>`;
  const table = parse(ct, { fileName: 'fixture.ct' });
  assert.equal(table.supported, 10, JSON.stringify(table.entries.filter(e => !e.supported).map(e => e.name + ': ' + e.reason))); assert.equal(table.unsupported, 1);
  assert.match(table.entries.find(e => e.name === 'Code cave').reason, /code cave|does not change anything/i); // a cave that never jumps in changes nothing (real caves: test-ce-table-cave.cjs)
  const opts = table.entries.filter(e => e.supported).map(e => e.type === 'patch'
    ? { id: e.id, implementation: 'ce-table-v1', type: 'toggle', ce: { type: 'patch', patches: e.aa.patches } }
    : { id: e.id, implementation: 'ce-table-v1', type: 'number', min: -2147483648, max: 2147483647, ce: { type: e.type, base: e.base, offsets: e.offsets } });
  const slots = opts.map(slotFor); assert.ok(slots.every(Boolean), 'adapter accepts every slot');
  const id = n => table.entries.find(e => e.name === n).id;
  try {
    let r = await rt.call('attach', { executable: f.exe, sha256: '', slots });
    assert.equal(r.ok, true, r.error);
    const ammo = async () => (await rt.call('status')).data.values[id('Ammo')];
    const a1 = await ammo(); await sleep(450); const a2 = await ammo();
    assert.ok(a2 < a1, 'game spends ammo before the cheat');
    r = await rt.call('control', { id: id('Infinite ammo'), enabled: true });
    assert.equal(r.ok, true, r.error); assert.equal(r.data.values[id('Infinite ammo')], 1);
    await sleep(150); const b1 = await ammo(); await sleep(500); const b2 = await ammo();
    assert.equal(b2, b1, 'ammo stays the same while the code is patched');
    r = await rt.call('control', { id: id('Overlap'), enabled: true });
    assert.equal(r.ok, false); assert.match(r.error, /Another script cheat that is switched on/);
    r = await rt.call('control', { id: id('Infinite ammo'), enabled: false });
    assert.equal(r.ok, true, r.error); assert.equal(r.data.restorationReceipts[id('Infinite ammo')].verified, true);
    assert.equal(r.data.values[id('Infinite ammo')], 0);
    const c1 = await ammo(); await sleep(450); const c2 = await ammo();
    assert.ok(c2 < c1, 'original code is back: ammo is spent again');
    r = await rt.call('control', { id: id('Wrong version'), enabled: true });
    assert.equal(r.ok, false); assert.match(r.error, /different from what this table expects/);
    r = await rt.call('control', { id: id('Not found'), enabled: true });
    assert.equal(r.ok, false); assert.match(r.error, /not found/);
    // switched on when the trainer disconnects: the original code is put back
    r = await rt.call('control', { id: id('Infinite ammo'), enabled: true }); assert.equal(r.ok, true, r.error);
    r = await rt.call('detach'); assert.equal(r.ok, true, r.error);
    r = await rt.call('attach', { executable: f.exe, sha256: '', slots }); assert.equal(r.ok, true, r.error);
    const d1 = await ammo(); await sleep(450); const d2 = await ammo();
    assert.ok(d2 < d1, 'detach restored the original code');
    r = await rt.call('control', { id: id('Infinite ammo'), enabled: true }); assert.equal(r.ok, true, 'can switch on again after restore: ' + r.error);
    await rt.call('control', { id: id('Infinite ammo'), enabled: false });
    // function names the program publishes, a search inside one function, and half-byte wildcards
    const mana = async () => (await rt.call('status')).data.values[id('Mana')];
    for (const name of ['Mana by name', 'Mana by region', 'Mana by half-byte pattern']) {
      const m1 = await mana(); await sleep(450); assert.ok(await mana() < m1, name + ': mana is spent before');
      r = await rt.call('control', { id: id(name), enabled: true }); assert.equal(r.ok, true, name + ': ' + r.error);
      await sleep(150); const n1 = await mana(); await sleep(500); assert.equal(await mana(), n1, name + ': mana stays');
      r = await rt.call('control', { id: id(name), enabled: false }); assert.equal(r.data.restorationReceipts[id(name)].verified, true, name + ' restored');
    }
    r = await rt.call('control', { id: id('Missing function'), enabled: true });
    assert.equal(r.ok, false); assert.match(r.error, /function GAME::Character::Nope was not found/);
    console.log('PASS ' + bits + '-bit script cheat: patch, exact restore, wrong version, not found, overlap, restore on detach, function names, range search, half-byte wildcards');
  } finally { await rt.end(); try { f.p.kill(); } catch {} }
}
(async () => { await suite(64); await suite(32); })().catch(e => { console.error(e); process.exit(1); });
