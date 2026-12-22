'use strict';
// Finds the games inside a folder the player chose (0.10.602). The folder can be one game's install folder, or a folder that
// holds many games (for example D:\Games or a Steam library): then every game folder found inside is listed, so the player can
// pick the one(s) they want. Read-only: it only lists folder names (no file contents are read, nothing is started or changed).
// Bounded: at most 4 levels below the chosen folder, 4000 folders looked at, 300 games listed.
const fsp = require('node:fs/promises'), path = require('node:path');
const MAX_DEPTH = 4, MAX_DIRS = 4000, MAX_GAMES = 300;
// programs that are never the game itself
const TOOL = /^(unins|uninstall|setup|install|crash|unitycrashhandler|vc_?redist|dxsetup|dotnet|directx|ue4prereq|ueprereq|easyanticheat|be_service|battleye|7z|notification_helper|crs-|cefsharp|quicksfv|dxwebsetup|oalinst|physx|steamerrorreporter|steamservice|zfgamebrowser)/i;
// folders never searched for games (system folders, redistributables, store caches and the inside of game engines)
const SKIP = /^(\$|\.)|^(windows|program ?data|system volume information|recovery|_commonredist|commonredist|redist|redistributables?|directx|prereqs?|__installer|installers?|support|shadercache|compatdata|downloading|temp|tmp|workshop|steamworks shared|node_modules|logs?|crashdumps|screenshots|crashpad|thirdparty|third_party|.*\.libs)$/i;

function look(entries) {
  const files = [], dirs = [];
  for (const e of entries) { if (e.isDirectory()) dirs.push(e.name); else if (e.isFile()) files.push(e.name); }
  const exes = files.filter(f => /\.exe$/i.test(f) && !TOOL.test(f));
  const has = re => files.some(f => re.test(f)), dir = re => dirs.some(d => re.test(d));
  let engine = '';
  if (exes.length && dirs.some(d => /_Data$/i.test(d) && exes.some(x => x.slice(0, -4).toLowerCase() === d.slice(0, -5).toLowerCase()))) engine = 'Unity';
  else if (dir(/^Engine$/i) && exes.length) engine = 'Unreal';
  else if (has(/^data\.win$/i)) engine = 'GameMaker';
  else if (has(/\.pck$/i) && exes.length || has(/^project\.godot$/i)) engine = 'Godot';
  else if (dir(/^renpy$/i) || (dir(/^game$/i) && dir(/^lib$/i) && exes.length)) engine = "Ren'Py";
  else if (has(/\.rgss[0-9a-z]*$/i) || (dir(/^www$/i) && exes.length) || has(/^nw\.dll$/i) && dir(/^www$/i)) engine = 'RPG Maker';
  else if (has(/^love\.dll$/i)) engine = 'LÖVE';
  else if (dir(/^Content$/i) && dir(/^Binaries$/i)) engine = 'Unreal';
  const game = !!engine || exes.length > 0;
  return { game, engine, exes };
}

// a game's own sub-folders: never a separate game, and never a reason to call the parent a collection
const PART = /^(x64|x86|win32|win64|x64vk|x86vk|x64[-_ ]?(vulkan|dx1[12])|dx1[12]|vulkan|bin|bin32|bin64|binaries|tools?|editor|sdk|mods?|plugins?|extras?|bonus|soundtrack|manual|dlc|redist|launcher|game|data|content|engine)$/i;
let notGame = null; const appName = n => { try { notGame = notGame || require('./software-check.cjs').NOT_GAME_NAME; return notGame.test(String(n).toLowerCase()); } catch { return false; } };

const pretty = name => String(name).replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Game';

async function list(dir) { try { return await fsp.readdir(dir, { withFileTypes: true }); } catch { return null; } }

/** Is this one folder a game install folder? */
// a folder with only loose programs (no game engine) that holds two or more game folders is a collection, not one game
// ...and only when its own programs are launchers/services/helpers (a game's own program keeps it one game, even with tool sub-folders)
const LAUNCHERISH = /(launcher|service|helper|patcher|updater|bootstrap|installer|client)/i;
async function collection(dir, entries) { const own = look(entries).exes; if (own.length && !own.every(x => LAUNCHERISH.test(x))) return false; let found = 0; for (const e of entries) { if (!e.isDirectory() || SKIP.test(e.name) || PART.test(e.name)) continue; const inner = await list(path.join(dir, e.name)); if (!inner) continue; const r = look(inner); if (r.game && r.exes.length && ++found >= 2) return true; } return false; }

// 0.10.623: a folder whose own build sub-folders (x64, x86, x64Vk...) hold the game program is that game (Hades)
async function partGame(dir, entries) { for (const e of entries) { if (!e.isDirectory() || !PART.test(e.name)) continue; const inner = await list(path.join(dir, e.name)); if (inner && look(inner).game && look(inner).exes.length) return look(inner); }
  // 0.10.695: engines that keep the program deeper inside a part folder (Prey: Binaries\Danielle\x64-GOG\Release\Prey.exe)
  for (const e of entries) { if (!e.isDirectory() || !/^(binaries|bin|bin64|bin32)$/i.test(e.name)) continue; const hit = await deepPart(path.join(dir, e.name), 1); if (hit) return hit; }
  return null; }
async function deepPart(dir, depth) { if (depth > 3) return null; const entries = await list(dir); if (!entries) return null; for (const e of entries) { if (!e.isDirectory()) continue; const inner = await list(path.join(dir, e.name)); if (!inner) continue; const l = look(inner); if (l.game && l.exes.length) return l; const deeper = await deepPart(path.join(dir, e.name), depth + 1); if (deeper) return deeper; } return null; }
async function isGame(folder) { const e = await list(folder); return !!e && look(e).game; }

/** { folder, isGame, engine, games: [{ name, path, engine }], truncated } */
async function scan(folder) {
  let real; try { real = await fsp.realpath(String(folder || '')); if (!(await fsp.stat(real)).isDirectory()) throw 0; } catch { throw Error('Choose a folder.'); }
  const top = await list(real); if (!top) throw Error('CheeseDigg cannot open that folder.');
  const self = look(top);
  const one = { folder: real, isGame: true, engine: self.engine, games: [{ name: pretty(path.basename(real)), path: real, engine: self.engine }], truncated: false };
  if (self.game && self.engine) return one;
  // only loose programs at the top (a launcher installed into a games folder, for example): it is a collection when two or more
  // game folders sit inside it; otherwise it is one game
  if (self.game && !(await collection(real, top))) return one;
  // 0.10.695: the program lives in a part folder of the chosen folder (Prey: Binaries\Danielle\x64-GOG\Release, Dishonored: Binaries\Win32)
  if (!self.game) { const pg = await partGame(real, top); if (pg) return { ...one, engine: pg.engine || '' , games: [{ ...one.games[0], engine: pg.engine || '' }] }; }
  const games = []; let seen = 0, truncated = false; const queue = [{ dir: real, depth: 0, entries: top }];
  while (queue.length) {
    const { dir, depth, entries } = queue.shift();
    for (const e of entries) {
      if (!e.isDirectory() || SKIP.test(e.name) || (depth > 0 && PART.test(e.name))) continue;
      if (++seen > MAX_DIRS || games.length >= MAX_GAMES) { truncated = true; break; }
      const sub = path.join(dir, e.name), inner = await list(sub); if (!inner) continue;
      let r = look(inner); if (!r.game) { const pg = await partGame(sub, inner); if (pg) r = { ...pg, game: true }; }
      const nested = r.game && !r.engine && depth + 1 < MAX_DEPTH && await collection(sub, inner);
      if (r.game && !nested) games.push({ name: pretty(e.name), path: sub, engine: r.engine, app: appName(e.name), exes: r.exes, top: depth === 0 });
      else if (depth + 1 < MAX_DEPTH) queue.push({ dir: sub, depth: depth + 1, entries: inner });
    }
    if (truncated) break;
  }
  // 0.10.623: one game shipped in several builds side by side (Hades: x64, x64Vk, x86 all hold Hades.exe) is one game, not several
  if (games.length >= 2 && games.every(g => g.top && PART.test(path.basename(g.path)))) { /* only build folders (x64, x86, ...): several games that all have Game.exe stay several games */ const lower = g => new Set((g.exes || []).map(x => String(x).toLowerCase())); const common = [...lower(games[0])].filter(x => games.every(g => lower(g).has(x))); if (common.length) return { ...one, engine: games.find(g => g.engine)?.engine || self.engine }; }
  // 0.10.771: one game shipped once per language side by side (Oblivion GOTY on Game Pass: "Oblivion GOTY English", "...
  // French", "... German"...): sibling folders with the same program whose names differ only by a language word are one
  // game. The copy in the player's Windows language is used, then English, then the first one.
  { const LANG = /(^|[\s_\-()[\]])(english|french|fran[cç]ais|german|deutsch|italian|italiano|spanish|espa[nñ]ol|polish|polski|russian|japanese|chinese|korean|portuguese|brazilian|czech|hungarian|turkish|dutch|swedish)(?=$|[\s_\-()[\]])/i;
    const CODE = { en: 'english', fr: 'french', de: 'german', it: 'italian', es: 'spanish', pl: 'polish', ru: 'russian', ja: 'japanese', zh: 'chinese', ko: 'korean', pt: 'portuguese', cs: 'czech', hu: 'hungarian', tr: 'turkish', nl: 'dutch', sv: 'swedish' };
    const lower = g => new Set((g.exes || []).map(x => String(x).toLowerCase()));
    const byBase = new Map();
    for (const g of games) { const b = path.basename(g.path), m = LANG.exec(b); if (!m) continue; const key = path.dirname(g.path) + '|' + b.replace(LANG, ' ').replace(/\s+/g, ' ').trim().toLowerCase(); if (!byBase.has(key)) byBase.set(key, []); byBase.get(key).push({ g, lang: m[2].toLowerCase() }); }
    let wantLang = 'english'; try { wantLang = CODE[String(Intl.DateTimeFormat().resolvedOptions().locale || 'en').slice(0, 2).toLowerCase()] || 'english'; } catch {}
    const norm = l => l.replace(/^fran.ais$/, 'french').replace(/^deutsch$/, 'german').replace(/^italiano$/, 'italian').replace(/^espa.ol$/, 'spanish').replace(/^polski$/, 'polish');
    for (const list of byBase.values()) {
      if (list.length < 2) continue; const common = [...lower(list[0].g)].filter(x => list.every(c => lower(c.g).has(x))); if (!common.length) continue;
      const pick = list.find(c => norm(c.lang) === wantLang) || list.find(c => norm(c.lang) === 'english') || list[0];
      pick.g.name = pretty(path.basename(pick.g.path).replace(LANG, ' ').replace(/\s+/g, ' ').trim()) || pick.g.name;
      for (const c of list) if (c !== pick) games.splice(games.indexOf(c.g), 1);
    }
  }
  for (const g of games) { delete g.exes; delete g.top; }
  // launchers keep one folder per version (LoadingBay\1.5.27.11, Battle.net\Battle.net.17986): one entry, newest version, launcher's name
  const VERSION = /^(v?\d+([._]\d+)+|.+[._-]\d{4,})$/i, byParent = new Map();
  for (const g of games) if (VERSION.test(path.basename(g.path))) { const k = path.dirname(g.path); if (!byParent.has(k)) byParent.set(k, []); byParent.get(k).push(g); }
  for (const [parent, list] of byParent) {
    list.sort((a, b) => path.basename(a.path).localeCompare(path.basename(b.path), undefined, { numeric: true }));
    const keep = list[list.length - 1], name = path.basename(parent);
    keep.name = pretty(name); keep.app = keep.app || appName(name);
    for (const g of list) if (g !== keep) games.splice(games.indexOf(g), 1);
  }
  // games with a known engine first, then other programs, then apps and launchers (Lossless Scaling, Battle.net...)
  const rank = g => g.app ? 2 : g.engine ? 0 : 1;
  games.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return { folder: real, isGame: false, engine: '', games, truncated };
}

module.exports = { scan, isGame, look };
