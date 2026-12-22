'use strict';
require('./lib/brain-local.cjs');
const SRV=require('../rules/live/effect-check.cjs'); // test kinds are decided on the server
// 0.10.782 lock tests: stamina/energy locks by sprinting, ammo locks by firing; probes read on/off locks' real numbers.
const assert = require('assert'); const ec = require('../engine/effect-check.cjs');
const T = (id, name, field, kind = 'vital') => ({ id, name, type: 'toggle', min: 1, max: 1, implementation: 'unreal-generic-v1', research: { kind, target: { anchor: 'pawn', field, via: [] } }, check: { status: 'passed' } });
const N = (id, name, cheat) => ({ id, name, type: 'number', min: 0, max: 999, default: 100, implementation: 'lua-live-v1', lua: { cheat }, check: { status: 'passed' } });
assert.strictEqual(SRV.kindOf(T('a', 'Lock Stamina', 'Stamina')), 'sprint');
assert.strictEqual(SRV.kindOf(T('b', 'Infinite Ammo', 'CurrentValue')), 'fire');
assert.strictEqual(SRV.kindOf(T('c', 'Lock Health', 'Health')), 'fall', 'health locks: short fall'); assert.strictEqual(SRV.kindOf(N('h', 'Health', '_G.player.health')), 'vital', 'engines without a fall test keep the screen test'); assert.strictEqual(SRV.kindOf(T('c2', 'Lock Health', 'MaxHealth')), null);
assert.strictEqual(SRV.kindOf(T('d', 'Stamina Regen', 'StaminaRegen')), null);
assert.strictEqual(SRV.kindOf(T('e', 'Max Stamina', 'MaxStamina', 'multiplier')), null);
assert.strictEqual(SRV.kindOf(N('f', 'Stamina', '_G.player.stamina')), 'sprint');
assert.strictEqual(SRV.kindOf(T('g', 'Shield Energy', 'ShieldEnergy')), null);
// probes: only for on/off locks, read-only number twins on the same value
const def = SRV.probes({ options: [T('a', 'Lock Stamina', 'Stamina'), T('c', 'Lock Health', 'Health'), N('f', 'Stamina', 'x')] });
assert.deepStrictEqual(def.options.filter(o => o.probe).map(o => o.id), ['a-cdprobe', 'c-cdprobe']);
assert.strictEqual(def.options.find(o => o.probe).research.kind, 'currency');
// decide
assert.strictEqual(ec.decideDrain(100, 80, 100, 100, 'sprint').status, 'proven');
assert.strictEqual(ec.decideDrain(100, 80, 100, 82, 'sprint').status, 'failed');
assert.strictEqual(ec.decideDrain(100, 100, 100, 100, 'sprint').status, 'unknown', 'no use with it off = unknown, never hidden');
assert.strictEqual(ec.decideDrain(100, 80, 100, 90, 'sprint').status, 'unknown'); assert.strictEqual(ec.decideDrain(100, 80, 100, 94.4, 'sprint').status, 'proven', 'a lock caught part-way (28%) still counts');
// full run with a fake game
function game({ holds }) {
  const s = { v: { 'a-cdprobe': 100, f: 50, 'ammo-cdprobe': 40 }, on: {}, pos: { x: 0, y: 0, z: 0, scene: 'm' }, act: null };
  const adapter = { async handle(a, v) {
    if (a === 'position') return { ...s.pos };
    if (a === 'teleport') { s.pos = { ...s.pos, x: v.x, y: v.y, z: v.z }; return {} }
    if (a === 'status') return { pid: 7, values: { ...s.v } };
    if (a === 'control') { s.on[v.id] = v.enabled; return { values: s.v } }
    return {};
  } };
  const lockedKey = id => id === 'a' ? 'a-cdprobe' : id;
  const input = { async send(l) {
    if (l === 'front') return 'ok front';
    if (/^set cdm/.test(l)) { s.pos.x += 5; for (const id of ['a', 'f']) if (!(s.on[id] && holds)) s.v[lockedKey(id)] -= 20 }
    if (/^set cdf/.test(l)) { if (!(s.on.ammo && holds)) s.v['ammo-cdprobe'] -= 6 }
    return 'ok' } };
  return { adapter, input, s };
}
(async () => {
  for (const holds of [true, false]) {
    const d = { options: [T('a', 'Lock Stamina', 'Stamina'), N('f', 'Stamina', '_G.player.stamina'), { ...T('ammo', 'Infinite Ammo', 'CurrentValue') }] };
    const g = game({ holds });
    const out = await ec.run({ d, adapter: g.adapter, input: g.input, wait: async () => {}, pid: 7 });
    for (const o of d.options) assert.strictEqual(o.effect.status, holds ? 'proven' : 'failed', o.name + ' ' + holds);
    assert.strictEqual(!!d.options[0].customerHidden, !holds);
    assert.strictEqual(g.s.pos.x, 0, 'character put back');
    assert.strictEqual(out.tested, 3);
  }
  // health lock: falls from 4 m (no damage) then 7 m (damage) with it off, the same height with it on
  for (const holds of [true, false]) {
    const s = { hp: 100, pos: { x: 0, y: 0, z: 0, scene: 'm' }, on: false, falls: [] };
    const adapter = { async handle(a, v) {
      if (a === 'position') return { ...s.pos };
      if (a === 'teleport') { const h = v.z - s.pos.z; if (h > 0) { s.falls.push(h); if (h >= 600 && !(s.on && holds)) s.hp -= 15; s.pos = { ...s.pos, ...v } } else s.pos = { ...s.pos, ...v }; return {} }
      if (a === 'status') return { pid: 7, values: { 'hl-cdprobe': s.hp } };
      if (a === 'control') { s.on = v.enabled; return {} }
      return {} } };
    const d = { adapter: 'unreal-generic', options: [T('hl', 'Lock Health', 'Health')] };
    await ec.run({ d, adapter, input: { async send(l) { return l === 'front' ? 'ok front' : 'ok' } }, wait: async () => {}, pid: 7 });
    assert.deepStrictEqual(s.falls, [400, 700, 700], 'tries 4 m, then 7 m, then 7 m with the lock on');
    assert.strictEqual(d.options[0].effect.status, holds ? 'proven' : 'failed');
  }
  // 0.10.883 idle: oxygen / hunger meters run down by themselves; watched with the lock off, then on (no keys pressed)
  assert.strictEqual(SRV.kindOf(T('ox', 'Infinite Oxygen', 'OxygenLevel')), 'idle');
  assert.strictEqual(SRV.kindOf(T('hu', 'No Hunger', 'Hunger')), 'idle');
  assert.strictEqual(SRV.kindOf(T('om', 'Oxygen Use', 'OxygenUseMultiplier')), null, 'multipliers are not meters');
  assert.deepStrictEqual(SRV.probes({ options: [T('ox', 'Infinite Oxygen', 'OxygenLevel')] }).options.filter(o => o.probe).map(o => o.id), ['ox-cdprobe']);
  assert.strictEqual(ec.decideDrain(1, 0.9, 1, 1, 'idle').status, 'proven', '0..1 meters count');
  assert.strictEqual(ec.decideDrain(1, 1, 1, 1, 'idle').status, 'unknown', 'no drain here = unknown, never hidden');
  for (const [holds, drains] of [[true, true], [false, true], [true, false]]) {
    const s = { ox: 1, on: false, keys: 0, t: 0 };
    const adapter = { async handle(a, v) {
      if (a === 'status') return { pid: 7, values: { 'ox-cdprobe': s.ox } };
      if (a === 'control') { s.on = v.enabled; if (v.enabled && holds) s.ox = Math.max(s.ox, 1); return {} }
      if (a === 'position') return { x: 0, y: 0, z: 0, scene: 'm' };
      return {} } };
    const wait = async ms => { if (drains) { s.ox -= ms / 1000 * 0.014; if (s.on && holds) s.ox = 1 } };
    const d = { adapter: 'unreal-generic', options: [T('ox', 'Infinite Oxygen', 'OxygenLevel')] };
    await ec.run({ d, adapter, input: { async send(l) { if (l !== 'front' && !/^game /.test(l)) s.keys++; return l === 'front' ? 'ok front' : 'ok' } }, wait, pid: 7 });
    assert.strictEqual(d.options[0].effect.status, !drains ? 'unknown' : holds ? 'proven' : 'failed', 'idle ' + holds + ' ' + drains);
    assert.strictEqual(!!d.options[0].customerHidden, drains && !holds);
    assert.strictEqual(s.keys, 0, 'the idle test never presses keys');
  }
  // 0.10.884 gravity is measured with the jump test at 40 % gravity
  const G = { id: 'gr', name: 'Gravity Scale', type: 'number', min: -100, max: 100, default: 1, implementation: 'unity-generic-v1', research: { kind: 'multiplier', target: { field: 'gravityScale', via: [] } }, check: { status: 'passed' } };
  assert.strictEqual(SRV.kindOf(G), 'jump'); assert.strictEqual(ec.testValue('jump', G, 1), 0.4); assert.strictEqual(ec.testValue('jump', { ...G, min: -100 }, -9.81).toFixed(3), '-3.924');
  console.log('PASS effect lock tests: idle meters watched without input, stamina by sprinting, ammo by firing, probes for on/off locks, failing locks hidden, unknown never hidden; health locks by a short fall');
})().catch(e => { console.error(e); process.exit(1) });
