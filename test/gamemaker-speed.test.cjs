'use strict';
// GameMaker Game Speed (plugin protocol 4): offered by discovery when the runner can change speed, enable = factor
// (renewed while on), read back as the factor, disable/restore = 1 (normal). Old plugins get a clear message.
const assert=require('node:assert/strict'),gl=require('../engine/gamemaker-live.cjs'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const install=fs.mkdtempSync(path.join(os.tmpdir(),'cd-gms-'));fs.mkdirSync(path.join(install,gl.DIR));
const TOKEN='cd'.repeat(24);fs.writeFileSync(path.join(install,gl.DIR,gl.TOKEN),TOKEN);
function fakeGame(protocol=4){const g={factor:1,log:[],vars:{'o:objPlayer.coins':5}};
 g.send=async(port,line)=>{const [tk,cmd,...rest]=line.split(' ');assert.equal(tk,TOKEN);g.log.push(cmd+(rest.length?' '+rest.join(' '):''));
  if(cmd==='ping')return 'OK CheeseDigg-Legacy '+protocol+' YYC 1234\n';
  if(cmd==='speed'){if(protocol<4)return 'ERR unknown command\n';if(!rest.length)return 'speed\t'+g.factor+'\t'+60*g.factor+'\t60\n';g.factor=Number(rest[0]);return 'OK\n'}
  if(cmd==='read')return rest.map(t=>t+'\t'+(t in g.vars?'0\t'+g.vars[t]:'-')).join('\n')+'\n';
  if(cmd==='hold'||cmd==='write'){g.vars[rest[0]]=Number(rest[1]);return 'OK\n'}
  if(cmd==='unhold'||cmd==='holds')return 'OK\n';
  if(cmd==='globals')return '';if(cmd==='objs')return 'objPlayer\t1\t100001\n';if(cmd==='inst')return '#object\tobjPlayer\ncoins\t0\t5\n';
  return 'ERR unknown command\n'};return g}
const mk=g=>gl.createGameMakerAdapter({label:'Fake',findPid:async()=>1234,readPort:()=>47913,send:g.send,spawnProcess:()=>({}),freezeMs:20});
(async()=>{
 // discovery offers Game Speed once; a build that already has it doesn't get a second one
 let g=fakeGame(),a=mk(g);await a.handle('attach',{install,executable:'x.exe',slots:[]});let opts=await a.handle('discover',{existing:[]});
 const sp=opts.find(o=>o.gml?.cheat==='speed');assert.ok(sp,'Game Speed offered');assert.equal(sp.name,'Game Speed');assert.equal(gl.slotFor(sp).cheat,'speed');
 opts=await a.handle('discover',{existing:[sp]});assert.equal(opts.filter(o=>o.gml?.cheat==='speed').length,0);await a.stop();
 // enable 2x, renewed, read back 2; disable = normal speed
 g=fakeGame();a=mk(g);await a.handle('attach',{install,executable:'x.exe',slots:[{id:'game-speed',cheat:'speed'},{id:'coins',cheat:'o:objPlayer.coins'}]});
 let s=await a.handle('status');assert.equal(s.values['game-speed'],1);
 s=await a.handle('control',{id:'game-speed',enabled:true,value:2});assert.equal(g.factor,2);assert.equal(s.values['game-speed'],2);
 const n=g.log.filter(x=>x==='speed 2').length;await new Promise(r=>setTimeout(r,120));assert.ok(g.log.filter(x=>x==='speed 2').length>n+1,'speed is renewed while on');
 s=await a.handle('control',{id:'game-speed',enabled:false});assert.equal(g.factor,1,'normal speed back');assert.ok(!g.log.some(x=>/^unhold .*speed/.test(x)),'speed is not sent to unhold');
 // values above the limit are clamped; restore puts normal speed back
 await a.handle('control',{id:'game-speed',enabled:true,value:50});assert.equal(g.factor,10);await a.handle('restore');assert.equal(g.factor,1);await a.stop();
 // old plugin: clear message, no crash
 g=fakeGame(3);a=mk(g);await a.handle('attach',{install,executable:'x.exe',slots:[{id:'game-speed',cheat:'speed'}]});
 opts=await a.handle('discover',{existing:[]});assert.equal(opts.some(o=>o.gml?.cheat==='speed'),false,'old plugin: no Game Speed offered');await a.stop();
 fs.rmSync(install,{recursive:true,force:true});console.log('PASS: GameMaker Game Speed: offered by discovery, factor applied/renewed/read back, normal on disable/restore, clamp, old plugin');
})().catch(e=>{console.error(e);process.exit(1)});
