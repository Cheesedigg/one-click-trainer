'use strict';
// Decides which of the values found in a game make good tricks. Everything runs on this PC.
//   picks('unreal', rows, have)  rows read from a running Unreal game
//   picks('unity', rows)         candidates from the Unity file reader, answers { keep: [indexes] }
//   live(module, rows, options)  raw scan rows of a live engine adapter (rules/live/<module>.cjs)
// The files in rules/live are copies of the engine adapters. Only their pick, kinds and switches functions are used here;
// the launch and connect code in them never runs.
const auto = require('./auto-picks.js'), unity = require('./research-quality.js');
const LIVE = new Set(['effect-check', 'creation-live', 'gamemaker-live', 'lua-live', 'net-live', 'java-live', 're-engine', 'flash-live', 'clickteam-live', 'construct-live', 'ags-live', 'ruby-live']);
const unrealKey = t => 'ue:' + t.anchor + '|' + (t.via || []).join('.') + '|' + t.field;

async function picks(engine, rows, have = []) {
  const list = Array.isArray(rows) ? rows : [];
  if (engine === 'unreal') {
    const known = new Set(have), opts = { have: t => known.has(unrealKey(t)) };
    return { picks: [...auto.unreal(list, opts), ...auto.movement(list, opts)] };
  }
  if (engine === 'unity') {
    const keep = [];
    list.forEach((c, i) => { if (unity.defaultCandidate(c)) keep.push(i); });
    return { keep: unity.dedupe(list, keep) };
  }
  throw Error('Unknown engine: ' + engine);
}

async function live(module, rows, options) {
  if (!LIVE.has(module)) throw Error('Unknown engine module: ' + module);
  const rules = require('./live/' + module + '.cjs'), o = options && typeof options === 'object' && !(options instanceof Map) ? options : {};
  if (o.kinds) return rules.kinds(rows);
  if (o.switches) return rules.switches(rows, o.existing);
  return rules.pick(rows, options instanceof Map ? options : options === true);
}
module.exports = { picks, live };
