'use strict';
// Ren'Py trainer: finds story variables in .rpy scripts, the add-on runs in (fake) Ren'Py via real Python, the
// adapter connects with its secret token, sets/restores variables and toggles, and removes the add-on file.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawn}=require('node:child_process'),net=require('node:net');
const rp=require('../engine/renpy-generic.cjs');const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'cdrp-'));
(async()=>{let py=null;try{
 const install=path.join(tmp,'Story');fs.mkdirSync(path.join(install,'game','tl'),{recursive:true});fs.mkdirSync(path.join(install,'renpy'));fs.writeFileSync(path.join(install,'renpy','__init__.py'),'');
 fs.writeFileSync(path.join(install,'game','script.rpy'),'default money = 100\ndefault love_points = 3\ndefault chapter = 1\ndefine config.name = "x"\ndefault _secret = 5\nlabel start:\n    $ love_points += 1\n');fs.writeFileSync(path.join(install,'Story.exe'),'x');fs.writeFileSync(path.join(install,'Story-32.exe'),'x');fs.writeFileSync(path.join(install,'Story.py'),'');
 assert.equal(rp.gameExecutable(install),'Story.exe');const vars=rp.findVariables(install);assert.deepEqual(vars.map(v=>v.name),['money','love_points'],'money first, story-changed stats; no config/_private/plain counters');
 const opts=rp.optionsFor(vars);assert.deepEqual(opts.map(o=>o.id),['console','skip-unseen','set-money','set-love-points']);assert(opts.every(o=>rp.slotFor(o)));
 assert.equal(rp.slotFor({id:'x',implementation:'renpy-generic-v1',renpy:{cheat:'var:__import__'}}),null,'no private names');assert.equal(rp.slotFor({id:'x',implementation:'renpy-generic-v1',renpy:{cheat:'var:a;b'}}),null);
 const slots=opts.map(o=>({id:o.id,cheat:o.renpy.cheat}));let port=0;
 const busy=rp.createRenpyAdapter({label:'Story',isRunning:async()=>true});await assert.rejects(busy.handle('attach',{executable:path.join(install,'Story.exe'),install,slots}),/Close Story first/);
 const a=rp.createRenpyAdapter({label:'Story',isRunning:async()=>false,getPort:async()=>{const s=net.createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));port=s.address().port;await new Promise(r=>s.close(r));return port},
  spawnProcess:()=>{const file=path.join(install,'game',rp.FILE);const src=fs.readFileSync(file,'utf8');assert.match(src,/_cd_token = "[a-f0-9]{48}"/);assert.match(src,new RegExp('127\\.0\\.0\\.1", '+port));py=spawn(process.env.CHEESEDIGG_PYTHON||'python3',[path.join(__dirname,'fixtures','renpy-harness.py'),file],{stdio:['ignore','ignore','inherit']});return {unref(){}}}});
 const s1=await a.handle('attach',{executable:path.join(install,'Story.exe'),install,slots});assert(!fs.existsSync(path.join(install,'game',rp.FILE)),'add-on file removed once connected');
 // wrong token is refused
 const bad=await new Promise(res=>{const c=net.connect(port,'127.0.0.1',()=>c.write(JSON.stringify({token:'nope',op:'status',vars:['money']})+'\n'));c.setEncoding('utf8');c.on('data',d=>{res(JSON.parse(d));c.end()})});assert.equal(bad.ok,false);assert.match(bad.error,/Not allowed/);
 await new Promise(r=>setTimeout(r,1300));let s=await a.handle('status');assert.equal(s.loaded,true);assert.equal(s.values['set-money'],100);assert.equal(s.values['console'],0);
 s=await a.handle('control',{id:'set-money',enabled:true,value:99999});assert.equal(s.values['set-money'],99999);s=await a.handle('control',{id:'console',enabled:true});assert.equal(s.values['console'],1);
 s=await a.handle('control',{id:'set-love-points',enabled:true,value:50});assert.equal(s.values['set-love-points'],50);
 s=await a.handle('restore');assert.equal(s.values['set-money'],100);assert.equal(s.values['set-love-points'],3);assert.equal(s.values['console'],0);assert.deepEqual(s.controls,{});
 await a.handle('detach');
 // a second adapter (the trainer after the builder check) reconnects to the running game without the file
 const b=rp.createRenpyAdapter({label:'Story',isRunning:async()=>true});const s2=await b.handle('attach',{executable:path.join(install,'Story.exe'),install,slots});assert.equal(s2.values['set-money'],100);await b.stop();
 // builder: a Ren'Py game in a Steam library becomes a trainer
 {const lib=path.join(tmp,'lib'),inst=path.join(lib,'steamapps','common','Story');fs.cpSync(install,inst,{recursive:true});fs.writeFileSync(path.join(lib,'steamapps','appmanifest_777.acf'),'"AppState"\n{\n\t"appid"\t\t"777"\n\t"name"\t\t"Story"\n\t"buildid"\t\t"5"\n\t"installdir"\t\t"Story"\n}\n');
  const bl=require('../engine/game-builder.cjs').create({profile:path.join(tmp,'p'),plans:{status:()=>({features:['builder'],name:'Builder'})},store:async()=>null,guard:{check:async()=>({allowed:true}),message:()=>''}});
  const r=await bl.build({folder:inst});assert.equal(r.cheats,4);const d=JSON.parse(fs.readFileSync(path.join(tmp,'p','my-builds','my-777.json'),'utf8'));assert.equal(d.adapter,'renpy-generic');assert.equal(d.observedBuild.executable,'Story.exe');assert.equal(require('../engine/catalog-policy.cjs').privateDefinition(d).options.length,4);}
 console.log('PASS: Ren’Py trainer: story variables found, add-on runs in Ren’Py (Python), token-protected, set/restore, file removed, reconnects');
}finally{py?.kill();fs.rmSync(tmp,{recursive:true,force:true})}})().catch(e=>{console.error(e);process.exit(1)});
