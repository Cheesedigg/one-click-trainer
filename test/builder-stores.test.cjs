'use strict';
// Build Cheats for games from other stores (Epic, GOG, Xbox, EA, Ubisoft, Battle.net ...) and plain game folders:
// store-bound private build, exe-hash build identity, real inspect, check in game, no Steam launch, no community sharing,
// and online-only games refused by name when there is no Steam store page.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const builderMod=require('../engine/game-builder.cjs'),guard=require('../engine/online-guard.cjs'),{inspectGame}=require('../engine/game-install.cjs');
const prof=fs.mkdtempSync(path.join(os.tmpdir(),'cd-stores-'));
const mkGame=name=>{const g=fs.mkdtempSync(path.join(os.tmpdir(),'cd-'+name+'-'));fs.mkdirSync(path.join(g,name+'_Data'));fs.writeFileSync(path.join(g,name+'.exe'),'exe of '+name);return fs.realpathSync(g)};
const epic=mkGame('Lumen'),loose=mkGame('Loose');
const cand=(id,kind,field)=>({id,name:id,kind,category:'Player',score:8,target:{class:'PlayerController',namespace:'',field,static:false,anchor:{class:'Player',namespace:'',field:'<find>'},via:[]}});
const report={engine:'unity-mono',candidates:[cand('movement-speed','multiplier','m_movementSpeed'),cand('primary-currency','currency','m_money')]};
const inventory=()=>({scan:async()=>({games:[{id:'epic-x',store:'epic',storeId:'LumenApp',name:'Lumen Quest',install:epic,buildId:'1.2.3'}]})});
let launched=[];
const make=(o={})=>builderMod.create({profile:prof,plans:{status:()=>({name:'x',features:['library','builder']})},identity:()=>null,store:async()=>{throw Error('no Steam lookups for other stores')},research:async()=>report,inventory,launch:async id=>{launched.push(id);return false},running:async()=>true,...o});
(async()=>{
 // Epic game: bound to the store record, no Steam fields, build id from the program hash
 const b=make();const r=await b.build({folder:epic});assert.match(r.id,/^my-9\d{9}$/);assert.equal(r.name,'Lumen Quest');
 const d=JSON.parse(fs.readFileSync(path.join(b.dir,r.id+'.json'),'utf8'));
 assert.equal(d.store,'Epic Games');assert.equal(d.catalog.platformLabel,'Epic Games');assert.equal(d.steamAppId,undefined,'no Steam app id');
 assert.deepEqual(d.storeBinding,{store:'epic',id:'LumenApp'});assert.equal(d.localInstall.path,epic);assert.match(d.observedBuild.steamBuildId,/^hash-[0-9A-F]{16}$/);assert.equal(d.observedBuild.executable,'Lumen.exe');
 const listed=make().status().builds.find(x=>x.id===r.id);assert.equal(listed.shareable,true,'store games can be shared');assert.equal(listed.appId,require('../engine/game-key.cjs').keyFor('epic','LumenApp'),'board key epic-<sha20>');assert.match(listed.appId,/^epic-[0-9a-f]{20}$/);
 assert.equal((await make().build({folder:epic})).id,r.id,'same store game -> same build id');
 // Real inspect: identified now, "unrecognized" after the program changes (= build again)
 const ins=await inspectGame(d);assert.equal(ins.installed,true);assert.equal(ins.status,'identified');assert.equal(ins.build,d.observedBuild.steamBuildId);assert.equal(ins.install,epic);
 // Check in game with a fake trainer: works without Steam
 const fake=()=>{let v={};return {async handle(a,x){if(a==='attach'){x.slots.forEach(s=>v[s.id]=1);return {controls:{},values:{...v}}}if(a==='status')return {controls:{},values:{...v}};if(a==='control'){v[x.id]=x.enabled?x.value:1;return {values:{...v}}}return {controls:{}}},stop:async()=>{}}};
 const c=await make({adapterFor:fake}).check({id:r.id});assert.equal(c.passed,3/* 2 + Game Speed */);
 const checked=JSON.parse(fs.readFileSync(path.join(b.dir,r.id+'.json'),'utf8'));assert.equal(checked.options[0].runtimeChecks[0].buildId,d.observedBuild.steamBuildId);
 // Opening the game never goes through Steam for other stores
 launched=[];const local=[];const og=await make({running:async()=>false,wait:async()=>{},launchLocal:async(dd,inst)=>{local.push([dd.id,inst?.executable]);return true}}).openGame({id:r.id});assert.equal(og.running,false);assert.deepEqual(launched,[],'no steam:// launch');assert.deepEqual(local,[[r.id,path.join(epic,'Lumen.exe')]],'started directly from the store install');
 // The Unity bridge only accepts Steam build numbers: store builds are identified by the exe hash alone
 const prof2=require('../engine/unity-generic.cjs').profileFor(require('../engine/catalog-policy.cjs').privateDefinition(d),ins);assert.equal(prof2.buildId,'');assert.equal(prof2.sha256,ins.sha256);
 // 32-bit Unity games (Cat Quest II on GOG) use the 32-bit bridge in trainer-runtime\x86; the machine field is not sent to it
 {const ug=require('../engine/unity-generic.cjs');const started=[];const fakeBridge=file=>{started.push(file);const {EventEmitter}=require('node:events'),{PassThrough}=require('node:stream');const c=new EventEmitter();c.stdout=new PassThrough();c.stderr=new PassThrough();c.stdin=new PassThrough();c.stdin.on('data',d=>{const req=JSON.parse(String(d));assert.equal(req.value?.machine,undefined,'machine stays in Node');c.stdout.write(JSON.stringify({ok:true,data:{connected:req.action==='attach',controls:{},values:{}}})+'\n')});return c};
  for(const [machine,dirEnd] of [['x86','x86'],['x64','trainer-runtime']]){started.length=0;const a=ug.createUnityGenericAdapter({label:'T',spawnProcess:fakeBridge});await a.handle('attach',{process:'T.exe',sha256:'A'.repeat(64),buildId:'',machine,slots:[{id:'x'}]});assert.equal(path.basename(path.dirname(started[0])),dirEnd,machine+' bridge');await a.stop()}}
 // Play / Open game launcher: Epic goes through the Epic launcher link, other stores start the program
 const {launchLocal}=require('../engine/game-launcher.cjs');const urls=[],spawned=[];const fakeSpawn=(exe,args,opts)=>{spawned.push([exe,opts.cwd]);return {on(){},unref(){}}};
 assert.equal(await launchLocal(d,ins,{openExternal:async u=>urls.push(u),spawnImpl:fakeSpawn}),true);assert.deepEqual(urls,['com.epicgames.launcher://apps/LumenApp?action=launch&silent=true']);assert.deepEqual(spawned,[]);
 assert.equal(await launchLocal({...d,storeBinding:{store:'gog',id:'1234'}},ins,{openExternal:async u=>urls.push(u),spawnImpl:fakeSpawn}),true);assert.deepEqual(spawned,[[path.join(epic,'Lumen.exe'),epic]],'GOG: the game program, from its folder');
 const gl=require('../engine/game-launcher.cjs').createGameLauncher({inspect:async()=>ins,launchUrl:()=>null,definition:()=>({...d,storeBinding:{store:'gog',id:'1234'}}),openExternal:async()=>{},spawnImpl:fakeSpawn});assert.deepEqual(await gl(r.id),{requested:true,gameId:r.id});
 fs.writeFileSync(path.join(epic,'Lumen.exe'),'updated exe');const after=await inspectGame(checked);assert.equal(after.status,'unrecognized');assert.notEqual(after.build,d.observedBuild.steamBuildId);
 /* 2026-12-16: Unity/Unreal builds are checked on the updated game and record its new version; other readers still ask for a new build */
 {const f=path.join(b.dir,r.id+'.json'),dd=JSON.parse(fs.readFileSync(f,'utf8'));if(['unity-generic','unreal-generic'].includes(dd.adapter)){await make({adapterFor:fake}).check({id:r.id}).catch(e=>assert.doesNotMatch(e.message,/updated since this build/));assert.equal(JSON.parse(fs.readFileSync(f,'utf8')).observedBuild.steamBuildId,after.build,'the new version is recorded');}else{await assert.rejects(make({adapterFor:fake}).check({id:r.id}),/updated since this build/);}}
 // A folder no store knows about: standalone build
 const s=await make().build({folder:loose});const sd=JSON.parse(fs.readFileSync(path.join(b.dir,s.id+'.json'),'utf8'));
 assert.equal(sd.store,'Standalone');assert.equal(sd.storeBinding.store,'standalone');assert.equal(make().status().builds.find(x=>x.id===s.id).shareable,false,'plain folders have no store identity to share under');assert.equal(sd.name,path.basename(loose));assert.equal((await inspectGame(sd)).status,'identified');
 await assert.rejects(make().build({folder:path.join(loose,'missing')}),/install folder/);
 // Online-only games are refused by name (Battle.net & co. protect them on their servers, not with files)
 assert.equal((await guard.check({installPath:loose,name:'World of Warcraft'})).allowed,false);
 assert.equal((await guard.check({installPath:loose,name:'Overwatch 2'})).allowed,false);
 assert.equal((await guard.check({installPath:loose,name:'Lumen Quest'})).allowed,true);
 assert.equal((await guard.check({installPath:loose,name:'World of Warcraft',developer:true,allowOff:['battleye','easy-anticheat']})).allowed,false,'no option turns the block off');
 await assert.rejects(make({inventory:()=>({scan:async()=>({games:[{store:'battlenet',storeId:'wow',name:'World of Warcraft',install:loose}]})})}).build({folder:loose}),/online game/);
 // Steam games still use Steam
 const steamGame=mkGame('Demo');const sb=make({identity:()=>({appId:'123456',buildId:'777',name:'Demo',install:steamGame}),store:async()=>({name:'Demo',features:['Single-player']})});const sr=await sb.build({folder:steamGame});
 const sdef=JSON.parse(fs.readFileSync(path.join(sb.dir,sr.id+'.json'),'utf8'));assert.equal(sr.id,'my-123456');assert.equal(sdef.store,'Steam');assert.equal(sdef.steamAppId,'123456');assert.equal(sdef.observedBuild.steamBuildId,'777');assert.equal(sdef.storeBinding,undefined);assert.equal(sdef.localInstall,undefined);
 for(const dirp of [prof,epic,loose,steamGame])fs.rmSync(dirp,{recursive:true,force:true});
 console.log('PASS: Build Cheats for other stores: store-bound builds, exe-hash identity, real inspect, check in game, no Steam launch/sharing, online-only refused, Steam unchanged');
})().catch(e=>{console.error(e);process.exit(1)});
