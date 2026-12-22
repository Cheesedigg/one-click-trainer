'use strict';
// 2026-12-10: starting a game. CheeseDigg starts the game's program itself (the trainer attaches once it runs). Some Steam
// games crash at once when started that way (Helldivers: access violation within 5 s, fine when Steam starts it). So when
// the program closes within a few seconds and the game has a Steam App ID, Steam starts it instead. Resolves when the
// game is running (either way) or the waiting time is over, so the caller's "wait for the process" loop finds the right one.
const { spawn } = require('node:child_process');
const path = require('node:path');

function steamStart(appId) {
  if (!/^\d{1,10}$/.test(String(appId || ''))) return false;
  const c = spawn(require('../lib/system.cjs').cmd, ['/c', 'start', '', 'steam://rungameid/' + appId], { detached: true, stdio: 'ignore', windowsHide: true });
  c.on('error', () => {}); c.unref(); return true;
}

// exe: full path; opts: {cwd, env, appId, spawnProcess, watchMs}
function start(exe, opts = {}) {
  const spawnProcess = opts.spawnProcess || spawn, watchMs = opts.watchMs ?? 8000;
  return new Promise(resolve => {
    let done = false; const finish = v => { if (!done) { done = true; clearTimeout(t); resolve(v); } };
    let c;
    try { c = spawnProcess(exe, [], { cwd: opts.cwd || path.dirname(exe), env: opts.env || process.env, detached: true, stdio: 'ignore', windowsHide: false }); }
    catch { finish(steamStart(opts.appId) ? 'steam' : 'failed'); return; }
    c.on?.('error', () => finish(steamStart(opts.appId) ? 'steam' : 'failed'));
    c.on?.('exit', () => finish(steamStart(opts.appId) ? 'steam' : 'closed'));
    c.unref?.();
    const t = setTimeout(() => finish('direct'), watchMs);
  });
}
module.exports = { start, steamStart };
