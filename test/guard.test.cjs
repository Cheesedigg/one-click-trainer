'use strict';
// Online games and games with anti-cheat are refused, and no option switches that off.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const guard = require('../engine/online-guard.cjs');
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-guard-'));
  try {
    assert.equal((await guard.check({ installPath: dir, name: 'Quiet Farm' })).allowed, true);
    assert.equal((await guard.check({ installPath: dir, name: 'Fortnite' })).allowed, false);
    assert.equal(guard.nameReasons('FIFA 23').length, 1);
    assert.equal((await guard.check({ installPath: dir, name: 'X', storeDetails: { features: ['Online PvP'] } })).allowed, false);
    fs.writeFileSync(path.join(dir, 'EasyAntiCheat_EOS_Setup.exe'), '');
    const r = await guard.check({ installPath: dir, name: 'Quiet Farm', developer: true, allowOff: ['easy-anticheat'] });
    assert.equal(r.allowed, false); assert.match(guard.message(r), /Easy Anti-Cheat/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  console.log('PASS: online and anti-cheat games are refused');
})().catch(e => { console.error(e); process.exit(1); });
// anti-cheat added after a build was made: checking and opening that build are refused too
(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-guard-p-')), game = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-guard-g-'));
  try {
    assert.equal(guard.storeReasons({ features: ['Single-player', 'Valve Anti-Cheat enabled'] }).length, 1);
    fs.mkdirSync(path.join(profile, 'my-builds')); fs.mkdirSync(path.join(game, 'EasyAntiCheat'));
    fs.writeFileSync(path.join(profile, 'my-builds', 'my-1.json'), JSON.stringify({ id: 'my-1', name: 'Quiet Farm', adapter: 'unity-generic', observedBuild: { executable: 'Farm.exe', sha256: 'A'.repeat(64), steamBuildId: '1' }, options: [] }));
    let attached = false;
    const b = require('../engine/game-builder.cjs').create({ profile, running: async () => true, launch: async () => { attached = true; return true; }, inspect: async () => ({ installed: true, install: game, build: '1', sha256: 'A'.repeat(64) }),
      adapterFor: () => ({ handle: async a => { if (a === 'attach' || a === 'control') attached = true; return { controls: {}, values: {} }; }, stop: async () => {} }) });
    await assert.rejects(b.check({ id: 'my-1' }), /Easy Anti-Cheat/); await assert.rejects(b.openGame({ id: 'my-1' }), /Easy Anti-Cheat/);
    assert.equal(attached, false, 'the game was never touched');
  } finally { for (const d of [profile, game]) fs.rmSync(d, { recursive: true, force: true }); }
})().catch(e => { console.error(e); process.exit(1); });
