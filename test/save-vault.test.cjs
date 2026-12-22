// Save Vault: back up, list, restore (with automatic safety backup), delete; game-running guard; exclusions; path safety.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createSaveVault,expand}=require('../engine/save-vault.cjs');
(async()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'cd-vault-')),local=path.join(tmp,'Local'),profile=path.join(tmp,'Profile');
 const saves=path.join(local,'Pal','Saved','SaveGames'),put=(rel,text)=>{const f=path.join(saves,...rel.split('/'));fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,text)},read=rel=>fs.readFileSync(path.join(saves,...rel.split('/')),'utf8');
 const vars={LOCALAPPDATA:()=>local,APPDATA:()=>null,USERPROFILE:()=>tmp};
 assert.equal(expand('%LOCALAPPDATA%/Pal/Saved',vars),path.join(local,'Pal','Saved'));
 for(const bad of ['%LOCALAPPDATA%/../x','C:/Windows','%SYSTEMROOT%/x','%LOCALAPPDATA%/a\\b','%APPDATA%/x'])assert.equal(expand(bad,vars),null,bad);
 let running=false,clock=Date.UTC(2026,10,15,20,0,0);
 const defs={pal:{id:'pal',name:'Palworld',saves:{folders:['%LOCALAPPDATA%/Pal/Saved/SaveGames'],exclude:['backup'],processes:['Palworld-Win64-Shipping.exe']}},nosaves:{id:'nosaves',name:'Other'}};
 const vault=createSaveVault({profile,definition:id=>defs[id],vars,isRunning:async()=>running,now:()=>new Date(clock+=1000)});
 await assert.rejects(vault.list('../x'),/Choose a game/);await assert.rejects(vault.list('nosaves'),/does not have a known save location/);
 await assert.rejects(vault.create('pal'),/No saves found/);
 put('123/World1/Level.sav','level v1');put('123/World1/Players/p1.sav','player v1');put('123/World1/backup/world/old/Level.sav','game auto backup');
 let info=await vault.list('pal');assert.equal(info.current.files,2,'the game\'s own backup folder is excluded');assert.equal(info.backups.length,0);
 await assert.rejects(vault.create('pal','x'.repeat(61)),/60 characters/);
 const first=await vault.create('pal','Before boss');assert.equal(first.files,2);assert.equal(first.label,'Before boss');
 assert.ok(!fs.existsSync(path.join(profile,'save-vault','pal',first.id,'files','123','World1','backup')),'excluded folders are not copied');
 // play on: saves change, a new player file appears
 put('123/World1/Level.sav','level v2');put('123/World1/Players/p2.sav','new player');
 running=true;await assert.rejects(vault.restore('pal',first.id),/Close Palworld/);assert.equal(read('123/World1/Level.sav'),'level v2','nothing changes while the game is running');
 running=false;await assert.rejects(vault.restore('pal','../../etc'),/Choose a backup/);await assert.rejects(vault.restore('pal','20260101-000000-abcdef'),/missing or damaged/);
 const result=await vault.restore('pal',first.id);
 assert.equal(read('123/World1/Level.sav'),'level v1');assert.equal(read('123/World1/Players/p1.sav'),'player v1');
 assert.ok(!fs.existsSync(path.join(saves,'123','World1','Players','p2.sav')),'files that were not in the backup are removed');
 assert.equal(read('123/World1/backup/world/old/Level.sav'),'game auto backup','the game\'s own backups are left alone');
 assert.equal(result.removed,1);assert.equal(result.safety.kind,'safety');
 info=await vault.list('pal');assert.equal(info.backups.length,2);assert.equal(info.backups[0].kind,'safety','newest first');
 // the safety backup brings back the pre-restore state
 await vault.restore('pal',info.backups[0].id);assert.equal(read('123/World1/Level.sav'),'level v2');assert.equal(read('123/World1/Players/p2.sav'),'new player');
 // a damaged backup is refused before anything is touched
 const before=read('123/World1/Level.sav');fs.rmSync(path.join(profile,'save-vault','pal',first.id,'files','123','World1','Level.sav'));
 await assert.rejects(vault.restore('pal',first.id),/incomplete; nothing was changed/);assert.equal(read('123/World1/Level.sav'),before);
 // delete
 await vault.remove('pal',first.id);assert.ok(!(await vault.list('pal')).backups.some(b=>b.id===first.id));await assert.rejects(vault.remove('pal',first.id),/missing/);
 fs.rmSync(tmp,{recursive:true,force:true});
 console.log('PASS: save location expansion and path safety, exclusions, backup, running-game guard, restore with safety backup, extra-file removal, undo via safety backup, damaged backups, delete.');
})().catch(e=>{console.error(e);process.exitCode=1});
