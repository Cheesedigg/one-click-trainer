require('./lib/brain-local.cjs');
const SRV=require('../rules/live/flash-live.cjs'); // picking rules live on the server
'use strict';
// Flash (ActionScript 2) adapter "flash-live": path rules, SWF code kind, game detection, picking, items and the adapter's
// bridge protocol with a stand-in bridge. The live bridge itself was checked on Epic Battle Fantasy 3 (0.10.775).
const assert = require('node:assert'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), zlib = require('node:zlib');
const { EventEmitter } = require('node:events'); const { PassThrough } = require('node:stream');
const fl = require('../engine/flash-live.cjs');

// paths
assert.ok(fl.okCheat('_level0/defs:gold'));
assert.ok(fl.okCheat('_level0/defs:player3.HP'));
assert.ok(fl.okCheat('_level0/defs:itemList.0.quantity'));
for (const bad of ['_level0/defs:player.__proto__.level', '_level0/defs:a.constructor.NUMERIC', 'defs:gold', '_level0/defs:gold;x', '_level0/../x:y', '_level0/defs:a.b.c.d', '']) assert.ok(!fl.okCheat(bad), bad);

// SWF code kind
const swf = (ver, as3) => { const rect = Buffer.from([0x08, 0]); const fa = Buffer.alloc(6); fa.writeUInt16LE((69 << 6) | 4, 0); fa.writeUInt32LE(as3 ? 8 : 0, 2);
  const body = Buffer.concat([rect, Buffer.from([0, 24, 1, 0]), fa]); const h = Buffer.alloc(8); h.write('FWS', 0, 'latin1'); h[3] = ver; h.writeUInt32LE(8 + body.length, 4); return Buffer.concat([h, body]); };
assert.strictEqual(fl.swfKind(swf(8, false)), 'as2');
assert.strictEqual(fl.swfKind(swf(10, false)), 'as2');
assert.strictEqual(fl.swfKind(swf(10, true)), 'as3');
const cws = (b) => Buffer.concat([Buffer.from('CWS'), b.subarray(3, 8), zlib.deflateSync(b.subarray(8))]);
assert.strictEqual(fl.swfKind(cws(swf(28, true))), 'as3');
assert.strictEqual(fl.swfKind(cws(swf(9, false))), 'as2');

// detection: an AIR captive game folder, and a Flash projector
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-flash-'));
const pe = m => { const b = Buffer.alloc(1024); b.writeUInt16LE(0x5a4d, 0); b.writeUInt32LE(0x80, 0x3c); b.write('PE\0\0', 0x80, 'latin1'); b.writeUInt16LE(m, 0x84); return b; };
const air = path.join(tmp, 'air'); fs.mkdirSync(path.join(air, 'META-INF', 'AIR'), { recursive: true }); fs.mkdirSync(path.join(air, 'Adobe AIR'));
fs.writeFileSync(path.join(air, 'META-INF', 'AIR', 'application.xml'), '<application><filename>My Game</filename></application>');
fs.writeFileSync(path.join(air, 'My Game.exe'), pe(0x14c)); fs.writeFileSync(path.join(air, 'wrapper.swf'), cws(swf(28, true))); fs.writeFileSync(path.join(air, 'game.swf'), cws(swf(8, false)));
let g = fl.flashGame(air); assert.deepStrictEqual([g.exe, g.kind, g.code, g.machine], ['My Game.exe', 'air', 'as2', 0x14c]);
// only ActionScript 3 -> supported since 0.10.778 (not refused for its code kind)
fs.unlinkSync(path.join(air, 'game.swf')); g = fl.flashGame(air); assert.strictEqual(g.code, 'as3');
const s3 = fl.supported(air); assert.ok(s3.ok || /missing/.test(s3.reason)); assert.ok(!/ActionScript 3/.test(s3.reason || ''));
// ActionScript 3 paths
for (const p of ['@MainTimeline.gemCounter', '@Game$.score', '@Player.stats.hp', '@Main.a.b.c']) assert.ok(fl.okCheat(p), p);
for (const p of ['@Main', '@Main.__proto__', '@Main.constructor.x', '@Main.a.b.c.d', '@1Main.x', '@Ma in.x']) assert.ok(!fl.okCheat(p), p);
assert.strictEqual(fl.labelOf({ path: '@MainTimeline.Gravity.y', value: 5 }), 'Gravity Y');
assert.strictEqual(fl.labelOf({ path: '@MainTimeline.gemCounter', value: 0 }), 'Gem Counter');
{ const r = fl.rowsFrom({ rows: [{ path: '@Main.gold', value: 5, type: 'int' }, { path: '@Main.grounded', value: 1, type: 'int', bool: true }] });
  const picked = SRV.pick(r, false).map(x => x.path); assert.deepStrictEqual(picked, ['@Main.gold']);
  const o = fl.optionFor(r[1], new Set(), new Set()); assert.deepStrictEqual([o.min, o.max], [0, 1]); }
// the class list read from a real-looking ABC block: slot order and types
{ const abc = require('../engine/flash-abc.cjs');
  const u30 = n => { const o = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; o.push(b); } while (n); return o; };
  const str = s => [...u30(Buffer.byteLength(s)), ...Buffer.from(s)];
  const strings = ['', 'Hero', 'Object', 'int', 'Number', 'hp', 'speed', 'name', 'String', ''];
  const b = [16, 0, 46, 0, 0, 0, 0, ...u30(9), ...strings.slice(1, 9).flatMap(str), ...u30(2), 0x16, ...u30(0), // one namespace
    0, // ns sets
    ...u30(9), ...[1, 2, 3, 4, 5, 6, 7, 8].flatMap(i => [0x07, ...u30(1), ...u30(i)]), // QNames 1..8 = strings 1..8
    ...u30(1), 0, 0, 0, 0, // one method, no params
    0, // metadata
    ...u30(1), ...u30(1), ...u30(2), 0, 0, ...u30(0), // class Hero extends Object
    ...u30(3), ...u30(5), 0, ...u30(1), ...u30(3), 0, ...u30(6), 0, ...u30(2), ...u30(4), 0, ...u30(7), 0, ...u30(3), ...u30(8), 0, // hp:int, speed:Number, name:String
    ...u30(0), ...u30(0)]; // class init, no statics
  const tag = Buffer.from(b); const hdr = Buffer.alloc(2); hdr.writeUInt16LE((72 << 6) | 63, 0); const ln = Buffer.alloc(4); ln.writeUInt32LE(tag.length, 0);
  const body = Buffer.concat([Buffer.from('FWS'), Buffer.from([10]), Buffer.alloc(4), Buffer.from([0x08, 0]), Buffer.alloc(4), hdr, ln, tag, Buffer.from([0, 0])]); body.writeUInt32LE(body.length, 4);
  const cls = abc.classesOfSwf(body); assert.strictEqual(cls.length, 1); assert.deepStrictEqual([cls[0].n, cls[0].s, cls[0].i], ['Hero', 'Object', [['hp', 'int'], ['speed', 'Number'], ['name', 'String']]]); }
const proj = path.join(tmp, 'proj'); fs.mkdirSync(proj); const movie = swf(8, false); const t = Buffer.alloc(8); t.writeUInt32LE(0xFA123456, 0); t.writeUInt32LE(movie.length, 4);
fs.writeFileSync(path.join(proj, 'Game.exe'), Buffer.concat([pe(0x14c), Buffer.alloc(200000), movie, t]));
g = fl.flashGame(proj); assert.deepStrictEqual([g.exe, g.kind, g.code], ['Game.exe', 'projector', 'as2']);
const none = path.join(tmp, 'none'); fs.mkdirSync(none); fs.writeFileSync(path.join(none, 'Game.exe'), pe(0x14c)); assert.strictEqual(fl.flashGame(none), null);
const big = path.join(tmp, 'x64'); fs.mkdirSync(big); fs.writeFileSync(path.join(big, 'Game.exe'), Buffer.concat([pe(0x8664), Buffer.alloc(200000), movie, t]));
const s64 = fl.supported(big); assert.ok(!s64.ok && /32-bit/.test(s64.reason) || /missing/.test(s64.reason));
fs.rmSync(tmp, { recursive: true, force: true });

// rows: loop variables pointing at the same object as the real variable are dropped; made-up clip names are never offered
const data = { rows: [
  { path: '_level0/defs:gold', value: 120, type: 'int' },
  { path: '_level0/defs:player1.HP', value: 200, type: 'int', owner: 'Matt', obj: '0AC4D000' },
  { path: '_level0/defs:player2.HP', value: 160, type: 'int', owner: 'Natalie', obj: '0AC4E000' },
  { path: '_level0/defs:player.HP', value: 160, type: 'int', owner: 'Natalie', obj: '0AC4E000' },
  { path: '_level0/defs:pp.HP', value: 160, type: 'int', owner: 'Natalie', obj: '0AC4E000' },
  { path: '_level0/defs:player1.maxHP', value: 200, type: 'int', owner: 'Matt', obj: '0AC4D000' },
  { path: '_level0/defs:player1.attack', value: 5.8, type: 'float', owner: 'Matt', obj: '0AC4D000' },
  { path: '_level0/defs:player1.weapon.level', value: 1, type: 'int', owner: 'Avenger', obj: '0AC4F000' },
  { path: '_level0/worldMap/instance1554/medalBox/medal0:medal.points', value: 100, type: 'int' },
  { path: '_level0/defs:itemList.0.quantity', value: 4, type: 'int', owner: 'Kiwi', obj: '1E000000' },
  { path: '_level0/defs:itemList.1.quantity', value: 0, type: 'int', owner: 'Pumpkin', obj: '1E000100' },
  { path: '_level0/defs:itemList.2.quantity', value: 2, type: 'int', owner: 'Muffin', obj: '1E000200' },
  { path: '_level0/defs:a.__proto__.x', value: 1, type: 'int' },
] };
const rows = fl.rowsFrom(data);
assert.ok(!rows.some(r => /:player\.HP|:pp\.HP/.test(r.path)), 'loop variables dropped');
assert.ok(rows.some(r => r.path === '_level0/defs:player2.HP'));
assert.ok(!rows.some(r => /instance1554|__proto__/.test(r.path)));
const picks = SRV.pick(rows, false).map(r => fl.labelOf(r));
assert.deepStrictEqual(picks, ['Gold', 'Matt HP', 'Natalie HP', 'Matt Max HP']);
assert.ok(SRV.pick(rows, true).length >= picks.length);
const opts = fl.optionsFor(SRV.pick(rows, false));
assert.strictEqual(opts[0].fl.cheat, '_level0/defs:gold'); assert.strictEqual(opts[0].max, 99999999); assert.strictEqual(opts[1].default, 400);
assert.ok(opts.every(o => o.implementation === 'flash-live-v1' && fl.slotFor(o)));
assert.strictEqual(fl.slotFor({ ...opts[0], fl: { cheat: '_level0/defs:a.__proto__.x' } }), null);
assert.deepStrictEqual(fl.itemsFrom(rows).map(x => x.name + ':' + x.count), ['Kiwi:4', 'Pumpkin:0', 'Muffin:2']);
assert.strictEqual(fl.pruneOptions([...opts, { ...opts[0], id: 'dup' }]).length, opts.length);

// the adapter with a stand-in bridge: attach, discover adds slots, control, give item, detach
(async () => {
  const sent = []; let held = {};
  const fake = () => { const c = new EventEmitter(); c.stdin = new PassThrough(); c.stdout = new PassThrough(); c.stderr = new PassThrough();
    let buf = ''; c.stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); const r = JSON.parse(line); sent.push(r.action);
      let data = true; const v = r.value || {};
      if (r.action === 'attach' || r.action === 'status') data = { connected: true, pid: 4321, values: { 'set-gold': 120 }, controls: held };
      if (r.action === 'scan') data = { rows: data0.rows, boxes: 3 };
      if (r.action === 'control') { if (v.enabled) held[v.id] = v.value; else delete held[v.id]; data = { connected: true, values: {}, controls: held }; }
      if (r.action === 'read') data = 4; if (r.action === 'set') data = v.value;
      c.stdout.write(JSON.stringify({ ok: true, data }) + '\n'); } }); return c; };
  const data0 = data;
  const a = fl.createFlashAdapter({ label: 'Test', spawnProcess: fake, findPids: async () => [4321], sleep: async () => {} });
  const bridgeReady = fl.bridgeReady(); if (!bridgeReady) { console.log('flash-live: bridge file missing, adapter part skipped'); return finish(); }
  const st = await a.handle('attach', { executable: 'C:/x/Game.exe', slots: [] }); assert.ok(st.connected);
  const found = await a.handle('discover', { existing: [] }); assert.strictEqual(found.length, 4); assert.ok(sent.filter(x => x === 'attach').length >= 2, 'new slots sent to the bridge');
  const on = await a.handle('control', { id: found[0].id, enabled: true, value: 5000 }); assert.strictEqual(on.controls[found[0].id], 5000);
  const it = await a.handle('items-flash'); assert.strictEqual(it.items.length, 3);
  const gv = await a.handle('give-item-flash', { key: it.items[0].key, amount: 3 }); assert.deepStrictEqual(gv, { before: 4, after: 7, given: 3 });
  await assert.rejects(a.handle('give-item-flash', { key: '_level0/defs:a.__proto__.x', amount: 1 }), /Unknown item/);
  await assert.rejects(a.handle('pause', { paused: true }), /isn.t available/);
  await a.handle('detach'); finish();
})().catch(e => { console.error(e); process.exit(1); });
function finish() { console.log('flash-live tests passed'); }
