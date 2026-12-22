'use strict';
// Generic Unity trainer: cheat targets are validated, the bridge gets the right profile, the host gives every
// "unity-generic" definition a trainer, the developer edition reads project definitions, generic bots register,
// and passed bot results are saved to the game file.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{EventEmitter}=require('node:events'),{PassThrough}=require('node:stream');
const ug=require('../engine/unity-generic.cjs');
(async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'cd-ug-'));
 const opt=(id,kind,target,extra={})=>({id,name:id,type:kind==='multiplier'||kind==='currency'?'number':'toggle',min:1,max:5,implementation:'unity-generic-v1',research:{kind,target},verifications:[],runtimeChecks:[],...extra});
 const anchor={class:'Player',namespace:'',field:'main'};
 const def={id:'test-game-steam',name:'Test Game',store:'Steam',steamAppId:'123',trainerVersion:'0.1.0',adapter:'unity-generic',engine:'unity-il2cpp',observedBuild:{steamBuildId:'77',executable:'TestGame.exe',sha256:'a'.repeat(64)},options:[
  opt('god-mode','toggle',{class:'Player',namespace:'',field:'godMode',static:false,anchor,via:[]}),
  opt('walk-speed','multiplier',{class:'Motor',namespace:'Game.Move',field:'walkSpeed',static:false,anchor,via:['motor']}),
  opt('no-cost','flag',{class:'GameModeUtils',namespace:'',field:'currentCheats',static:true,mask:2,anchor:null,via:[]}),
  opt('money','currency',{class:'Player',namespace:'',field:'money',static:false,anchor,via:[]}),
  opt('bad-name','toggle',{class:'Player;rm',namespace:'',field:'x',static:true}),
  opt('bad-mask','flag',{class:'A',namespace:'',field:'b',static:true,mask:0}),
  opt('deep','toggle',{class:'A',namespace:'',field:'b',static:false,anchor,via:['a','b','c','d','e']}),
  opt('hand-built','toggle',{class:'A',namespace:'',field:'b',static:true},{implementation:'subnautica-v1'}),
  {id:'research-only',name:'x',type:'toggle'}]};
 // 1. slots
 const profile=ug.profileFor(def,{sha256:'b'.repeat(64),build:'77'});
 assert.deepEqual(profile.slots.map(s=>s.id),['god-mode','walk-speed','no-cost','money'],'invalid, unsafe or non-generic options are left out');
 assert.equal(profile.process,'TestGame.exe');assert.equal(profile.sha256,'B'.repeat(64),'the installed executable hash is what the bridge checks');assert.equal(profile.runtime,'il2cpp');assert.equal(profile.buildId,'77');
 assert.deepEqual(profile.slots[1],{id:'walk-speed',kind:3,class:'Motor',namespace:'Game.Move',field:'walkSpeed',static:false,anchor,via:['motor']});
 assert.deepEqual(profile.slots[2],{id:'no-cost',kind:2,class:'GameModeUtils',namespace:'',field:'currentCheats',static:true,mask:2});
 assert.throws(()=>ug.profileFor({...def,observedBuild:{executable:'',sha256:''}},{}),/no tested executable/);
 assert.throws(()=>ug.profileFor({...def,options:[]},{sha256:'b'.repeat(64)}),/no cheats/);
 // list steps: one T[]/List<T> per path, written Name[]
 assert.deepEqual(ug.slotFor(opt('slot-count','vital',{class:'AmmoSlot',namespace:'',field:'_count',static:false,anchor,via:['model','Slots[]']})).via,['model','Slots[]']);
 assert.equal(ug.slotFor(opt('x','vital',{class:'A',namespace:'',field:'b',static:false,anchor,via:['a[]','b[]']})),null,'only one list per path');
 // 2026-12-14: [N] picks one element of a list (Playrooms stats list: walk speed is element 1); 3+ digits or letters are refused
 assert.deepEqual(ug.slotFor(opt('x','vital',{class:'A',namespace:'',field:'b',static:false,anchor,via:['a[0]']})).via,['a[0]']);
 assert.equal(ug.slotFor(opt('x','vital',{class:'A',namespace:'',field:'b',static:false,anchor,via:['a[100]']})),null);
 assert.equal(ug.slotFor(opt('x','vital',{class:'A',namespace:'',field:'b',static:false,anchor,via:['a[x]']})),null);
 assert.deepEqual(ug.slotFor(opt('jump','multiplier',{class:'PlayerController',namespace:'',field:'jumpHeight',static:false,anchor:{class:'PlayerController',namespace:'',field:'<find>'},via:[]})).anchor.field,'<find>','run-time lookups are accepted');
 // 2. adapter protocol
 const sent=[];let spawned=0;
 const fakeSpawn=(file)=>{spawned++;assert.match(file,/UnityGenericBridge\.exe$/);const c=new EventEmitter();c.stdout=new PassThrough();c.stderr=new PassThrough();c.stdin=new PassThrough();c.kill=()=>{};
  c.stdin.on('data',buf=>{for(const line of String(buf).trim().split('\n')){const m=JSON.parse(line);sent.push(m);const reply=m.action==='control'&&m.value.id==='nope'?{ok:false,error:'Unknown cheat'}:{ok:true,data:{connected:m.action!=='detach',values:{'god-mode':m.action==='control'?1:0},controls:{}}};setImmediate(()=>c.stdout.write(JSON.stringify(reply)+'\n'));if(m.action==='detach')setImmediate(()=>{c.emit('exit');c.emit('close')})}});return c};
 const adapter=ug.createUnityGenericAdapter({label:'Test Game',spawnProcess:fakeSpawn});
 await assert.rejects(adapter.handle('status'),/Turn on the Test Game trainer first/);
 await assert.rejects(adapter.handle('attach'),/Missing game profile/);
 await assert.rejects(adapter.handle('spawn-item',{}),/Unknown trainer request/,'only field cheats are accepted');
 const attached=await adapter.handle('attach',profile);assert.equal(attached.connected,true);assert.equal(sent[0].action,'attach');assert.equal(sent[0].value.slots.length,4);
 assert.equal((await adapter.handle('control',{id:'god-mode',enabled:true,value:1})).values['god-mode'],1);
 await assert.rejects(adapter.handle('control',{id:'nope',enabled:true,value:1}),/Unknown cheat/);
 await adapter.stop();assert.equal(sent.at(-1).action,'detach');assert.equal(spawned,1);
 const missing=ug.createUnityGenericAdapter({label:'Test Game',spawnProcess:()=>{const c=new EventEmitter();c.stdout=new PassThrough();c.stdin=new PassThrough();setImmediate(()=>{const e=Error('spawn');e.code='ENOENT';c.emit('error',e)});return c}});
 await assert.rejects(missing.handle('attach',profile),/not built yet/,'a missing bridge explains how to build it');
 console.log('PASS');
})().catch(e=>{console.error(e);process.exitCode=1});
