'use strict';
// 0.10.885 One click into your save: while "Check in game" waits for the player to load a save, CheeseDigg presses the
// game's own "Continue" for them (Unity Mono games): it finds the main menu's continue / load-latest-save function in
// the game's code (Slime Rancher: MainMenuUI.ContinueGame, Firewatch: vgMainMenuController.OnClickContinue) and runs
// it once through the Unity helper, exactly as clicking the menu's Continue button would. Only "continue / load the
// latest save" functions are ever called, never "new game", "delete" or "quit". Nothing happens when none is found.
const fs = require('node:fs'), path = require('node:path');
const METHOD = /^(On)?(Click(ed)?)?_?(Continue|ContinueGame|ContinueLastGame|ContinueSave|LoadLastSave|LoadLatest(Save|Game)?|LoadMostRecent(Save|Game)?|LoadLastGame|LoadRecent(Save|Game)?|QuickContinue|PlayContinue)(Clicked|Pressed|Button|Click|Game)?$/i;
const MENU = /(main|title|start|front|lobby|landing|home)?(menu|screen|title|ui|controller|manager|panel|scene)/i;
const NEVER = /(pause|dialog|dialogue|cutscene|tutorial|minigame|fishing|shop|store|debug|test|editor|inventory|quest|conversation|chat|tween|audio|sound|music|video|movie|credits|player|character|weapon|combat|attack|melee|input|controller|pawn|unit|enemy|ability|skill|action|state|anim)/i;
// 2026-12-16 (SULFUR: attacks stopped working after a check): only a menu's own Continue is ever pressed. A method of the same
// name on a gameplay class (player, weapon, input...) or on a class that is not a menu at all is never called.
function managedDll(install) {
  try {
    for (const e of fs.readdirSync(install, { withFileTypes: true })) {
      if (!e.isDirectory() || !/_Data$/i.test(e.name)) continue;
      const f = path.join(install, e.name, 'Managed', 'Assembly-CSharp.dll'); if (fs.existsSync(f)) return f;
    }
  } catch {}
  return null;
}
// The calls to try, best first: "namespace|Class|<find>|Method" (the Unity helper's game-action format)
function calls(install, { read = f => fs.readFileSync(f) } = {}) {
  const dll = install && managedDll(install); if (!dll) return [];
  let a; try { a = require('./unity-metadata.cjs').readAssembly(read(dll)); } catch { return []; }
  const out = [];
  for (const t of a.types || []) {
    if (!t || !t.name || /[<>`]/.test(t.name) || NEVER.test(t.name)) continue;
    for (const m of t.methods || []) {
      if (!m || m.static || m.params !== 0 || !METHOD.test(m.name)) continue;
      const rank = (/(main|title|start|front)/i.test(t.name) ? 0 : MENU.test(t.name) ? 1 : 2) * 10 + (/^continue(game)?$/i.test(m.name) ? 0 : 1);
      if (!/^[A-Za-z0-9_.`$-]*$/.test(t.namespace || '') || !/^[A-Za-z0-9_`$]+$/.test(t.name) || !/^[A-Za-z0-9_]+$/.test(m.name)) continue;
      out.push({ call: (t.namespace || '') + '|' + t.name + '|<find>|' + m.name, rank });
    }
  }
  return out.filter(x => x.rank < 20).sort((x, y) => x.rank - y.rank).slice(0, 4).map(x => x.call);
}
// IL2CPP games: the same search in the class list the running game gives (Unity helper "classes": C / M lines)
function fromClassList(text) {
  const out = []; let cls = null;
  for (const line of String(text || '').split('\n')) {
    const p = line.split('\t');
    if (p[0] === 'C') { cls = { ns: p[1] || '', name: p[2] || '' }; continue; }
    if (p[0] !== 'M' || !cls || !cls.name || /[<>`]/.test(cls.name) || NEVER.test(cls.name)) continue;
    const name = p[1] || '', flags = Number(p[2]) || 0, params = Number(p[3]);
    if ((flags & 0x10) || params !== 0 || !METHOD.test(name)) continue;
    if (!/^[A-Za-z0-9_.`$-]*$/.test(cls.ns) || !/^[A-Za-z0-9_`$]+$/.test(cls.name) || !/^[A-Za-z0-9_]+$/.test(name)) continue;
    const rank = (/(main|title|start|front)/i.test(cls.name) ? 0 : MENU.test(cls.name) ? 1 : 2) * 10 + (/^continue(game)?$/i.test(name) ? 0 : 1);
    out.push({ call: cls.ns + '|' + cls.name + '|<find>|' + name, rank });
  }
  return out.filter(x => x.rank < 20).sort((x, y) => x.rank - y.rank).slice(0, 4).map(x => x.call);
}
// Runs the first call the game accepts. Returns the call that ran, or null.
async function tryContinue(adapter, list) {
  for (const call of list) { try { await adapter.handle('call', { call }); return call; } catch {} }
  return null;
}
module.exports = { calls, fromClassList, tryContinue, METHOD };
