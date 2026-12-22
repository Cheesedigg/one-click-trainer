'use strict';
// The live-engine adapters send their scan rows here; the rules in rules/ answer which ones make good tricks.
// set() swaps in your own function (module, rows, options) => { rows }, for example to try other rules.
let fn = null, lastError = '';
function set(f) { fn = typeof f === 'function' ? f : null; }
async function pick(module, rows, options) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return [];
  try {
    const found = fn ? (await fn(module, list, options))?.rows : await require('../rules/index.cjs').live(module, list, options);
    lastError = '';
    return Array.isArray(found) ? found : [];
  } catch (e) { lastError = 'The trick rules failed: ' + String(e?.message || e).slice(0, 160); return []; }
}
module.exports = { set, pick, lastError: () => lastError };
