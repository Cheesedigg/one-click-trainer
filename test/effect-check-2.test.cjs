'use strict';
require('./lib/brain-local.cjs');
const SRV=require('../rules/live/effect-check.cjs'); // test kinds are decided on the server
// 0.10.763 effect tests part 2: god mode hit test, health-like numbers on screen, "Not tested in game" for the rest
const assert = require('node:assert/strict');
const e = require('../engine/effect-check.cjs');
// which test each trick gets
assert.equal(SRV.kindOf({ type: 'toggle', cr: { key: 'god' } }), 'god');
assert.equal(SRV.kindOf({ type: 'toggle', src: { key: 'god' } }), null);
assert.equal(SRV.kindOf({ type: 'toggle', src: { key: 'noclip' } }), null);
// speeds used only while flying / swimming / crouching are never measured by walking
for (const name of ['Fly Speed', 'Swim Speed', 'Crouch Speed', 'Climb Speed', 'MaxFlySpeed', 'MaxSwimSpeed']) assert.equal(SRV.kindOf({ type: 'number', name, min: 0, max: 5000 }), null, name);
assert.equal(SRV.kindOf({ type: 'number', name: 'Walk Speed', min: 0, max: 5000 }), 'move');
assert.equal(SRV.kindOf({ type: 'number', name: 'Health', min: 0, max: 100 }), 'vital');
assert.equal(SRV.kindOf({ type: 'number', name: 'Stamina', min: 0, max: 250 }), 'sprint'); /* 0.10.782: stamina is tested by sprinting */ assert.equal(SRV.kindOf({ type: 'number', name: 'Mana', min: 0, max: 250 }), 'vital');
assert.equal(SRV.kindOf({ type: 'number', name: 'Max Health', min: 0, max: 1000 }), null);
assert.equal(SRV.kindOf({ type: 'number', name: 'Health Regen Rate', min: 0, max: 100 }), null);
assert.equal(SRV.kindOf({ type: 'number', name: 'Ammo', min: 0, max: 999 }), 'fire'); /* 0.10.782: ammo is tested by firing */ assert.equal(SRV.kindOf({ type: 'number', name: 'Arrows', min: 0, max: 999 }), 'shown');
// vital test value: an unusual number below the current one, inside the range
assert.equal(e.testValue('vital', { min: 0, max: 100 }, 100), 93);
assert.equal(e.testValue('vital', { min: 0, max: 100 }, 70), 63);
assert.equal(e.testValue('vital', { min: 0, max: 300 }, 255), 248);
assert.equal(e.testValue('vital', { min: 0, max: 10 }, 5), null);
// hit decisions
assert.equal(e.decideHit({ before: 100, after: 90 }, { before: 100, after: 100 }).status, 'proven');
assert.equal(e.decideHit({ before: 100, after: 90 }, { before: 100, after: 90 }).status, 'unknown');
assert.equal(e.decideHit({ before: 100, after: 100 }, { before: 100, after: 100 }).status, 'unknown');
assert.equal(e.decideHit(null, null, 'no safe way to read health in this game').reason, 'This game has no safe way to test it');
// a full run with a fake game: god mode works, the fake god does nothing, the rest is marked untested
(async () => {
  const state = { hp: 100, god: false, fake: false, on: {} };
  const adapter = { async handle(a, v) {
    if (a === 'status') return { pid: 1, values: {} };
    if (a === 'position') return null;
    if (a === 'control') { if (v.id === 'god') state.god = v.enabled; return {}; }
    if (a === 'restore') return {};
    if (a === 'effect-hurt') { const before = state.hp; if (!state.god) state.hp -= 10; const after = state.hp; state.hp = before; return { before, after }; }
    throw Error('no ' + a);
  } };
  const d = { options: [
    { id: 'god', name: 'God Mode', type: 'toggle', cr: { key: 'god' }, check: { status: 'passed' } },
    { id: 'fakegod', name: 'Fake God', type: 'toggle', cr: { key: 'god' }, check: { status: 'passed' } },
    { id: 'detect', name: 'Invisible', type: 'toggle', cr: { key: 'detect' }, check: { status: 'passed' } },
    { id: 'failedone', name: 'Broken', type: 'toggle', cr: { key: 'tai' }, check: { status: 'failed' } },
  ] };
  // the fake god: the adapter ignores it, so health still drops with it on
  const out = await e.run({ d, adapter, input: { send: async () => 'ok front', close() {} }, pid: 1, wait: async () => {}, readScreen: async () => [] });
  assert.equal(d.options[0].effect.status, 'proven');
  assert.equal(d.options[1].effect.status, 'unknown'); assert.notEqual(d.options[1].customerHidden, true);
  assert.equal(d.options[2].effect.status, 'untested'); assert.notEqual(d.options[2].customerHidden, true);
  assert.equal(d.options[3].effect, undefined);
  assert.equal(state.hp, 100);
  assert.equal(out.untested, 1);
  // a Fly Speed trick hidden by an older walking test comes back as "not tested"
  const d3 = { options: [{ id: 'fly', type: 'number', name: 'Fly Speed', min: 0, max: 5000, check: { status: 'passed' }, effect: { status: 'failed', kind: 'move' }, effectHidden: true, customerHidden: true }] }; SRV.markUntested(d3, {});
  assert.equal(d3.options[0].effect.status, 'untested'); assert.notEqual(d3.options[0].customerHidden, true);
  // an earlier proven result is never overwritten by "untested"
  const d2 = { options: [{ id: 'x', type: 'toggle', name: 'X', check: { status: 'passed' }, effect: { status: 'proven' } }] }; SRV.markUntested(d2, {});
  assert.equal(d2.options[0].effect.status, 'proven');
  // a movement trick the game ignores here: hidden on its first test, but kept visible when an earlier test proved it
  const mk = proven => ({ options: [{ id: 'spd', name: 'Move Speed', type: 'number', min: 20, max: 1000, check: { status: 'passed' }, ...(proven ? { effect: { status: 'proven', kind: 'move', at: '2026-12-06T00:00:00Z' } } : {}) }] });
  const mover = () => { let p = { x: 0, y: 0, z: 0 }, cur = 100, held = false; return { async handle(a, v) {
    if (a === 'status') return { pid: 1, values: { spd: cur } };
    if (a === 'position') { if (held) { const now = Date.now(); p = { x: p.x + (now - held) * 0.005, y: p.y, z: p.z }; held = now; } return { ...p }; }
    if (a === 'teleport') { p = { x: v.x, y: v.y, z: v.z }; return {}; }
    if (a === 'control') { cur = v.enabled ? v.value : 100; return {}; } if (a === 'restore') { cur = 100; return {}; }
    throw Error('no ' + a);
  }, hold(on) { held = on ? Date.now() : false } }; };
  for (const proven of [false, true]) {
    const ad = mover(); const dd = mk(proven);
    const io = { send: async l => { if (/^set cdm/.test(l)) ad.hold(true); if (/^stop cdm/.test(l)) ad.hold(false); return /^front/.test(l) ? 'ok front' : 'ok'; }, close() {} };
    await e.run({ d: dd, adapter: ad, input: io, pid: 1, wait: async () => {}, readScreen: async () => [] });
    const o = dd.options[0];
    if (!proven) { assert.equal(o.effect.status, 'failed', JSON.stringify(o.effect)); assert.equal(o.customerHidden, true); }
    else { assert.equal(o.effect.status, 'unknown'); assert.notEqual(o.customerHidden, true); assert.equal(o.effect.provenAt, '2026-12-06T00:00:00Z'); }
  }
  // walking into another area (door / loading zone): no teleport back with old coordinates, later movement tests stop
  { let p = { x: 0, y: 0, z: 0, scene: 'street' }; const tps = [];
    const ad = { async handle(a, v) { if (a === 'status') return { pid: 1, values: { w: 100, j: 1 } }; if (a === 'position') return { ...p }; if (a === 'teleport') { tps.push(v); p = { ...v, scene: p.scene }; return {} } if (a === 'control' || a === 'restore') return {}; throw Error('no ' + a) } };
    const io = { send: async l => { if (/^stop cdm/.test(l)) p = { x: 900, y: 0, z: 0, scene: 'plaza' }; return /^front/.test(l) ? 'ok front' : 'ok' }, close() {} };
    const dd = { options: [{ id: 'w', name: 'Walk Speed', type: 'number', min: 0, max: 5000, check: { status: 'passed' } }, { id: 'j', name: 'Jump Height', type: 'number', min: 0, max: 50, check: { status: 'passed' } }] };
    await e.run({ d: dd, adapter: ad, input: io, pid: 1, wait: async () => {}, readScreen: async () => [] });
    assert.equal(tps.length, 0, 'no teleport into the old area'); assert.equal(dd.options[0].effect.status, 'unknown'); assert.equal(dd.options[1].effect.status, 'unknown'); assert.notEqual(dd.options[0].customerHidden, true); }
  console.log('PASS effect tests part 2 (an earlier proof keeps a movement trick visible; another area stops the walking tests):');
  console.log('PASS effect tests part 2: god mode hit test (proven / hit still lands = unknown, never hidden), health-like numbers on screen, untested marked but never hidden, health put back');
})().catch(err => { console.error(err); process.exit(1); });
