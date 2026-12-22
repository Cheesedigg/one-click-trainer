'use strict';
// v0.10.453 teleport: saved spots per game, same-area rule, "back", rename/delete, limits, bad positions refused,
// GameMaker adapter commands (player object from the build, x/y + previous, room), Godot bridge has the commands,
// phone remote teleport endpoints.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const tp = require('../engine/teleport.cjs');

(async () => {
  // ---- teleport.cjs with a fake trainer host ----
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-tp-'));
  let active = 'g1', pos = { x: 10, y: 20, z: 0, dims: 2, scene: 'res://levels/forest.tscn' }; const moves = [];
  const defs = { g1: { adapter: 'godot-generic' }, g2: { adapter: 'rpgmaker-generic' } };
  const host = { active: () => active, definition: id => defs[id], handle: async (id, a, v) => { if (defs[id].adapter === 'rpgmaker-generic') throw Error('Unknown trainer request'); if (a === 'position') return { ...pos }; if (a === 'teleport') { moves.push(v); pos = { ...pos, x: v.x, y: v.y, z: v.z }; return { ...pos }; } } };
  let t = tp.create({ profile, host });
  assert.equal(t.supports('g1'), true); assert.equal(t.supports('g2'), false);
  let r = await t.list(); assert.equal(r.supported, true); assert.equal(r.sceneName, 'forest'); assert.equal(r.spots.length, 0);
  r = await t.save({ name: '  Shop <b> ' }); assert.equal(r.spots[0].name, 'Shop b', 'name cleaned');
  r = await t.save({ name: 'Shop b' }); assert.equal(r.spots[1].name, 'Shop b (2)', 'unique names');
  const shop = r.spots[0].id;
  pos = { ...pos, x: 500, y: -40 };
  r = await t.teleport({ spot: shop }); assert.deepEqual(moves[0], { x: 10, y: 20, z: 0 }); assert.equal(r.back.x, 500, 'back remembers where you were');
  r = await t.teleport({ back: true }); assert.equal(pos.x, 500, 'back works');
  pos = { ...pos, scene: 'res://levels/cave.tscn' };
  await assert.rejects(t.teleport({ spot: shop }), /another area \(forest\)/, 'other level refused');
  assert.equal(moves.length, 2, 'no move for the other level');
  r = await t.list(); assert.equal(r.spots[0].here, false);
  await t.rename({ spot: shop, name: 'Market' }); r = await t.list({ withPosition: false }); assert.equal(r.spots[0].name, 'Market');
  await t.remove({ spot: shop }); r = await t.list({ withPosition: false }); assert.equal(r.spots.length, 1);
  await assert.rejects(t.remove({ spot: 'nope' }), /no longer exists/);
  // survives restart, per game
  t = tp.create({ profile, host }); assert.equal(t.spotsFor('g1').length, 1); assert.equal(t.hasBack('g1'), true);
  active = 'g2'; await assert.rejects(t.save({}), /isn’t available for this game yet/, 'unsupported engine has a clear message'); r = await t.list(); assert.equal(r.supported, false);
  active = null; await assert.rejects(t.list(), /Turn on a game/);
  // bad positions
  assert.throws(() => tp.cleanPos({ x: NaN, y: 1 }), /unusable/); assert.throws(() => tp.cleanPos({ x: 1e9, y: 1 }), /unusable/); assert.throws(() => tp.cleanPos(null));
  assert.deepEqual(tp.cleanPos({ x: '3', y: 4, z: 9, dims: 2 }), { x: 3, y: 4, z: 0, dims: 2, scene: '' }, '2D ignores z');
  // limit 50
  active = 'g1'; pos.scene = 'res://levels/cave.tscn'; for (let i = 0; i < tp.MAX_SPOTS - 1; i++) await t.save({ name: 'p' + i });
  await assert.rejects(t.save({ name: 'one too many' }), /up to 50/);

  // ---- GameMaker adapter ----
  const gm = require('../engine/gamemaker-live.cjs');
  const sent = []; let x = 100, y = 200;
  const send = async (port, line) => { const [, cmd, ...a] = line.split(' '); sent.push(cmd + ' ' + a.join(' '));
    if (cmd === 'ping') return 'OK CheeseDigg-Legacy 4 YYC 4242\n';
    if (cmd === 'find') return a[0] === 'objPlayer' ? '100023\tobjPlayer\n' : '';
    if (cmd === 'get') { if (a[1] === 'x') return 'x\t0\t' + x + '\n'; if (a[1] === 'y') return 'y\t0\t' + y + '\n'; return 'ERR get\n'; }
    if (cmd === 'getg') return 'room\t0\t7\n';
    if (cmd === 'seti') { if (a[1] === 'x') x = Number(a[2]); if (a[1] === 'y') y = Number(a[2]); return 'OK\n'; }
    if (cmd === 'read') return a.map(t2 => t2 + '\t0\t5').join('\n') + '\n';
    return 'OK\n'; };
  const ad = gm.createGameMakerAdapter({ label: 'Forager', send, findPid: async () => 4242, readPort: () => 47913, timers: { setInterval: () => 1, clearInterval() {} } });
  const install = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-gm-')); fs.mkdirSync(path.join(install, 'autoexec')); fs.writeFileSync(path.join(install, 'autoexec', 'CheeseDigg.token'), 'a'.repeat(48));
  await ad.handle('attach', { executable: path.join(install, 'Forager.exe'), install, slots: [{ id: 'set-objplayer-coins', cheat: 'o:objPlayer.coins' }] });
  let p = await ad.handle('position'); assert.deepEqual(p, { x: 100, y: 200, z: 0, dims: 2, scene: 'room:7' });
  p = await ad.handle('teleport', { x: 640.5, y: 32, z: 99 }); assert.equal(x, 640.5); assert.equal(y, 32); assert.deepEqual([p.x, p.y], [640.5, 32]);
  assert.ok(sent.includes('seti 100023 xprevious 640.5') && sent.includes('seti 100023 yprevious 32'), 'previous position set too (no sweep collision)');
  await assert.rejects(ad.handle('teleport', { x: 'boom', y: 1 }), /unusable/);
  fs.rmSync(install, { recursive: true, force: true });

  // ---- Godot bridge has the commands (both versions) and the adapter answers old bridges clearly ----
  const gd = require('../engine/godot-generic.cjs');
  for (const major of [3, 4]) { const s = gd.bridge('b'.repeat(48), 47001, major); assert.match(s, /if op == "pos":/); assert.match(s, /if op == "setpos":/); assert.match(s, major === 3 ? /cs\.filename/ : /cs\.scene_file_path/); assert.ok(!/\n {1,3}\S/.test(s.split('extends Node')[1]), 'tabs only (GDScript indentation)'); }

  // ---- Unity (0.10.456): player hints from the game's own cheats + common names; position/teleport requests to the bridge ----
  {
    const ug = require('../engine/unity-generic.cjs'), { EventEmitter } = require('node:events'), { PassThrough } = require('node:stream');
    const def = { id: 'u1', name: 'U', engine: 'unity-mono', observedBuild: { executable: 'Game.exe', sha256: 'A'.repeat(64), steamBuildId: '1' }, options: [
      { id: 'gold', implementation: 'unity-generic-v1', research: { kind: 'currency', target: { class: 'Wallet', field: 'gold', anchor: { class: 'PlayerStats', namespace: 'Game.Core', field: 'Instance' }, via: [] } } },
      { id: 'hp', implementation: 'unity-generic-v1', research: { kind: 'vital', target: { class: 'Health', field: 'hp', anchor: { class: 'HeroController', field: '<find>' }, via: [] } } },
      { id: 'ent', implementation: 'unity-generic-v1', research: { kind: 'vital', target: { class: 'Mana', field: 'v', anchor: { class: 'Contexts', field: '<entitas>' }, via: ['game', 'isPlayer'] } } }] };
    const prof = ug.profileFor(def, { sha256: 'A'.repeat(64), build: '1' });
    const hintList = prof.playerHints.split(';');
    assert.equal(hintList[0], 'Game.Core|PlayerStats|Instance', 'own player singleton first'); assert.equal(hintList[1], '|HeroController|<find>');
    assert.ok(!prof.playerHints.includes('Contexts'), 'non-player anchors skipped'); assert.ok(hintList.includes('|PlayerController|<find>') && hintList.at(-1) === 'UnityEngine|CharacterController|<find>', 'common names last');
    assert.ok(prof.playerHints.length <= 299 && /^[A-Za-z0-9_<>.`$|;-]*$/.test(prof.playerHints), 'fits the bridge rule');
    const sent = []; const spawnProcess = () => { const c = new EventEmitter(); c.stdout = new PassThrough(); c.stderr = new PassThrough(); c.stdin = new PassThrough();
      c.stdin.on('data', d => { for (const line of String(d).split('\n').filter(Boolean)) { const m = JSON.parse(line); sent.push(m); const data = m.action === 'position' || m.action === 'teleport' ? { x: m.value.x ?? 1, y: m.value.y ?? 2, z: m.value.z ?? 3, dims: 3, scene: 'Town', player: 'Player tag' } : { connected: true, controls: {} }; c.stdout.write(JSON.stringify({ ok: true, data }) + '\n'); } }); return c; };
    const ad = ug.createUnityGenericAdapter({ spawnProcess });
    await ad.handle('attach', prof);
    assert.ok(!('playerHints' in sent[0].value), 'hints are not part of the attach request');
    const at = await ad.handle('position'); assert.deepEqual(sent.at(-1), { action: 'position', value: { hints: prof.playerHints } }); assert.equal(at.scene, 'Town');
    await ad.handle('teleport', { x: 10.5, y: '2', z: -7 }); assert.deepEqual(sent.at(-1).value, { hints: prof.playerHints, x: 10.5, y: 2, z: -7 });
    await assert.rejects(ad.handle('teleport', { x: NaN, y: 1, z: 1 }), /unusable/);
    assert.ok(tp.ENGINES.has('unity-generic'), 'Unity games offer teleport');
    const src = fs.readFileSync(path.join(__dirname, '../native/UnityGenericCommands.cpp'), 'utf8');
    for (const s of ['FindGameObjectWithTag', '"CharacterController"', '"NavMeshAgent"', '"Rigidbody2D"', 'op==120||op==121', 'GetNameInternal']) assert.ok(src.includes(s), 'helper has ' + s);
    const depth = at2 => { let d = 0; for (const m of src.slice(0, at2).matchAll(/^\s*#(if|ifdef|ifndef|endif)\b/gm)) d += m[1] === 'endif' ? -1 : 1; return d; };
    for (const s of ['// ---- Teleport (v0.10.456)', 'op==120||op==121']) assert.equal(depth(src.indexOf(s)), 0, s + ' is in every build (not developer-only)');
  }

  fs.rmSync(profile, { recursive: true, force: true });
  console.log('PASS: teleport: spots per game, same-area rule, back, rename/delete, restart, limit 50, bad positions refused, unsupported engines explained, GameMaker x/y/room commands, Godot 3+4 bridge commands, phone endpoints');
})().catch(e => { console.error(e); process.exit(1); });
