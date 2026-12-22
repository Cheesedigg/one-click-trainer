'use strict';
// GameMaker per-frame holds (plugin protocol 3): timers found on the player, enable = hold (renewed), disable = unhold +
// original back, older plugins fall back to plain writes, and a value the game rebuilds every frame is reported as the
// game's own value so Check in game hides it.
const assert=require('node:assert/strict'),gl=require('../engine/gamemaker-live.cjs'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const install=fs.mkdtempSync(path.join(os.tmpdir(),'cd-gmh-'));fs.mkdirSync(path.join(install,gl.DIR));
const TOKEN='ab'.repeat(24);fs.writeFileSync(path.join(install,gl.DIR,gl.TOKEN),TOKEN);
function fakeGame({protocol=3,recalc=[]}={}){const vars={'o:objPlayer.invulFrames':0,'o:objPlayer.dmg':1,'o:objPlayer.coins':5},holds=new Map(),log=[];
 const answer=line=>{const [tk,cmd,...rest]=line.split(' ');assert.equal(tk,TOKEN);log.push(cmd);
  if(cmd==='ping')return 'OK CheeseDigg-Legacy '+protocol+' YYC 1234\n';
  if(cmd==='read')return rest.map(t=>t+'\t'+(t in vars?'0\t'+vars[t]:'-')).join('\n')+'\n';
  if(cmd==='write'){vars[rest[0]]=Number(rest[1]);return 'OK\n'}
  if(cmd==='hold'){if(protocol<3)return 'ERR unknown command\n';vars[rest[0]]=Number(rest[1]);holds.set(rest[0],Number(rest[1]));return 'OK\n'}
  if(cmd==='unhold'){if(protocol<3)return 'ERR unknown command\n';for(const t of rest)holds.delete(t);return 'OK\n'}
  if(cmd==='holds')return [...holds].map(([t,v])=>t+'\t20\t'+(recalc.includes(t)?10:0)+'\t'+(recalc.includes(t)?1:v)).join('\n')+'\n';
  return 'ERR unknown command\n'};
 return {vars,holds,log,send:async(port,line)=>answer(line)}}
const slots=[{id:'inv',cheat:'o:objPlayer.invulFrames'},{id:'dmg',cheat:'o:objPlayer.dmg'},{id:'coins',cheat:'o:objPlayer.coins'}];
const mk=g=>gl.createGameMakerAdapter({label:'Fake',findPid:async()=>1234,readPort:()=>47913,send:g.send,spawnProcess:()=>({}),freezeMs:20});
(async()=>{
 // discovery: timers on the player become Invincibility (held up) / No ... Cooldown (held at 0); globals and display copies never
 const opts=gl.optionsFor([{node:'objPlayer',path:'invulFrames',value:0},{node:'objPlayer',path:'atkCd',value:0},{node:'objPlayer',path:'hpFlash',value:0},{node:'@global',path:'atkCd',value:0}]);
 const by=n=>opts.find(o=>o.name===n);assert.equal(by('Invincibility').default,30);assert.equal(by('Invincibility').max,600);assert.equal(by('No Attack Cooldown').default,0);
 assert.equal(gl.timerKind('hpFlash'),null);assert.equal(gl.timerKind('dodgeCd'),'cooldown');assert.equal(gl.timerKind('freeze'),'status');assert.equal(gl.timerKind('invulMax'),null,'the timer\'s length is not the timer');
 // old builds: Invincibility that defaulted to 0 gets a default that works; status timers stay at 0
 assert.equal(gl.pruneOptions([{id:'i',name:'Invincibility',implementation:'gamemaker-live-v1',gml:{cheat:'o:objPlayer.invulFrames'},type:'number',min:0,max:10,step:1,default:0}])[0].default,30);
 // protocol 3: enable = hold, renewed while on; disable = unhold, then the original value
 const g=fakeGame({recalc:['o:objPlayer.dmg']});const a=mk(g);await a.handle('attach',{install,executable:'x.exe',slots});
 let s=await a.handle('control',{id:'inv',enabled:true,value:30});assert.equal(s.values.inv,30);assert.equal(g.holds.get('o:objPlayer.invulFrames'),30);
 const before=g.log.filter(c=>c==='hold').length;await new Promise(r=>setTimeout(r,120));assert.ok(g.log.filter(c=>c==='hold').length>before+1,'holds are renewed');
 s=await a.handle('control',{id:'inv',enabled:false});assert.equal(g.holds.has('o:objPlayer.invulFrames'),false);assert.equal(g.vars['o:objPlayer.invulFrames'],0,'original back');
 // a value the game rebuilds every frame: reported as the game's own value (Check in game then hides it)
 s=await a.handle('control',{id:'dmg',enabled:true,value:2});assert.equal(s.values.dmg,1,'recalculated value shows the game\'s value, not 2');
 s=await a.handle('control',{id:'dmg',enabled:false});assert.equal(g.vars['o:objPlayer.dmg'],1);
 // a normal value that the game leaves alone: held and shown
 s=await a.handle('control',{id:'coins',enabled:true,value:500});assert.equal(s.values.coins,500);await a.handle('restore');assert.equal(g.vars['o:objPlayer.coins'],5);await a.stop();
 // older plugin (protocol 2): plain writes, no hold commands needed
 const old=fakeGame({protocol:2});const b=mk(old);await b.handle('attach',{install,executable:'x.exe',slots});
 s=await b.handle('control',{id:'coins',enabled:true,value:77});assert.equal(s.values.coins,77);assert.equal(old.vars['o:objPlayer.coins'],77);await b.handle('control',{id:'coins',enabled:false});assert.equal(old.vars['o:objPlayer.coins'],5);await b.stop();
 fs.rmSync(install,{recursive:true,force:true});console.log('PASS: GameMaker holds: timer discovery, per-frame hold/renew/unhold, recalculated values exposed, old-plugin fallback');
})().catch(e=>{console.error(e);process.exit(1)});
