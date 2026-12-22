// The trick-picking rules for engine/effect-check.cjs: which scanned values make good tricks.
'use strict';
// 0.10.762 Effect tests ("does the trick really do something in the game?"), an optional stage of Check in game.
// Check in game proves CheeseDigg can set and restore a value. These tests go further for tricks whose effect can be
// measured from outside, with the player's own character, while the game is in front:
//   move      walk / run / swim / fly speed: hold "forward" ~1.2 s with the trick off, then on, compare the distance
//   jump      jump height: press jump with the trick off, then on, compare how high the character got
//   gamespeed game speed: the same walk with the trick on at 2x: the distance should about double
// 0.10.763 also:
//   vital     health / stamina / mana / oxygen / armor numbers: set an unusual value and look for it on the game's screen
//   god       god mode switches (Bethesda and Source): a small hit with the trick off, then on; health must not drop
//   untested  every other trick that passed Check in game is marked "Not tested in game" (never hidden)
// Results: proven (clearly changed), failed (moved normally both times: the game ignores the value), unknown (could not
// measure: blocked by a wall, menu open, no position, not in front...). Only "failed" hides a trick; "unknown" never does.
// The character is put back where it started after every measurement (the game's own teleport). The player switches
// these tests on themselves (they move the character and press keys): userData/effect-check.json {on}.
const path = require('node:path'), fs = require('node:fs');
const KEY = { forward: '11', back: '1f', left: '1e', right: '20', jump: '39' };   // W S A D and Space (scan codes)
// 0.10.782 lock tests: stamina / energy locks are tested by sprinting, ammo locks by firing. The number must go down with
// the lock off and stay with it on. On/off locks (Unity / Unreal "vital") only report on/off, so during the tests each one
// gets a hidden read-only twin on the same game value (probe) that shows the real number.
function drainKind(o) {
  if (healthKind(o)) return null;
  if (!o || o.found || o.research?.kind === 'action') return null;
  const lock = (o.type === 'toggle' && o.research?.kind === 'vital' && o.research?.target) || (o.type === 'number' && !o.research);
  if (!lock) return null;
  const n = (String(o.name || '') + ' ' + String(o.research?.target?.field || o.cr?.key || o.src?.key || o.godot?.cheat || o.gml?.cheat || o.lua?.cheat || o.net?.cheat || '')).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replace(/[_:.\-\[\]<>]+/g, ' ').toLowerCase();
  if (/\b(max|maximum|regen|regeneration|rate|mult|multiplier|cost|drain|delay|cooldown|capacity|cap|limit|percent|bonus|gain|reward|damage|recovery|per|spent|used|total|speed|jump|height|duration|time)\b/.test(n)) return null;
  if (/\b(ammo|ammunition|bullets?|rounds|clip|magazine)\b/.test(n)) return 'fire';
  if (/\b(stamina|endurance|sprint|fatigue)\b/.test(n) || (/\benergy\b/.test(n) && !/\b(shield|weapon|gun|laser)\b/.test(n))) return 'sprint';
  /* 0.10.883 idle test: meters that run down on their own are watched for a few seconds with the lock off, then on (no input,
     the character is not moved). ASTRONEER: an oxygen lock on a copy the game rewrites kept draining and is now caught. */
  if (/\b(oxygen|o2|air|breath|breathing|hunger|food|satiety|fullness|saturation|thirst|water|hydration|warmth|body heat|heat|sanity|fuel|battery|charge|morale|rest|sleep|nutrition|calories)\b/.test(n)) return 'idle';
  return null;
}
const probeId = o => String(o.id).slice(0, 48) + '-cdprobe';
// 0.10.783 health locks: a short fall (the game's own teleport lifts the character) with the lock off and then on.
// Each engine: which axis points up and how many of its units make one metre. Engines not listed stay "not tested".
const FALL = { 'unreal-generic': { up: 'z', m: 100 }, 'unity-generic': { up: 'y', m: 1 }, 'godot-generic': { up: 'y', m: 1 }, 'creation-live': { up: 'z', m: 70 }, 'source-live': { up: 'z', m: 52 }, 're-engine': { up: 'y', m: 1 }, 'red4-cp2077': { up: 'z', m: 1 } };
function healthKind(o) {
  if (!o || o.found || o.research?.kind === 'action') return null;
  const lock = (o.type === 'toggle' && o.research?.kind === 'vital' && o.research?.target) || (o.type === 'number' && !o.research && !o.cr);
  if (!lock) return null;
  const n = (String(o.name || '') + ' ' + String(o.research?.target?.field || o.lua?.cheat || o.net?.cheat || o.godot?.cheat || o.gml?.cheat || '') + ' ' + (o.research?.target?.via || []).join(' ')).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replace(/[_:.\-\[\]<>]+/g, ' ').toLowerCase();
  if (/\b(max|maximum|regen|regeneration|rate|mult|multiplier|cost|delay|cooldown|capacity|cap|limit|percent|bonus|gain|reward|damage|recovery|per|enemy|npc|boss|vehicle|car|horse|mount|pet|companion|item|weapon|shield|armou?r)\b/.test(n)) return null;
  return /\b(health|hp|hit points|life)\b/.test(n) && FALL[String(o.implementation || '').replace(/-v\d+$/, '')] ? 'fall' : null;
}
// adds the hidden read-only twins to a definition used for the test connection (never saved into the build)
function probes(def) {
  const extra = (def.options || []).filter(o => o.type === 'toggle' && (drainKind(o) || healthKind(o))).map(o => ({ id: probeId(o), name: o.name + ' (test reading)', category: o.category, type: 'number', min: -1e9, max: 1e9, step: 1, default: 0, implementation: o.implementation, research: { kind: 'currency', target: o.research.target }, verifications: [], runtimeChecks: [], allowUntested: true, probe: true }));
  return extra.length ? { ...def, options: [...def.options, ...extra] } : def;
}
function decideDrain(a0, a1, b0, b1, kind) {
  const off = a0 - a1, on = b0 - b1, what = kind === 'fire' ? 'Firing' : 'Sprinting';
  /* 0.10.883 idle: survival meters (oxygen, hunger, thirst, warmth, fuel...) that run down by themselves; meters often go 0..1, so the smallest drop that counts scales with the value */
  if (kind === 'idle' && (!Number.isFinite(off) || !(off > Math.max(1e-4, Math.abs(a0) * 0.01)))) return { status: 'unknown', reason: 'It did not go down by itself here. CheeseDigg tests it where it runs out (for example away from a base, or hungry)' };
  if (kind !== 'idle' && (!Number.isFinite(off) || !(off > Math.max(0.5, Math.abs(a0) * 0.02)))) return { status: 'unknown', reason: what + ' did not use any here with the trick off (load into the game, stand somewhere open and try again)' };
  if (!Number.isFinite(on)) return { status: 'unknown', reason: 'CheeseDigg could not read the number with the trick on' };
  /* 0.10.784: a lock refills between game ticks, so a read can catch it part-way (The Forest stamina: 28% with the lock on) */if (on <= Math.max(0.01, off * (kind === 'fall' ? 0.1 : 0.4))) return { status: 'proven', ratio: Math.round((on / off) * 100) / 100 };
  if (on >= off * 0.8) return { status: 'failed', ratio: Math.round((on / off) * 100) / 100, reason: 'It still went down with this trick on' };
  return { status: 'unknown', ratio: Math.round((on / off) * 100) / 100, reason: 'The difference was too small to be sure' };
}
function kindOf(o) {
  { const dk = healthKind(o) || drainKind(o); if (dk) return dk; }
  // Bethesda god mode only: Source games accept the test hit but report no health change, so their god mode stays "not tested"
  if (o && o.type === 'toggle' && o.cr?.key === 'god') return 'god';
  if (!o || o.type !== 'number' || o.research?.kind === 'action' || o.found) return null;
  // whole words only (CarryWeight -> carry weight), so "car" never matches "carry"
  /* 2026-12-18: a stat system's live value field (Playrooms Attribute.<CurrentAttributeValue>) says nothing about the kind; the trick's name does ("current" made Walk Speed untestable) */
  const fieldWord = String(o.research?.target?.field || '').replace(/^<|>k__BackingField$/g, '');
  const n = (String(o.name || '') + ' ' + String((/^(current)?(attribute|stat)?value$/i.test(fieldWord) ? '' : o.research?.target?.field) || o.cr?.key || o.src?.key || o.godot?.cheat || o.gml?.cheat || '')).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_:.\-]+/g, ' ').toLowerCase();
  if (/game ?speed|time ?scale|timescale|time dilation|global time/i.test(n) || o.godot?.cheat === 'speed' || o.gml?.cheat === 'speed' || o.cr?.key === 'gamespeed') return 'gamespeed';
  if (/\b(attack|fire|reload|turn|rotation|rotate|cast|craft|crafting|build|building|day|growth|grow|spawn|regen|recharge|cooldown|animation|anim|camera|mouse|look|vehicle|car|boat|horse|mount|ship|projectile|bullet|wind|tide|enemy|npc|ai)\b/i.test(n)) return null;
  // 0.10.768: speeds that only work while flying, swimming, climbing, crouching or on a ladder cannot be measured by
  // walking (Hi-Fi RUSH: Fly Speed and Swim Speed were wrongly hidden), so they stay "not tested in game"
  if (/\b(fly|flying|flight|swim|swimming|water|climb|climbing|crouch|crouched|sneak|sneaking|ladder|glide|gliding|dive|diving|backward|backwards|back|side|sideways|strafe|strafing|turn|turning|current|curent|cur|last|prev|previous)\b/i.test(n)) return null;
  /* 2026-12-14: how MANY jumps (Playrooms JumpCount, double jump, air jumps) is not jump height: the height test hid a working trick */
  if (/\bjumps?\b.*\b(count|counts|number|amount|extra|max jumps|air jumps?)\b|\b(count|number|extra|double|air|multi|max)\b.*\bjumps?\b/i.test(n) && !/\b(height|force|power|velocity|strength)\b/i.test(n)) return null;
  if (/jump/i.test(n) || /\bgravity\b/.test(n)) return 'jump';
  if (/(walk|run|move|movement|sprint|player) ?speed|speed ?mult|move ?speed|runspeed|walkspeed|maxwalkspeed|speedmult/i.test(n) || o.cr?.key === 'speed') return 'move';
  // numbers a game usually shows: the test sets an unusual value and looks for it on the screen
  if (!/\b(mult|multiplier|scale|rate|chance|percent|factor|bonus|cost|price|max|cap|limit|radius|range|duration|time|timer|delay)\b/i.test(n) && /\b(money|gold|coins?|credits?|cash|caps|dollars?|gems?|crystals?|diamonds?|ammo|bullets?|arrows?|scrap|souls?|points?|score|lives|bombs|keys|tokens?|tickets?|wood|stone|ore|resources?)\b/i.test(n) && Number(o.max) >= 100) return 'shown';
  // health and similar bars: many games print the number next to the bar
  if (!/\b(mult|multiplier|scale|rate|chance|percent|factor|bonus|cost|price|max|maximum|cap|limit|regen|regeneration|recovery|drain|loss|damage|resist|resistance|delay|duration|time|timer)\b/i.test(n) && /\b(health|hp|hit ?points?|mana|magicka|stamina|energy|oxygen|armou?r|shield|hunger|thirst|sanity|fatigue|action points?|ap)\b/i.test(n) && Number(o.max) >= 20) return 'vital';
  return null;
}
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0));
function decide(kind, base, on) {
  // base / on: distance (move, gamespeed) or peak height (jump), in the game's own units
  if (!(base > 0) || !Number.isFinite(on)) return { status: 'unknown', reason: kind === 'jump' ? 'The character did not leave the ground in this spot' : 'The character could not walk here (wall, menu or not in control)' };
  const r = on / base;
  if (r >= (kind === 'gamespeed' ? 1.4 : 1.25)) return { status: 'proven', ratio: Math.round(r * 100) / 100 };
  /* 0.10.785: barely moving at all with the trick on means blocked (wall, menu), not a slower character */if (r < 0.15) return { status: 'unknown', ratio: Math.round(r * 100) / 100, reason: 'The character stopped moving during the test (wall, menu or not in control)' };
  if (r <= 0.75) return { status: 'proven', ratio: Math.round(r * 100) / 100 };   // a lower value that slows the character also proves it
  if (r >= 0.9 && r <= 1.1) return { status: 'failed', ratio: Math.round(r * 100) / 100, reason: kind === 'jump' ? 'You jumped just as high with this trick on' : kind === 'gamespeed' ? 'The game ran at normal speed with this trick on' : 'You moved just as fast with this trick on' };
  return { status: 'unknown', ratio: Math.round(r * 100) / 100, reason: 'The difference was too small to be sure' };
}
// god mode: {before, after} health around a small hit; the adapter puts the health back itself
function decideHit(off, on, why) {
  const drop = h => h && Number.isFinite(h.before) && Number.isFinite(h.after) ? h.before - h.after : NaN;
  const a = drop(off), b = drop(on);
  if (!(a > 0)) return { status: 'unknown', reason: why && /no safe|not in this game|unknown/i.test(why) ? 'This game has no safe way to test it' : 'The test hit did not lower your health here (load into the game and try again)' };
  if (!Number.isFinite(b)) return { status: 'unknown', reason: 'CheeseDigg could not read your health with the trick on' };
  if (b <= Math.max(0.01, a * 0.05)) return { status: 'proven' };
  // never hidden on a hit test: a console hit can go through god mode in some games while real damage does not
  if (b >= a * 0.8) return { status: 'unknown', reason: 'The test hit still took health with this trick on; try it yourself in a fight' };
  return { status: 'unknown', reason: 'The difference was too small to be sure' };
}
// every other trick that passed Check in game: honest "not tested in game" (never hides anything)
function markUntested(d, out) {
  out.untested = 0;
  for (const o of d.options || []) {
    if (o.check?.status !== 'passed' || o.research?.kind === 'action' || kindOf(o)) continue;
    // 0.10.768: a trick an earlier, wrong kind of test hid (Fly / Swim Speed measured by walking) comes back
    if (o.effect?.status === 'failed' && o.effectHidden) { delete o.effectHidden; delete o.customerHidden; o.effect = null; }
    if (o.effect && o.effect.status !== 'untested') continue;
    o.effect = { status: 'untested', kind: '', reason: 'CheeseDigg has no safe way to test this trick in your game yet. It passed Check in game (CheeseDigg can set and restore it).', at: new Date().toISOString() };
    out.untested++;
  }
}
function testValue(kind, o, original) {
  const lim = v => Math.min(o.max, Math.max(o.min, v));
  if (kind === 'shown') { for (const v of [4321, 7346, 2718, 913, 731, 527]) if (v <= o.max && v >= o.min && v !== original) return v; const m = Math.floor(Number(o.max) * 0.73); return m >= 100 && m !== original ? m : null; }
  // 0.10.764: only a small dip (at most a quarter), so the test never leaves the character at low health
  if (kind === 'vital') { if (!Number.isFinite(original) || original <= 0) return null; const low = Math.max(Number(o.min), Math.ceil(original * 0.75)); const c = [7, 13, 3, 17, 9, 11].map(k => Math.round(original) - k).filter(v => v >= low && v <= o.max && v !== original); return c.find(v => v % 5 !== 0) ?? c[0] ?? null; }
  if (kind === 'gamespeed') return lim(2);
  /* 0.10.884 gravity: less gravity = a higher jump, so the jump test measures it with 40 % of the game's gravity */
  if (kind === 'jump' && /gravity/i.test(String(o.name || '') + ' ' + String(o.research?.target?.field || ''))) return Number.isFinite(original) && original !== 0 ? lim(original * 0.4) : null;
  if (Number.isFinite(original) && original > 0) return lim(original * (kind === 'jump' ? 2.5 : 2.5));
  return lim(Number.isFinite(o.default) ? o.default : o.max);
}
function shownIn(lines, v) {
  const plain = String(Math.round(v)), groups = plain.replace(/\B(?=(\d{3})+(?!\d))/g, '\u0001');
  const forms = new Set([plain, groups.replace(/\u0001/g, ','), groups.replace(/\u0001/g, '.'), groups.replace(/\u0001/g, ' ')]);
  return lines.some(l => { const s = ' ' + String(l).replace(/[Oo](?=\d)|(?<=\d)[Oo]/g, '0') + ' '; for (const f of forms) { const i = s.indexOf(f); if (i >= 0 && !/\d/.test(s[i - 1]) && !/\d/.test(s[i + f.length])) return true } return false });
}
function screenText(pid, { exe = path.join(__dirname, '../trainer-runtime/CheeseDiggScreenText.exe') } = {}) {
  const helper = exe.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
  return new Promise(res => require('node:child_process').execFile(helper, [String(pid)], { windowsHide: true, timeout: 15000, encoding: 'utf8' }, (e, out) => { const lines = String(out || '').split(/\r?\n/); res(lines.includes('end') ? lines.filter(l => l.startsWith('t ')).map(l => l.slice(2)) : null) }));
}
function settings(profile) { if (!profile) return { get: () => false, set: () => false }; const f = path.join(profile, 'effect-check.json'); /* 2026-12-08: on by default (no file yet = on); a player who switches it off keeps it off */return { get: () => { let j; try { j = JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return true } return j?.on !== false }, set: on => { fs.writeFileSync(f, JSON.stringify({ on: on === true })); return on === true } }; }
// input helper (trainer-runtime/CheeseDiggMacro.exe): one per test run
function inputHelper({ exe = path.join(__dirname, '../trainer-runtime/CheeseDiggMacro.exe'), spawnProcess = require('node:child_process').spawn } = {}) {
  const helper = exe.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep); const c = spawnProcess(helper, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const q = []; let buf = ''; c.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (/^done /.test(l)) continue; q.shift()?.(l) } });
  c.on('error', () => { for (const r of q.splice(0)) r('err helper'); }); c.stdin.on('error', () => {});
  const send = l => new Promise(r => { q.push(r); try { c.stdin.write(l + '\n') } catch { r('err helper') } });
  return { send, close: () => { try { c.stdin.write('stopall\nquit\n'); c.stdin.end() } catch {} } };
}
// runs the tests for every measurable trick that passed the normal check; changes o.effect / hides failed ones
async function run({ d, adapter, step = () => {}, wait = ms => new Promise(r => setTimeout(r, ms)), cancelled = () => false, input = null, pid = null, readScreen = screenText, announce = null }) {
  const todo = d.options.map(o => ({ o, kind: kindOf(o) })).filter(x => x.kind && x.o.check?.status === 'passed');
  const out = { proven: 0, failed: 0, unknown: 0, tested: 0 };
  if (!todo.length) { markUntested(d, out); return out; }
  /* 2026-12-08: tell the player before the character starts moving, and give them a moment to read it */
  if (announce) { try { announce(todo.length) } catch {} await wait(3000) }
  let pos = null; try { pos = await adapter.handle('position') } catch {} if (!pos || !Number.isFinite(pos.x)) pos = null;
  if (!pos) for (const x of todo.filter(x => ['move', 'jump', 'gamespeed'].includes(x.kind))) { x.o.effect = { status: 'unknown', kind: x.kind, reason: 'CheeseDigg cannot read your position in this game', at: new Date().toISOString() }; out.unknown++; x.skip = true }
  const io = input || inputHelper(); let gamePid = pid; let movedArea = false; let walked = 0; const jumps = [];
  try { if (!gamePid) { try { gamePid = (await adapter.handle('status')).pid } catch {} } if (!gamePid) throw Error('no game pid');
    await io.send('game ' + gamePid);
    const front = async () => (await io.send('front')) === 'ok front';
    const here = async () => { try { const p = await adapter.handle('position'); return p && Number.isFinite(p.x) ? p : null } catch { return null } };
    // waits until the character has stopped sliding, then puts it back (twice if it drifted off again)
    // 0.10.768: walking through a door or loading zone puts the character in another area; old coordinates mean
    // nothing there, so no teleport back and no more movement tests (Hi-Fi RUSH walked from a door into the plaza)
    const otherArea = (a, b) => a && b && a.scene && b.scene && a.scene !== b.scene;
    const putBack = async start => { let last = await here(); for (let k = 0; k < 10; k++) { await wait(150); const p = await here(); if (p && last && dist(p, last) < 0.01) break; last = p } if (otherArea(start, last) || (last && dist(last, start) > 5000)) { movedArea = true; return } for (let k = 0; k < 2; k++) { try { await adapter.handle('teleport', { x: start.x, y: start.y, z: start.z }) } catch {} await wait(350); const p = await here(); if (p && dist(p, start) < 1) break } };
    let runName = false;
    const measure = async (kind) => {
      if (movedArea) return NaN; const start = await here(); if (!start) return NaN; if (!(await front())) return NaN;
      if (kind === 'jump') { await io.send('set cdj hold key ' + KEY.jump + ' 0'); await wait(150); await io.send('stop cdj'); let peak = 0; const t = Date.now(); while (Date.now() - t < 1600) { const p = await here(); if (p) peak = Math.max(peak, dist(p, start)); await wait(40) } await putBack(start); return movedArea ? NaN : peak }
      /* 0.10.784: run / sprint speeds are measured while running (Shift held); The Forest's Run Speed was measured walking and wrongly hidden */const running = runName; if (running) await io.send('set cds hold key 2a 0');
      /* 2026-12-08: the walk is sampled; a character that stops before the end walked into something (Coral Island: the chest in
         front of the house gave the same distance with the trick off and on, and three working tricks were hidden) */
      const samples = []; await io.send('set cdm hold key ' + dirKey + ' 0'); const t0 = Date.now(); while (Date.now() - t0 < 1200) { await wait(60); const p = await here(); if (p) samples.push({ t: Date.now() - t0, d: dist(p, start) }) }
      await io.send('stop cdm'); if (running) await io.send('stop cds'); await wait(150); const end = await here(); await putBack(start);
      const total = end ? dist(end, start) : 0, late = samples.filter(s => s.t >= 850), lateMove = late.length >= 2 ? late[late.length - 1].d - late[0].d : null;
      lastStalled = total > 0 && lateMove !== null && lateMove < total * 0.06;
      return end && !movedArea ? total : NaN;
    };
    /* finds a direction the character can walk in freely (forward, back, left, right): tried once before the first walk test */
    let dirKey = KEY.forward, lastStalled = false, dirPicked = false;
    const pickDirection = async () => { dirPicked = true; let best = null;
      for (const k of [KEY.forward, KEY.back, KEY.left, KEY.right]) { if (cancelled() || movedArea) break; dirKey = k; const dd = await measure('move'); if (Number.isFinite(dd) && dd > 0 && !lastStalled && (!best || dd > best.d)) best = { k, d: dd }; if (best && best.k === KEY.forward) break }
      dirKey = best ? best.k : KEY.forward; return !!best };
    for (const { o, kind } of todo) {
      if (cancelled()) break;
      if (kind === 'god') {
        step('Testing tricks in the game', o.name + ' · a small hit with it off, then on…');
        let off = null, on = null, why = '';
        try { await front(); off = await adapter.handle('effect-hurt', {}); await adapter.handle('control', { id: o.id, enabled: true, value: 1 }); await wait(300); await front(); on = await adapter.handle('effect-hurt', {}); }
        catch (e) { why = String(e?.message || ''); } finally { try { await adapter.handle('control', { id: o.id, enabled: false, value: 1 }) } catch {} try { await adapter.handle('restore') } catch {} }
        const r = decideHit(off, on, why); out.tested++;
        o.effect = { status: r.status, kind, reason: r.reason || '', at: new Date().toISOString() };
        if (r.status === 'proven') { out.proven++; if (o.effectHidden) { delete o.effectHidden; delete o.customerHidden } }
        else if (r.status === 'failed') { out.failed++; o.customerHidden = true; o.effectHidden = true }
        else out.unknown++;
        continue;
      }
      if (kind === 'shown' || kind === 'vital') {
        step('Testing tricks in the game', o.name + ' · looking for it on the screen…');
        let original; try { original = (await adapter.handle('status')).values?.[o.id] } catch {}
        const value = testValue(kind, o, original); let found = false, read = null;
        if (value !== null) try { await front(); const before = await readScreen(gamePid); if (before && !shownIn(before, value)) { await adapter.handle('control', { id: o.id, enabled: true, value }); for (let k = 0; k < 3 && !found; k++) { await wait(700); read = await readScreen(gamePid); found = !!read && shownIn(read, value) } } }
          catch {} finally { try { await adapter.handle('control', { id: o.id, enabled: false, value }) } catch {} try { await adapter.handle('restore') } catch {} }
        out.tested++;
        if (found) { out.proven++; o.effect = { status: 'proven', kind, value, at: new Date().toISOString() }; if (o.effectHidden) { delete o.effectHidden; delete o.customerHidden } }
        else { out.unknown++; o.effect = { status: 'unknown', kind, value, reason: read === null && value !== null ? 'CheeseDigg could not read the game’s screen' : kind === 'vital' ? 'The game shows this as a bar or not at all, so CheeseDigg could not read the number' : 'The number was not on the screen (it may only show in a menu)', at: new Date().toISOString() } }
        continue;
      }
      if (kind === 'fall') {
        const fx = FALL[d.adapter];
        const say = r => { o.effect = { status: 'unknown', kind, reason: r, at: new Date().toISOString() }; out.unknown++; out.tested++ };
        if (!fx) { say('CheeseDigg has no safe way to test health in this kind of game yet'); continue; }
        if (!pos || pos.dims === 2) { say(pos ? 'Falls cannot be tested in a 2D game' : 'CheeseDigg cannot read your position in this game'); continue; }
        if (movedArea) { say('The test walked your character into another area, so CheeseDigg stopped there'); continue; }
        step('Testing tricks in the game', o.name + ' · a short fall with it off, then on…');
        const key = o.type === 'toggle' ? probeId(o) : o.id;
        const read = async () => { try { const v = (await adapter.handle('status')).values?.[key]; return Number.isFinite(v) && v !== -99999 ? v : NaN } catch { return NaN } };
        // lifts the character h metres above where it stands, waits for the landing, puts it back; returns the health lost
        const fall = async h => { const start = await here(); if (!start || !(await front())) return NaN; const h0 = await read(); if (!(h0 > 0)) return NaN;
          const to = { x: start.x, y: start.y, z: start.z }; to[fx.up] += h * fx.m; await adapter.handle('teleport', to);
          await wait(2600); const h1 = await read(); await putBack(start); return Number.isFinite(h1) ? h0 - h1 : NaN };
        let off = NaN, on = NaN, height = 4, dead = false;
        try {
          off = await fall(4); if (!(off > 0.5)) { height = 7; off = await fall(7) }
          if (off > 0.5) { if (!((await read()) > 0)) dead = true; else { await adapter.handle('control', { id: o.id, enabled: true, value: o.type === 'toggle' ? 1 : await read() }); await wait(300); on = await fall(height) } }
        } catch {} finally { try { await adapter.handle('control', { id: o.id, enabled: false, value: 1 }) } catch {} try { await adapter.handle('restore') } catch {} }
        if (dead) { say('Your character fell too hard in this spot'); movedArea = true; continue; }
        const r = !(off > 0.5) ? { status: 'unknown', reason: 'A short fall does not hurt here (no fall damage in this game or spot)' } : decideDrain(1, 1 - off, 1, 1 - on, 'fall');
        out.tested++; o.effect = { status: r.status, kind, ratio: r.ratio, height, reason: r.status === 'failed' ? 'You still lost health from a fall with this trick on' : (r.reason || ''), at: new Date().toISOString() };
        if (r.status === 'proven') { out.proven++; if (o.effectHidden) { delete o.effectHidden; delete o.customerHidden } }
        else if (r.status === 'failed') { out.failed++; o.customerHidden = true; o.effectHidden = true }
        else out.unknown++;
        continue;
      }      if (kind === 'sprint' || kind === 'fire') {
        step('Testing tricks in the game', o.name + ' · ' + (kind === 'fire' ? 'firing' : 'sprinting') + ' with it off, then on…');
        const key = o.type === 'toggle' ? probeId(o) : o.id;
        const read = async () => { try { const v = (await adapter.handle('status')).values?.[key]; return Number.isFinite(v) && v !== -99999 ? v : NaN } catch { return NaN } };
        const act = async () => { if (!(await front())) return false; if (kind === 'sprint') { await io.send('set cds hold key 2a 0'); await io.send('set cdm hold key ' + KEY.forward + ' 0'); await wait(2000); await io.send('stop cdm'); await io.send('stop cds') } else { await io.send('set cdf hold click left 0'); await wait(1200); await io.send('stop cdf') } await wait(400); return true };
        let a0 = NaN, a1 = NaN, b0 = NaN, b1 = NaN, start = null;
        if (kind === 'sprint' && (!pos || movedArea)) { o.effect = { status: 'unknown', kind, reason: pos ? 'The test walked your character into another area, so CheeseDigg stopped there' : 'CheeseDigg cannot read your position in this game', at: new Date().toISOString() }; out.unknown++; out.tested++; continue; }
        try {
          if (kind === 'sprint') start = await here();
          a0 = await read(); if (await act()) a1 = await read(); if (start) await putBack(start);
          await adapter.handle('control', { id: o.id, enabled: true, value: o.type === 'toggle' ? 1 : (Number.isFinite(a1) ? a1 : o.default) }); await wait(300);
          b0 = await read(); if (await act()) b1 = await read(); if (start) await putBack(start);
        } catch {} finally { try { await adapter.handle('control', { id: o.id, enabled: false, value: 1 }) } catch {} try { await adapter.handle('restore') } catch {} }
        const r = decideDrain(a0, a1, b0, b1, kind); out.tested++;
        o.effect = { status: r.status, kind, ratio: r.ratio, reason: r.reason || '', at: new Date().toISOString() };
        if (r.status === 'proven') { out.proven++; if (o.effectHidden) { delete o.effectHidden; delete o.customerHidden } }
        else if (r.status === 'failed') { out.failed++; o.customerHidden = true; o.effectHidden = true }
        else out.unknown++;
        continue;
      }
      if (todo.find(x => x.o === o)?.skip) continue;
      if (movedArea && ['move', 'jump', 'gamespeed'].includes(kind)) { o.effect = { status: 'unknown', kind, reason: 'The test walked your character into another area, so CheeseDigg stopped there', at: new Date().toISOString() }; out.unknown++; out.tested++; continue; }
      runName = kind === 'move' && /\b(run|running|sprint|sprinting)\b/i.test(String(o.name || '').replace(/([a-z])([A-Z])/g, '$1 $2')); step('Testing tricks in the game', o.name + ' · ' + (kind === 'jump' ? 'jumping' : 'walking') + ' with it off, then on…');
      let original; try { original = (await adapter.handle('status')).values?.[o.id] } catch {}
      const value = testValue(kind, o, original);
      const walks = kind === 'move' || kind === 'gamespeed';
      if (walks && !dirPicked && !(await pickDirection())) { o.effect = { status: 'unknown', kind, value, reason: 'Your character could not walk anywhere here (game paused, a menu open, or walls all around)', at: new Date().toISOString() }; out.unknown++; out.tested++; continue }
      /* one try = walk/jump with the trick off, switch it on, check it really is on, walk/jump again */
      const once = async () => { let base = NaN, on = NaN, stalled = false, applied = true;
        try { base = await measure(kind); stalled = walks && lastStalled; await adapter.handle('control', { id: o.id, enabled: true, value }); await wait(250);
          /* the trick must really be on: a value still reading the game's own number means it never switched on */
          try { const v = (await adapter.handle('status')).values?.[o.id]; if (Number.isFinite(v) && Number.isFinite(original) && original !== value && Math.abs(v - original) < 1e-9 * Math.max(1, Math.abs(original))) applied = false } catch {}
          on = await measure(kind); stalled = stalled || (walks && lastStalled) }
        catch {} finally { try { await adapter.handle('control', { id: o.id, enabled: false, value }) } catch {} try { await adapter.handle('restore') } catch {} }
        let res = decide(kind, base, on);
        if (!applied) res = { status: 'unknown', ratio: res.ratio, reason: 'The trick did not switch on during the test' };
        else if (stalled && res.status !== 'proven') res = { status: 'unknown', ratio: res.ratio, reason: 'Something was in the way while walking (wall, object or slope)' };
        return { res, base, on } };
      let { res: r, base, on } = await once(); out.tested++;
      /* a trick is only hidden when a second try agrees (a stray bump, lag or the game pausing can fool one try) */
      if (r.status === 'failed' && !cancelled() && !movedArea) { const again = await once(); if (again.res.status !== 'failed') r = { status: 'unknown', ratio: r.ratio, reason: again.res.status === 'proven' ? 'It worked on a second try' : 'The two tries did not agree' }; if (again.res.status === 'proven') r = again.res; base = again.base; on = again.on }
      if (process.env.CHEESEDIGG_EFFECT_DEBUG) { let now; try { now = (await adapter.handle('status')).values?.[o.id] } catch {} console.log('[effect]', o.name, kind, 'original', original, 'value', value, 'base', base, 'on', on, 'after-off', now, '->', r.status, r.ratio); }
      /* 2026-12-08: games without a jump (Coral Island): remember a working walk; a jump test that never left the ground is judged after the loop */
      if (kind === 'move' && base > 0 && Number.isFinite(on) && on > base * 0.15) walked = Math.max(walked, base);
      if (kind === 'jump' && Number.isFinite(base) && Number.isFinite(on)) jumps.push({ o, peak: Math.max(base, on) });
      // 0.10.765: a trick that was proven in an earlier test is never hidden by a later failure; the game can ignore
      // movement in some spots (Starfield ignored Move Speed at one outpost although it measured 2.35x there before)
      const provenAt = o.effect?.status === 'proven' ? o.effect.at : o.effect?.provenAt;
      if (r.status === 'failed' && provenAt) r = { status: 'unknown', ratio: r.ratio, reason: 'It worked in an earlier test but not in this spot' };
      o.effect = { status: r.status, kind, ratio: r.ratio, value, reason: r.reason || '', at: new Date().toISOString(), ...(provenAt ? { provenAt } : {}) };
      if (r.status === 'proven') { out.proven++; if (o.effectHidden) { delete o.effectHidden; delete o.customerHidden } }
      else if (r.status === 'failed') { out.failed++; o.customerHidden = true; o.effectHidden = true }
      else out.unknown++;
    }
    /* No jump in this game: the character walked fine in this run, but Space never lifted it (with the trick off AND on).
       A jump trick there does nothing, so it is hidden like any failed test (a later test that sees a jump brings it back). */
    if (walked > 0 && !movedArea) for (const j of jumps) if (j.peak < walked * 0.03 && j.o.effect?.status === 'unknown' && !j.o.effect.provenAt) {
      j.o.effect = { ...j.o.effect, status: 'failed', reason: 'Pressing jump did nothing: this game seems to have no jump' }; out.unknown--; out.failed++; j.o.customerHidden = true; j.o.effectHidden = true;
    }
  } finally { if (!input) io.close(); /* back to where the player stood before the tests (not after walking into another area) */ if (pos && !movedArea) try { await adapter.handle('teleport', { x: pos.x, y: pos.y, z: pos.z }) } catch {} }
  markUntested(d, out);
  return out;
}
// Server side (v0.10.800): which kind of in-game test fits each trick. rows = slim tricks with a key
function kinds(rows) { return (Array.isArray(rows) ? rows : []).filter(o => o && typeof o === 'object' && typeof o.key === 'string').slice(0, 2000).map(o => ({ /* 2026-12-18: the app matches answers by the whole key; a key cut at 300 characters (tricks reached through a long path, Playrooms Walk Speed) never matched, so those tricks were never tested */ key: o.key.slice(0, 4000), kind: kindOf(o) || null, drain: drainKind(o) || null, health: healthKind(o) || null })); }
module.exports = { kinds, kindOf, healthKind, FALL, drainKind, probes, probeId, decideDrain, decide, decideHit, markUntested, testValue, shownIn, screenText, settings, run, inputHelper };
