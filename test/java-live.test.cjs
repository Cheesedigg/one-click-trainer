require('./lib/brain-local.cjs');
const SRV=require('../rules/live/java-live.cjs'); // picking rules live on the server
'use strict';
// 0.10.735 Java live trainer: game detection, value paths and picking (the bridge protocol is the .NET one, tested in test-net-live).
const assert=require('node:assert'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const J=require('../engine/java-live.cjs');
// detection: launcher exe + packr settings (config.json with mainClass/classPath) + bundled Java runtime
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cd-java-'));
const pe=Buffer.alloc(0x400);pe.writeUInt16LE(0x5a4d,0);pe.writeUInt32LE(0x80,0x3c);pe.write('PE\0\0',0x80,'latin1');pe.writeUInt16LE(0x8664,0x84);
fs.writeFileSync(path.join(dir,'Game.exe'),pe);
assert.strictEqual(J.gameExecutable(dir),null,'no Java runtime, no settings');
fs.mkdirSync(path.join(dir,'jre','bin'),{recursive:true});fs.writeFileSync(path.join(dir,'jre','bin','java.exe'),'x');
assert.strictEqual(J.gameExecutable(dir),null,'no packr settings');
fs.writeFileSync(path.join(dir,'config.json'),JSON.stringify({classPath:['game.jar'],mainClass:'com.example.Main',vmArgs:[]}));
assert.strictEqual(J.gameExecutable(dir),'Game.exe');assert.ok(J.isJavaGame(dir));
fs.writeFileSync(path.join(dir,'config.json'),'{"classPath":"x"}');assert.strictEqual(J.gameExecutable(dir),null,'settings must name a main class');
fs.rmSync(dir,{recursive:true,force:true});
// value paths: class::field steps, inner classes with $, list entries [i]; nothing else
for(const ok of ['com.megacrit.cardcrawl.dungeons.AbstractDungeon::player.gold','a.B$C::x[0].y','a.B::_hp'])assert.ok(J.TARGET.test(ok),ok);
for(const bad of ['a.B::','::x','a.B::x;y','a.B::x y','a.B::'+'a.'.repeat(9)+'b'])assert.ok(!J.TARGET.test(bad),bad);
// picking: the player's own values win over template copies; [1..] copies, save files, card pools and pop-ups are left out
const rows=J.scanRows(['com.x.CharacterManager::masterCharacterList[0].gold\t99\t1\ti','com.x.CharacterManager::masterCharacterList[1].currentHealth\t70\t1\ti','com.x.AbstractDungeon::player.gold\t99\t1\ti','com.x.AbstractDungeon::player.currentHealth\t80\t1\ti','com.x.CardCrawlGame::saveFile.current_health\t80\t1\ti','com.x.AbstractDungeon::srcCommonCardPool.group[0].baseDamage\t6\t2\ti','com.x.CardCrawlGame::cardPopup.health\t1\t1\ti'].join('\n'));
const picked=SRV.pick(rows).map(r=>r.full);
assert.ok(picked.includes('com.x.AbstractDungeon::player.gold')&&picked.includes('com.x.AbstractDungeon::player.currentHealth'),'player values kept');
assert.ok(!picked.some(p=>/masterCharacterList|saveFile|CardPool|cardPopup/.test(p)),'copies left out: '+picked.join(', '));
const opts=J.optionsFor(SRV.pick(rows));assert.strictEqual(opts[0].implementation,'java-live-v1');assert.ok(opts.every(o=>J.slotFor(o)));
assert.strictEqual(J.slotFor({...opts[0],java:{cheat:'bad path'}}),null);
assert.strictEqual(J.pruneOptions([opts[0],{...opts[0],id:'x'}]).length,1);
console.log('test-java-live: all checks passed');
