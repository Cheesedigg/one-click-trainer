'use strict';
// Turns the tricks of a finished build on and off in the running game.
const policy = require('../engine/catalog-policy.cjs'), { inspectGame } = require('../engine/game-install.cjs'), guard = require('../engine/online-guard.cjs');
const ADAPTERS = ['unity-generic', 'unreal-generic', 'godot-generic', 'gamemaker-live', 'gamemaker-save', 'renpy-generic', 'rpgmaker-generic', 'lua-live', 'net-live', 'java-live', 'ruby-live', 'ags-live', 'construct-live', 'clickteam-live', 'flash-live', 'source-live', 'creation-live', 're-engine', 'ce-table'];

async function open(build) {
  if (!ADAPTERS.includes(build?.adapter)) throw Error('Unknown engine: ' + build?.adapter);
  const installed = await inspectGame(build);
  if (!installed.installed) throw Error(build.name + ' is not installed.');
  const verdict = await guard.check({ installPath: installed.install, name: build.name, genre: build.genre, storeDetails: build.catalog?.storeDetails });
  if (!verdict.allowed) throw Error(guard.message(verdict));
  if (String(installed.sha256).toUpperCase() !== String(build.observedBuild.sha256).toUpperCase()) throw Error(build.name + ' was updated since this build. Build it again.');
  const mod = require('../engine/' + (build.adapter === 'ce-table' ? 'ce-table-live' : build.adapter) + '.cjs').moduleFor(build.id);
  const adapter = mod.createAdapter(build.name);
  try { await adapter.handle('attach', await mod.prepareAttach(policy.privateDefinition(build), installed)); }
  catch (e) { try { await adapter.stop?.(); } catch {} throw e; }
  return {
    status: () => adapter.handle('status'),
    set: (id, on, value) => {
      const o = build.options.find(x => x.id === id); if (!o) throw Error('This build has no trick called ' + id);
      return adapter.handle('control', { id, enabled: !!on, value: value ?? (o.type === 'toggle' ? 1 : o.default) });
    },
    // puts every held value back, then disconnects (the save editor keeps what it wrote)
    async close() { try { if (build.adapter !== 'gamemaker-save') await adapter.handle('restore'); } finally { try { await adapter.handle('detach'); } finally { try { await adapter.stop?.(); } catch {} } } }
  };
}
module.exports = { open, ADAPTERS };
