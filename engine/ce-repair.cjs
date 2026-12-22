'use strict';
// Auto-repair for Cheat Engine table script cheats (0.10.542).
//
// Why cheats stop fitting after a game update: usually the game's data layout changed. A cheat that hooks
//     movss xmm6,[rcx+4708]          (table made for the old version)
// no longer finds it because the same line is now
//     movss xmm6,[rcx+5018]          (the field moved inside the player object)
// The instruction, the function it lives in and its meaning are the same; only the field offset moved.
//
// What this repairs, and only this:
//   - a code cave script with ONE place in the game code,
//   - located inside a function the game names (export table), so the search stays inside that function,
//   - whose expected instruction contains a 4-byte field offset,
//   - where the new game has exactly ONE instruction in that function equal to the expected one except for that offset.
// The new offset is read from the game's own code. The script's references to that field, and to fields right next to
// it (within NEAR bytes: fields declared side by side move together), get the same shift. A script that also uses
// far-away fields is left alone: nothing is guessed. The repaired cheat still has to pass the normal check, and the
// runtime still refuses to write unless the game code matches byte for byte.
//
// Flow (game-builder check): probe(option) -> attach -> 'fits' -> finish(option, fitsResult) -> attach -> 'fits' again;
// cheats not repaired in the function's own range get one more try with probe(option, true) (wider range).
const NEAR = 0x40, MIN_FIELD = 0x100, MAX_FIELD = 0x100000;
const le32 = (b, k) => (b[k] | b[k + 1] << 8 | b[k + 2] << 16 | b[k + 3] << 24) >>> 0;
const clone = v => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const hexBytes = s => String(s || '').trim().split(/\s+/).filter(Boolean).map(h => parseInt(h, 16));

// The single game-code place of a cave script and the field offset inside its expected instruction, or null.
function anchor(option, wide = false) {
  if (option?.ce?.type !== 'program' || option.repaired) return null;
  const g = option.ce.program, spots = (g?.chunks || []).filter(c => c.at && c.at.loc);
  if (spots.length !== 1) return null;
  const c = spots[0], at = c.at.loc, exp = c.expect, plus = c.at.plus || 0;
  if (!Array.isArray(exp) || exp.length < 6 || exp.length > 64) return null;
  let k = -1;
  for (let i = 2; i + 4 <= exp.length; i++) { const v = le32(exp, i); if (v >= MIN_FIELD && v < MAX_FIELD) { k = i; break; } }
  if (k < 0) return null;
  // the function to search: a named function, or the named range the table itself searches
  let start = null, span = 0;
  if (at.sym) { start = { sym: at.sym, plus: 0 }; span = plus; }
  else if (at.aob?.region?.start?.sym && same(at.aob.region.start.sym, at.aob.region.end?.sym)) { start = { sym: at.aob.region.start.sym, plus: at.aob.region.start.plus || 0 }; span = (at.aob.region.end.plus || 0) - (start.plus || 0); }
  else return null;
  // first the range the table itself uses (the function); only if nothing is there, a wider one (the function may have
  // grown). Starting wide found the same line in look-alike neighbour functions (CapRunSpeed / CapAttackSpeed...).
  const end = { sym: start.sym, plus: (start.plus || 0) + (wide ? Math.min(0x4000, Math.max(0x300, span * 3)) : span + (at.sym ? 0x40 : 0) + exp.length) };
  return { chunk: c, old: le32(exp, k), k, plus, at, region: { start, end } };
}

// Every place in the script that pointed at the old location now points at the instruction found by pattern.
function relocate(program, oldAt, oldPlus, newAt) {
  const fix = x => { if (x && x.loc && same(x.loc, oldAt)) { const p = (x.plus || 0) - oldPlus; if (p < 0) throw Error('before'); x.loc = clone(newAt); x.plus = p; } };
  for (const c of program.chunks) fix(c.at);
  for (const a of program.allocs || []) fix(a.near);
  for (const s of Object.values(program.symbols || {})) fix(s);
}

// Step 1: the same option, but looking for "the expected instruction with any field offset", once, inside the function.
function probe(option, wide = false) {
  const a = anchor(option, wide); if (!a) return null;
  const out = clone(option), g = out.ce.program;
  const mask = a.chunk.expect.map((_, i) => (i >= a.k && i < a.k + 4 ? 0 : 255));
  try { relocate(g, a.at, a.plus, { aob: { region: a.region, unique: true, pattern: { bytes: [...a.chunk.expect], mask } } }); } catch { return null; }
  return out;
}

// Step 2: read the new field offset from what the game has there now and rewrite the script. Returns the repaired
// option, or null when this is not a plain field move.
function finish(option, probed, fit) {
  const a = anchor(option); if (!a || !probed || !fit || fit.fits !== false) return null;
  const cur = hexBytes(fit.current), exp = a.chunk.expect;
  if (cur.length !== exp.length || cur.some(b => !Number.isInteger(b))) return null;
  for (let i = 0; i < exp.length; i++) if ((i < a.k || i >= a.k + 4) && cur[i] !== exp[i]) return null;   // more than the offset changed
  const now = le32(cur, a.k), shift = now - a.old;
  if (!shift || now < MIN_FIELD || now >= MAX_FIELD) return null;
  const out = clone(probed), g = out.ce.program;
  let far = false, changed = 0;
  const move = text => String(text).replace(/\+0x([0-9A-Fa-f]{1,8})\]/g, (all, h) => {
    const v = parseInt(h, 16);
    if (v < MIN_FIELD) return all;                         // small offsets (stack, small structs): not this object
    if (Math.abs(v - a.old) > NEAR) { far = true; return all; }
    changed++; return '+0x' + (v + shift).toString(16).toUpperCase().padStart(8, '0') + ']';
  });
  for (const c of g.chunks) {
    c.items = c.items.map(i => typeof i.asm === 'string' ? { ...i, asm: move(i.asm) } : i);
    if (c.at && c.at.loc && c.at.loc.aob && c.at.loc.aob.unique) { c.expect = cur; c.at.loc.aob.pattern = { bytes: cur, mask: cur.map(() => 255) }; }
  }
  // every other reference to the place uses the same pattern
  const loc = g.chunks.find(c => c.at && c.at.loc && c.at.loc.aob && c.at.loc.aob.unique).at.loc;
  for (const x of [...(g.allocs || []).map(al => al.near), ...Object.values(g.symbols || {})]) if (x && x.loc && x.loc.aob && x.loc.aob.unique) x.loc = clone(loc);
  if (far) return null;                                    // the script also touches fields far from the one we can see
  if (out.ce.held) {                                       // merged cheat: the value it holds moves with the field, or the repair is off
    const offs = out.ce.held.offsets, k = offs.length - 1;
    if (Math.abs(offs[k] - a.old) > NEAR) return null;
    offs[k] += shift;
  }
  out.repaired = { field: [a.old, now], shift, references: changed, at: new Date().toISOString() };
  return out;
}

// A value behind a repaired script ("[runSpeed_ptr]+4708"): its field moved by the same amount when it is the repaired
// field or right next to it; otherwise null (its new place is unknown, so it is hidden).
function shiftChild(option, repaired) {
  const offs = option?.ce?.offsets; if (!Array.isArray(offs) || !offs.length || !repaired?.field) return null;
  const k = offs.length - 1; if (Math.abs(offs[k] - repaired.field[0]) > NEAR) return null;
  const out = clone(option); out.ce.offsets[k] = offs[k] + repaired.shift; out.caveShift = repaired.shift; return out;
}

module.exports = { anchor, probe, finish, shiftChild, NEAR };
