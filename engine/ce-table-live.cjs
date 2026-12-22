'use strict';
// Trainer module for imported Cheat Engine tables (v0.10.449, TODO step 1c). Adapter "ce-table", options with
// implementation "ce-table-v1" and option.ce = {type, base:{module,offset}|{absolute}, offsets[]}.
// Runs trainer-runtime/CeTableRuntime.exe (first-party, data-only: no table scripts, no code patching).
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const ID = /^[a-z][a-z0-9-]{1,48}$/, MOD = /^[A-Za-z0-9_ .\-()]{1,120}\.(exe|dll)$/i;
const RANGE = { uint8: [0, 255], int16: [-32768, 32767], int32: [-2147483648, 2147483647], int64: [-9007199254740991, 9007199254740991], float32: [-1e9, 1e9], float64: [-1e12, 1e12] };

// 0.10.530: script cheats (option.ce.type 'patch') replace a few bytes of game code; see ce-table.cjs parseAA.
const byteList = (v, max) => Array.isArray(v) && v.length >= 1 && v.length <= max && v.every(x => Number.isInteger(x) && x >= 0 && x <= 255);
// A location the runtime resolves: {module, offset} | {symbol:{module|null, name}} (+ plus). Symbols are function names the
// game's DLL publishes (export table), e.g. GAME::Character::GetSkillPoints in Game.dll.
const SYMNAME = /^(?:[A-Za-z_~][\w]*::)+[A-Za-z_~]\w*$/, SYMMOD = /^[A-Za-z0-9_][\w ]{0,60}$/;
function place(l) {
  if (!l || !Number.isInteger(l.plus ?? 0) || (l.plus ?? 0) < 0 || (l.plus ?? 0) > 0xfffff) return null;
  if (l.sym) { const s = l.sym; if (typeof s.name !== 'string' || !SYMNAME.test(s.name) || s.name.length > 200 || (s.module != null && !(typeof s.module === 'string' && SYMMOD.test(s.module)))) return null; return { symbol: { module: s.module || null, name: s.name }, plus: l.plus || 0 }; }
  if (typeof l.module === 'string' && MOD.test(l.module) && Number.isInteger(l.offset) && l.offset >= 0 && l.offset <= 0x7fffffff) return { module: l.module, offset: l.offset, plus: l.plus || 0 };
  return null;
}
const maskList = (v, n) => Array.isArray(v) && v.length === n && v.every(x => Number.isInteger(x) && x >= 0 && x <= 255);
function patchSlot(o) {
  const ps = o.ce.patches;
  if (!Array.isArray(ps) || !ps.length || ps.length > 16) return null;
  const out = [];
  for (const p of ps) {
    const at = p?.at || {};
    if (!Number.isInteger(p.plus) || p.plus < 0 || p.plus > 0xffff || !byteList(p.bytes, 64) || (p.expect != null && !byteList(p.expect, 64))) return null;
    const q = { plus: p.plus, bytes: p.bytes, expect: p.expect || null };
    if (at.aob) {
      const pt = at.aob.pattern; if (!pt || !byteList(pt.bytes, 128) || !maskList(pt.mask, pt.bytes.length) || !pt.mask.some(Boolean)) return null;
      q.pattern = pt.bytes; q.mask = pt.mask.map(m => m === 1 ? 255 : m);
      if (at.aob.region) { const s = place(at.aob.region.start), e = place(at.aob.region.end); if (!s || !e || !q.expect) return null; q.region = { start: s, end: e }; }
      else { const mod = at.aob.module; if (mod != null && !(typeof mod === 'string' && MOD.test(mod))) return null; if (q.mask.reduce((n, m) => n + (m === 255 ? 1 : m ? 0.5 : 0), 0) < 4) return null; q.module = mod || null; }
    } else {
      const l = place({ ...at, plus: 0 }); if (!l || !q.expect) return null;
      if (l.symbol) q.symbol = l.symbol; else { q.module = l.module; q.offset = l.offset; }
    }
    out.push(q);
  }
  return { id: o.id, type: 'patch', min: 0, max: 1, patches: out };
}
// 0.10.532 code caves: a place for the runtime ({module,offset} | {symbol} | {pattern,mask[,region]}), see ce-table.cjs
function whereFor(at, plus) {
  if (!at || !Number.isInteger(plus) || plus < 0 || plus > 0xfffff) return null;
  if (at.aob) {
    const pt = at.aob.pattern; if (!pt || !byteList(pt.bytes, 128) || !maskList(pt.mask, pt.bytes.length) || !pt.mask.some(Boolean)) return null;
    const q = { pattern: pt.bytes, mask: pt.mask.map(m => m === 1 ? 255 : m), plus };
    if (at.aob.region) { const s = place(at.aob.region.start), e = place(at.aob.region.end); if (!s || !e) return null; q.region = { start: s, end: e }; if (at.aob.unique === true) q.unique = true; /* repaired cheats: exactly one match in the function (0.10.542) */ return q; }
    const mod = at.aob.module; if (mod != null && !(typeof mod === 'string' && MOD.test(mod))) return null;
    if (q.mask.reduce((n, m) => n + (m === 255 ? 1 : m ? 0.5 : 0), 0) < 4) return null;
    q.module = mod || null; return q;
  }
  const l = place({ ...at, plus: 0 }); if (!l) return null;
  return l.symbol ? { symbol: l.symbol, plus } : { module: l.module, offset: l.offset, plus };
}
const NAME = /^[A-Za-z_]\w{0,60}$/;
function programSlot(o) {
  const g = o.ce.program;
  if (!g || !Array.isArray(g.allocs) || !g.allocs.length || g.allocs.length > 8 || !Array.isArray(g.chunks) || !g.chunks.length || g.chunks.length > 64) return null;
  const allocs = [];
  for (const a of g.allocs) { if (!NAME.test(a?.name || '') || !Number.isInteger(a.size) || a.size < 1 || a.size > 0x10000) return null; const near = a.near ? whereFor(a.near.loc, a.near.plus || 0) : null; if (a.near && !near) return null; allocs.push({ name: a.name, size: a.size, near }); }
  let count = 0; const chunks = [];
  for (const c of g.chunks) {
    const at = c?.at || {}, items = [];
    for (const it of c.items || []) {
      if (++count > 400) return null;
      if (typeof it.asm === 'string') { if (it.asm.length > 320 || /[\r\n;]/.test(it.asm)) return null; items.push({ asm: it.asm }); }
      else if (it.value && [2, 4, 8].includes(it.value.size) && (it.value.type === 'int' || (it.value.type === 'float' && it.value.size === 4))) items.push({ value: { size: it.value.size, type: it.value.type } });   // the player's amount (0.10.541)
      else if (byteList(it.bytes, 4096)) items.push({ bytes: it.bytes });
      else return null;
    }
    if (at.alloc) { if (!allocs.some(a => a.name === at.alloc)) return null; chunks.push({ alloc: at.alloc, items }); }
    else if (at.label) { if (!NAME.test(at.label)) return null; chunks.push({ label: at.label, items }); }
    else { const w = whereFor(at.loc, at.plus || 0); if (!w || !byteList(c.expect, 64)) return null; chunks.push({ loc: w, expect: c.expect, items }); }
  }
  const symbols = {};
  for (const [n, s] of Object.entries(g.symbols || {})) {
    if (!NAME.test(n)) return null;
    if (s.alloc) symbols[n] = { alloc: s.alloc }; else if (s.label) symbols[n] = { label: s.label };
    else { const w = whereFor(s.loc, s.plus || 0); if (!w) return null; symbols[n] = { loc: w }; }
  }
  const t = g.tunable, h = o.ce.held;
  if (t && !(['int', 'float'].includes(t.type) && Number.isFinite(t.min) && Number.isFinite(t.max) && t.min < t.max && t.min >= 0 && t.max <= 1e10)) return null;
  if (h) {   // 0.10.545 merged cheat: the script + the one value behind it (the slider is that value)
    if (!RANGE[h.type] || !NAME.test(h.name || '') || !Number.isInteger(h.offset || 0) || (h.offset || 0) < 0 || (h.offset || 0) > 0xffff || !Array.isArray(h.offsets) || h.offsets.length > 12 || h.offsets.some(x => !Number.isInteger(x) || Math.abs(x) > 0x10000000)) return null;
    if (!allocs.some(a => a.name === h.name) && !chunks.some(c => c.label === h.name)) return null;   // 0.10.853: a value right at the script's own memory (no pointer) or at one of its labels
    const [lo, hi] = RANGE[h.type], min = Number.isFinite(o.min) ? Math.max(lo, o.min) : lo, max = Number.isFinite(o.max) ? Math.min(hi, o.max) : hi; if (min > max) return null;
    const amount = t ? (Number.isFinite(o.ce.amount) && o.ce.amount >= t.min && o.ce.amount <= t.max ? o.ce.amount : t.default) : 0;
    return { id: o.id, type: 'program', min: t ? t.min : 0, max: t ? t.max : 1, ...(t ? { tunable: { type: t.type }, amount } : {}), held: { type: h.type, name: h.name, offset: h.offset || 0, offsets: [...h.offsets], min, max }, program: { allocs, chunks, symbols } };
  }
  if (t) { if (!['int', 'float'].includes(t.type) || !Number.isFinite(t.min) || !Number.isFinite(t.max) || !(t.min < t.max) || t.min < 0 || t.max > 1e10) return null; return { id: o.id, type: 'program', min: t.min, max: t.max, tunable: { type: t.type }, program: { allocs, chunks, symbols } }; }
  return { id: o.id, type: 'program', min: 0, max: 1, program: { allocs, chunks, symbols } };
}
function slotFor(o) {
  const c = o?.ce;
  if (o?.implementation === 'ce-table-v1' && ID.test(o.id || '') && c?.type === 'program') return programSlot(o);
  if (o?.implementation === 'ce-table-v1' && ID.test(o.id || '') && c?.type === 'patch') return patchSlot(o);
  if (o?.implementation !== 'ce-table-v1' || !ID.test(o.id || '') || !c || !RANGE[c.type] || !Array.isArray(c.offsets) || c.offsets.length > 12 || c.offsets.some(x => !Number.isInteger(x) || Math.abs(x) > 0x10000000)) return null;
  const b = c.base || {};
  let base;
  if (Number.isSafeInteger(b.absolute) && b.absolute >= 0x10000) base = { absolute: b.absolute };
  else if (typeof b.module === 'string' && MOD.test(b.module) && Number.isInteger(b.offset) && b.offset >= 0 && b.offset <= 0x7fffffff) base = { module: b.module, offset: b.offset };
  else if (b.cave && ID.test(b.cave.slot || '') && NAME.test(b.cave.name || '') && Number.isInteger(b.cave.offset || 0) && (b.cave.offset || 0) >= 0 && (b.cave.offset || 0) <= 0xffff) base = { cave: b.cave.slot, name: b.cave.name, offset: b.cave.offset || 0 };   // behind a script cheat of the same table (0.10.543)
  else return null;
  const [lo, hi] = RANGE[c.type], min = Number.isFinite(o.min) ? Math.max(lo, o.min) : lo, max = Number.isFinite(o.max) ? Math.min(hi, o.max) : hi;
  if (min > max) return null;
  return { id: o.id, type: c.type, base, offsets: [...c.offsets], min, max };
}

function profileFor(d, installed) {
  if (d?.adapter !== 'ce-table') throw Error('This is not an imported Cheat Engine table');
  if (!installed?.installed || !path.isAbsolute(installed.executable || '')) throw Error('Install the game first');
  const slots = (d.options || []).map(slotFor).filter(Boolean).slice(0, 400);
  if (!slots.length) throw Error('This table has no cheats CheeseDigg can run yet');
  // Tables are often made for a slightly different game version; the runtime only writes plain game data, so it may try.
  return { executable: installed.executable, sha256: String(d.observedBuild?.sha256 || ''), allowOtherVersion: true, slots };
}

function createAdapter(options = {}) {
  const bridge = options.bridge || path.join(__dirname, '../trainer-runtime/CeTableRuntime.exe');
  const file = bridge.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');
  let expected = '';
  try { expected = fs.readFileSync(file + '.sha256', 'utf8').trim(); } catch {}
  if (!/^[a-f0-9]{64}$/.test(expected) || crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== expected) throw Error('The Cheat Engine table runtime failed its integrity check');
  const a = require('./unity-generic.cjs').createUnityGenericAdapter({ bridge, actions: ['attach', 'status', 'control', 'restore', 'detach', 'fits'], timeoutMs: 20000, label: options.label || 'Cheat table', missing: 'The Cheat Engine table runtime is missing', ...options });
  const handle = a.handle.bind(a);
  a.handle = async (action, value) => {
    try { return await handle(action, value); } catch (e) {
      if (action === 'attach' && /start the game first/i.test(String(e?.message || '')) && value?.executable) {
        const other = await otherCopy(value.executable);
        if (other && swapUntil > Date.now()) { swapUntil = 0; await swapTo(other, value.executable); return await attachSoon(handle, value); }
        if (other) throw Error(other.message);
      }
      throw e;
    }
  };
  return a;
}

// 0.10.853 "Start the right copy": the button on the wrong-copy message calls restartNext(); the next connection closes the
// running copy the normal way (like its X button, so it can save), starts the table's copy and connects to it.
let swapUntil = 0;
function restartNext() { swapUntil = Date.now() + 60000; }
const sleep = ms => new Promise(r => setTimeout(r, ms));
function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }
async function swapTo(other, exe) {
  require('node:child_process').execFile(require('../lib/system.cjs').taskkill, ['/PID', String(other.pid)], { windowsHide: true }, () => {});
  for (let i = 0; i < 40 && alive(other.pid); i++) await sleep(500);
  if (alive(other.pid)) throw Error('The other copy of the game did not close. Close it yourself, then try again.');
  await require('./start-game.cjs').start(exe, { cwd: path.dirname(exe), watchMs: 4000 });
}
async function attachSoon(handle, value) {
  let last;
  for (let i = 0; i < 40; i++) { await sleep(3000); try { return await handle('attach', value); } catch (e) { last = e; if (!/start the game first|not loaded|loading/i.test(String(e?.message || ''))) throw e; } }
  throw last || Error('The game did not start');
}

// 0.10.853: games like Grim Dawn ship a 32-bit and a 64-bit program with the same name. When the table's copy is not
// running but the other one is, say so (a 64-bit table cannot fit the 32-bit game and the other way round).
function bits(file) { try { const b = fs.readFileSync(file).subarray(0, 4096), pe = b.readUInt32LE(0x3c); return b.readUInt16LE(pe + 4) === 0x8664 ? 64 : 32; } catch { return 0; } }
function otherCopy(exe) {
  const name = path.basename(exe).replace(/\.exe$/i, '');
  if (!/^[\w .()\-]{1,80}$/.test(name)) return Promise.resolve(null);
  const ps = "Get-Process -Name '" + name.replace(/'/g, "''") + "' -ErrorAction SilentlyContinue | ForEach-Object { [string]$_.Id + '|' + $_.Path }";
  return new Promise(res => require('node:child_process').execFile(require('../lib/system.cjs').powershell, ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 8000 }, (err, out) => {
    const row = String(out || '').split(/\r?\n/).map(s => s.trim()).filter(s => /^\d+\|/.test(s)).map(s => ({ pid: Number(s.split('|')[0]), path: s.slice(s.indexOf('|') + 1) })).find(r => r.path && path.resolve(r.path).toLowerCase() !== path.resolve(exe).toLowerCase());
    if (!row) return res(null);
    const want = bits(exe), have = bits(row.path);
    // the words "running the wrong copy" let the app add a "Start the right copy" button next to this message
    const message = want && have && want !== have
      ? 'You are running the wrong copy of ' + name + ': the ' + have + '-bit one, but this table is made for the ' + want + '-bit version.'
      : 'You are running the wrong copy of ' + name + ' (' + row.path + '); this table is set up for ' + exe + '.';
    res({ pid: row.pid, path: row.path, message });
  }));
}

function moduleFor(id) { return { id, generic: true, actions: {}, createAdapter: label => createAdapter({ label }), prepareAttach: profileFor }; }

// 0.10.545 one cheat instead of two: a script cheat with exactly ONE value behind it ("Super Run Speed" +
// "currentRunSpeed") becomes a single number cheat. Switching it on runs the script and holds that value; the slider is
// the value (its range, default and suggestions); the script's own amount stays at the table's number.
// Scripts with several values behind them stay separate.
function mergeHeld(options) {
  const out = [...options];
  for (const p of options) {
    if (p?.ce?.type !== 'program' || p.ce.held) continue;
    const kids = out.filter(c => c?.ce?.base?.cave?.slot === p.id);
    if (kids.length !== 1) continue;
    const c = kids[0], t = p.ce.program.tunable;
    const tips = /The table suggests: [^.]*\./.exec(c.description || '');
    const m = { ...p, type: 'number', min: c.min, max: c.max, step: c.step, default: c.default,
      description: (p.repaired ? 'Repaired for your game version. ' : '') + 'One cheat for “' + c.name + '”: set the amount and switch it on.' + (tips ? ' ' + tips[0] : '') + ' CheeseDigg runs the table’s script and holds the value while this is on; everything is put back when you switch it off.',
      ce: { ...p.ce, held: { type: c.ce.type, name: c.ce.base.cave.name, offset: c.ce.base.cave.offset || 0, offsets: [...c.ce.offsets], label: c.name }, ...(t ? { amount: Number.isFinite(p.default) && p.default >= t.min && p.default <= t.max ? p.default : t.default } : {}) } };
    if (c.caveFar) { m.customerHidden = true; m.checkHidden = true; m.caveFar = true; }
    out[out.indexOf(p)] = m; out.splice(out.indexOf(c), 1);
  }
  return out;
}

module.exports = { slotFor, profileFor, createAdapter, moduleFor, mergeHeld, RANGE, restartNext };
