'use strict';
// v0.10.449 end to end: Import a Cheat Engine table through the real builder (game-builder.importCeTable) for the 64-bit
// test process, then the real "Check in game" against it (CeTableRuntime). No game involved.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const builderMod = require('../engine/game-builder.cjs');

(async () => {
  const fixDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-ce-game-'));
  fs.copyFileSync(path.join(root, 'work/ce-table-fixture/CeTableFixture64.exe'), path.join(fixDir, 'CeTableFixture64.exe'));
  const exe = path.join(fixDir, 'CeTableFixture64.exe');
  const game = spawn(exe, [], { windowsHide: true });
  const rootOff = await new Promise((res, rej) => { let out = ''; game.stdout.on('data', d => { out += d; const m = /root=([0-9a-f]+)/.exec(out); if (m) res(parseInt(m[1], 16)); }); setTimeout(() => rej(Error('fixture did not start')), 8000); });
  const hex = n => n.toString(16).toUpperCase();
  const ct = `<?xml version="1.0" encoding="utf-8"?>
<CheatTable CheatEngineTableVersion="45"><CheatEntries>
  <CheatEntry><ID>0</ID><Description>"Gold"</Description><VariableType>4 Bytes</VariableType><Address>"CeTableFixture64.exe"+${hex(rootOff)}</Address><Offsets><Offset>0</Offset><Offset>10</Offset></Offsets>
    <Hotkeys><Hotkey><Action>Set Value</Action><Keys><Key>71</Key></Keys><Value>500000</Value></Hotkey></Hotkeys></CheatEntry>
  <CheatEntry><ID>1</ID><Description>"Player"</Description><GroupHeader>1</GroupHeader><CheatEntries>
    <CheatEntry><ID>2</ID><Description>"Health"</Description><VariableType>Float</VariableType><Address>CeTableFixture64.exe+${hex(rootOff)}</Address><Offsets><Offset>4</Offset><Offset>10</Offset></Offsets></CheatEntry>
    <CheatEntry><ID>3</ID><Description>"Level"</Description><VariableType>Byte</VariableType><Address>CeTableFixture64.exe+${hex(rootOff)}</Address><Offsets><Offset>18</Offset><Offset>10</Offset></Offsets></CheatEntry>
  </CheatEntries></CheatEntry>
  <CheatEntry><ID>4</ID><Description>"God Mode"</Description><VariableType>Auto Assembler Script</VariableType><AssemblerScript>[ENABLE]</AssemblerScript></CheatEntry>
  <CheatEntry><ID>6</ID><Description>"Infinite ammo"</Description><VariableType>Auto Assembler Script</VariableType><AssemblerScript>[ENABLE]
aobscanmodule(INJECT,CeTableFixture64.exe,83 E8 07 48 8B 4C 24 08 89 01)
INJECT:
  nop 3
[DISABLE]
INJECT:
  db 83 E8 07</AssemblerScript></CheatEntry>
  <CheatEntry><ID>9</ID><Description>"Old speed"</Description><VariableType>Auto Assembler Script</VariableType><AssemblerScript>[ENABLE]
aobscanregion(SPD,CeTableFixture64.GAME::Player::CapRunSpeed,CeTableFixture64.GAME::Player::CapRunSpeed+30,8B 80)
alloc(spdmem,$1000,SPD)
label(spdcode)
label(spdret)
spdmem:
  mov [rax+0000470C],#4242
spdcode:
  mov eax,[rax+00004708]
  jmp spdret
SPD:
  jmp spdmem
  nop
spdret:
[DISABLE]
SPD:
  db 8B 80 08 47 00 00</AssemblerScript></CheatEntry>
  <CheatEntry><ID>7</ID><Description>"Ammo cave"</Description><VariableType>Auto Assembler Script</VariableType><AssemblerScript>[ENABLE]
aobscanmodule(INJ,CeTableFixture64.exe,83 E8 07 48 8B 4C 24 08 89 01)
alloc(newmem,$1000,INJ)
label(return)
newmem:
  mov eax,#123456
  mov rcx,[rsp+08]
  jmp return
INJ:
  jmp newmem
  nop 3
return:
[DISABLE]
INJ:
  db 83 E8 07 48 8B 4C 24 08
dealloc(newmem)</AssemblerScript></CheatEntry>
  <CheatEntry><ID>8</ID><Description>"Old version"</Description><VariableType>Auto Assembler Script</VariableType><AssemblerScript>[ENABLE]
aobscanmodule(OLD,CeTableFixture64.exe,83 E8 07 48 8B 4C 24 08 89 01)
OLD+1:
  db E0
[DISABLE]
OLD+1:
  db C0</AssemblerScript></CheatEntry>
  <CheatEntry><ID>5</ID><Description>"Broken pointer"</Description><VariableType>4 Bytes</VariableType><Address>CeTableFixture64.exe+${hex(rootOff)}</Address><Offsets><Offset>0</Offset><Offset>18</Offset></Offsets></CheatEntry>
</CheatEntries></CheatTable>`;
  const ctFile = path.join(fixDir, 'CeTableFixture.CT'); fs.writeFileSync(ctFile, ct);
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-ce-prof-'));
  const inv = { scan: async () => ({ games: [] }) }, inventory = () => inv;
  const b = builderMod.create({ profile: prof, plans: { status: () => ({ name: 'x', features: ['library', 'builder'] }) }, identity: () => null, store: async () => null, inventory, running: async () => true, guard: { check: async () => ({ allowed: true, notes: [] }), message: () => '' } });
  try {
    // only .CT files
    const free = builderMod.create({ profile: prof, plans: { status: () => ({ name: 'Free', features: ['library'] }) }, identity: () => null, inventory });
    await assert.rejects(b.importCeTable({ folder: fixDir, file: path.join(fixDir, 'x.txt') }), /Cheat Engine table/);
    // import
    const first = await b.importCeTable({ folder: fixDir, file: ctFile });
    assert.equal(first.cheats, 4); assert.equal(first.needsCode, 4, 'code caves AND byte-patch scripts wait for consent (audit 2026-12-04)'); for (const n of ['Old speed', 'Ammo cave']) assert.ok(first.codeNames.includes(n));
    const r = await b.importCeTable({ folder: fixDir, file: ctFile, allowCode: true });
    assert.equal(r.needsCode, 0); assert.equal(r.codeCheats, 4);
    assert.equal(r.cheats, 8); assert.equal(r.unsupported, 1); assert.match(r.unsupportedList[0].reason, /ENABLE/); assert.equal(r.exe, 'CeTableFixture64.exe');
    assert.match(r.id, /^my-8\d{9}$/);
    const d = JSON.parse(fs.readFileSync(path.join(prof, 'my-builds', r.id + '.json'), 'utf8'));
    assert.equal(d.adapter, 'ce-table'); assert.equal(d.ceTable.source, ctFile);
    const gold = d.options.find(o => o.name === 'Gold'); assert.equal(gold.default, 500000, 'default from the table hotkey'); assert.deepEqual(gold.ce.offsets, [0x10, 0]);
    assert.equal(d.options.find(o => o.name === 'Health').category, 'Player');
    // Check in game against the running test process
    const res = await b.check({ id: r.id });
    const after = JSON.parse(fs.readFileSync(path.join(prof, 'my-builds', r.id + '.json'), 'utf8'));
    const st = n => after.options.find(o => o.name === n).check?.status;
    assert.equal(st('Gold'), 'passed', 'Gold: ' + JSON.stringify(after.options.find(o => o.name === 'Gold').check));
    assert.equal(st('Health'), 'passed'); assert.equal(st('Level'), 'passed');
    assert.equal(st('Old version'), 'failed'); assert.equal(after.options.find(o => o.name === 'Old version').check.reason, 'Made for another version of the game'); assert.equal(after.options.find(o => o.name === 'Old version').customerHidden, true);
    assert.equal(st('Ammo cave'), 'passed', 'code cave: ' + JSON.stringify(after.options.find(o => o.name === 'Ammo cave').check)); assert.equal(after.options.find(o => o.name === 'Infinite ammo').type, 'toggle'); assert.equal(st('Infinite ammo'), 'passed', 'script cheat: ' + JSON.stringify(after.options.find(o => o.name === 'Infinite ammo').check));
    assert.notEqual(st('Broken pointer'), 'passed', 'empty pointer is not passed');
    // 0.10.542 auto-repair: 'Old speed' was written for a game version where the field sat at 4708; the check finds the
    // field's new place (5018) from the game's code, repairs the cheat and it passes like the others
    { const o = after.options.find(x => x.name === 'Old speed'); assert.equal(st('Old speed'), 'passed', 'repaired cheat: ' + JSON.stringify(o.check)); assert.deepEqual(o.repaired.field, [0x4708, 0x5018]); assert.match(o.description, /^Repaired for your game version/); assert.ok(!o.customerHidden); assert.equal(b.status().builds.find(x => x.id === r.id).table.repaired, 1); }
    assert.ok(after.options.find(o => o.name === 'Gold').runtimeChecks?.length, 'runtime check recorded');
    // Search again re-imports the same table
    const again = await b.rebuild({ id: r.id }); assert.equal(again.id, r.id); assert.equal(again.cheats, 8, 'Search again keeps the consent');
    console.log('PASS: CE table import end to end: .CT only, import (4 cheats, 1 unsupported with reason, hotkey default, groups), Check in game passes on the running process, empty pointer not passed, old-version cheat repaired by the check, Search again re-imports', res ? '' : '');
  } finally { try { game.kill(); } catch {} }
})().catch(e => { console.error(e); process.exit(1); });
