'use strict';
// Where does a game keep its saves? (v0.10.469, automatic save backups)
// Official definitions can name the folder ("saves"). For every other game (your own builds, any engine) this looks in
// the places each engine writes saves, using facts from the game's own files:
//  - Unity:    %USERPROFILE%\AppData\LocalLow\<Company>\<Product>   (company + product read from <Game>_Data\app.info)
//  - Unreal:   %LOCALAPPDATA%\<Project>\Saved\SaveGames              (project = the install subfolder that has Binaries\Win64)
//  - Godot:    %APPDATA%\Godot\app_userdata\<Name> or %APPDATA%\<Name>
//  - GameMaker / LÖVE / others: %LOCALAPPDATA%\<Name>, %APPDATA%\<Name>, %APPDATA%\LOVE\<Name>,
//              Documents\My Games\<Name>, Saved Games\<Name>  (Name = game name or its program name)
// Only an existing folder with files in it is used. Nothing in the game folder is changed; files are only listed.
const fs = require('node:fs/promises'), path = require('node:path');
const ENV = { LOCALAPPDATA: () => process.env.LOCALAPPDATA, APPDATA: () => process.env.APPDATA, USERPROFILE: () => process.env.USERPROFILE };
const safe = s => String(s || '').replace(/[\\/:*?"<>|]/g, '').trim();

async function hasFiles(dir, depth = 0) {
  let entries; try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return false; }
  for (const e of entries) { if (e.isFile()) return true; if (e.isDirectory() && depth < 3 && await hasFiles(path.join(dir, e.name), depth + 1)) return true; }
  return false;
}
async function isDir(p) { try { return (await fs.stat(p)).isDirectory(); } catch { return false; } }

async function unityInfo(install) {
  let entries; try { entries = await fs.readdir(install, { withFileTypes: true }); } catch { return null; }
  for (const e of entries) if (e.isDirectory() && /_Data$/i.test(e.name)) {
    try { const [company, product] = (await fs.readFile(path.join(install, e.name, 'app.info'), 'utf8')).split(/\r?\n/).map(s => s.trim()); if (company && product) return { company, product }; } catch {}
  }
  return null;
}
async function unrealProject(install) {
  let entries; try { entries = await fs.readdir(install, { withFileTypes: true }); } catch { return null; }
  for (const e of entries) if (e.isDirectory() && e.name !== 'Engine' && (await isDir(path.join(install, e.name, 'Binaries', 'Win64')) || await isDir(path.join(install, e.name, 'Binaries', 'WinGDK')))) return e.name;
  return null;
}

// -> { folder, how } or null
// 0.10.877: Steam Cloud games keep saves in <Steam>\userdata\<account>\<appid>\remote (the most recently used account).
function steamRoot() { try { const o = require('node:child_process').execFileSync(require('../lib/system.cjs').reg, ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], { encoding: 'utf8', windowsHide: true, timeout: 5000 }); const m = /SteamPath\s+REG_SZ\s+(.+)/i.exec(o); return m ? m[1].trim() : ''; } catch { return ''; } }
async function steamRemote(appId, root = steamRoot()) {
  if (!/^\d{1,10}$/.test(String(appId || '')) || !root) return null;
  let users = []; try { users = await fs.readdir(path.join(root, 'userdata'), { withFileTypes: true }); } catch { return null; }
  let best = null;
  for (const u of users) { if (!u.isDirectory() || !/^\d+$/.test(u.name)) continue; const dir = path.join(root, 'userdata', u.name, String(appId), 'remote'); try { const st = await fs.stat(dir); if (st.isDirectory() && await hasFiles(dir) && (!best || st.mtimeMs > best.t)) best = { dir, t: st.mtimeMs }; } catch {} }
  return best ? best.dir : null;
}
async function locate({ install, name, engine, exe, steamAppId, env = ENV, steamDir } = {}) {
  const L = env.LOCALAPPDATA(), A = env.APPDATA(), U = env.USERPROFILE();
  const names = [...new Set([safe(name), safe(name).replace(/\s*[-:–].*$/, ''), exe ? safe(path.basename(exe, path.extname(exe))) : ''].filter(n => n && n.length >= 2))];
  const tries = [];
  const e = String(engine || '').toLowerCase();
  if (install && (!e || e.startsWith('unity'))) { const u = await unityInfo(install); if (u && U) tries.push([path.join(U, 'AppData', 'LocalLow', safe(u.company), safe(u.product)), 'Unity save folder']); }
  if (install && (!e || e.startsWith('unreal'))) { const p = await unrealProject(install); if (p && L) tries.push([path.join(L, p, 'Saved', 'SaveGames'), 'Unreal SaveGames folder']); }
  for (const n of names) {
    if (A && (!e || e === 'godot')) tries.push([path.join(A, 'Godot', 'app_userdata', n), 'Godot user folder']);
    if (L) tries.push([path.join(L, n), 'game folder in Local AppData']);
    if (A) tries.push([path.join(A, n), 'game folder in AppData']);
    if (A && (!e || e === 'love' || e === 'lua')) tries.push([path.join(A, 'LOVE', n), 'LÖVE save folder']);
    if (U) { tries.push([path.join(U, 'Documents', 'My Games', n), 'My Games folder']); tries.push([path.join(U, 'Saved Games', n), 'Saved Games folder']); }
  }
  const seen = new Set();
  for (const [folder, how] of tries) {
    const k = folder.toLowerCase(); if (seen.has(k)) continue; seen.add(k);
    if (install && k.startsWith(path.resolve(install).toLowerCase())) continue; // never the game's own install folder
    if (await isDir(folder) && await hasFiles(folder)) return { folder, how };
  }
  const remote = await steamRemote(steamAppId, steamDir === undefined ? steamRoot() : steamDir);
  if (remote) return { folder: remote, how: 'Steam Cloud save folder' };
  return null;
}
module.exports = { locate, unityInfo, unrealProject, steamRemote };
