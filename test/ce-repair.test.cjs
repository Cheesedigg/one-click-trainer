'use strict';
// 0.10.542 live test: auto-repair of a Cheat Engine cave script whose data field moved in a "game update".
// The test game (work/ce-table-fixture) has GAME::Player::CapRunSpeed reading the player's speed at +0x5018, with
// maxSpeed right after it (+0x501C). The table below was "made for the old version": it expects +0x4708 / +0x470C.
// Checks: the old table does not fit; the repair finds the one instruction in the named function, reads the new field
// offset from the game's code, shifts the script's nearby field references by the same amount; the repaired cheat
// fits, runs (sets maxSpeed at the NEW place, leaves speed alone), restores exactly; a script that also uses a
// far-away field is not repaired; a cheat whose instruction appears twice in the function is not repaired.
const assert = require('node:assert/strict'), path = require('node:path'), { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..'), { parse } = require('../engine/ce-table.cjs'), { slotFor, mergeHeld } = require('../engine/ce-table-live.cjs'), repair = require('../engine/ce-repair.cjs');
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
  return new Promise((res, rej) => { const p = spawn(exe, [], { windowsHide: true }); let out = ''; p.stdout.on('data', d => { out += d; const m = /player=([0-9a-f]+)/.exec(out); if (m) res({ p, exe, player: parseInt(m[1], 16) }); }); p.on('error', rej); setTimeout(() => rej(Error('fixture did not start')), 8000); });
}
const entry = (id, name, type, body) => `<CheatEntry><ID>${id}</ID><Description>"${name}"</Description><VariableType>${type}</VariableType>${body}</CheatEntry>`;
const script = s => `<AssemblerScript>${s.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</AssemblerScript>`;

async function suite(bits) {
  const f = await fixture(bits), mod = path.basename(f.exe), fn = mod.replace(/\.exe$/, '') + '.GAME::Player::CapRunSpeed', reg = bits === 64 ? 'rax' : 'eax', rt = runtime();
  // "old version" table: the field is expected at 4708, the script also sets its neighbour 470C (maxSpeed)
  const old = (extra = '') => `[ENABLE]\naobscanregion(INJ,${fn},${fn}+30,8B 80)\nalloc(newmem,$1000,INJ)\nalloc(spd_ptr,8)\nregistersymbol(spd_ptr)\nlabel(code)\nlabel(return)\n\nnewmem:\n  mov [spd_ptr],${reg}\n  mov [${reg}+0000470C],#4242\n${extra}code:\n  mov eax,[${reg}+00004708]\n  jmp return\n\nINJ:\n  jmp newmem\n  nop\nreturn:\n\n[DISABLE]\nINJ:\n  db 8B 80 08 47 00 00\n`;
  const ct = `<?xml version="1.0"?><CheatTable CheatEngineTableVersion="45"><CheatEntries>
${entry(1, 'Speed', '4 Bytes', `<Address>${mod}+${f.player.toString(16)}</Address><Offsets><Offset>5018</Offset></Offsets>`)}
${entry(2, 'Max speed', '4 Bytes', `<Address>${mod}+${f.player.toString(16)}</Address><Offsets><Offset>501C</Offset></Offsets>`)}
<CheatEntry><ID>3</ID><Description>"Super speed"</Description><VariableType>Auto Assembler Script</VariableType>${script(old())}<CheatEntries>
  <CheatEntry><ID>31</ID><Description>"Current speed"</Description><DropDownList ReadOnly="1">20:Default
135:Max Speed
250:Super Speed
1000:Super Speed x4
</DropDownList><LastState Value="135" RealAddress="1F248DD6F78"/><VariableType>4 Bytes</VariableType><Address>[spd_ptr]+4708</Address></CheatEntry>
</CheatEntries></CheatEntry>
${entry(4, 'Far field', 'Auto Assembler Script', script(old(`  mov [${reg}+00001200],#7\n`)))}
<CheatEntry><ID>5</ID><Description>"Unused code"</Description><VariableType>Auto Assembler Script</VariableType>${script(`[ENABLE]\naobscanregion(DEAD,${fn.replace('CapRunSpeed', 'CapAttackSpeed')},${fn.replace('CapRunSpeed', 'CapAttackSpeed')}+30,8B 80)\nalloc(deadmem,$1000,DEAD)\nalloc(dead_ptr,8)\nregistersymbol(dead_ptr)\nlabel(deadret)\ndeadmem:\n  mov [dead_ptr],${reg}\n  mov eax,[${reg}+00005018]\n  jmp deadret\nDEAD:\n  jmp deadmem\n  nop\ndeadret:\n[DISABLE]\nDEAD:\n  db 8B 80 18 50 00 00\n`)}<CheatEntries>
  <CheatEntry><ID>51</ID><Description>"Unused value"</Description><VariableType>4 Bytes</VariableType><Address>[dead_ptr]+5018</Address></CheatEntry>
</CheatEntries></CheatEntry>
</CheatEntries></CheatTable>`;
  const table = parse(ct, { fileName: 'old-version.ct' });
  const by = n => table.entries.find(e => e.name === n);
  for (const n of ['Speed', 'Max speed', 'Super speed', 'Far field', 'Current speed']) assert.equal(by(n).supported, true, n + ': ' + by(n).reason);
  // 0.10.543: the value under the script is read as "behind Super speed", with the table's suggested values
  const cur0 = by('Current speed'); assert.deepEqual(cur0.base, { cave: { name: 'spd_ptr', offset: 0, slot: by('Super speed').id } }); assert.deepEqual(cur0.offsets, [0x4708]); assert.equal(cur0.parentName, 'Super speed'); assert.equal(cur0.last, 135); assert.deepEqual(cur0.choices.map(c => c.value), [20, 135, 250, 1000]);
  const option = e => e.type === 'program'
    ? { id: e.id, name: e.name, implementation: 'ce-table-v1', type: e.aa.program.tunable ? 'number' : 'toggle', ce: { type: 'program', program: e.aa.program } }
    : { id: e.id, name: e.name, implementation: 'ce-table-v1', type: 'number', min: e.base.cave ? 0 : -2147483648, max: e.base.cave ? 1000 : 2147483647, ce: { type: e.type, base: e.base, offsets: e.offsets } };
  let options = table.entries.map(option);
  const slots = () => options.map(slotFor);
  const attach = async () => { await rt.call('detach'); assert.ok(slots().every(Boolean), 'adapter accepts every slot'); const r = await rt.call('attach', { executable: f.exe, sha256: '', slots: slots() }); assert.equal(r.ok, true, r.error); };
  const idx = n => options.findIndex(o => o.name === n), opt = n => options[idx(n)];
  try {
    await attach();
    const read = async n => (await rt.call('status')).data.values[opt(n).id];
    assert.equal(await read('Speed'), 300); assert.equal(await read('Max speed'), 600);
    let fits = (await rt.call('fits')).data;
    assert.equal(fits[opt('Super speed').id].fits, false, 'the old table does not fit this game version');
    assert.equal((await rt.call('control', { id: opt('Super speed').id, enabled: true, value: 4242 })).ok, false, 'and cannot be switched on');
    assert.equal(await read('Max speed'), 600);

    // ---- repair: probe -> what the game has there now -> rewritten script ----
    const originals = { s: opt('Super speed'), f: opt('Far field') };
    const probes = { s: repair.probe(originals.s), f: repair.probe(originals.f) };
    assert.ok(probes.s && probes.f, 'both scripts have one place in a named function with a field offset');
    options[idx('Super speed')] = probes.s; options[idx('Far field')] = probes.f; await attach();
    fits = (await rt.call('fits')).data;
    assert.match(fits[originals.s.id].current || '', /^8B 80 18 50 00 00$/i, 'the game shows where the field is now');
    const fixed = repair.finish(originals.s, probes.s, fits[originals.s.id]);
    assert.ok(fixed, 'a plain field move is repaired');
    assert.deepEqual(fixed.repaired.field, [0x4708, 0x5018]); assert.equal(fixed.repaired.shift, 0x5018 - 0x4708); assert.equal(fixed.repaired.references, 2);
    const asm = JSON.stringify(fixed.ce.program);
    assert.ok(/\+0x0000501C\]/.test(asm) && /\+0x00005018\]/.test(asm) && !/470C|4708/i.test(asm.replace(/"bytes":\[[^\]]*\]/g, '')), 'the script now uses the new field and its neighbour');
    assert.equal(repair.finish(originals.f, probes.f, fits[originals.f.id]), null, 'a script that also uses a far-away field is not repaired (nothing is guessed)');
    assert.equal(repair.probe(fixed), null, 'a repaired cheat is not repaired twice');
    // the value behind the script moves with it (4708 -> 5018); a value far from the repaired field is not moved
    const child = repair.shiftChild(opt('Current speed'), fixed.repaired); assert.ok(child); assert.deepEqual(child.ce.offsets, [0x5018]);
    assert.equal(repair.shiftChild({ ce: { offsets: [0x1200] } }, fixed.repaired), null);
    options[idx('Current speed')] = child;

    options[idx('Super speed')] = fixed; options[idx('Far field')] = originals.f; await attach();
    fits = (await rt.call('fits')).data;
    assert.equal(fits[fixed.id].fits, true, 'the repaired cheat fits the game');
    assert.equal(fits[originals.f.id].fits, false);
    // it runs: maxSpeed (the neighbour field, now at 501C) gets the amount; speed itself is untouched
    let r = await rt.call('control', { id: fixed.id, enabled: true, value: 4242 }); assert.equal(r.ok, true, 'repaired cheat on: ' + r.error);
    await sleep(350); assert.equal(await read('Max speed'), 4242, 'the script writes the field at its new place'); assert.equal(await read('Speed'), 300);
    // the value behind the script: readable and settable while the script is on (this is the part that makes you faster)
    assert.equal(await read('Current speed'), 300, 'the value behind the script is found through the place the script remembered');
    r = await rt.call('control', { id: opt('Current speed').id, enabled: true, value: 250 }); assert.equal(r.ok, true, 'value behind the script: ' + r.error);
    await sleep(250); assert.equal(await read('Speed'), 250, 'the game value really changed');
    r = await rt.call('control', { id: opt('Current speed').id, enabled: false, value: 250 }); assert.equal(r.ok, true, r.error); assert.equal(await read('Speed'), 300, 'and went back when switched off');
    r = await rt.call('control', { id: fixed.id, enabled: true, value: 900 }); assert.equal(r.ok, true, r.error);
    await sleep(350); assert.equal(await read('Max speed'), 900, 'the adjustable amount still works after the repair');
    // 0.10.544: CheeseDigg can tell whether the game is really using a script cheat
    assert.equal((await rt.call('status')).data.ran[fixed.id], true, 'the game runs this script');
    r = await rt.call('control', { id: opt('Unused code').id, enabled: true, value: 1 }); assert.equal(r.ok, true, 'a script in code the game never calls still switches on: ' + r.error);
    await sleep(450); assert.equal((await rt.call('status')).data.ran[opt('Unused code').id], false, 'but CheeseDigg sees the game never uses it');
    r = await rt.call('control', { id: opt('Unused value').id, enabled: true, value: 5 }); assert.equal(r.ok, false); assert.match(r.error, /has not used its script cheat yet/, 'and the value behind it says why it cannot be set');
    r = await rt.call('control', { id: opt('Unused code').id, enabled: false, value: 1 }); assert.equal(r.ok, true, r.error); assert.equal((await rt.call('status')).data.ran[opt('Unused code').id], undefined);
    r = await rt.call('control', { id: fixed.id, enabled: false, value: 900 }); assert.equal(r.ok, true, r.error);
    assert.equal(r.data.restorationReceipts[fixed.id].verified, true, 'original game code restored');
    r = await rt.call('control', { id: opt('Current speed').id, enabled: true, value: 250 }); assert.equal(r.ok, false); assert.match(r.error, /Switch on its script cheat first/, 'without its script the value cannot be used');
    // off: the game no longer runs the script (set the field back and see that it stays)
    r = await rt.call('control', { id: opt('Max speed').id, enabled: true, value: 600, freeze: false }); assert.equal(r.ok, true, r.error);
    await sleep(350); assert.equal(await read('Max speed'), 600, 'switched off: the game is back to normal');
    await rt.call('control', { id: opt('Max speed').id, enabled: false, value: 600 });

    // ---- 0.10.545 one cheat instead of two: the script and the single value behind it ----
    {
      const merged = mergeHeld(table.entries.map(option));
      assert.equal(merged.some(o => o.name === 'Current speed'), false, 'the value is no longer a separate cheat');
      const one = merged.find(o => o.name === 'Super speed'); assert.equal(one.type, 'number'); assert.deepEqual([one.min, one.max], [0, 1000], 'the slider is the value behind the script');
      assert.deepEqual(one.ce.held, { type: 'int32', name: 'spd_ptr', offset: 0, offsets: [0x4708], label: 'Current speed' }); assert.equal(one.ce.amount, 4242, "the script keeps the table's own amount");
      const saved = options; options = merged; await attach();
      const p1 = repair.probe(one); options[options.indexOf(one)] = p1; await attach();
      const done = repair.finish(one, p1, (await rt.call('fits')).data[one.id]); assert.ok(done, 'the merged cheat is repaired like the script alone');
      assert.deepEqual(done.ce.held.offsets, [0x5018], 'and the value it holds moved with the field');
      options[options.indexOf(p1)] = done; await attach();
      const rd = async n => (await rt.call('status')).data.values[options.find(o => o.name === n).id];
      let q = await rt.call('control', { id: done.id, enabled: true, value: 250 }); assert.equal(q.ok, true, 'one switch: ' + q.error);
      await sleep(450); assert.equal(await rd('Speed'), 250, 'one switch runs the script AND holds the value'); assert.equal(await rd('Max speed'), 4242);
      assert.equal((await rt.call('status')).data.values[done.id], 250); assert.equal((await rt.call('status')).data.ran[done.id], true);
      q = await rt.call('control', { id: done.id, enabled: true, value: 400 }); assert.equal(q.ok, true, q.error); await sleep(200); assert.equal(await rd('Speed'), 400, 'the slider changes the value while on');
      assert.equal((await rt.call('control', { id: done.id, enabled: true, value: 5000 })).ok, false, 'outside the range is refused'); await sleep(150); assert.equal(await rd('Speed'), 400);
      q = await rt.call('control', { id: done.id, enabled: false, value: 400 }); assert.equal(q.ok, true, q.error);
      assert.equal(q.data.restorationReceipts[done.id].verified, true); await sleep(200); assert.equal(await rd('Speed'), 300, 'switching off puts the value and the game code back');
      // a script the game never uses: the merged cheat switches on, holds nothing, and says it is not used
      const dead = options.find(o => o.name === 'Unused code'); assert.ok(dead.ce.held);
      q = await rt.call('control', { id: dead.id, enabled: true, value: 5 }); assert.equal(q.ok, true, q.error); await sleep(450);
      assert.equal((await rt.call('status')).data.ran[dead.id], false); assert.equal(await rd('Speed'), 300, 'nothing is written while the script has not run');
      await rt.call('control', { id: dead.id, enabled: false, value: 5 });
      options = saved; await attach();
    }

    // ---- the instruction must be found exactly once inside the function ----
    const twice = JSON.parse(JSON.stringify(probes.s)); const loc = twice.ce.program.chunks.find(c => c.at.loc).at.loc;
    loc.aob.pattern = { bytes: [0x8B], mask: [255] }; twice.ce.program.chunks.find(c => c.at.loc).expect = [0x8B, 0x80, 0x08, 0x47, 0x00, 0x00];
    for (const a of twice.ce.program.allocs) if (a.near) a.near.loc = JSON.parse(JSON.stringify(loc));
    if (bits === 64) { // 64-bit function has two "8B" bytes: more than one match -> refused
      options[idx('Super speed')] = twice; await attach();
      fits = (await rt.call('fits')).data; assert.equal(fits[twice.id].fits, false); assert.match(fits[twice.id].reason, /more than once/);
    }
    console.log('PASS ' + bits + '-bit auto-repair: old table refused, field move found in the named function, nearby fields shifted, repaired cheat fits + runs + adjustable + exact restore, value behind the script moves with it and works only while the script is on, unused scripts are detected, script + its one value merge into a single cheat, far fields and double matches not repaired');
  } finally { await rt.end(); try { f.p.kill(); } catch {} }
}
(async () => { await suite(64); await suite(32); })().catch(e => { console.error(e); process.exit(1); });
