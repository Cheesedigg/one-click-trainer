'use strict';
// Generic Unreal trainer (app side): standard cheats, cheat targets checked, bridge profile, host gives
// "unreal-generic" games a trainer, Research -> Send creates the definition with the engine tables, and the probe.
// The bridge itself is tested against a simulated Unreal game by scripts\build-unreal-native.ps1.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{EventEmitter}=require('node:events'),{PassThrough}=require('node:stream');
const ue=require('../engine/unreal-generic.cjs');
(async()=>{
 const std=ue.standardCandidates();assert.ok(std.length>=8);assert.deepEqual(std.find(c=>c.id==='god-mode').target,{anchor:'pawn',field:'bCanBeDamaged',via:[],on:0});
 const opt=(c,extra={})=>({id:c.id,name:c.name,implementation:'unreal-generic-v1',research:{kind:c.kind,target:c.target},...extra});
 for(const c of std)assert.ok(ue.slotFor(opt(c)),'standard cheat is runnable: '+c.id);
 assert.deepEqual(ue.slotFor(opt(std.find(c=>c.id==='fly-mode'))),{id:'fly-mode',kind:7,anchor:'movement',field:'MovementMode',via:[],on:5,off:1});
 assert.equal(ue.slotFor(opt({id:'x',kind:'toggle',target:{anchor:'everything',field:'a',via:[]}})),null,'unknown anchors are refused');
 assert.equal(ue.slotFor(opt({id:'x',kind:'toggle',target:{anchor:'pawn',field:'a;b',via:[]}})),null);
 assert.equal(ue.slotFor(opt({id:'x',kind:'toggle',target:{anchor:'pawn',field:'a',via:['1','2','3','4','5']}})),null);
 assert.equal(ue.slotFor({...opt(std[0]),implementation:'unity-generic-v1'}),null,'only Unreal options');
 const def={id:'test-ue-steam',name:'Test UE',store:'Steam',steamAppId:'9',trainerVersion:'0.1.0',adapter:'unreal-generic',engine:'unreal-5',unreal:{version:'5.1',addresses:{objects:'0x9520990',names:'0x9481290'}},observedBuild:{steamBuildId:'5',executable:'Game/Binaries/Win64/Game-Win64-Shipping.exe',sha256:'a'.repeat(64)},options:std.map(c=>opt(c))};
 const p=ue.profileFor(def,{sha256:'b'.repeat(64),build:'5'});assert.equal(p.process,'Game-Win64-Shipping.exe','the real game process, not the launcher');assert.deepEqual(p.addresses,{objects:'0x9520990',names:'0x9481290'});assert.equal(p.slots.length,std.length);assert.equal(p.sha256,'B'.repeat(64));
 /* 0.10.723: without file addresses the bridge finds the tables in the running game */assert.deepEqual(ue.profileFor({...def,unreal:null},{sha256:'b'.repeat(64)}).addresses,{objects:'0',names:'0'});
 const missing=ue.createUnrealGenericAdapter({label:'Test',spawnProcess:()=>{const c=new EventEmitter();c.stdout=new PassThrough();c.stdin=new PassThrough();setImmediate(()=>{const e=Error('x');e.code='ENOENT';c.emit('error',e)});return c}});
 await assert.rejects(missing.handle('attach',p),/build-unreal-native/,'a missing bridge says how to build it');
 console.log('PASS');
})().catch(e=>{console.error(e);process.exitCode=1});
