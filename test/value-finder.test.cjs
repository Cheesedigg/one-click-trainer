'use strict';
// "Find a value" (0.10.590): the real helper against a small stand-in "game" process holding gold (int), health (float), score (double).
const assert = require('node:assert'), path = require('node:path'), { spawn } = require('node:child_process');
const root = path.join(__dirname, '..');
const GAME = `const i=new Int32Array(4),f=new Float32Array(4),d=new Float64Array(4);i[1]=7654321;f[1]=8765.25;d[1]=98765.5;
process.stdin.on('data',b=>{for(const l of String(b).split('\\n')){const [c,k,v]=l.trim().split(' ');if(c==='set'){if(k==='gold')i[1]=+v;if(k==='hp')f[1]=+v;if(k==='score')d[1]=+v}if(c==='get')console.log(JSON.stringify({gold:i[1],hp:f[1],score:d[1]}))}});setInterval(()=>{},1000);console.log('ready');`;
(async () => {
  const game = spawn(process.execPath, ['-e', GAME], { stdio: ['pipe', 'pipe', 'inherit'] }); let out = ''; game.stdout.on('data', b => { out += b; });
  const read = async () => { out = ''; game.stdin.write('get\n'); for (let n = 0; n < 100 && !out.includes('}'); n++) await new Promise(r => setTimeout(r, 20)); return JSON.parse(out.trim().split('\n').pop()); };
  for (let n = 0; n < 200 && !out.includes('ready'); n++) await new Promise(r => setTimeout(r, 20));
  const vf = require(path.join(root, 'engine/value-finder.cjs')).create();
  try {
    await assert.rejects(() => vf.first(5), /Connect to a game first/);
    let s = await vf.open({ pid: game.pid, game: 'test', name: 'Test' }); assert.strictEqual(s.open, true); assert.strictEqual(s.bits, 64);
    await assert.rejects(() => vf.first('DROP TABLE'), /Type a number/);
    // gold (int32): find, change in the "game", narrow down, set, hold
    s = await vf.first(7654321); assert.ok(s.count >= 1, 'gold found: ' + s.count);
    game.stdin.write('set gold 7654000\n'); await new Promise(r => setTimeout(r, 80));
    s = await vf.next(7654000); assert.ok(s.count >= 1 && s.count <= 5, 'narrowed to ' + s.count); assert.ok(s.items.some(x => x.type === 'i32' && x.value === '7654000'));
    s = await vf.set(999); assert.ok(s.written >= 1); assert.strictEqual((await read()).gold, 999);
    s = await vf.hold(555); assert.strictEqual(s.holding, true); await new Promise(r => setTimeout(r, 250)); game.stdin.write('set gold 1\n'); await new Promise(r => setTimeout(r, 350)); assert.strictEqual((await read()).gold, 555, 'held');
    s = await vf.hold(0, false); assert.strictEqual(s.holding, false); game.stdin.write('set gold 42\n'); await new Promise(r => setTimeout(r, 300)); assert.strictEqual((await read()).gold, 42, 'no longer held');
    // undo: the game changed it meanwhile -> left alone; then a fresh change is put back to the game's value before
    s = await vf.undo(); assert.strictEqual(s.restored, 0); assert.ok(s.changed >= 1); await vf.next(42); await vf.set(31337); assert.strictEqual((await read()).gold, 31337); s = await vf.undo(); assert.ok(s.restored >= 1); assert.strictEqual((await read()).gold, 42, 'undo puts the old value back');
    // went up / went down / same (0.10.595), without typing numbers
    { await vf.reset(); let c = await vf.first(42); const many = c.count; game.stdin.write('set gold 60\n'); await new Promise(r => setTimeout(r, 80)); c = await vf.compare('up'); assert.ok(c.count >= 1 && c.count <= many, 'went up: ' + c.count); assert.ok(c.items.some(x => x.value === '60')); c = await vf.compare('same'); assert.ok(c.items.some(x => x.value === '60'));
      game.stdin.write('set gold 50\n'); await new Promise(r => setTimeout(r, 80)); c = await vf.compare('down'); assert.ok(c.items.some(x => x.value === '50')); await assert.rejects(() => vf.compare('sideways'), /Choose how/); game.stdin.write('set gold 42\n'); await new Promise(r => setTimeout(r, 80)); c = await vf.next(42); assert.ok(c.count <= 5, 'back to the gold: ' + c.count); }
    // my found values (0.10.594): keep the found gold in a list, then set / keep / put back / remove it from there
    s = await vf.save('Gold <b>'); assert.strictEqual(s.count, null, 'the search starts over after saving'); assert.strictEqual(s.slots.length, 1); const sid = s.slots[0].id; assert.strictEqual(s.slots[0].label, 'Gold b'); assert.strictEqual(s.slots[0].value, '42');
    s = await vf.slotSet(sid, 777); assert.ok(s.written >= 1); assert.strictEqual((await read()).gold, 777); assert.strictEqual(s.slots[0].value, '777');
    s = await vf.slotHold(sid, 888); assert.strictEqual(s.slots[0].holding, true); await new Promise(r => setTimeout(r, 200)); game.stdin.write('set gold 3\n'); await new Promise(r => setTimeout(r, 350)); assert.strictEqual((await read()).gold, 888, 'kept from the list');
    s = await vf.slotUndo(sid); assert.strictEqual(s.slots[0].holding, false); assert.ok(s.restored >= 1); assert.strictEqual((await read()).gold, 42, 'put back to what the game had');
    await assert.rejects(() => vf.slotSet('../x', 1), /Choose a value/);
    s = await vf.slotDrop(sid); assert.strictEqual(s.slots.length, 0); await assert.rejects(() => vf.slotSet(sid, 1), /no longer in your list/);
    // health (float shown as a whole number) and score (double with decimals)
    await vf.reset(); s = await vf.first(8765); assert.ok(s.count >= 1); game.stdin.write('set hp 8111.75\n'); await new Promise(r => setTimeout(r, 80));
    s = await vf.next(8112); assert.ok(s.count >= 1 && s.count <= 5, 'float narrowed to ' + s.count); await vf.set(9000); assert.strictEqual((await read()).hp, 9000);
    await vf.reset(); s = await vf.first('98765.5'); assert.ok(s.count >= 1); game.stdin.write('set score 91234.25\n'); await new Promise(r => setTimeout(r, 80));
    s = await vf.next('91234.25'); assert.ok(s.count >= 1 && s.count <= 5); await vf.set('5.5'); assert.strictEqual((await read()).score, 5.5);
    // too many places: setting is refused until it is narrowed down
    await vf.reset(); s = await vf.first(1); assert.ok(s.count > 50); await assert.rejects(() => vf.set(7), /Too many places/);
    // the game closes
    game.kill(); await new Promise(r => setTimeout(r, 400)); await assert.rejects(() => vf.next(1), /closed|stopped/);
  } finally { vf.stop(); try { game.kill(); } catch {} }
  console.log('PASS find a value: int / float / double found and narrowed, set, hold on and off, bad input refused, too many places refused, closed game reported');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
