'use strict';
// 0.10.736 Source engine tricks: detection, multiplayer refusal, trick table, and the adapter with a fake bridge + fake console log
// (state read back from console replies, reconnect keeps originals, a fresh connection after a crash puts them back).
const assert=require('node:assert'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const S=require('../engine/source-live.cjs');
const pe=m=>{const b=Buffer.alloc(0x400);b.writeUInt16LE(0x5a4d,0);b.writeUInt32LE(0x80,0x3c);b.write('PE\0\0',0x80,'latin1');b.writeUInt16LE(m,0x84);return b};
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cd-src-'));
fs.mkdirSync(path.join(dir,'bin'));fs.writeFileSync(path.join(dir,'game.exe'),pe(0x14c));
fs.writeFileSync(path.join(dir,'bin','engine.dll'),Buffer.concat([pe(0x14c),Buffer.from('\0Cbuf_AddText: buffer overflow\n\0\0host_timescale\0\0sv_cheats\0','latin1')]));
assert.strictEqual(S.supported(dir).ok,false,'no game folder yet');
fs.mkdirSync(path.join(dir,'hl2mp','bin'),{recursive:true});fs.writeFileSync(path.join(dir,'hl2mp','gameinfo.txt'),'"GameInfo"{}');fs.writeFileSync(path.join(dir,'hl2mp','bin','server.dll'),'x');
assert.match(S.supported(dir).reason||'',/multiplayer/,'multiplayer-only game refused');
fs.mkdirSync(path.join(dir,'mygame','bin'),{recursive:true});fs.writeFileSync(path.join(dir,'mygame','gameinfo.txt'),'"GameInfo"{}');fs.writeFileSync(path.join(dir,'mygame','bin','server.dll'),'\0god\0\0noclip\0\0sv_gravity\0\0impulse\0');
assert.ok(S.isSource(dir));assert.strictEqual(S.gameExecutable(dir).exe,'game.exe');
const keys=S.tricksFor(dir).map(t=>t.key);assert.deepStrictEqual(keys.sort(),['god','gravity','noclip','speed','weapons'].sort(),'only tricks whose commands the game has: '+keys);
const fe=path.join(dir,'bin','engine.dll');
const opts=S.optionsFor(dir);assert.ok(opts.every(o=>S.slotFor(o)));assert.strictEqual(S.slotFor({...opts[0],src:{key:'rm -rf'}}),null,'unknown keys are never sent');
assert.strictEqual(S.pruneOptions([opts[0],{...opts[0],id:'x'}]).length,1);
assert.strictEqual(S.modOf('"hl2.exe" -steam -game hl2_complete'),'hl2_complete');assert.ok(S.MP_MODS.test('tf'));
// adapter with a fake bridge: the "game" answers commands by appending to its console log like Source does
const log=path.join(dir,'mygame','cheesedigg_console.log');const cv={sv_cheats:0,sv_gravity:600,host_timescale:1};let god=false,logOn=false;
const say=t=>{if(logOn)fs.appendFileSync(log,t+'\n')};
function run(c){if(/^con_logfile cheesedigg/.test(c)){logOn=true;return}if(c==='con_logfile ""'){logOn=false;return}if(/^echo /.test(c))return say(c.slice(5));
 if(c==='god'){if(!cv.sv_cheats)return say("Can't use cheat command god in multiplayer, unless the server has sv_cheats set to 1.");god=!god;return say('godmode '+(god?'ON':'OFF'))}
 const m=/^(\w+)(?: (.+))?$/.exec(c);if(m&&m[1] in cv){if(m[2]!==undefined)cv[m[1]]=Number(m[2]);else say('"'+m[1]+'" = "'+cv[m[1]]+'"')}}
const {EventEmitter}=require('node:events'),{PassThrough}=require('node:stream');
function fakeSpawn(){const c=new EventEmitter();c.stdout=new PassThrough();c.stderr=new PassThrough();c.stdin=new PassThrough();
 require('node:readline').createInterface({input:c.stdin}).on('line',l=>{let r='ok';if(l.startsWith('cmd '))run(l.slice(4));else if(!/^(attach|alive)/.test(l))r='err unknown';c.stdout.write(r+'\n')});c.stdin.on('finish',()=>c.emit('exit',0));return c}
const prof=S.profileFor({name:'Test',options:opts},{installed:true,executable:path.join(dir,'game.exe'),install:dir});
const mk=()=>S.createSourceAdapter({label:'Test',spawnProcess:fakeSpawn,findProcs:async()=>[{pid:424242,cmd:'game.exe -game mygame'}],sleep:ms=>new Promise(r=>setTimeout(r,Math.min(ms,30)))});
(async()=>{const memo=path.join(os.tmpdir(),'cheesedigg-source-424242.json');try{fs.unlinkSync(memo)}catch{}
 const a=mk();let st=await a.handle('attach',prof);assert.strictEqual(st.values['src-gravity'],600);assert.strictEqual(st.values['src-god'],0);
 st=await a.handle('control',{id:'src-god',enabled:true,value:1});assert.strictEqual(st.values['src-god'],1);assert.strictEqual(god,true);assert.strictEqual(cv.sv_cheats,1);
 st=await a.handle('control',{id:'src-gravity',enabled:true,value:150});assert.strictEqual(st.values['src-gravity'],150);assert.strictEqual(st.controls['src-gravity'],150,'panels read the number from controls');
 st=await a.handle('control',{id:'src-gravity',enabled:true,value:99999});assert.strictEqual(cv.sv_gravity,2000,'value clamped to the trick range');
 st=await a.handle('attach',prof);assert.ok(st.controls['src-god']&&st.controls['src-gravity'],'reconnecting keeps what is on');
 const b=mk();st=await b.handle('attach',prof);assert.ok(st.controls['src-gravity'],'after a crash the originals come back from the saved note');
 await b.handle('detach');assert.strictEqual(cv.sv_gravity,600);assert.strictEqual(god,false);assert.strictEqual(cv.sv_cheats,0,'the game’s cheat setting goes back');assert.ok(!fs.existsSync(memo));
 console.log('test-source-live: all checks passed');fs.rmSync(dir,{recursive:true,force:true});process.exit(0)})().catch(e=>{console.error(e);process.exit(1)});
