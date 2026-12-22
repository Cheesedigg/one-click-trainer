'use strict';
// 0.10.695 Lua built into a game program, with or without Lua's version text (Factorio / Don't Starve style)
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), assert = require('node:assert');
const ld = require('../engine/lua-detect.cjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-luadet-'));
const ok = (c, m) => { assert.ok(c, m); console.log('ok  ', m); };
const prog = (name, texts, size = 200 * 1024) => { const b = Buffer.alloc(size, 0x90); b.write('MZ', 0); let at = Math.min(4096, 16); for (const t of texts) { b.write(t + '\0', at, 'latin1'); at += t.length + 64; } const f = path.join(root, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, b); return f; };
const LUA = ['_LOADED', 'stack traceback', 'error in error handling'];
ok(ld.inFile(prog('a/g51.exe', LUA)).version === '5.1', 'no version text and no newer names = Lua 5.1');
ok(ld.inFile(prog('a/g52.exe', [...LUA, '_ENV'])).version === '5.2', '_ENV = Lua 5.2');
ok(ld.inFile(prog('a/g53.exe', [...LUA, '_ENV', '__idiv'])).version === '5.3', '__idiv = Lua 5.3');
ok(ld.inFile(prog('a/g54.exe', [...LUA, '_ENV', '__idiv', '__close'])).version === '5.4', '__close = Lua 5.4');
ok(ld.inFile(prog('a/gjit.exe', [...LUA, 'LuaJIT 2.1'])).version === 'jit', 'LuaJIT text = LuaJIT');
const m = ld.inFile(prog('a/marked.exe', [...LUA, '_ENV', '__idiv', '$LuaVersion: Lua 5.2.4']));
ok(m.version === '5.2' && m.marked, 'the version text wins over guesses');
ok(ld.inFile(prog('a/copy.dll', [...LUA, 'Lua 5.1.1  Copyright (C) 1994-2006'])).version === '5.1', 'copyright text gives the version (Prey)');
ok(ld.inFile(prog('a/notlua.exe', ['_LOADED', 'stack traceback'])) === null, 'two of the three Lua texts is not enough');
ok(ld.inFile(prog('a/tiny.exe', LUA, 1024)) === null, 'tiny files are ignored');
// a Lua text split across two read pieces is still found (pieces overlap)
{ const size = 8 * 1024 * 1024 + 4096, b = Buffer.alloc(size, 0x90); b.write('MZ', 0); const at = 8 * 1024 * 1024 - 5; b.write('stack traceback\0', at, 'latin1'); b.write('_LOADED\0', 100, 'latin1'); b.write('error in error handling\0', 200, 'latin1'); const f = path.join(root, 'split.exe'); fs.writeFileSync(f, b); ok(ld.inFile(f)?.version === '5.1', 'a text across two read pieces is found'); }
prog('b/game.exe', [...LUA, '_ENV']); prog('b/unins000.exe', LUA); prog('b/plain.dll', ['nothing']);
const hits = ld.inFolder(path.join(root, 'b'));
ok(hits.length === 1 && hits[0].file === 'game.exe' && hits[0].version === '5.2', 'a folder scan reports the game program, not the uninstaller');
// Build Cheese research: a Factorio-style folder (program two levels down, no Lua DLL) is a Lua game
prog('fact/bin/x64/factorio.exe', [...LUA, '_ENV']); prog('fact/data/core/readme.txt', ['x'], 70000);
const er = require('../readers/engine-research.cjs'), inv = er.collect(path.join(root, 'fact'));
const found = er.detect(path.join(root, 'fact'), inv.files);
ok(found && found.engine === 'lua' && found.luaVersion === '5.2' && /bin\/x64\/factorio\.exe$/.test(found.evidence[0]), 'research finds Lua built into a program two folders down');
prog('ue/Game/Binaries/Win64/Game-Win64-Shipping.exe', [...LUA, '_ENV']);
const ue = er.detect(path.join(root, 'ue'), er.collect(path.join(root, 'ue')).files);
ok(!ue || ue.engine !== 'lua', 'an Unreal game that embeds Lua is not taken for a Lua game');
// the live module picks that program and asks for a version it can read
const ll = require('../engine/lua-live.cjs');
ok(ll.gameExecutable(path.join(root, 'fact')) === 'bin/x64/factorio.exe', 'the Lua trainer picks the program in its build folder');
ok(ll.builtInLua(path.join(root, 'fact', 'bin', 'x64')) === '5.2', 'built-in Lua version for that folder');
prog('new/game54.exe', [...LUA, '_ENV', '__idiv', '__close']);
const s54 = ll.supported(path.join(root, 'new'));
ok(!/Lua 5\.4 built into its program/.test(s54.reason || ''), 'Lua 5.3/5.4 built in (0.10.703): no longer refused for its version');
fs.rmSync(root, { recursive: true, force: true }); console.log('PASS');
