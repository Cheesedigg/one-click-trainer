'use strict';
// Where builds, save backups and settings are kept. Set CHEESEDIGG_DATA to use another folder.
const path = require('node:path'), os = require('node:os');
module.exports = () => process.env.CHEESEDIGG_DATA || path.join(process.env.APPDATA || path.join(os.homedir(), '.config'), 'cheesedigg-engine');
