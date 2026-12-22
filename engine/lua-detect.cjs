'use strict';
// 0.10.695: find a Lua interpreter compiled into a game's own program or engine DLL, with or without Lua's version text
// (Factorio / Don't Starve style). Read-only: files are read in pieces, nothing is run.
// Every Lua build (5.1-5.4 and LuaJIT) carries the texts "_LOADED", "stack traceback" and "error in error handling". The version
// comes from "$LuaVersion: Lua 5.x" or "Lua 5.x" when present; otherwise from names only some versions have:
// "LuaJIT" -> LuaJIT, "__close" -> 5.4, "__idiv" -> 5.3, "_ENV" -> 5.2, none of them -> 5.1.
const fs = require('node:fs'), path = require('node:path');
const NEED = ['_LOADED', 'stack traceback', 'error in error handling'];
const HINTS = ['LuaJIT', '__close', '__idiv', '_ENV', '$LuaVersion: Lua 5.', 'Lua 5.'];
const MAX_FILE = 320 * 1024 * 1024, PIECE = 8 * 1024 * 1024, OVERLAP = 64;
const PROGRAM = /\.(exe|dll)$/i;
const NOT_GAME = /^(unins\w*|uninstall\w*|crash\w*|.*crashhandler.*|.*crashreport.*|setup|vc_?redist.*|dxsetup|.*launcher.*|.*updater.*|steam_api(64)?|d3dcompiler.*|xinput.*|openal.*|fmod.*|bink.*|nvngx.*|amd_.*|libcef|chrome_elf|vulkan-1|dbghelp)\.(exe|dll)$/i;
// scan one file: {version, marked} when it holds a Lua interpreter, else null
function inFile(file) {
  let fd; try {
    const st = fs.statSync(file); if (!st.isFile() || st.size < 64 * 1024 || st.size > MAX_FILE) return null;
    fd = fs.openSync(file, 'r'); const buf = Buffer.alloc(PIECE + OVERLAP); const seen = new Set(); let ver = null;
    for (let pos = 0; pos < st.size; pos += PIECE) {
      const n = fs.readSync(fd, buf, 0, Math.min(PIECE + OVERLAP, st.size - pos), pos); const b = buf.subarray(0, n);
      for (const t of [...NEED, ...HINTS]) if (!seen.has(t) && b.indexOf(t) >= 0) seen.add(t);
      if (!ver) { let i = b.indexOf('Lua 5.'); while (i >= 0 && !ver) { const d = b[i + 6], after = b[i + 7]; if (d >= 0x31 && d <= 0x34 && (after === 0x2e || after === 0x20 || after === 0 || after === 0x22)) ver = '5.' + String.fromCharCode(d); i = b.indexOf('Lua 5.', i + 6); } }
    }
    if (!NEED.every(t => seen.has(t))) return null;
    const version = seen.has('LuaJIT') ? 'jit' : ver || (seen.has('__close') ? '5.4' : seen.has('__idiv') ? '5.3' : seen.has('_ENV') ? '5.2' : '5.1');
    return { version, marked: !!ver };
  } catch { return null; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
}
// the game programs and DLLs in one folder that hold Lua: [{file, version, marked}]
function inFolder(dir, { skip = null } = {}) {
  let es; try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  const out = []; for (const e of es) { if (!e.isFile() || !PROGRAM.test(e.name) || NOT_GAME.test(e.name) || (skip && skip.test(e.name))) continue; const r = inFile(path.join(dir, e.name)); if (r) out.push({ file: e.name, ...r }); }
  return out;
}
module.exports = { inFile, inFolder, NEED };
