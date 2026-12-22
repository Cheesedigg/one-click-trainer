#!/usr/bin/env node
'use strict';
const path = require('node:path');
const HELP = `cheesedigg-engine

  games                       list the games installed on this PC
  supports <game folder>      can this game be built?
  build <game folder>         find tricks and save them as a build
  one-click <game folder>     build, start the game, wait for your save, check every trick
  check <build id>            check a build in the game
  list                        your builds
  tricks <build id>           the tricks of a build
  play <build id>             turn tricks on and off (on <trick> [value], off <trick>, status, quit)
  remove <build id>           delete a build
  import-table <game folder> <file.CT> [--allow-code]
                              make a build from a Cheat Engine table

Single-player games only. Games with known anti-cheat and known online games are refused.`;
const RESTART = ['rpgmaker-generic', 'renpy-generic']; // these games are always started by the tool itself
const PERSON = !!process.stdin.isTTY; // someone can press Enter; otherwise the check starts by itself

async function play(engine, id) {
  const build = engine.read(id), t = await engine.openTrainer(id);
  const rl = require('node:readline').createInterface({ input: process.stdin, output: process.stdout, prompt: '> ' });
  console.log(`Connected to ${build.name}. Type: on <trick> [value], off <trick>, status, quit`);
  let open = true; rl.on('close', () => { open = false; }); // input can also come from a file
  const ask = () => { if (open) rl.prompt(); };
  ask();
  try {
    for await (const line of rl) {
      const [cmd, trick, value] = line.trim().split(/\s+/);
      try {
        if (cmd === 'quit' || cmd === 'exit') break;
        else if (cmd === 'on') {
          const n = value === undefined ? undefined : Number(value);
          if (n !== undefined && !Number.isFinite(n)) throw Error('The value must be a number');
          await t.set(trick, true, n); console.log(trick + ' is on');
        }
        else if (cmd === 'off') { await t.set(trick, false); console.log(trick + ' is off'); }
        else if (cmd === 'status') console.log((await t.status()).controls);
        else if (cmd) console.log('Unknown command: ' + cmd);
      } catch (e) { console.log(e.message); }
      ask();
    }
  } finally {
    rl.close(); await t.close();
    console.log(build.adapter === 'gamemaker-save' ? 'Done. The save keeps your changes.' : 'Done. Held values were put back.');
  }
}

// Shows progress, and lets the player say "I am in the game" with Enter
async function watched(engine, run) {
  let last = '', asked = false;
  const onEnter = () => { if (asked) engine.checkNow(); };
  const timer = setInterval(() => {
    const p = engine.status().progress, s = p ? p.stage + ': ' + p.detail : '';
    if (s && s !== last) console.log(last = s);
    if (p?.stage === 'Waiting for your save' && !asked) { asked = true; console.log('>> Load your save, then press Enter here and switch back to the game.'); }
  }, 500);
  process.stdin.on('data', onEnter);
  try { return await run(); } finally { clearInterval(timer); process.stdin.off('data', onEnter); process.stdin.pause(); }
}

function report(r) {
  for (const n of r?.notes || []) console.log('  ' + n);
  if (r?.message) console.log(r.message);
  const c = r?.checked === undefined ? r : r.checked;
  if (c && Number.isFinite(c.passed)) console.log(`${c.passed} tricks passed, ${c.failed || 0} failed, ${c.missing || 0} could not be checked here.`);
  for (const x of c?.reasons || []) console.log(`  ${x.count > 1 ? x.count + "x " : ""}${x.reason}`);
  if (r?.id) console.log(`Build id: ${r.id}`);
}

async function main([cmd, ...args]) {
  const [arg] = args;
  if (!cmd || cmd === 'help' || cmd === '--help') return console.log(HELP);
  const lib = require('./index.cjs');
  if (cmd === 'games') { for (const g of (await lib.findInstalledGames()).games) console.log(`${g.name}  [${g.store}]  ${g.install}`); return; }
  const engine = lib.create();
  const need = what => { if (!arg) throw Error('Missing ' + what + '. Run "help" to see the commands.'); return arg; };
  const folder = () => path.resolve(need('game folder'));
  switch (cmd) {
    case 'supports': { const f = folder(); return console.log((await engine.supports({ folders: [f] }))[f]); }
    case 'build': {
      const f = folder(), r = await engine.build({ folder: f });
      console.log(`${r.name}: ${r.cheats} tricks found. Build id: ${r.id}`);
      for (const n of r.notes || []) console.log('  ' + n);
      if (!r.cheats) console.log(`Next: node cli.cjs one-click "${f}"`);
      return;
    }
    case 'list': for (const b of engine.status().builds) console.log(`${b.id}  ${b.name}  ${b.engine}  ${b.cheats} tricks, ${b.checked} checked`); return;
    case 'tricks': for (const o of engine.read(need('build id')).options) if (!o.customerHidden) console.log(`${o.id}  ${o.name}  ${o.type}${o.type === 'number' ? ` ${o.min}..${o.max} (${o.default})` : ''}  ${o.check?.status || 'not checked'}`); return;
    case 'remove': await engine.remove({ id: need('build id') }); return console.log('Removed');
    case 'play': return play(engine, need('build id'));
    case 'one-click': return report(await watched(engine, () => engine.buildAndCheck({ folder: folder(), manualStart: PERSON })));
    case 'check': {
      const id = need('build id'), restart = RESTART.includes(engine.read(id).adapter);
      return report(await watched(engine, async () => { if (restart) await engine.openGame({ id }); return engine.check({ id, waitForLoad: true, manualStart: PERSON }); }));
    }
    case 'import-table': {
      const file = args.filter(a => a !== '--allow-code')[1]; if (!file) throw Error('Missing the .CT file. Run "help" to see the commands.');
      const r = await engine.importCeTable({ folder: folder(), file: path.resolve(file), allowCode: args.includes('--allow-code') });
      if (r.id) console.log(`${r.cheats} tricks imported. Build id: ${r.id}`);
      for (const n of r.notes || []) console.log('  ' + n);
      if (r.needsCode) console.log(`${r.needsCode} scripts were left out. They run code written by the table's author inside the game. Add --allow-code only if you trust the table.`);
      for (const u of r.unsupportedList || []) console.log(`  not imported: ${u.name} (${u.reason})`);
      return;
    }
    default: throw Error('Unknown command: ' + cmd + '\n\n' + HELP);
  }
}
main(process.argv.slice(2)).then(() => process.exit(0), e => { console.error(e.message); process.exit(1); });
