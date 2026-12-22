'use strict';
// v0.10.449 Cheat Engine table reader (engine/ce-table.cjs): supported entries, pointer order, groups, hotkeys,
// unsupported entries with reasons, safety limits, malformed files.
const assert = require('node:assert/strict');
const { parse, parseAddress } = require('../engine/ce-table.cjs');

const CT = `﻿<?xml version="1.0" encoding="utf-8"?>
<CheatTable CheatEngineTableVersion="45">
  <CheatEntries>
    <CheatEntry>
      <ID>0</ID>
      <Description>"Gold"</Description>
      <VariableType>4 Bytes</VariableType>
      <Address>"Game.exe"+01A2B3C0</Address>
      <Offsets>
        <Offset>10</Offset>
        <Offset>8</Offset>
      </Offsets>
      <Hotkeys><Hotkey><Action>Set Value</Action><Keys><Key>17</Key><Key>71</Key></Keys><Value>9999</Value><ID>0</ID></Hotkey></Hotkeys>
    </CheatEntry>
    <CheatEntry><ID>1</ID><Description>"Health &amp; Armor"</Description><VariableType>Float</VariableType><Address>UnityPlayer.dll+1F0</Address></CheatEntry>
    <CheatEntry><ID>2</ID><Description>"Infinite Ammo"</Description><VariableType>Auto Assembler Script</VariableType><AssemblerScript><![CDATA[[ENABLE]
aobscanmodule(ammo,Game.exe,89 47 10 <-- not run)
[DISABLE]]]></AssemblerScript></CheatEntry>
    <!-- a comment -->
    <CheatEntry>
      <ID>3</ID><Description>"Player stats"</Description><Options moHideChildren="1"/><GroupHeader>1</GroupHeader>
      <CheatEntries>
        <CheatEntry><ID>4</ID><Description>"Speed"</Description><VariableType>Double</VariableType><Address>00450000</Address></CheatEntry>
        <CheatEntry><ID>5</ID><Description>"Name"</Description><VariableType>String</VariableType><Address>Game.exe+10</Address></CheatEntry>
        <CheatEntry><ID>6</ID><Description>"XP"</Description><VariableType>4 Bytes</VariableType><Address>pPlayer+10</Address></CheatEntry>
        <CheatEntry><ID>7</ID><Description>"Level"</Description><VariableType>Byte</VariableType><Address>[Game.exe+2000]+18</Address></CheatEntry>
        <CheatEntry><ID>8</ID><Description>"Gold"</Description><VariableType>8 Bytes</VariableType><Address>Game.exe+3000</Address><Offsets><Offset>-8</Offset></Offsets></CheatEntry>
      </CheatEntries>
    </CheatEntry>
  </CheatEntries>
  <LuaScript>print("never run")</LuaScript>
</CheatTable>`;

const r = parse(CT, { fileName: 'Game.CT' });
assert.equal(r.ceVersion, '45'); assert.equal(r.hasLua, true);
assert.equal(r.entries.length, 8, 'group header itself is not a cheat');
const by = n => r.entries.find(e => e.name === n && (e.supported || true));
const gold = r.entries[0];
assert.equal(gold.supported, true); assert.equal(gold.type, 'int32'); assert.deepEqual(gold.base, { module: 'Game.exe', offset: 0x01A2B3C0 });
assert.deepEqual(gold.offsets, [0x8, 0x10], 'offsets reversed into applied order');
assert.equal(gold.hotkeys[0].action, 'Set Value'); assert.deepEqual(gold.hotkeys[0].keys, [17, 71]); assert.equal(gold.hotkeys[0].value, '9999');
assert.match(gold.id, /^ce-gold$/);
const hp = by('Health & Armor'); assert.equal(hp.type, 'float32'); assert.deepEqual(hp.base, { module: 'UnityPlayer.dll', offset: 0x1F0 }); assert.deepEqual(hp.offsets, []);
const ammo = by('Infinite Ammo'); assert.equal(ammo.supported, false); assert.match(ammo.reason, /not supported|not inside a place/); // a broken script stays unsupported (0.10.530: valid patch scripts are supported, see test-ce-table-patch.cjs)
const speed = by('Speed'); assert.equal(speed.group, 'Player stats'); assert.deepEqual(speed.base, { absolute: 0x450000 }); assert.equal(speed.type, 'float64');
assert.match(by('Name').reason, /Text value/);
assert.match(by('XP').reason, /symbol "pPlayer"/);
const lvl = by('Level'); assert.equal(lvl.supported, true); assert.deepEqual(lvl.base, { module: 'Game.exe', offset: 0x2000 }); assert.deepEqual(lvl.offsets, [0x18]); assert.equal(lvl.type, 'uint8');
const gold2 = r.entries[7]; assert.equal(gold2.type, 'int64'); assert.deepEqual(gold2.offsets, [-8]); assert.equal(gold2.id, 'ce-gold-2', 'unique ids');
assert.equal(r.supported, 5); assert.equal(r.unsupported, 3);
assert.deepEqual(r.modules.sort(), ['game.exe', 'unityplayer.dll']); assert.equal(r.exeHint, 'game.exe');

// address forms
assert.deepEqual(parseAddress('"My Game.exe"+ABC'), { module: 'My Game.exe', offset: 0xABC });
assert.match(parseAddress('100').error, /too low/);
assert.match(parseAddress('Game.exe+[[x]]').error, /not supported/);

// safety / malformed
assert.throws(() => parse('<html></html>'), /not a Cheat Engine table/);
assert.throws(() => parse('<CheatTable><CheatEntries><CheatEntry><!-- open'), /Broken comment/);
assert.throws(() => parse('x'.repeat(7 * 1024 * 1024)), /larger than 6 MB/);
let deep = '<CheatTable>'; for (let i = 0; i < 80; i++) deep += '<CheatEntries><CheatEntry>'; assert.throws(() => parse(deep), /nested too deeply/);
let many = '<CheatTable><CheatEntries>'; for (let i = 0; i < 5001; i++) many += '<CheatEntry><Description>x</Description><VariableType>4 Bytes</VariableType><Address>a.exe+1</Address></CheatEntry>'; many += '</CheatEntries></CheatTable>';
assert.throws(() => parse(many), /more than 5000/);
const deepPtr = `<CheatTable><CheatEntries><CheatEntry><Description>d</Description><VariableType>4 Bytes</VariableType><Address>a.exe+1</Address><Offsets>${'<Offset>8</Offset>'.repeat(13)}</Offsets></CheatEntry></CheatEntries></CheatTable>`;
assert.match(parse(deepPtr).entries[0].reason, /deeper than 12/);
console.log('PASS: CE table reader: types, module/DLL/absolute/inline addresses, pointer order reversed, groups, hotkeys, unique ids, AA/Lua/string/symbol reasons, limits, malformed files');
