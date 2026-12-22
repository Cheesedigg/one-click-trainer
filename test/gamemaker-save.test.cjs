'use strict';
// GameMaker save editor: finds the save folder from data.win, reads INI / JSON / base64-JSON saves, changes values only
// while the game is closed, backs the save up first, keeps the file's format, and never leaves the save folder.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');const gm=require('../engine/gamemaker-save.cjs');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'cd-gm-')),install=path.join(tmp,'Game'),local=path.join(tmp,'Local'),roaming=path.join(tmp,'Roaming'),backups=path.join(tmp,'backups');for(const d of [install,local,roaming])fs.mkdirSync(d,{recursive:true});
// data.win with a GEN8 chunk whose project name is "MyGMGame"
const name=Buffer.from('MyGMGame'),gen=Buffer.alloc(128),strAt=8+8+128+4;gen.writeUInt32LE(strAt,40);const chunk=Buffer.concat([Buffer.from('GEN8'),Buffer.from([128,0,0,0]),gen]);const strs=Buffer.concat([Buffer.from([name.length,0,0,0]),name,Buffer.from([0])]);
const body=Buffer.concat([chunk,strs]);const form=Buffer.concat([Buffer.from('FORM'),Buffer.alloc(4),body]);form.writeUInt32LE(body.length,4);fs.writeFileSync(path.join(install,'data.win'),form);
fs.writeFileSync(path.join(install,'MyGMGame.exe'),Buffer.alloc(2048));fs.writeFileSync(path.join(install,'options.ini'),'[Windows]\nScale=1\n');
assert.deepEqual(gm.gameNames(path.join(install,'data.win')),['MyGMGame']);assert.equal(gm.gameExecutable(install),'MyGMGame.exe');
const saves=path.join(local,'MyGMGame');fs.mkdirSync(path.join(saves,'slots'),{recursive:true});
fs.writeFileSync(path.join(saves,'save1.ini'),'[player]\r\nmoney="250.000000"\r\nhealth="3.000000"\r\nname="Bob"\r\n[world]\r\nday="12.000000"\r\n');
fs.writeFileSync(path.join(saves,'slots','progress.json'),JSON.stringify({player:{gold:40,inventory:[{id:'sword',count:2}]},settings:{volume:0.5}}));
fs.writeFileSync(path.join(saves,'data.sav'),Buffer.from(JSON.stringify({coins:7,stage:3})).toString('base64'));
const env={LOCALAPPDATA:local,APPDATA:roaming};const list=gm.listSaves(install,env);assert.deepEqual(list.map(s=>s.format).sort(),['b64json','ini','json'],'INI, JSON and base64 JSON saves found; game folder options.ini ignored');
const opts=gm.optionsFor(list);const names=opts.map(o=>o.save.key.join('.'));for(const k of ['player.money','player.health','player.gold','player.inventory.0.count','coins'])assert(names.includes(k),'found '+k);assert(!names.includes('settings.volume')&&!names.includes('world.day'),'only cheat-like values');
assert(opts.every(o=>gm.slotFor(o)),'every option is a valid slot');assert.equal(gm.slotFor({...opts[0],save:{...opts[0].save,rel:'../../Windows/win.ini'}}),null,'no leaving the save folder');assert.equal(gm.slotFor({...opts[0],save:{...opts[0].save,rel:'x.exe'}}),null,'only save files');
(async()=>{let running=false;const a=gm.createSaveAdapter({label:'My Game',env,isRunning:async()=>running,backupDir:backups});
 const prof=gm.profileFor({name:'My Game',steamAppId:'123',options:opts},{installed:true,executable:path.join(install,'MyGMGame.exe'),install});const st=await a.handle('attach',prof);
 const id=k=>opts.find(o=>o.save.key.join('.')===k).id;assert.equal(st.values[id('player.money')],250);assert.equal(st.values[id('coins')],7);
 running=true;await assert.rejects(a.handle('control',{id:id('player.money'),enabled:true,value:99999}),/Close My Game first/);running=false;
 await a.handle('control',{id:id('player.money'),enabled:true,value:99999});const ini=fs.readFileSync(path.join(saves,'save1.ini'),'utf8');assert(ini.includes('money="99999.000000"\r\n')&&ini.includes('name="Bob"'),'INI keeps its quoting, decimals, line endings and other values');
 await a.handle('control',{id:id('player.inventory.0.count'),enabled:true,value:99});assert.equal(JSON.parse(fs.readFileSync(path.join(saves,'slots','progress.json'),'utf8')).player.inventory[0].count,99);
 await a.handle('control',{id:id('coins'),enabled:true,value:5000});assert.equal(JSON.parse(Buffer.from(fs.readFileSync(path.join(saves,'data.sav'),'utf8'),'base64').toString()).coins,5000,'base64 JSON stays base64');
 assert.equal(fs.readdirSync(path.join(backups,'123')).length,3,'each save backed up once before the first change');
 await a.handle('control',{id:id('player.money'),enabled:false});assert(fs.readFileSync(path.join(saves,'save1.ini'),'utf8').includes('money="250.000000"'),'turning off puts the old value back');
 await a.handle('restore');assert.equal(JSON.parse(Buffer.from(fs.readFileSync(path.join(saves,'data.sav'),'utf8'),'base64').toString()).coins,7);
 console.log('PASS GameMaker save editor: save folder from data.win, INI/JSON/base64 saves, game-closed edits with backups, format kept, folder-locked');})().catch(e=>{console.error(e);process.exit(1)});
