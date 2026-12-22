'use strict';
// Cheat Engine table (.CT) reader (v0.10.449, TODO step 1a). Reads the XML of a .CT file safely (small own parser,
// no external library, nothing executed) and turns each CheatEntry into a CheeseDigg cheat description:
//   supported now : plain values reached through an address in the game exe or any loaded DLL, optionally through a
//                   pointer chain, of type Byte / 2 Bytes / 4 Bytes / 8 Bytes / Float / Double; groups (entries with
//                   child entries) are kept as a path; hotkeys are read for information.
//   scripts (0.10.530): Auto Assembler scripts that only PATCH existing game code (aobscanmodule / aobscan / a fixed
//                   module address, then db bytes or nop) become on/off cheats. See parseAA below.
//   not supported : scripts that add new code (alloc / code caves / jumps to new code), Lua, strings, byte arrays,
//                   binary/bit fields, custom types, addresses that use symbols registered by scripts. They are
//                   listed with a plain reason, never run.
// Cheat Engine stores pointer offsets innermost-first in the XML (the first <Offset> is the last one applied);
// `offsets` below is in the order they are applied (base -> ... -> value).
const MAX_BYTES = 6 * 1024 * 1024, MAX_ENTRIES = 5000, MAX_DEPTH = 64, MAX_OFFSETS = 12, MAX_OFFSET = 0x10000000;

// ---- minimal XML -> tree (elements, attributes, text, CDATA; comments/PI/doctype skipped) ----
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unesc = s => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e.toLowerCase()]);
function parseXml(src) {
  const root = { name: '#root', attrs: {}, children: [], text: '' }, stack = [root];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const lt = src.indexOf('<', i);
    const textEnd = lt < 0 ? n : lt;
    if (textEnd > i) { const top = stack[stack.length - 1]; top.text += unesc(src.slice(i, textEnd)); }
    if (lt < 0) break;
    if (src.startsWith('<!--', lt)) { const e = src.indexOf('-->', lt + 4); if (e < 0) throw Error('Broken comment in the table'); i = e + 3; continue; }
    if (src.startsWith('<![CDATA[', lt)) { const e = src.indexOf(']]>', lt + 9); if (e < 0) throw Error('Broken CDATA in the table'); stack[stack.length - 1].text += src.slice(lt + 9, e); i = e + 3; continue; }
    if (src.startsWith('<?', lt)) { const e = src.indexOf('?>', lt + 2); if (e < 0) throw Error('Broken header in the table'); i = e + 2; continue; }
    if (src.startsWith('<!', lt)) { const e = src.indexOf('>', lt + 2); if (e < 0) throw Error('Broken declaration in the table'); i = e + 1; continue; }
    const gt = src.indexOf('>', lt + 1); if (gt < 0) throw Error('The table XML is incomplete');
    const raw = src.slice(lt + 1, gt);
    if (raw.startsWith('/')) {
      const name = raw.slice(1).trim();
      let k = stack.length - 1; while (k > 0 && stack[k].name !== name) k--;
      if (k > 0) stack.length = k; // tolerate small mismatches
      i = gt + 1; continue;
    }
    const selfClose = raw.endsWith('/');
    const body = selfClose ? raw.slice(0, -1) : raw;
    const m = /^([A-Za-z_][\w.:-]*)/.exec(body); if (!m) { i = gt + 1; continue; }
    const el = { name: m[1], attrs: {}, children: [], text: '' };
    const re = /([A-Za-z_][\w.:-]*)\s*=\s*("([^"]*)"|'([^']*)')/g; let a;
    while ((a = re.exec(body.slice(m[1].length)))) el.attrs[a[1]] = unesc(a[3] ?? a[4] ?? '');
    stack[stack.length - 1].children.push(el);
    if (!selfClose) { if (stack.length > MAX_DEPTH) throw Error('The table is nested too deeply'); stack.push(el); }
    i = gt + 1;
  }
  return root;
}
const kid = (el, name) => el.children.find(c => c.name === name);
const kids = (el, name) => el.children.filter(c => c.name === name);
const txt = (el, name) => { const c = kid(el, name); return c ? c.text.trim() : ''; };

// ---- value types ----
const TYPES = { 'byte': 'uint8', '2 bytes': 'int16', '4 bytes': 'int32', '8 bytes': 'int64', 'float': 'float32', 'double': 'float64' };
// 0.10.854: table authors decorate folder names ("(CTRL+F11) Activate All Options ... / AMBIANCE ------ X <- Activate All").
// The trick's group is the last real folder name, without hotkey hints, dash rulers and "activate all" notes.
function shortGroup(path) {
  const clean = s => String(s || '').replace(/\(\s*(ctrl|alt|shift)[^)]*\)/gi, ' ').replace(/[-=_*~.\u2014]{3,}.*$/s, ' ').replace(/\bx?\s*<-.*$/i, ' ').replace(/\s+/g, ' ').trim();
  const parts = path.map(clean).filter(p => p && !/^(activate|enable|all options|options|scripts?|main|cheats?)\b/i.test(p) && !/activate all/i.test(p));
  let g = parts.length ? parts[parts.length - 1] : '';
  g = g.replace(/\s*-\|-\s*/g, ' / ').replace(/\\/g, ' / ').replace(/\s+/g, ' ').trim().slice(0, 48);
  if (g && g === g.toUpperCase() && /[A-Z]{3}/.test(g)) g = g.toLowerCase().replace(/\b([a-z])/g, m => m.toUpperCase());
  return g || null;
}
const UNSUPPORTED_TYPES = { 'string': 'Text value (not supported yet)', 'array of byte': 'Byte array (not supported yet)', 'binary': 'Bit field (not supported yet)', 'custom': 'Custom type (not supported yet)', 'grouped': 'Grouped value (not supported yet)' };

// ---- address: "game.exe+1A2B", "\"UnityPlayer.dll\"+1A2B", "001A2B3C", "[game.exe+10]+8" (simple bracket forms) ----
const MODULE = /^"?([A-Za-z0-9_ .\-()]+\.(?:exe|dll))"?$/i;
function parseAddress(s) {
  const a = String(s || '').trim().replace(/\s*([+\[\]])\s*/g, '$1'); // keep spaces inside file names ("My Game.exe")
  if (!a) return { error: 'No address' };
  // simple nested pointer written inline: [module+off]+off2 (one level only)
  const nested = /^\[(.+)\]\+([0-9A-Fa-f]+)$/.exec(a);
  if (nested) { const inner = parseAddress(nested[1]); if (inner.error) return inner; return { ...inner, inline: [...(inner.inline || []), parseInt(nested[2], 16)] }; }
  const plus = a.lastIndexOf('+');
  if (plus > 0) {
    const left = a.slice(0, plus), right = a.slice(plus + 1);
    const mm = MODULE.exec(left);
    if (mm && /^[0-9A-Fa-f]{1,16}$/.test(right)) return { module: mm[1], offset: parseInt(right, 16) };
    if (!mm && /^[0-9A-Fa-f]{1,8}$/.test(right) && /^[A-Za-z_]\w*$/.test(left)) return { symbol: left, offset: parseInt(right, 16) };   // a place a script of this table provides (0.10.543)
  }
  const mOnly = MODULE.exec(a); if (mOnly) return { module: mOnly[1], offset: 0 };
  if (/^[0-9A-Fa-f]{1,16}$/.test(a)) { const v = parseInt(a, 16); return v >= 0x10000 ? { absolute: v } : { error: 'Address is too low to be valid' }; }
  if (/^[A-Za-z_]\w*$/.test(a)) return { symbol: a, offset: 0 };
  return { error: 'Address form "' + a.slice(0, 60) + '" is not supported yet' };
}


// ---- Auto Assembler scripts: only plain code patches (0.10.530, symbols + aobscanregion 0.10.531) ----
// Supported in [ENABLE]:
//   aobscanmodule(NAME,module.exe,AA BB ?? CC 1x)   aobscan(NAME,AA BB ...) (main program)
//   aobscanregion(NAME,START,END,AA BB)              (search inside a small range, e.g. one function; first match)
//   define(NAME,LOCATION)   assert(LOCATION,AA BB)   registersymbol / unregistersymbol / label (ignored)
//   LOCATION:   db AA BB CC   nop   nop 5
// LOCATION is NAME[+hex], module.exe+hex, "module.exe"+hex, or a function name the game's DLL publishes:
//   Game.GAME::Character::GetSkillPoints+2  (module Game.dll / Game.exe)   or   GAME::Player::CapRunSpeed (any module).
// [DISABLE] may only put bytes back: CheeseDigg saves the original bytes itself and writes them back exactly, so the
// [DISABLE] bytes are only used to check the game version. Anything else (alloc, code caves, instructions, Lua) is refused.
const AA_MAX_PATCHES = 16, AA_MAX_BYTES = 64, AA_MAX_PATTERN = 128;
// Pattern bytes: "AA", "??"/"**"/"?"/"*" (any byte), "1x"/"x1"/"1?" (half-byte wildcard). mask: 255 known, 240/15 half, 0 any.
function aaPattern(s, minKnown = 4) {
  const flat = String(s || '').trim();
  const toks = /\s/.test(flat) ? flat.split(/\s+/).filter(Boolean) : (flat.match(/../g) || []);
  if (!toks.length || toks.length > AA_MAX_PATTERN || (!/\s/.test(flat) && flat.length % 2)) return null;
  const bytes = [], mask = [];
  for (let k of toks) {
    if (/^[?*]$/.test(k)) k = '??';
    if (!/^[0-9A-Fa-fxX?*]{2}$/.test(k)) return null;
    const hi = /[xX?*]/.test(k[0]) ? null : parseInt(k[0], 16), lo = /[xX?*]/.test(k[1]) ? null : parseInt(k[1], 16);
    bytes.push(((hi ?? 0) << 4) | (lo ?? 0)); mask.push((hi === null ? 0 : 0xf0) | (lo === null ? 0 : 0x0f));
  }
  const known = mask.reduce((n, m) => n + (m === 255 ? 1 : m ? 0.5 : 0), 0);
  return known >= minKnown && mask[0] !== 0 ? { bytes, mask } : known >= minKnown ? { bytes, mask } : null; // short patterns match in many places
}
function aaBytes(rest) {
  const toks = rest.trim().split(/[\s,]+/).filter(Boolean);
  if (!toks.length || toks.some(k => !/^[0-9A-Fa-f]{1,2}$/.test(k))) return null;
  return toks.map(k => parseInt(k, 16));
}
const SYM = /^(?:([A-Za-z0-9_][\w ]*)\.)?((?:[A-Za-z_]\w*::)+[A-Za-z_~]\w*)(?:\+([0-9A-Fa-f]{1,5}))?$/;
const cave = require('./ce-aa-cave.cjs');
const AA_MAX_ALLOCS = 8, AA_MAX_ALLOC = 0x10000, AA_MAX_ITEMS = 400;
const ceNumber = s => { const v = String(s || '').trim(); if (/^#\d+$/.test(v)) return parseInt(v.slice(1), 10); if (/^(\$|0x)?[0-9A-Fa-f]{1,8}$/.test(v)) return parseInt(v.replace(/^(\$|0x)/i, ''), 16); return NaN; };
// 0.10.541 adjustable amount: many cave scripts contain one amount the author typed as a plain number, for example
//   mov [rcx+132C],#9999999      mov [rcx+470C],(float)1000      speed: dd (float)3.0
// When a script has exactly one such amount (or the same amount repeated), the cheat becomes a number cheat: the player
// sets the amount with the slider and the runtime puts it in that place. Flags (0, 1) and several different amounts are
// left alone, so nothing is guessed.
const TUNE = '__cdvalue__';
function tunableToken(text) {
  const hits = [...String(text).matchAll(/#(-?\d+)\b|\(float\)\s*(-?\d+(?:\.\d+)?)/gi)];
  if (hits.length !== 1) return null;
  const h = hits[0], before = String(text).slice(0, h.index);
  if ((before.match(/\[/g) || []).length !== (before.match(/\]/g) || []).length) return null;   // inside [..] = an address, not an amount
  const float = h[2] !== undefined, value = Number(float ? h[2] : h[1]);
  if (!Number.isFinite(value) || (float ? value <= 0 || value > 1e9 : !Number.isInteger(value) || value < 2 || value > 0x7fffffff)) return null;
  return { type: float ? 'float' : 'int', value, marked: String(text).slice(0, h.index) + TUNE + String(text).slice(h.index + h[0].length) };
}
function tunableRange(type, value, size) {
  if (type === 'float') return { type, default: value, min: 0, max: Math.max(10, value * 10), step: value >= 100 ? 1 : value >= 10 ? 0.5 : 0.1 };
  const top = size === 1 ? 127 : size === 2 ? 32767 : 0x7fffffff;
  return { type, default: Math.min(value, top), min: 1, max: Math.min(top, Math.max(1000, value * 10)), step: 1 };
}
function parseAA(script) {
  const src = String(script || '');
  if (src.length > 262144) return { error: 'Script is too large (not supported)' };
  if (/\{\$lua\}|\bluacall\b|\{\$c\}|\{\$ccode\}/i.test(src)) return { error: 'Script uses Lua or C code (not supported)' };
  const clean = src.replace(/\{[^}]*\}/g, ' ').replace(/\/\/[^\n]*/g, '');
  const en = /\[\s*enable\s*\]([\s\S]*?)(?=\[\s*disable\s*\]|$)/i.exec(clean), dis = /\[\s*disable\s*\]([\s\S]*)$/i.exec(clean);
  if (!en || !dis) return { error: 'Script has no [ENABLE] and [DISABLE] parts (not supported)' };
  const names = {};                     // NAME -> location (aobscan result, define)
  const allocs = [], labels = new Set(), registered = new Set(), byteNames = {};
  const isCaveName = id => allocs.some(x => x.name === id) || labels.has(id);
  const isName = id => isCaveName(id) || !!names[id];
  const loc = (s) => {
    const a = String(s || '').trim().replace(/\s*\+\s*/g, '+');
    let m = /^"?([A-Za-z0-9_ .\-()]+\.(?:exe|dll))"?\+([0-9A-Fa-f]{1,8})$/i.exec(a);
    if (m) return { module: m[1], offset: parseInt(m[2], 16), plus: 0 };
    // 0.10.853: a bare module name (alloc(newmem,$1000,Game.dll)) means the start of that module
    m = /^"?([A-Za-z0-9_ .\-()]+\.(?:exe|dll))"?$/i.exec(a);
    if (m) return { module: m[1], offset: 0, plus: 0 };
    m = /^([A-Za-z_]\w*)(?:\+([0-9A-Fa-f]{1,4}))?$/.exec(a);
    if (m && names[m[1]]) { const n = names[m[1]], plus = (n.plus || 0) + (m[2] ? parseInt(m[2], 16) : 0); return { ...n, plus }; }
    m = SYM.exec(a);
    if (m) return { sym: { module: m[1] ? m[1].trim() : null, name: m[2] }, plus: m[3] ? parseInt(m[3], 16) : 0 };
    return null;
  };
  const run = (body, writing) => {
    const writes = [], asserts = [];
    let cur = null, items = 0;
    for (let raw of body.split(/\n/)) {
      const line = raw.trim().replace(/;\s*$/, ''); if (!line) continue;
      let m;
      if ((m = /^aobscan(?:module)?\s*\(\s*([A-Za-z_]\w*)\s*,\s*(?:"?([^,"]+\.(?:exe|dll))"?\s*,\s*)?([0-9A-Fa-fxX?*\s]+)\)$/i.exec(line))) {
        if (!writing) return { error: 'Script searches memory while switching off (not supported)' };
        const p = aaPattern(m[3]); if (!p) return { error: 'Script byte pattern is too short or invalid' };
        names[m[1]] = { aob: { module: m[2] ? m[2].trim() : null, pattern: p }, plus: 0 }; continue;
      }
      if ((m = /^aobscanregion\s*\(\s*([A-Za-z_]\w*)\s*,\s*([^,]+),\s*([^,]+),\s*([0-9A-Fa-fxX?*\s]+)\)$/i.exec(line))) {
        if (!writing) return { error: 'Script searches memory while switching off (not supported)' };
        const s = loc(m[2]), e = loc(m[3]), p = aaPattern(m[4], 1);
        if (!s || !e || s.aob || e.aob) return { error: 'Script searches a range CheeseDigg cannot find ("' + m[2].trim().slice(0, 40) + '")' };
        if (!p) return { error: 'Script byte pattern is invalid' };
        names[m[1]] = { aob: { region: { start: s, end: e }, pattern: p }, plus: 0 }; continue;
      }
      if ((m = /^define\s*\(\s*([A-Za-z_]\w*)\s*,\s*([^)]+)\)$/i.exec(line))) {
        const l = loc(m[2]); if (!l && aaBytes(m[2])) { byteNames[m[1]] = aaBytes(m[2]); continue; } if (!l) return { error: 'Script defines a value CheeseDigg cannot read ("' + m[2].trim().slice(0, 40) + '")' };
        names[m[1]] = l; continue;
      }
      if ((m = /^(?:global)?alloc\s*\(\s*([A-Za-z_]\w*)\s*,\s*([^,)]+)(?:,\s*([^)]+))?\)$/i.exec(line))) {
        if (!writing) return { error: 'Script reserves memory while switching off (not supported)' };
        const size = ceNumber(m[2]); if (!(size > 0 && size <= AA_MAX_ALLOC)) return { error: 'Script reserves too much memory for its code' };
        if (allocs.length >= AA_MAX_ALLOCS || isName(m[1])) return { error: 'Script reserves memory too many times' };
        const near = m[3] ? loc(m[3]) : null; if (m[3] && !near) return { error: 'Script reserves memory near "' + m[3].trim().slice(0, 40) + '", which CheeseDigg cannot find' };
        allocs.push({ name: m[1], size, near }); continue;
      }
      if ((m = /^label\s*\(\s*([A-Za-z_]\w*)\s*\)$/i.exec(line))) { labels.add(m[1]); continue; }
      if ((m = /^registersymbol\s*[([]\s*([A-Za-z_]\w*)\s*[)\]]$/i.exec(line))) { registered.add(m[1]); continue; }
      if (/^unregistersymbol\s*[([]|^dealloc\s*\(/i.test(line)) continue;
      if (/^readmem\s*\(/i.test(line)) { if (writing) return { error: 'Script copies game code (not supported)' }; continue; }
      if (/^(createthread|loadlibrary|fullaccess|aobscanregion|reassemble|include|createsymbol|luacall)\b/i.test(line)) return { error: 'Script uses "' + line.split(/[\s(]/)[0] + '" (not supported)' };
      if ((m = /^assert\s*\(\s*([^,]+),\s*([0-9A-Fa-f\s]+|[A-Za-z_]\w*)\)$/i.exec(line))) {
        const l = loc(m[1]), b = aaBytes(m[2]) || byteNames[m[2].trim()]; if (!l || !b) return { error: 'Script check (assert) could not be read' };
        asserts.push({ at: l, bytes: b }); continue;
      }
      if ((m = /^([A-Za-z_]\w*):$/.exec(line)) && isCaveName(m[1])) {
        if (!writing) return { error: 'Script writes into its own memory while switching off (not supported)' };
        cur = { at: allocs.some(x => x.name === m[1]) ? { alloc: m[1] } : { label: m[1] }, items: [] }; writes.push(cur); continue;
      }
      if ((m = /^(.+):$/.exec(line))) { const l = loc(m[1]); if (!l) return { error: 'Script writes to "' + m[1].slice(0, 40) + '", which CheeseDigg cannot find' }; cur = { at: l, items: [] }; writes.push(cur); continue; }
      if (!cur) return { error: 'Script line "' + line.slice(0, 40) + '" is not inside a place to write' };
      if (++items > AA_MAX_ITEMS) return { error: 'Script is too long' };
      if ((m = /^(db|dw|dd|dq)\s+(.+)$/i.exec(line))) { const b = m[1].toLowerCase() === 'db' ? aaBytes(m[2]) || byteNames[m[2].trim()] || cave.data('db', m[2]) : cave.data(m[1], m[2]); if (!b) return { error: 'Script data "' + line.slice(0, 40) + '" could not be read' }; const dk = m[1].toLowerCase(), dt = (cur.at.alloc || cur.at.label) && dk !== 'db' && !/,/.test(m[2]) ? tunableToken(m[2]) : null, dsize = { dw: 2, dd: 4, dq: 8 }[dk]; cur.items.push(dt && dt.marked.trim() === TUNE && !(dt.type === 'float' && dsize !== 4) ? { bytes: b, tun: { size: dsize, type: dt.type, value: dt.value } } : { bytes: b }); continue; }
      if ((m = /^nop(?:\s+([0-9A-Fa-f]{1,2}))?$/i.exec(line))) { const n = m[1] ? parseInt(m[1], 16) : 1; cur.items.push({ bytes: Array(n).fill(0x90) }); continue; }
      if (!allocs.length) return { error: 'Script changes game code with its own instructions ("' + line.slice(0, 40) + '"): not supported yet' };
      const asm = cave.normalize(line, isName); if (asm.error) return asm;
      const tk = (cur.at.alloc || cur.at.label) && /^(mov|add|sub|imul)\s/i.test(line) ? tunableToken(line) : null, alt = tk ? cave.normalize(tk.marked, id => id === TUNE || isName(id)) : null;
      cur.items.push(alt && !alt.error && alt.asm.includes('{{' + TUNE + '}}') ? { asm: asm.asm, tun: { asm: alt.asm, type: tk.type, value: tk.value } } : { asm: asm.asm });
    }
    return { writes, asserts };
  };
  // 0.10.853: define()/aobscan lines above [ENABLE] apply to both parts (common in big tables)
  { const pre = /^([\s\S]*?)\[\s*enable\s*\]/i.exec(clean); if (pre && pre[1].trim()) { const h = run(pre[1], true); if (h.error) return h; if (h.writes.length) return { error: 'Script writes before its [ENABLE] part (not supported)' }; } }
  const on = run(en[1], true); if (on.error) return on;
  const off = run(dis[1], false); if (off.error) return off;
  // one amount (or the same one repeated) -> adjustable; otherwise the script stays exactly as written
  let tunable = null;
  { const all = on.writes.flatMap(w => w.items), c = all.filter(i => i.tun);
    const same = c.length && c.every(i => i.tun.type === c[0].tun.type && i.tun.value === c[0].tun.value);
    if (same) tunable = tunableRange(c[0].tun.type, c[0].tun.value, Math.min(...c.map(i => i.tun.size || 4)));
    for (const w of on.writes) w.items = w.items.map(i => !i.tun ? i : same ? (i.asm ? { asm: i.tun.asm } : { value: { size: i.tun.size, type: i.tun.type } }) : (i.asm ? { asm: i.asm } : { bytes: i.bytes })); }
  const where = l => l.aob ? { aob: l.aob } : l.sym ? { sym: l.sym } : { module: l.module, offset: l.offset };
  const key = l => JSON.stringify([where(l), l.plus || 0]);
  const flat = w => w.items.every(i => i.bytes) ? w.items.flatMap(i => i.bytes) : null;
  const expectFor = w => { const back = off.writes.find(o => !o.at.alloc && !o.at.label && key(o.at) === key(w.at)); const check = on.asserts.find(a => key(a.at) === key(w.at)); return check ? check.bytes : back ? flat(back) : null; };
  const game = on.writes.filter(w => !w.at.alloc && !w.at.label && w.items.length);
  if (!game.length) return { error: 'Script does not change anything CheeseDigg can see' };
  if (game.length > AA_MAX_PATCHES) return { error: 'Script changes too many places' };
  if (!allocs.length) {
    // plain patch script: only bytes written over existing game code
    const patches = game.map(w => {
      const bytes = flat(w), expect = expectFor(w);
      return { at: where(w.at), plus: w.at.plus || 0, bytes, expect: expect && bytes && expect.length === bytes.length ? expect : (expect && bytes && expect.length > bytes.length ? expect.slice(0, bytes.length) : null) };
    });
    if (patches.some(p => !p.bytes)) return { error: 'Script bytes could not be read' };
    if (patches.some(p => p.bytes.length > AA_MAX_BYTES)) return { error: 'Script changes more than ' + AA_MAX_BYTES + ' bytes in one place' };
    if (patches.some(p => !(p.at.aob && !p.at.aob.region) && !p.expect)) return { error: 'Script patches a place without saying what code it expects (unsafe)' };
    return { patches };
  }
  // code cave script: every game place it changes must have its original bytes in [DISABLE] (checked before writing,
  // and the runtime refuses to write more bytes than that)
  const chunks = on.writes.map(w => {
    const c = { at: w.at.alloc ? { alloc: w.at.alloc } : w.at.label ? { label: w.at.label } : { loc: where(w.at), plus: w.at.plus || 0 }, items: w.items };
    if (c.at.loc) c.expect = expectFor(w);
    return c;
  });
  if (chunks.some(c => c.at.loc && (!c.expect || !c.expect.length))) return { error: 'Script does not say which game code it replaces (unsafe)' };
  if (chunks.some(c => c.at.loc && c.expect.length > AA_MAX_BYTES)) return { error: 'Script changes more than ' + AA_MAX_BYTES + ' bytes in one place' };
  const used = new Set(chunks.flatMap(c => c.items.filter(i => i.asm).flatMap(i => [...i.asm.matchAll(/\{\{([A-Za-z_]\w*)\}\}/g)].map(m => m[1]))));
  const symbols = {};
  for (const n of used) {
    if (allocs.some(x => x.name === n)) symbols[n] = { alloc: n };
    else if (labels.has(n)) { if (!chunks.some(c => c.at.label === n)) return { error: 'Script jumps to the label "' + n + '" but never places it' }; symbols[n] = { label: n }; }
    else if (names[n]) symbols[n] = { loc: where(names[n]), plus: names[n].plus || 0 };
  }
  return { program: { allocs: allocs.map(a => ({ name: a.name, size: a.size, near: a.near ? { loc: where(a.near), plus: a.near.plus || 0 } : null })), chunks, symbols, ...(tunable ? { tunable } : {}) }, registered: [...registered].filter(n => allocs.some(a => a.name === n) || chunks.some(c => c.at.label === n)) };
}

function hotkeysOf(el) {
  const hk = kid(el, 'Hotkeys'); if (!hk) return [];
  return kids(hk, 'Hotkey').slice(0, 8).map(h => ({ action: txt(h, 'Action'), keys: kids(kid(h, 'Keys') || { children: [] }, 'Key').map(k => Number(k.text.trim())).filter(Number.isFinite), value: txt(h, 'Value') || null, description: txt(h, 'Description') || null }));
}

function slug(s, used) {
  let b = String(s || 'cheat').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 34) || 'cheat';
  if (!/^[a-z]/.test(b)) b = 'c-' + b; b = b.slice(0, 36);
  let id = 'ce-' + b, k = 2; while (used.has(id)) id = 'ce-' + b.slice(0, 32) + '-' + k++;
  used.add(id); return id;
}

function parse(xml, { fileName = '' } = {}) {
  if (typeof xml !== 'string') throw Error('The table could not be read');
  if (Buffer.byteLength(xml, 'utf8') > MAX_BYTES) throw Error('The table is larger than 6 MB');
  const text = xml.replace(/^﻿/, '');
  // audit 2026-12-04: shapes that make the reader crawl (a tag or script that never closes) are refused up front
  if ((text.match(/<AssemblerScript(?:\s[^>]*)?>/g) || []).length !== text.split('</AssemblerScript>').length - 1) throw Error('This table is damaged (a script is not closed).');
  for (let i = 0, run = 0; i < text.length; i++) { const c = text.charCodeAt(i); if (c === 60) run = 1; else if (c === 62) run = 0; else if (run && ++run > 262144) throw Error('This table is damaged (a tag is too long).'); }
  const doc = parseXml(text);
  const table = kid(doc, 'CheatTable'); if (!table) throw Error('This is not a Cheat Engine table (.CT)');
  const out = [], used = new Set(); let total = 0;
  const walk = (list, groupPath) => {
    for (const e of kids(list, 'CheatEntry')) {
      if (++total > MAX_ENTRIES) throw Error('The table has more than ' + MAX_ENTRIES + ' entries');
      const name = (txt(e, 'Description').replace(/^"|"$/g, '') || 'Unnamed entry').slice(0, 120);
      const vt = txt(e, 'VariableType').toLowerCase();
      const children = kid(e, 'CheatEntries');
      const row = { ceId: txt(e, 'ID') || null, name, group: shortGroup(groupPath), groupPath: groupPath.join(' / ').slice(0, 400) || null, valueTypeText: txt(e, 'VariableType') || null, hotkeys: hotkeysOf(e) };
      if (vt === 'auto assembler script') {
        const aa = parseAA(txt(e, 'AssemblerScript'));
        if (aa.error) { row.reason = aa.error; row.supported = false; }
        else if (aa.program) { row.type = 'program'; row.aa = aa; row.supported = true; row.addsCode = true; }
        else { row.type = 'patch'; row.aa = aa; row.supported = true; }
        out.push(row);
      } else if (vt) { // entries without a value type are plain group headers: only their children count
        const type = Object.hasOwn(TYPES, vt) ? TYPES[vt] : undefined;
        if (!type) row.reason = UNSUPPORTED_TYPES[vt] || ('Value type "' + (txt(e, 'VariableType') || 'none') + '" is not supported yet');
        else {
          const addr = parseAddress(txt(e, 'Address'));
          if (addr.error) row.reason = addr.error;
          else {
            const offsXml = kids(kid(e, 'Offsets') || { children: [] }, 'Offset').map(o => o.text.trim());
            if (offsXml.some(o => !/^-?[0-9A-Fa-f]{1,8}$/.test(o))) row.reason = 'Pointer offset uses a symbol or formula (not supported yet)';
            else {
              const applied = [...(addr.inline || []), ...offsXml.map(o => o.startsWith('-') ? -parseInt(o.slice(1), 16) : parseInt(o, 16)).reverse()];
              if (applied.length > MAX_OFFSETS) row.reason = 'Pointer chain deeper than ' + MAX_OFFSETS + ' steps';
              else if (applied.some(o => Math.abs(o) > MAX_OFFSET)) row.reason = 'Pointer offset is unusually large';
              else {
                row.type = type;
                row.base = addr.absolute !== undefined ? { absolute: addr.absolute } : addr.symbol ? { cave: { name: addr.symbol, offset: addr.offset || 0 } } : { module: addr.module, offset: addr.offset };
                // the table's own suggested values (drop-down list) and the value it was saved with
                const dd = kid(e, 'DropDownList'), ls = kid(e, 'LastState');
                if (dd) { const ch = dd.text.split(/\r?\n/).map(l => /^\s*(-?\d+(?:\.\d+)?)\s*:(.*)$/.exec(l)).filter(Boolean).map(m => ({ value: Number(m[1]), label: m[2].trim().slice(0, 40) })).slice(0, 40); if (ch.length) row.choices = ch; }
                if (ls && ls.attrs && ls.attrs.Value !== undefined && Number.isFinite(Number(ls.attrs.Value))) row.last = Number(ls.attrs.Value);
                row.offsets = applied;
                row.supported = true;
              }
            }
          }
        }
        if (!row.supported) row.supported = false;
        out.push(row);
      }
      if (children) walk(children, [...groupPath, name]);
    }
  };
  const entries = kid(table, 'CheatEntries'); if (entries) walk(entries, []);
  // 0.10.543 values that live behind a script: "[runSpeed_ptr]+4708" means "the place the script 'Super Run Speed'
  // remembered, plus 4708". They work while that script cheat is on. A value whose script is not usable stays unsupported.
  for (const r of out) if (r.supported && r.base && r.base.cave) { const p = out.find(x => x.supported && x.type === 'program' && (x.aa.registered || []).includes(r.base.cave.name)); if (p) r.caveRow = p; else { r.supported = false; r.reason = 'Uses the symbol "' + r.base.cave.name + '" from a script CheeseDigg cannot run'; delete r.type; delete r.base; delete r.offsets; } }
  for (const r of out) if (r.supported) r.id = slug(r.name, used);
  for (const r of out) if (r.caveRow) { r.base.cave.slot = r.caveRow.id; r.parentName = r.caveRow.name; delete r.caveRow; }
  // every game place a script uses (simple patches and code-cave programs)
  const placesOf = r => r.aa?.patches ? r.aa.patches.map(p => p.at) : r.aa?.program ? [...r.aa.program.chunks.filter(c => c.at.loc).map(c => c.at.loc), ...Object.values(r.aa.program.symbols).filter(s => s.loc).map(s => s.loc), ...r.aa.program.allocs.filter(a => a.near).map(a => a.near.loc)] : [];
  const modules = [...new Set(out.filter(r => r.supported).flatMap(r => r.base ? [r.base.module] : placesOf(r).map(p => p.aob ? p.aob.module : p.module)).filter(Boolean).map(m => m.toLowerCase()))];
  const exeHint = modules.find(m => m.endsWith('.exe')) || null;
  // DLLs the scripts use (also function names like Game.GAME::X -> Game.dll), so the import can find the right program folder
  const dlls = [...new Set(out.filter(r => r.supported && r.aa).flatMap(r => placesOf(r).flatMap(p => [p.aob?.module, p.module, p.sym?.module, p.aob?.region?.start?.sym?.module].filter(Boolean))).map(m => /\.(dll|exe)$/i.test(m) ? m : m + '.dll'))];
  // 32- or 64-bit table: 64-bit registers in any script (or "x64" in the file name) mean a 64-bit game
  const scripts = [...text.matchAll(/<AssemblerScript(?:\s[^>]*)?>([\s\S]*?)<\/AssemblerScript>/g)].map(m => m[1]).join('\n');
  const bits = /\b(r[abcd]x|r[sb]p|r[sd]i|r(?:8|9|1[0-5])[dwb]?)\b/i.test(scripts) || /x64|64[ -]?bit/i.test(fileName) ? 64 : /\be(?:ax|bx|cx|dx|si|di|bp|sp)\b/i.test(scripts) ? 32 : null;
  return {
    fileName: String(fileName).slice(0, 200),
    ceVersion: table.attrs.CheatEngineTableVersion || null,
    hasLua: !!txt(table, 'LuaScript'),
    entries: out,
    supported: out.filter(r => r.supported).length,
    unsupported: out.filter(r => !r.supported).length,
    modules, exeHint, dlls, bits
  };
}

module.exports = { shortGroup, parse, parseXml, parseAddress, parseAA, TYPES };
