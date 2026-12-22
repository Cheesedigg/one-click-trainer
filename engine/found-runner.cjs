'use strict';
// Found values inside your own trainer (0.10.603). A value found with Find a value, saved and confirmed ("That's right"
// after a restart), can be added to a build the player made (my-*) as a normal cheat: option.found = {type, path}.
// The trainer host hands those options to this runner instead of the game's adapter. It uses the same Find a value
// helper (CheeseDiggScan.exe): the lasting place is followed each time, "on" keeps the number there, "off" stops and
// puts the game's own number back where it is still the one CheeseDigg wrote. Nothing here is code.
const TYPES = new Set(['i32', 'f32', 'f64']);
const isFound = o => !!(o && o.found && typeof o.found === 'object' && o.found.path && typeof o.found.path === 'object');

function create({ vf, open }) {
  let game = null; const slots = new Map(); const on = new Map(); const errors = new Map();
  async function attach(id, definition) {
    const list = (definition.options || []).filter(isFound); await detach(); if (!list.length) return { attached: 0 };
    try { await open(id); } catch (e) { for (const o of list) errors.set(o.id, e.message); game = id; return { attached: 0, error: e.message }; }
    game = id; let n = 0;
    for (const o of list) {
      try { const v = await vf.resolve(o.found.path); if (v == null || v === '?' || !Number.isFinite(Number(v))) { errors.set(o.id, 'The saved place does not lead to the value right now. Load your save, then turn the trainer off and on.'); continue; }
        slots.set(o.id, await vf.slotPath(o.name, o.found.path)); n++; } catch (e) { errors.set(o.id, e.message); }
    }
    return { attached: n };
  }
  function release() { const old = [...slots.values()]; slots.clear(); on.clear(); errors.clear(); game = null; return old; }
  async function detach() { for (const [oid, sid] of [...slots]) { if (on.has(oid)) { try { await vf.slotHold(sid, 0, false); await vf.slotUndo(sid); } catch {} } try { await vf.slotDrop(sid); } catch {} } release(); }
  async function control(id, option, payload) {
    if (game !== id) { try { await open(id); game = id; } catch (e) { throw Error(e.message); } }
    let sid = slots.get(option.id);
    if (!sid) { /* added while the trainer was on: connect it now */ const v = await vf.resolve(option.found.path).catch(() => null); if (v != null && v !== '?' && Number.isFinite(Number(v))) { sid = await vf.slotPath(option.name, option.found.path); slots.set(option.id, sid); errors.delete(option.id); } }
    if (!sid) throw Error(errors.get(option.id) || 'This found value is not connected. Turn the trainer off and on again.');
    if (payload.enabled) { await vf.slotHold(sid, payload.value, true); on.set(option.id, payload.value); }
    else { await vf.slotHold(sid, 0, false); await vf.slotUndo(sid); on.delete(option.id); }
  }
  async function status(id) {
    const controls = {}, values = {}; if (game !== id || !slots.size) return { controls, values };
    let list = []; try { list = await vf.slots(); } catch {}
    for (const [oid, sid] of slots) { const s = list.find(x => x.id === sid); if (s && s.value != null && s.value !== '?') values[oid] = Number(s.value); if (on.has(oid)) controls[oid] = true; }
    return { controls, values };
  }
  return { attach, detach, control, status, active: () => game, isFound };
}
// The option a build stores for a confirmed found value
function optionFor({ label, type, path, value, taken }) {
  if (!TYPES.has(type)) throw Error('This value type cannot be added.'); const name = String(label || 'Value').replace(/[\u0000-\u001f\u007f<>`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Value';
  let id = 'found-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'found-value'; const base = id; let i = 2; while (taken.has(id)) id = base.slice(0, 50) + '-' + (i++);
  const float = type !== 'i32', cur = Number(value), max = float ? 1e9 : 2147483647, min = float ? -1e9 : 0;
  const def = Number.isFinite(cur) ? Math.max(min, Math.min(max, cur)) : 100;
  return { id, name, category: 'Found by you', type: 'number', min, max, step: float ? 0.1 : 1, default: def, description: 'A value you found with Find a value. Turn it on to keep the number you choose; turn it off to put the game’s own number back.', implementation: 'found-value-v1', allowUntested: true, manual: true, found: { type, path } };
}
module.exports = { create, optionFor, isFound };
