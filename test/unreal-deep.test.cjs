'use strict';
// 0.10.610: Ask for a cheat's deep search on Unreal builds uses every value Check in game read (wide-<n>.json, engine unreal).
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const builder = require('../engine/game-builder.cjs');
(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-uedeep-')), dir = path.join(profile, 'my-builds'), scans = path.join(profile, 'builder-scans'); fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(scans);
  const d = { id: 'my-5550002', name: 'UE Deep', adapter: 'unreal-generic', engine: 'unreal-4', privateBuild: true, revision: 1, observedBuild: { steamBuildId: '1', sha256: 'A'.repeat(64), executable: 'G/Binaries/Win64/G-Win64-Shipping.exe' }, unreal: { addresses: { objects: '0x1', names: '0x2' } }, options: [] };
  fs.writeFileSync(path.join(dir, d.id + '.json'), JSON.stringify(d));
  fs.writeFileSync(path.join(scans, 'ai-5550002.json'), JSON.stringify({ v: 2, game: 'UE Deep', engine: 'unreal-4', candidates: [{ name: 'Gold', kind: '', valueType: 'UInt32 = 608', target: { namespace: '', class: 'C_GoldWallet', field: 'currentGold', anchor: 'pawn', via: ['goldWalletComponent'] } }] }));
  fs.writeFileSync(path.join(scans, 'wide-5550002.json'), JSON.stringify({ v: 2, engine: 'unreal', actions: [], fields: [
    { c: 'C_GoldWallet', f: 'currentGold', t: 'UInt32 = 608', ue: { anchor: 'pawn', via: ['goldWalletComponent'] } },
    { c: 'C_FishingConfig', f: 'defaultFishHP', t: 'Float = 75', ue: { anchor: 'pawn', via: ['FishingComponent', 'config'] } },
    { c: 'C_FishingConfig', f: 'reactionWindow', t: 'Float = 1.2', ue: { anchor: 'pawn', via: ['FishingComponent', 'config'] } },
    { c: 'C_PlayerStats', f: 'Luck', t: 'Int = 3', ue: { anchor: 'pawn', via: ['Stats'] } }],
    actions: [{ c: 'C_FishingComponent', m: 'StartFishingMinigame', ue: { anchor: 'pawn', via: ['FishingComponent'] } }, { c: 'BP_Player_C', m: 'UnlockAllRecipes', ue: { anchor: 'pawn', via: [] } }] }));
  const b = builder.create({ profile });
  assert.equal(await b.wideCan({ id: d.id }), true, 'Unreal builds can use deep search');
  const idx = await b.wideIndex({ id: d.id }); assert.equal(idx.total, 4); assert.ok(idx.classes.includes('C_FishingConfig'));
  const m = await b.wideMatch({ id: d.id, classes: ['C_FishingConfig'], words: ['fish', 'gold'] });
  assert.ok(!m.some(c => c.target.field === 'currentGold'), 'values already in the shortlist are not offered again');
  const fish = m.find(c => c.target.field === 'defaultFishHP'); assert.ok(fish, 'matching values are found');
  assert.deepEqual({ anchor: fish.target.anchor, via: fish.target.via }, { anchor: 'pawn', via: ['FishingComponent', 'config'] }, 'Unreal address kept');
  await b.aiApply({ id: d.id, picks: [{ i: 1, name: 'Weaker Fish', kind: 'reduce', category: 'World', description: 'x' }], extra: m, asked: 'easier fishing' });
  const out = JSON.parse(fs.readFileSync(path.join(dir, d.id + '.json'), 'utf8'));
  const o = out.options.find(x => x.name === 'Weaker Fish'); assert.ok(o, 'the deep pick becomes a cheat');
  assert.equal(o.implementation, 'unreal-generic-v1'); assert.deepEqual(o.research.target.via, ['FishingComponent', 'config']); assert.equal(o.asked, true);
  assert.ok(require('../engine/unreal-generic.cjs').slotFor(o), 'the Unreal trainer accepts it');
  // 0.10.612: game actions on Unreal
  const ug = require('../engine/unreal-generic.cjs');
  const m2 = await b.wideMatch({ id: d.id, classes: [], words: ['unlock', 'recipes'] });
  const act = m2.find(c => c.action); assert.ok(act && act.target.field === 'UnlockAllRecipes()' && act.target.anchor === 'pawn', 'matching game functions are offered as actions');
  await b.aiApply({ id: d.id, picks: [{ i: 1 + m2.indexOf(act) - 1 + 1, name: 'Unlock All Recipes', kind: 'action', category: 'World', description: 'x' }], extra: m2, asked: 'unlock all recipes' }).catch(e => { throw e });
  const out2 = JSON.parse(fs.readFileSync(path.join(dir, d.id + '.json'), 'utf8'));
  const ao = out2.options.find(x => x.research?.kind === 'action'); assert.ok(ao, 'the action pick becomes a cheat');
  assert.equal(ug.callFor(ao), 'pawn||UnlockAllRecipes'); assert.equal(ug.slotFor(ao), null, 'an action has no value slot');
  assert.deepEqual(ug.moduleFor(d.id).prepareControl({ id: ao.id, enabled: true }, ao), { action: 'call', value: { call: 'pawn||UnlockAllRecipes', id: ao.id } });
  assert.equal(ug.moduleFor(d.id).prepareControl({ id: ao.id, enabled: false }, ao).action, 'call-off');
  assert.equal(ug.callFor({ ...ao, research: { kind: 'action', call: { anchor: 'pawn', via: [], function: 'x;rm' } } }), null, 'bad names refused');
  assert.equal(ug.callFor({ ...ao, research: { kind: 'action', call: { anchor: 'gameinstance', via: [], function: 'Go' } } }), null, 'unknown anchors refused');
  fs.rmSync(profile, { recursive: true, force: true });
  console.log('PASS unreal deep search: wide list from Check in game, word/class match with Unreal addresses, deep picks become trainer cheats; game functions become action cheats');
})().catch(e => { console.error(e); process.exit(1); });
