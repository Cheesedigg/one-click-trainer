'use strict';
/* 0.10.720: the item finder (item-giver.findGame) reads every code file of a game. On big games that took seconds on the
   app's main thread, so the window stopped answering meanwhile. It now runs on a worker thread; if the worker cannot
   start, fails by itself or takes too long, the same search runs the old way, so the result is never worse than before. */
const path = require('node:path');
const GIVER = path.join(__dirname, 'item-giver.cjs');
const LIMIT = 150000;

function inline(install, options) { return require('./item-giver.cjs').findGame(install, options); }

function inWorker(install, options) {
  return new Promise((resolve, reject) => {
    let Worker; try { ({ Worker } = require('node:worker_threads')); } catch (e) { reject(e); return; }
    const code = "const {parentPort,workerData}=require('node:worker_threads');" +
      "Promise.resolve().then(()=>require(workerData.giver).findGame(workerData.install,workerData.options))" +
      ".then(r=>parentPort.postMessage({ok:true,r}),e=>parentPort.postMessage({ok:false,e:String(e&&e.message||e)}));";
    let w, done = false; const end = (f, v) => { if (done) return; done = true; clearTimeout(timer); try { w && w.terminate(); } catch {} f(v); };
    const timer = setTimeout(() => end(reject, Error('timeout')), LIMIT);
    try { w = new Worker(code, { eval: true, workerData: { giver: GIVER, install, options: options || {} } }); } catch (e) { end(reject, e); return; }
    w.once('message', m => { if (m && m.ok) end(resolve, m.r); else end(reject, Error(m && m.e || 'worker failed')); });
    w.once('error', e => end(reject, e));
    w.once('exit', c => end(reject, Error('worker ended ' + c)));
  });
}

async function findGame(install, options) {
  if (process.env.CHEESEDIGG_ITEM_INLINE === '1') return inline(install, options);
  try { const r = await inWorker(install, options); if (r && typeof r === 'object') return r; } catch {}
  return inline(install, options);
}

module.exports = { findGame, inWorker, inline };
