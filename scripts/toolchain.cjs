'use strict';
// Finds Visual Studio's C++ compiler and the Windows SDK. Prints one path when run as: node scripts/toolchain.cjs <vs|msvc|sdkLib|sdkInclude>
const fs = require('node:fs'), path = require('node:path'), { execFileSync } = require('node:child_process');
const x86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
const newest = (dir, ok) => fs.readdirSync(dir).filter(n => /^\d+\./.test(n) && ok(path.join(dir, n))).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).map(n => path.join(dir, n))[0];
function find(what) {
  if (what === 'sdkLib' || what === 'sdkInclude') {
    const lib = what === 'sdkLib', d = newest(path.join(x86, 'Windows Kits', '10', lib ? 'Lib' : 'Include'), p => fs.existsSync(path.join(p, 'um', lib ? 'x64/kernel32.lib' : 'windows.h')));
    if (!d) throw Error('The Windows 10/11 SDK was not found.'); return d;
  }
  const vs = execFileSync(path.join(x86, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe'), ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'], { encoding: 'utf8' }).trim();
  if (!vs) throw Error('Visual Studio with the C++ tools was not found.');
  return what === 'vs' ? vs : newest(path.join(vs, 'VC', 'Tools', 'MSVC'), p => fs.existsSync(path.join(p, 'bin/Hostx64/x64/cl.exe')));
}
module.exports = { find };
if (require.main === module) console.log(find(process.argv[2] || 'vs'));
