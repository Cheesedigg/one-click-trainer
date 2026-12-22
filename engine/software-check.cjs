'use strict';
// Game or software? (v0.10.467) Store discovery finds everything a store installed: games, but also launchers
// (Rockstar Games Launcher), redistributables, streaming/VTuber apps and utilities. This decides which records are
// not games, so the library, update notifications, voting and auto-build only show real games.
//  - Launchers, runtimes and redistributables by name (every store).
//  - Steam apps: Steam's own store data says "game" or "application"/"tool"/"music"/"video" (type) and lists software
//    genres (Utilities, Animation & Modeling ...). Only the app id is sent; the answer is cached in app-types.json and
//    reused for 30 days, so each app is asked about once. Unknown answers (offline, removed from the store) never hide a game.
const fs = require('node:fs'), path = require('node:path');
const NOT_GAME_NAME = /(^launcher$|\blauncher$|redistributables?|^steamworks|steam linux runtime|^proton\b|steamvr|^battle\.net$|^ea app$|^ea desktop$|^origin$|ubisoft connect|^uplay$|gog galaxy|epic games launcher|amazon games( app)?$|^itch$|rockstar games( launcher)?$|dedicated server|\bsdk\b|benchmark|soundtrack$|\bost$|wallpaper engine|vtube studio|lossless scaling|shaderglass|soundpad|obs studio|streamlabs|voicemeeter|desktop mate|fpsvr|ovr advanced settings)/i;
const SOFT_GENRE = /^(utilities|animation (&|and) modeling|audio production|video production|design (&|and) illustration|photo editing|software training|web publishing|game development|education|accounting)$/i;
const GAME_GENRE = /^(action|adventure|rpg|strategy|simulation|casual|indie|racing|sports|massively multiplayer)$/i;
const TTL = 30 * 864e5;

function create({ profile, fetchImpl = globalThis.fetch, now = () => Date.now(), delayMs = 350, maxPerRun = 40 } = {}) {
  const file = profile ? path.join(profile, 'app-types.json') : null;
  let cache = {}; try { if (file) { const d = JSON.parse(fs.readFileSync(file, 'utf8')); if (d && typeof d === 'object' && d.apps) cache = d.apps; } } catch {}
  const persist = () => { if (!file) return; try { fs.writeFileSync(file + '.tmp', JSON.stringify({ version: 1, apps: cache })); fs.renameSync(file + '.tmp', file); } catch {} };
  const appIdOf = r => String(r?.store === 'steam' ? (r.appId || '') : '');
  // true = not a game; false = a game or unknown (unknown never hides anything)
  function isSoftware(r) {
    if (!r) return false;
    if (NOT_GAME_NAME.test(String(r.name || '').trim())) return true;
    const c = cache[appIdOf(r)];
    if (!c || !c.type) return false;
    if (c.type !== 'game' && c.type !== 'demo' && c.type !== 'dlc') return true;
    const g = Array.isArray(c.genres) ? c.genres : [];
    return g.some(x => SOFT_GENRE.test(x)) && !g.some(x => GAME_GENRE.test(x));
  }
  let running = null;
  // Ask Steam about apps not known yet (background; a few per run, spaced out).
  function learn(records) {
    if (running || typeof fetchImpl !== 'function') return running;
    const ids = [...new Set((records || []).map(appIdOf).filter(id => /^\d{1,10}$/.test(id) && !NOT_GAME_NAME.test(String((records.find(r => appIdOf(r) === id) || {}).name || '')) && !(cache[id] && now() - cache[id].at < TTL)))].slice(0, maxPerRun);
    if (!ids.length) return null;
    running = (async () => {
      let changed = false;
      for (const id of ids) {
        try {
          const r = await fetchImpl('https://store.steampowered.com/api/appdetails?filters=basic,genres&appids=' + id, { signal: AbortSignal.timeout(8000) });
          const d = r.ok ? (await r.json())?.[id] : null;
          if (d && d.success && d.data) cache[id] = { type: String(d.data.type || '').slice(0, 20), genres: (d.data.genres || []).map(x => String(x.description || '').slice(0, 40)).slice(0, 12), at: now() };
          else if (d && d.success === false) cache[id] = { type: '', genres: [], at: now() }; // not on the store: decided by name only
          changed = true;
        } catch {}
        await new Promise(res => setTimeout(res, delayMs));
      }
      if (changed) persist();
    })().finally(() => { running = null; });
    return running;
  }
  return { isSoftware, learn, _cache: () => cache };
}
module.exports = { create, NOT_GAME_NAME };
