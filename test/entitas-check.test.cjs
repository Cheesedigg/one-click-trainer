'use strict';
// Check in game for Entitas (ECS) cheats: a player value missing while its sibling is found on the character is hidden
// (not "get on a mount"), and a working cheat hidden by Improve with AI comes back when the AI's pick fails.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const builderMod=require('../engine/game-builder.cjs');
const prof=fs.mkdtempSync(path.join(os.tmpdir(),'cd-ent-'));const game=fs.mkdtempSync(path.join(os.tmpdir(),'cd-entg-'));fs.mkdirSync(path.join(game,'Cat_Data'));fs.writeFileSync(path.join(game,'Cat.exe'),'exe');
const E=(id,cls,via,kind='vital')=>({id,name:id,kind,category:'Player',score:8.5,target:{class:cls,namespace:'',field:'value',static:false,anchor:{class:'Contexts',namespace:'',field:'<entitas>'},via}});
const report={engine:'unity-mono',candidates:[E('gold','Gold',['gameState'],'currency'),E('health','Health',['game','isPlayerControlled']),E('mana','Mana',['game','isPlayerControlled'])]};
const inventory=()=>({scan:async()=>({games:[{store:'gog',storeId:'123_is1',name:'Cat Game',install:fs.realpathSync(game)}]})});
const make=o=>builderMod.create({brain:async()=>{throw Error('keep every candidate')},profile:prof,plans:{status:()=>({name:'x',features:['library','builder']})},identity:()=>null,store:async()=>null,research:async()=>report,inventory,launch:async()=>false,running:async()=>true,...o});
const fake=()=>{const v={gold:0,health:5,mana:3,'mana-amount':-99999};return {async handle(a,x){if(a==='control'&&v[x.id]!==-99999)v[x.id]=x.enabled?x.value:(x.id==='gold'?0:x.id==='health'?5:3);return {controls:{},values:{...v}}},stop:async()=>{}}};
(async()=>{
 const b=make();const r=await b.build({folder:game});const file=path.join(b.dir,r.id+'.json');const d=JSON.parse(fs.readFileSync(file,'utf8'));
 // what Improve with AI did on Cat Quest II: added "Infinite Mana" on a component the character does not have, hid the working Lock Mana
 const mana=d.options.find(o=>o.research.target.class==='Mana');mana.check={status:'passed'};mana.dupHidden=true;mana.customerHidden=true;mana.dupOf='a better cheat (AI)';
 d.options.push({...mana,id:'mana-amount',name:'Infinite Mana',aiPicked:true,dupHidden:undefined,customerHidden:undefined,dupOf:undefined,check:undefined,research:{kind:'vital',target:{...mana.research.target,class:'ManaAmount'}}});fs.writeFileSync(file,JSON.stringify(d));
 const res=await make({adapterFor:fake}).check({id:r.id});const after=JSON.parse(fs.readFileSync(file,'utf8'));const by=n=>after.options.find(o=>o.name===n||o.id===n);
 assert.equal(by('mana-amount').check.status,'failed');assert.equal(by('mana-amount').check.reason,'Not part of your character in this game');assert.equal(by('mana-amount').customerHidden,true);
 assert.equal(by('mana').dupHidden,undefined,'working Lock Mana is back');assert.equal(by('mana').customerHidden,undefined);
 assert.equal(res.passed,3,'gold, health + Lock Mana back: '+JSON.stringify(res));assert.ok(!res.reasons.some(x=>/mount/.test(x.reason)));
 // nothing on the character found at all (main menu): a scene hint, not hidden
 const menu=()=>({async handle(){return {controls:{},values:{gold:-99999,health:-99999,mana:-99999,'mana-amount':-99999}}},stop:async()=>{}});
 const r2=await make({adapterFor:menu}).check({id:r.id});assert.ok(r2.reasons.some(x=>/game world as your character/.test(x.reason)),JSON.stringify(r2.reasons));
 for(const p of [prof,game])fs.rmSync(p,{recursive:true,force:true});
 console.log('PASS: Entitas check: missing character value hidden, AI-hidden working cheat restored, menu gives a scene hint');
})().catch(e=>{console.error(e);process.exit(1)});
