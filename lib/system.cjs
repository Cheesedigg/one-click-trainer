'use strict';
// Full paths of Windows' own tools. Started by bare name, Windows would first run a program with that name from the
// current folder, for example one planted in a downloaded game folder.
const path = require('node:path');
const dir = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
module.exports = {
  tasklist: path.join(dir, 'tasklist.exe'), taskkill: path.join(dir, 'taskkill.exe'), cmd: path.join(dir, 'cmd.exe'), reg: path.join(dir, 'reg.exe'),
  powershell: path.join(dir, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
};
