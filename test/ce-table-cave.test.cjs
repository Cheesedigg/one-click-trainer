'use strict';
// 0.10.532 live test: Cheat Engine code-cave scripts against the controlled 64-bit and 32-bit test processes
// (work/ce-table-fixture). The script reserves memory near the game code, puts its own instructions there (set ammo to
// 123456 instead of spending 7), and replaces the game instruction with a jump into it. Checks: parser output, blocked
// instructions and unknown names refused, the cave actually runs, exact restore, re-enable, restore on detach.
const assert = require('node:assert/strict'), path = require('node:path'), { spawn } = require('node:child_process');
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
  return new Promise((res, rej) => { const p = spawn(exe, [], { windowsHide: true }); let out = ''; p.stdout.on('data', d => { out += d; const m = /ammo=([0-9a-f]+) mana=([0-9a-f]+)/.exec(out); if (m) res({ p, exe, ammo: parseInt(m[1], 16) }); }); p.on('error', rej); setTimeout(() => rej(Error('fixture did not start')), 8000); });
}
// 64-bit: sub eax,7 (3 bytes) + mov rcx,[rsp+8] (5) are replaced by jmp newmem + nop 3; 32-bit: sub ecx,7 + mov edx,[ebp+8]
const CAVE = {
  64: { aob: '83 E8 07 48 8B 4C 24 08 89 01', set: 'mov eax,#123456', keep: 'mov rcx,[rsp+08]', nops: 3, orig: '83 E8 07 48 8B 4C 24 08', store: 'mov [saved],rcx' },
  32: { aob: '83 E9 07 8B 55 08 89 0A', set: 'mov ecx,#123456', keep: 'mov edx,[ebp+08]', nops: 1, orig: '83 E9 07 8B 55 08', store: 'mov [saved],edx' }
};
const entry = (id, name, type, body) => `<CheatEntry><ID>${id}</ID><Description>"${name}"</Description><VariableType>${type}</VariableType>${body}</CheatEntry>`;
const script = s => `<AssemblerScript>${s.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</AssemblerScript>`;

async function suite(bits) {
  const f = await fixture(bits), mod = path.basename(f.exe), C = CAVE[bits], rt = runtime();
  const caveScript = `[ENABLE]\naobscanmodule(INJ,${mod},${C.aob})\nalloc(newmem,$1000,INJ)\nalloc(saved,8)\nlabel(code)\nlabel(return)\nregistersymbol(saved)\n\nnewmem:\n  ${C.set}\n  ${C.store}  // keep a pointer like real tables do\ncode:\n  ${C.keep}\n  jmp return\n\nINJ:\n  jmp newmem\n  nop ${C.nops}\nreturn:\nregistersymbol(INJ)\n\n[DISABLE]\nINJ:\n  db ${C.orig}\nunregistersymbol(INJ)\ndealloc(newmem)\ndealloc(saved)`;
  const ct = `<?xml version="1.0"?><CheatTable CheatEngineTableVersion="45"><CheatEntries>
${entry(1, 'Ammo', '4 Bytes', `<Address>${mod}+${f.ammo.toString(16)}</Address>`)}
${entry(2, 'Ammo cave', 'Auto Assembler Script', script(caveScript))}
${entry(3, 'System call', 'Auto Assembler Script', script(caveScript.replace(C.set, 'syscall')))}
${entry(4, 'Unknown name', 'Auto Assembler Script', script(caveScript.replace(C.set, 'call MessageBoxA')))}
${entry(5, 'No original bytes', 'Auto Assembler Script', script(caveScript.replace(`INJ:\n  db ${C.orig}\n`, '')))}
</CheatEntries></CheatTable>`;
  const table = parse(ct, { fileName: 'fixture.ct' });
  const by = n => table.entries.find(e => e.name === n);
  assert.equal(by('Ammo cave').type, 'program', JSON.stringify(by('Ammo cave').reason));
  // 0.10.541: the one amount in the script (#123456) is adjustable
  const tun = by('Ammo cave').aa.program.tunable;
  assert.deepEqual({ type: tun.type, default: tun.default, min: tun.min }, { type: 'int', default: 123456, min: 1 }); assert.ok(tun.max >= 1234560);
  assert.ok(JSON.stringify(by('Ammo cave').aa.program.chunks).includes('{{__cdvalue__}}'), 'the amount is a placeholder in the script');
  assert.match(by('System call').reason, /never allows/);
  assert.match(by('Unknown name').reason, /cannot find/);
  assert.match(by('No original bytes').reason, /unsafe/);
  const opts = table.entries.filter(e => e.supported).map(e => e.type === 'program'
    ? { id: e.id, implementation: 'ce-table-v1', type: 'number', ce: { type: 'program', program: e.aa.program } }
    : { id: e.id, implementation: 'ce-table-v1', type: 'number', min: -2147483648, max: 2147483647, ce: { type: e.type, base: e.base, offsets: e.offsets } });
  const slots = opts.map(slotFor); assert.ok(slots.every(Boolean), 'adapter accepts every slot');
  try {
    let r = await rt.call('attach', { executable: f.exe, sha256: '', slots }); assert.equal(r.ok, true, r.error);
    const ammo = async () => (await rt.call('status')).data.values[by('Ammo').id];
    const a1 = await ammo(); await sleep(400); assert.ok(await ammo() < a1, 'ammo is spent before');
    for (let round = 0; round < 2; round++) {   // second round reuses the reserved memory
      r = await rt.call('control', { id: by('Ammo cave').id, enabled: true, value: 123456 }); assert.equal(r.ok, true, 'cave on: ' + r.error);
      await sleep(300); assert.equal(await ammo(), 123456, 'the cave code runs: ammo is set to 123456');
      // change the amount while it is on: the script is rebuilt with the new number
      r = await rt.call('control', { id: by('Ammo cave').id, enabled: true, value: 777 }); assert.equal(r.ok, true, 'new amount: ' + r.error);
      await sleep(300); assert.equal(await ammo(), 777, 'the new amount is used');
      assert.equal(r.data.values[by('Ammo cave').id], 777); assert.equal(r.data.controls[by('Ammo cave').id].value, 777);
      r = await rt.call('control', { id: by('Ammo cave').id, enabled: true, value: 1e12 }); assert.equal(r.ok, false, 'an amount outside the range is refused');
      await sleep(200); assert.equal(await ammo(), 777, 'a refused amount changes nothing');
      r = await rt.call('control', { id: by('Ammo cave').id, enabled: false }); assert.equal(r.ok, true, r.error);
      assert.equal(r.data.restorationReceipts[by('Ammo cave').id].verified, true, 'original code restored');
      const b1 = await ammo(); await sleep(400); assert.ok(await ammo() < b1, 'game spends ammo again');
    }
    r = await rt.call('control', { id: by('Ammo cave').id, enabled: true, value: 5000 }); assert.equal(r.ok, true, r.error);
    r = await rt.call('detach'); assert.equal(r.ok, true, r.error);
    await sleep(200);
    r = await rt.call('attach', { executable: f.exe, sha256: '', slots }); assert.equal(r.ok, true, r.error);
    const c1 = await ammo(); await sleep(400); assert.ok(await ammo() < c1, 'detach put the original code back');
    console.log('PASS ' + bits + '-bit code cave: assembled, runs, exact restore, reuse, adjustable amount (set, change while on, range), restore on detach, blocked instructions/names/unsafe refused');
  } finally { await rt.end(); try { f.p.kill(); } catch {} }
}
(async () => { await suite(64); await suite(32); })().catch(e => { console.error(e); process.exit(1); });
