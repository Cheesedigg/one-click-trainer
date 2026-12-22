require('./lib/brain-local.cjs');
const SRV=require('../rules/live/net-live.cjs'); // picking rules live on the server
'use strict';
// .NET live trainer (engine/net-live.cjs): paths, scan rows, picking, options, and the adapter against a fake bridge
// (connect to a running game with its token/port files, busy game keeps the connection, hold/off puts the value back).
const assert = require('node:assert'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const nl = require('../engine/net-live.cjs');

assert.ok(nl.PATH.test('StardewValley.Game1::_player.teamRoot.value.money'));
assert.ok(nl.PATH.test('Game.State::<Money>k__BackingField'));
assert.ok(!nl.PATH.test('Game1::player; rm -rf'));
assert.ok(!nl.PATH.test('NoSteps::'));
const rows = nl.scanRows(['# rows 4', 'StardewValley.Game1::_player.teamRoot.value.money\t500\t3\tiw', 'StardewValley.Game1::_player.netStamina\t270\t1\tfw', 'StardewValley.Game1::_player.dirtyTick\t5\t1\ti', 'Ionic.Zlib.DeflateManager::MEM_LEVEL_MAX\t9\t0\ti', 'StardewValley.Game1::_player.exhausted\t0\t1\tbw'].join('\n'));
assert.equal(rows.length, 5);
const picked = SRV.pick(rows, false).map(r => r.path.toLowerCase());
assert.deepEqual(picked.sort(), ['money', 'stamina']);
const opts = nl.optionsFor(SRV.pick(rows, false));
const money = opts.find(o => o.net.cheat.endsWith('.money')), stam = opts.find(o => o.net.cheat.endsWith('netStamina'));
assert.equal(money.name, 'Money'); assert.equal(money.category, 'Inventory'); assert.equal(stam.name, 'Stamina'); assert.ok(stam.step < 1);
assert.deepEqual(nl.slotFor(money), { id: money.id, cheat: money.net.cheat });
assert.equal(nl.pruneOptions([money, { ...money, id: 'dup' }]).length, 1);

(async () => {
  const pid = 999001, tk = 'ab'.repeat(24);
  fs.writeFileSync(path.join(os.tmpdir(), 'cheesedigg-net-' + pid + '.token'), tk);
  fs.writeFileSync(path.join(os.tmpdir(), 'cheesedigg-net-' + pid + '.port'), '47953');
  let value = 500, held = null, busy = false; const sent = [];
  const send = async (port, line) => { sent.push(line); assert.equal(line.slice(0, 48), tk); const cmd = line.slice(49).split(' ');
    if (cmd[0] === 'ping') return 'OK CheeseDigg-Net 1 6.0.32 Game ready';
    if (busy) throw Error('The game did not answer in time');
    if (cmd[0] === 'read') return cmd.slice(1).map(p => p + '\t' + value).join('\n');
    if (cmd[0] === 'hold') { held = Number(cmd[2]); value = held; return 'OK'; }
    if (cmd[0] === 'write') { value = Number(cmd[2]); return 'OK'; }
    if (cmd[0] === 'unhold' || cmd[0] === 'unholdall') { held = null; return 'OK'; }
    if (cmd[0] === 'holds') return ''; return 'ERR unknown command'; };
  const realReady = nl.bridgeReady; // the adapter needs the bridge file; the real one is built by scripts/build-dotnet-bridge.cjs
  if (!realReady()) { console.log('SKIP adapter part: build the bridge first'); return; }
  const a = nl.createNetAdapter({ label: 'Test', findPid: async () => pid, send, sleep: async () => {}, timers: { setInterval: () => 1, clearInterval: () => {} } });
  const st = await a.handle('attach', { executable: 'C:\\x\\Game.exe', install: 'C:\\x', name: 'Test', appId: '', slots: [nl.slotFor(money)] });
  assert.equal(st.values[money.id], 500);
  let s = await a.handle('control', { id: money.id, enabled: true, value: 7777 });
  assert.equal(s.values[money.id], 7777); assert.equal(held, 7777);
  busy = true; await assert.rejects(a.handle('status'), /busy/); busy = false;
  s = await a.handle('status'); assert.equal(s.connected, true); // a slow answer kept the connection
  s = await a.handle('control', { id: money.id, enabled: false });
  assert.equal(value, 500); assert.equal(held, null);
  await a.handle('detach');
  for (const e of ['token', 'port']) fs.rmSync(path.join(os.tmpdir(), 'cheesedigg-net-' + pid + '.' + e), { force: true });
  console.log('PASS: .NET live trainer: paths, scan rows, picking (plumbing/library/bool skipped), options, connect by token/port, busy game keeps the connection, hold + exact restore');
})().catch(e => { console.error(e); process.exit(1); });
