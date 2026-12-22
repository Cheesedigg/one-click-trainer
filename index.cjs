'use strict';
const fs = require('node:fs'), path = require('node:path');
const dataDir = require('./lib/data-dir.cjs');

// create({ profile }) → the one-click builder. profile = folder for builds and save backups.
// Main calls: build({folder}), buildAndCheck({folder}), check({id}), status(), supports({folders}), remove({id})
function create({ profile = dataDir(), guard: _guard, ...options } = {}) {
  fs.mkdirSync(profile, { recursive: true });
  const builder = require('./engine/game-builder.cjs').create({
    launch: async appId => require('./engine/start-game.cjs').steamStart(appId), onChanged: () => {}, ...options, profile
  });
  const read = id => { if (!/^my-\d{1,10}$/.test(String(id))) throw Error('Unknown build id: ' + id); const file = path.join(profile, 'my-builds', id + '.json'); if (!fs.existsSync(file)) throw Error('There is no build called ' + id); return JSON.parse(fs.readFileSync(file, 'utf8')); };
  return { ...builder, read, openTrainer: id => require('./lib/trainer.cjs').open(read(id)) };
}
module.exports = {
  create, dataDir,
  rules: require('./rules/index.cjs'),
  guard: require('./engine/online-guard.cjs'),
  findInstalledGames: () => require('./engine/store-discovery.cjs').scanInstalled()
};
