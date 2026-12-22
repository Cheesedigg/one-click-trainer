'use strict';
// Teleport + saved positions (v0.10.453, TODO step 4). Engines report the player's position through two
// trainer actions: "position" -> {x, y, z, dims, scene} and "teleport" {x, y, z} -> the new position. This module keeps
// the player's saved spots per game (userData/positions.json, at most 50 per game), remembers where the player was before
// each teleport ("Back to where I was"), and only teleports inside the same scene/room the spot was saved in, so nobody is
// dropped into a wall of another level.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const MAX_SPOTS = 50, LIMIT = 1e7;
// Trainer adapters that answer the position/teleport actions
const ENGINES = new Set(['godot-generic', 'gamemaker-live', 'unity-generic', 'unreal-generic', 'source-live', 'creation-live', 'ags-live']); // unreal-generic since v0.10.604 // unity-generic since v0.10.456

function cleanPos(p) {
  if (!p || typeof p !== 'object') throw Error('No position from the game');
  const n = k => { const v = Number(p[k] ?? 0); if (!Number.isFinite(v) || Math.abs(v) > LIMIT) throw Error('The game gave an unusable position'); return v; };
  const dims = Number(p.dims) === 3 ? 3 : 2;
  return { x: n('x'), y: n('y'), z: dims === 3 ? n('z') : 0, dims, scene: typeof p.scene === 'string' ? p.scene.slice(0, 200) : '' };
}
const cleanName = s => String(s || '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
const sceneLabel = s => { const t = String(s || '').replace(/^res:\/\//, '').split(/[\\/]/).pop().replace(/\.(t?scn|tres)$/i, ''); return t || ''; };

function create({ profile, host, now = () => Date.now() }) {
  const file = path.join(profile, 'positions.json');
  let data = null;
  const load = () => {
    if (data) return data;
    data = { version: 1, games: {} };
    try { const d = JSON.parse(fs.readFileSync(file, 'utf8')); if (d?.version === 1 && d.games && typeof d.games === 'object' && !Array.isArray(d.games)) { for (const [k, g] of Object.entries(d.games)) { if (!g || typeof g !== 'object' || !Array.isArray(g.spots)) delete d.games[k]; else g.spots = g.spots.filter(s => s && typeof s === 'object' && typeof s.name === 'string' && typeof s.id === 'string').slice(0, 50); } data = d; } } catch {}
    return data;
  };
  const save = () => { try { fs.mkdirSync(profile, { recursive: true }); fs.writeFileSync(file + '.tmp', JSON.stringify(data)); fs.renameSync(file + '.tmp', file); } catch {} };
  const game = () => { const id = host.active(); if (!id) throw Error('Turn on a game’s trainer first.'); const g = load().games[id] || (load().games[id] = { spots: [], back: null }); return { id, g }; };
  const friendly = e => /Unknown trainer request/.test(e.message) ? Error('Teleport isn’t available for this game yet.') : e;
  async function current() { const { id } = game(); try { return cleanPos(await host.handle(id, 'position')); } catch (e) { throw friendly(e); } }
  const view = (id, g, pos) => ({ game: id, spots: g.spots.map(s => ({ ...s, sceneName: sceneLabel(s.scene), here: !pos || !s.scene || !pos.scene || s.scene === pos.scene })), back: g.back ? { ...g.back, sceneName: sceneLabel(g.back.scene) } : null, position: pos || null, sceneName: pos ? sceneLabel(pos.scene) : '' });

  return {
    async list({ withPosition = true } = {}) {
      const { id, g } = game(); let pos = null, error = '';
      if (withPosition) { try { pos = await current(); } catch (e) { error = e.message; } }
      return { ...view(id, g, pos), supported: !!pos, error };
    },
    async save({ name } = {}) {
      const { id, g } = game(); const pos = await current();
      if (g.spots.length >= MAX_SPOTS) throw Error('You can save up to ' + MAX_SPOTS + ' spots per game. Delete one first.');
      let label = cleanName(name) || 'Spot ' + (g.spots.length + 1); const names = new Set(g.spots.map(s => s.name)); let k = 2; const base = label; while (names.has(label)) label = base + ' (' + (k++) + ')';
      g.spots.push({ id: crypto.randomBytes(6).toString('hex'), name: label, x: pos.x, y: pos.y, z: pos.z, dims: pos.dims, scene: pos.scene, at: now() });
      save(); return view(id, g, pos);
    },
    async teleport({ spot, back = false } = {}) {
      const { id, g } = game();
      const target = back ? g.back : g.spots.find(s => s.id === String(spot || ''));
      if (!target) throw Error(back ? 'There is no earlier position to go back to.' : 'That spot no longer exists.');
      const here = await current();
      if (target.scene && here.scene && target.scene !== here.scene) throw Error('“' + (target.name || 'That spot') + '” is in another area (' + (sceneLabel(target.scene) || 'another level') + '). Go there in the game first.');
      if (target.dims !== here.dims) throw Error('That spot was saved in a different kind of area.');
      let moved;
      try { moved = cleanPos(await host.handle(id, 'teleport', { x: target.x, y: target.y, z: target.z })); } catch (e) { throw friendly(e); }
      /* 2026-12-08 (7 Days to Die): some games keep their own copy of the player's position and put the character straight back.
         Check where the character really is a moment later and say so instead of pretending it worked. */
      { const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z), far = d(here, target); if (far > 0) { await new Promise(r => setTimeout(r, 300)); let after = null; try { after = await current(); } catch {} if (after && d(after, here) < d(after, target) && d(after, target) > far * 0.3) throw Error('The game put your character straight back, so teleport does not work in this game yet.'); if (after) moved = after; } }
      g.back = { name: 'Where you were', x: here.x, y: here.y, z: here.z, dims: here.dims, scene: here.scene, at: now() };
      save(); return { ...view(id, g, moved), moved: true };
    },
    async rename({ spot, name } = {}) { const { id, g } = game(); const s = g.spots.find(x => x.id === String(spot || '')); if (!s) throw Error('That spot no longer exists.'); const n = cleanName(name); if (!n) throw Error('Type a name.'); s.name = n; save(); return view(id, g, null); },
    async remove({ spot } = {}) { const { id, g } = game(); const before = g.spots.length; g.spots = g.spots.filter(x => x.id !== String(spot || '')); if (g.spots.length === before) throw Error('That spot no longer exists.'); save(); return view(id, g, null); },
    supports(id) { let d = null; try { d = host.definition(id); } catch {} return !!d && ENGINES.has(d.adapter); },
    spotsFor(id) { const g = load().games[id]; return g ? g.spots.map(s => ({ id: s.id, name: s.name, sceneName: sceneLabel(s.scene) })) : []; },
    hasBack(id) { return !!load().games[id]?.back; }
  };
}

module.exports = { create, cleanPos, sceneLabel, MAX_SPOTS, ENGINES };
