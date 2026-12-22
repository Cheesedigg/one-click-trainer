'use strict';
// 0.10.608: Improve with AI on Unreal builds must not add a value that is already a cheat (labels differ), and must not
// fold two different values that only share a class + field name (stamina vs health component).
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const builder = require('../engine/game-builder.cjs');
(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-aidedupe-')), dir = path.join(profile, 'my-builds'); fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(path.join(profile, 'builder-scans'));
  const opt = (id, name, kind, target) => ({ id, name, category: 'Player', type: 'number', min: 0, max: 5, step: 1, default: 2, implementation: 'unreal-generic-v1', research: { kind, target }, allowUntested: true });
  const d = { id: 'my-5550001', name: 'UE Test', adapter: 'unreal-generic', engine: 'unreal-4', privateBuild: true, revision: 1, observedBuild: { steamBuildId: '1', sha256: 'A'.repeat(64), executable: 'G/Binaries/Win64/G-Win64-Shipping.exe' }, unreal: { addresses: { objects: '0x1', names: '0x2' } },
    options: [opt('walk-speed', 'Walk Speed', 'multiplier', { anchor: 'movement', field: 'MaxWalkSpeed', via: [] })] };
  fs.writeFileSync(path.join(dir, d.id + '.json'), JSON.stringify(d));
  const cands = [
    { name: 'Walk Speed', kind: 'multiplier', valueType: 'engine', target: { anchor: 'movement', field: 'MaxWalkSpeed', via: [], class: 'CharacterMovement' } },
    { name: 'current Value', kind: '', valueType: 'Float = 420', target: { namespace: '', class: 'C_PlayerStatisticComponent', field: 'currentValue', anchor: 'pawn', via: ['StaminaComponent'] } },
    { name: 'current Value', kind: '', valueType: 'Float = 400', target: { namespace: '', class: 'C_PlayerStatisticComponent', field: 'currentValue', anchor: 'pawn', via: ['HealthComponent'] } },
    { name: 'Extra Life Cooldown', kind: '', valueType: 'Float = 0 · pawn', target: { namespace: '', class: 'PlayerCharacter', field: 'ExtraLifeCooldown', anchor: 'pawn', via: [] } },
    { name: 'Fly Speed', kind: '', valueType: 'Float = 0 · pawn', target: { namespace: '', class: 'PlayerCharacter', field: 'FlyBoost', anchor: 'pawn', via: [] } }];
  fs.writeFileSync(path.join(profile, 'builder-scans', 'ai-5550001.json'), JSON.stringify({ v: 2, game: 'UE Test', engine: 'unreal-4', candidates: cands }));
  const b = builder.create({ profile });
  const r = await b.aiApply({ id: d.id, model: 'Claude Haiku 5.5', picks: [
    { i: 0, name: 'Faster Walking', kind: 'multiplier', category: 'Movement', description: 'x' },
    { i: 1, name: 'Infinite Stamina', kind: 'vital', category: 'Player', description: 'x' },
    { i: 2, name: 'Infinite Health', kind: 'vital', category: 'Player', description: 'x' },
    { i: 3, name: 'Instant Extra Life', kind: 'reduce', category: 'Combat', description: 'x' },
    { i: 4, name: 'Fly Boost', kind: 'multiplier', category: 'Movement', description: 'x' }] });
  const out = JSON.parse(fs.readFileSync(path.join(dir, d.id + '.json'), 'utf8'));
  const visible = out.options.filter(o => !o.dupHidden);
  assert.equal(out.options.filter(o => o.research.target.field === 'MaxWalkSpeed').length, 1, 'the existing Walk Speed is not added a second time');
  assert.equal(r.added, 3, 'stamina, health and the cooldown are added');
  const cd = out.options.find(o => o.name === 'Instant Extra Life'); assert.equal(cd.research.kind, 'drain', 'a cooldown that reads 0 is held at zero instead of scaled'); assert.equal(cd.type, 'toggle');
  assert.ok(require('../engine/unreal-generic.cjs').slotFor(cd), 'the Unreal trainer accepts it');
  assert.ok(!out.options.some(o => o.name === 'Fly Boost'), 'scaling another value that reads 0 is left out');
  assert.ok(visible.some(o => o.name === 'Infinite Stamina') && visible.some(o => o.name === 'Infinite Health'), 'same class + field on different components are not folded together');
  fs.rmSync(profile, { recursive: true, force: true });
  console.log('PASS ai dedupe: Unreal duplicates with a different label are recognised; different components with the same field name are kept');
})().catch(e => { console.error(e); process.exit(1); });
