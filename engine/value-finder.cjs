'use strict';
// "Find a value" (0.10.590, experiment): for a running single-player game, find the place in memory that holds a number
// the player can see, then set it or keep it. Works without a trainer for the game. The search itself is done by
// trainer-runtime/CheeseDiggScan.exe (first-party; see native/CheeseDiggScan.cs). One search at a time; what is found
// lasts until the game closes (nothing is saved). The caller decides which process may be opened (an installed game).
const fs = require('node:fs'), path = require('node:path'), readline = require('node:readline');
const NUM = /^-?\d{1,15}(?:[.,]\d{1,6})?$/;

function create({ exe = path.join(__dirname, '../trainer-runtime/CheeseDiggScan.exe'), spawnProcess = require('node:child_process').spawn, timeoutMs = 120000 } = {}) {
  const helper = exe.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
  let child = null, waiting = [], session = null, chain = Promise.resolve(), labels = new Map(), nextSlot = 1;
  function stop() { const c = child; child = null; session = null; labels = new Map(); for (const w of waiting.splice(0)) w.reject(Error('The search was closed.')); if (c) { try { c.stdin.end(); } catch {} setTimeout(() => { try { c.kill(); } catch {} }, 1500); } return { open: false }; }
  function send(line, waitMs) {
    const task = chain.catch(() => {}).then(() => new Promise((resolve, reject) => {
      if (!child) return reject(Error('Connect to a game first.'));
      const w = { resolve, reject, timer: setTimeout(() => { reject(Error('The search took too long and was stopped.')); stop(); }, waitMs || timeoutMs) }; waiting.push(w);
      try { child.stdin.write(line + '\n'); } catch { clearTimeout(w.timer); waiting.pop(); reject(Error('The search helper stopped.')); }
    }));
    chain = task; return task;
  }
  async function open({ pid, game, name }) {
    if (!Number.isInteger(pid) || pid <= 4) throw Error('The game is not running.');
    stop();
    if (!fs.existsSync(helper)) throw Error('The search helper is not built yet. Run: npm run build -- scan');
    const c = spawnProcess(helper, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }); child = c;
    readline.createInterface({ input: c.stdout }).on('line', line => { const w = waiting.shift(); if (!w) return; clearTimeout(w.timer); let r; try { r = JSON.parse(line); } catch { return w.reject(Error('The search helper gave an unreadable answer.')); } if (r && r.ok) w.resolve(r); else w.reject(Error((r && r.error) || 'The search failed.')); });
    const gone = () => { if (child === c) { child = null; session = null; } for (const w of waiting.splice(0)) { clearTimeout(w.timer); w.reject(Error('The search helper stopped.')); } };
    c.on('exit', gone); c.on('error', gone); c.stdin.on('error', () => {});
    const r = await send('open ' + pid);
    session = { game, name: name || r.name, pid, bits: r.bits, count: null, rounds: 0, holding: false, truncated: false }; labels = new Map();
    return withSlots();
  }
  const status = () => (session ? { open: true, ...session } : { open: false });
  const number = v => { const s = String(v ?? '').trim(); if (!NUM.test(s)) throw Error('Type a number, for example 250 or 12.5.'); return s.replace(',', '.'); };
  // after the first search, places that change on their own while the player does nothing (timers, animations) are dropped
  async function first(value) { const r = await send('first ' + number(value)); session.count = r.count; session.truncated = !!r.truncated; session.rounds = 1; session.holding = false; session.last = null;
    if (r.count > 5 && r.count <= 3000000) for (let i = 0; i < 2; i++) { await new Promise(ok => setTimeout(ok, 600)); try { session.count = (await send('cmp same')).count; } catch { break; } }
    return { ...status(), before: r.count, items: await items() }; }
  async function compare(how) { if (!['up', 'down', 'changed', 'same'].includes(how)) throw Error('Choose how the number changed.'); const before = session.count; const r = await send('cmp ' + how); session.count = r.count; session.rounds++; return { ...status(), before, items: await items() }; }
  async function next(value) { const before = session.count; const r = await send('next ' + number(value)); session.count = r.count; session.truncated = false; session.rounds++; return { ...status(), before, items: await items() }; }
  async function items() { if (!session || session.count == null || session.count > 200) return []; try { return (await send('list')).items || []; } catch { return []; } }
  async function set(value) { const r = await send('set ' + number(value)); return { ...status(), written: r.written, items: await items() }; }
  async function hold(value, on) { const r = await send(on === false ? 'hold off' : 'hold ' + number(value)); session.holding = !!r.holding; return { ...status(), items: await items() }; }
  // Undo (0.10.591): put back what was there before CheeseDigg wrote, where the game has not changed it since.
  async function undo() { const r = await send('undo'); session.holding = false; return { ...status(), restored: r.restored, changed: r.changed, items: await items() }; }
  // My found values (0.10.594): what was found can be kept in a list for this session, with a name.
  const LABEL = s => String(s ?? '').replace(/[\u0000-\u001f\u007f<>`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 30);
  async function slots() { if (!session) return []; let r; try { r = await send('slots'); } catch { return []; } return (r.slots || []).map(s => ({ id: s.id, label: labels.get(s.id) || 'Value', value: s.value, holding: !!s.holding, places: s.places, path: !!s.path, type: s.type })); }
  async function withSlots(extra = {}) { return { ...status(), ...extra, slots: await slots() }; }
  async function save(label) { const name = LABEL(label) || 'Value ' + nextSlot; const id = 's' + (nextSlot++ % 100); await send('save ' + id); labels.set(id, name); session.count = null; session.rounds = 0; session.holding = false; return withSlots(); }
  const SID = id => { const s = String(id || ''); if (!/^s\d{1,2}$/.test(s)) throw Error('Choose a value from your list.'); return s; };
  async function slotSet(id, value) { const r = await send('sset ' + SID(id) + ' ' + number(value)); return withSlots({ written: r.written }); }
  async function slotHold(id, value, on) { await send('shold ' + SID(id) + ' ' + (on === false ? 'off' : number(value))); return withSlots(); }
  async function slotUndo(id) { const r = await send('sundo ' + SID(id)); return withSlots({ restored: r.restored, changed: r.changed }); }
  async function slotDrop(id) { await send('sdrop ' + SID(id)); labels.delete(SID(id)); return withSlots(); }
  // Lasting places (0.10.596): pointer paths from the game's own files to a found value, so it can be found again next start.
  const PATH = p => { if (!p || typeof p !== 'object' || !/^(i32|f32|f64)$/.test(p.t) || typeof p.m !== 'string' || !/^[^\\/:|\u0000-\u001f\u007f]{1,120}$/.test(p.m) || !Number.isInteger(p.o) || p.o < 0 || p.o > 0x40000000 || !Array.isArray(p.x) || p.x.length < 1 || p.x.length > 6 || p.x.some(o => !Number.isInteger(o) || o < 0 || o > 0x100000)) throw Error('Bad saved place.'); return p.t + '|' + p.m + '|' + p.o + '|' + p.x.join(','); };
  async function paths(id) { const r = await send('paths ' + SID(id), 270000); return { paths: (r.paths || []).slice(0, 12), total: r.total || 0 }; }
  async function resolve(p) { try { return (await send('resolve ' + PATH(p))).value; } catch { return null; } }
  async function slotPath(label, p) { const id = 's' + (nextSlot++ % 100); await send('slotpath ' + id + ' ' + PATH(p)); labels.set(id, LABEL(label) || 'Value'); return id; }
  async function reset() { await send('reset'); session.count = null; session.rounds = 0; session.holding = false; session.truncated = false; return status(); }
  return { paths, resolve, slotPath, open, first, next, compare, set, hold, undo, reset, stop, status, save, slots, withSlots, slotSet, slotHold, slotUndo, slotDrop };
}
module.exports = { create };
