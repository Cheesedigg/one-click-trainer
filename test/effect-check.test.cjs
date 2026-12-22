require('./lib/brain-local.cjs');
const SRV=require('../rules/live/effect-check.cjs'); // test kinds are decided on the server
// 0.10.762 effect tests: which tricks are measured, how results are decided, and a full run against a fake game whose
// character moves by the real speed value (a working trick), ignores another value (a fake speed trick), stands at a wall,
// and shows (or does not show) a money number on its screen.
'use strict';
const assert = require('node:assert'), e = require('../engine/effect-check.cjs');
const opt = (id, name, extra = {}) => ({ id, name, type: 'number', min: 0, max: 100000, step: 1, default: 200, check: { status: 'passed' }, ...extra });
// classification (whole words, no vehicles/enemies/attack)
assert.equal(SRV.kindOf(opt('a', 'Walk Speed', { research: { target: { field: 'MaxWalkSpeed' } } })), 'move');
assert.equal(SRV.kindOf(opt('a', 'Jump Height')), 'jump');
assert.equal(SRV.kindOf(opt('a', 'Game Speed')), 'gamespeed');
assert.equal(SRV.kindOf(opt('a', 'Carry Weight', { research: { target: { field: 'CarryWeight' } } })), null);
assert.equal(SRV.kindOf(opt('a', 'Car Top Speed')), null);
assert.equal(SRV.kindOf(opt('a', 'Attack Speed')), null);
assert.equal(SRV.kindOf(opt('a', 'Set Gold')), 'shown');
assert.equal(SRV.kindOf(opt('a', 'Gold Multiplier')), null);
assert.equal(SRV.kindOf({ ...opt('a', 'God Mode'), type: 'toggle' }), null);
assert.equal(SRV.kindOf(opt('a', 'Spawn Gold', { research: { kind: 'action' } })), null);
// decisions
assert.equal(e.decide('move', 10, 25).status, 'proven');
assert.equal(e.decide('move', 10, 10.3).status, 'failed');
assert.equal(e.decide('move', 0, 0).status, 'unknown');
assert.equal(e.decide('move', 10, 11.8).status, 'unknown');
assert.equal(e.decide('gamespeed', 10, 13).status, 'unknown');
assert.equal(e.decide('jump', 2, 4.5).status, 'proven');
// numbers on screen: 4321, 4,321, 4.321; never part of a longer number
assert(e.shownIn(['Gold 4,321'], 4321)); assert(e.shownIn(['4.321 cr'], 4321)); assert(!e.shownIn(['14321'], 4321)); assert(!e.shownIn(['43210'], 4321));
assert.equal(e.testValue('shown', { min: 0, max: 50 }, 0), null);
// 2026-12-08: on by default; a player's own "off" stays off
{ const dir = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'cdef-')); const s = e.settings(dir);
  assert.equal(s.get(), true, 'on by default'); s.set(false); assert.equal(s.get(), false, 'off stays off'); s.set(true); assert.equal(s.get(), true); }
// a fake game
(async () => {
  let pos = { x: 0, y: 0, z: 0 }, held = null, values = { speed: 100, fake: 7, gold: 250, wall: 100 }, on = {}, screen = [];
  const speedNow = () => (on.speed ? on.speed : values.speed);
  let key = '11', wallAt = null;
  const io = { async send(l) { if (l.startsWith('set cdm')) { held = 'move'; key = l.split(' ')[4] } else if (l.startsWith('set cdj')) held = 'jump'; else if (l.startsWith('stop')) held = null; return l === 'front' ? 'ok front' : 'ok' }, close() {} };
  let blocked = false;
  // W +x, S -x, A -y, D +y; an optional wall stops forward walking at x = wallAt
  const tick = () => { if (held !== 'move' || blocked) return; const s = speedNow() / 100, dx = { '11': s, '1f': -s, '1e': 0, '20': 0 }[key], dy = { '1e': -s, '20': s }[key] || 0;
    let nx = pos.x + dx; if (wallAt !== null && dx > 0 && nx > wallAt) nx = Math.max(pos.x, wallAt); pos = { ...pos, x: nx, y: pos.y + dy } };
  const timer = setInterval(tick, 50);
  const adapter = { async handle(a, v) {
    if (a === 'position') return { ...pos }; if (a === 'teleport') { pos = { x: v.x, y: v.y, z: v.z }; return { ok: true } }
    if (a === 'status') return { pid: 1, values: { s: on.speed ?? values.speed, f: on.fake ?? values.fake, g: on.gold ?? values.gold, w: on.wall ?? values.wall } };
    if (a === 'control') { const k = { s: 'speed', f: 'fake', g: 'gold', w: 'wall' }[v.id]; if (v.enabled) on[k] = v.value; else delete on[k]; if (k === 'gold') screen = v.enabled ? ['Credits ' + v.value.toLocaleString('en-US')] : ['Credits 250']; return {} }
    if (a === 'restore') { on = {}; return {} } throw Error('no ' + a) } };
  const d = { options: [opt('s', 'Move Speed'), opt('f', 'Sprint Speed'), opt('g', 'Credits')] };
  const out = await e.run({ d, adapter, input: io, wait: ms => new Promise(r => setTimeout(r, Math.min(ms, 1300))), readScreen: async () => screen.slice() });
  assert.equal(d.options[0].effect.status, 'proven'); assert(!d.options[0].customerHidden);
  assert.equal(d.options[1].effect.status, 'failed'); assert.equal(d.options[1].customerHidden, true); assert.equal(d.options[1].effectHidden, true);
  assert.equal(d.options[2].effect.status, 'proven');
  assert.deepEqual([out.proven, out.failed, out.unknown], [2, 1, 0]);
  assert.deepEqual(pos, { x: 0, y: 0, z: 0 }, 'character put back');
  // a wall: the character cannot move -> unknown, never hidden; a number never shown -> unknown
  blocked = true; screen = []; const d2 = { options: [opt('w', 'Walk Speed'), opt('g', 'Gold')] };
  const realControl = adapter.handle; adapter.handle = async (a, v) => { if (a === 'control' && v.id === 'g') return {}; return realControl(a, v) };
  const out2 = await e.run({ d: d2, adapter, input: io, wait: ms => new Promise(r => setTimeout(r, Math.min(ms, 1300))), readScreen: async () => ['Health 100'] });
  assert.equal(d2.options[0].effect.status, 'unknown'); assert(!d2.options[0].customerHidden);
  assert.equal(d2.options[1].effect.status, 'unknown'); assert(!d2.options[1].customerHidden);
  assert.equal(out2.failed, 0);
  // a trick hidden by an earlier failed test comes back when a new test proves it
  blocked = false; const d3 = { options: [opt('s', 'Move Speed', { customerHidden: true, effectHidden: true })] };
  adapter.handle = realControl; await e.run({ d: d3, adapter, input: io, wait: ms => new Promise(r => setTimeout(r, Math.min(ms, 1300))), readScreen: async () => [] });
  assert.equal(d3.options[0].effect.status, 'proven'); assert(!d3.options[0].customerHidden);
  // 2026-12-08: a game without a jump (Coral Island): walking works, Space lifts nobody -> the jump trick is hidden
  adapter.handle = async (a, v) => { if (a === 'status') return { pid: 1, values: { s: on.speed ?? values.speed, j: 420 } }; if (a === 'control' && v.id === 'j') return {}; return realControl(a, v) };
  const d4 = { options: [opt('s', 'Move Speed'), opt('j', 'Jump Height')] };
  const out4 = await e.run({ d: d4, adapter, input: io, wait: ms => new Promise(r => setTimeout(r, Math.min(ms, 1300))), readScreen: async () => [] });
  assert.equal(d4.options[0].effect.status, 'proven');
  assert.equal(d4.options[1].effect.status, 'failed'); assert.match(d4.options[1].effect.reason, /no jump/); assert.equal(d4.options[1].customerHidden, true); assert.equal(out4.failed, 1);
  // ...but when the character could not walk either (wall, menu), nothing is hidden
  blocked = true; const d5 = { options: [opt('s', 'Move Speed'), opt('j', 'Jump Height')] };
  await e.run({ d: d5, adapter, input: io, wait: ms => new Promise(r => setTimeout(r, Math.min(ms, 1300))), readScreen: async () => [] });
  assert.equal(d5.options[1].effect.status, 'unknown'); assert(!d5.options[1].customerHidden);
  // 2026-12-08 Coral Island: a chest right in front. Walking forward hits it after a step with the trick off AND on (same
  // distance), which used to hide working tricks. Now a free direction is picked first, and a stalled walk is never a failure.
  blocked = false; adapter.handle = realControl; wallAt = 0.6;
  const d6 = { options: [opt('s', 'Move Speed'), opt('f', 'Sprint Speed')] };
  await e.run({ d: d6, adapter, input: io, wait: ms => new Promise(r => setTimeout(r, Math.min(ms, 1300))), readScreen: async () => [] });
  assert.equal(d6.options[0].effect.status, 'proven', 'working trick proven in a free direction: ' + JSON.stringify(d6.options[0].effect));
  assert.equal(d6.options[1].effect.status, 'failed', 'a trick that really does nothing is still hidden (twice the same)');
  // walls all around: nothing is hidden
  wallAt = null; blocked = true; const d7 = { options: [opt('s', 'Move Speed'), opt('f', 'Sprint Speed')] };
  await e.run({ d: d7, adapter, input: io, wait: ms => new Promise(r => setTimeout(r, Math.min(ms, 1300))), readScreen: async () => [] });
  assert.equal(d7.options[1].effect.status, 'unknown'); assert(!d7.options[1].customerHidden);
  // a stalled walk (wall after a step in EVERY direction is not possible here; walk into the wall with only forward free) is never "failed"
  assert.equal(e.decide('move', 10, 10).status, 'failed', 'decide itself unchanged; the stall check sits in run()');
  clearInterval(timer);
  console.log('PASS: effect tests: measured tricks only, proven/failed/unknown rules, fake speed trick hidden, wall and unseen numbers never hidden, character put back, retest brings a trick back');
})().catch(err => { console.error('FAIL', err); process.exitCode = 1; process.exit(1) });
