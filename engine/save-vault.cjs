'use strict';
// A file name inside a backup: relative, no '..', nothing Windows treats as a path or a device
const safeRel=rel=>typeof rel==='string'&&!rel.split('/').some(p=>!p||p==='.'||p==='..'||/[\\:*?"<>|\u0000-\u001f]/.test(p));
// Save Vault: copies a game's save folder into CheeseDigg's profile and restores it later.
// Where a game keeps its saves comes from its definition ("saves": folders, exclude, processes).
// Restoring never runs while the game is open, and always takes an automatic backup of the current saves first.
// v0.10.469: games without a "saves" entry use locate(game) (engine/save-locate.cjs finds the engine's save folder), and
// auto(game) takes an automatic backup before cheats turn on: skipped when the saves did not change since the last one
// or one was made in the last 10 minutes; only the newest AUTO_KEEP automatic backups are kept (your own backups stay).
const fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto'),{execFile}=require('node:child_process');
const DETECTED_SKIP_EXT=['.bundle','.assets','.resource','.log','.tmp','.dmp','.mdmp','.cache','.pak','.ucas','.utoc'];
const AUTO_KEEP=5,AUTO_GAP=10*60e3,DETECTED_EXCLUDE=['Unity','Cache','Caches','ShaderCache','GPUCache','Logs','Crashes','Analytics','Crash Reports'];
const GAME=/^[a-z0-9][a-z0-9-]{0,63}$/,BACKUP=/^\d{8}-\d{6}-[a-f0-9]{6}$/,MAX_BYTES=4*1024**3,MAX_FILES=50000;
const VARS={LOCALAPPDATA:()=>process.env.LOCALAPPDATA,APPDATA:()=>process.env.APPDATA,USERPROFILE:()=>process.env.USERPROFILE};
function expand(template,vars=VARS){if(typeof template!=='string'||!/^%[A-Z]+%\//.test(template))return null;const name=template.slice(1,template.indexOf('%',1)),base=vars[name]?.();if(!base)return null;const rest=template.slice(name.length+3).split('/');if(rest.some(p=>!p||p==='.'||p==='..'||/[\\:*?"<>|]/.test(p)))return null;return path.join(base,...rest)}
// Every regular file under root, as forward-slash relative paths; excluded folder names are skipped at any depth; links are never followed.
async function walk(root,exclude=[],skipExt=[]){const skip=new Set(exclude.map(x=>String(x).toLowerCase())),ext=new Set(skipExt),files=[];let bytes=0;
 async function visit(dir,rel){let entries;try{entries=await fsp.readdir(dir,{withFileTypes:true})}catch(e){if(e.code==='ENOENT')return;throw e}
  for(const e of entries){const r=rel?rel+'/'+e.name:e.name;if(e.isSymbolicLink())continue;if(e.isDirectory()){if(!skip.has(e.name.toLowerCase()))await visit(path.join(dir,e.name),r)}else if(e.isFile()){if(ext.size&&ext.has(path.extname(e.name).toLowerCase()))continue;const st=await fsp.stat(path.join(dir,e.name));files.push({rel:r,size:st.size,mtime:Math.round(st.mtimeMs)});bytes+=st.size;if(files.length>MAX_FILES)throw Error('The save folder has too many files to back up.')}}}
 await visit(root,'');return {files,bytes}}
function defaultRunning(names){if(process.platform!=='win32'||!names.length)return Promise.resolve(false);const exe=path.join(process.env.SystemRoot||'C:\\Windows','System32','tasklist.exe');return new Promise(resolve=>execFile(exe,['/FO','CSV','/NH'],{windowsHide:true,timeout:8000,maxBuffer:4*1024*1024},(error,stdout)=>{if(error)return resolve(false);const running=new Set(String(stdout).split(/\r?\n/).map(l=>l.split('","')[0].replace(/^"/,'').toLowerCase()));resolve(names.some(n=>running.has(n.toLowerCase())))}))}
function createSaveVault({profile,definition,locate=null,isRunning=defaultRunning,vars=VARS,now=()=>new Date()}){
 const root=path.join(profile,'save-vault');
 async function spec(game){if(typeof game!=='string'||!GAME.test(game))throw Error('Choose a game.');const d=definition(game),s=d?.saves;
  if((!s||!Array.isArray(s.folders)||!s.folders.length)&&locate){let found=null;try{found=await locate(game)}catch{}if(found&&found.folder)return {game,name:d?.name||game,folder:found.folder,exclude:DETECTED_EXCLUDE,skipExt:DETECTED_SKIP_EXT,processes:(found.processes||[]).filter(x=>typeof x==='string'&&/^[\w .()-]{1,80}\.exe$/i.test(x)),note:'CheeseDigg found this save folder by itself ('+(found.how||'detected')+').',detected:true}}
  if(!s||!Array.isArray(s.folders)||!s.folders.length)throw Error((d?.name||'This game')+' does not have a known save location yet. Play once so the game creates its saves, then try again.');
  const folder=expand(s.folders[0],vars);if(!folder)throw Error('The save location for '+d.name+' could not be resolved on this PC.');
  return {game,name:d.name,folder,exclude:Array.isArray(s.exclude)?s.exclude.filter(x=>typeof x==='string'&&/^[^\\/:]{1,64}$/.test(x)):[],processes:Array.isArray(s.processes)?s.processes.filter(x=>typeof x==='string'&&/^[\w .()-]{1,80}\.exe$/i.test(x)):[],note:typeof s.note==='string'?s.note.slice(0,300):''}}
 const dirOf=(game,id)=>{if(!BACKUP.test(id||''))throw Error('Choose a backup.');return path.join(root,game,id)};
 async function readManifest(dir){try{const m=JSON.parse(await fsp.readFile(path.join(dir,'backup.json'),'utf8'));if(m&&BACKUP.test(m.id)&&Array.isArray(m.files)&&Number.isFinite(m.bytes))return m}catch{}return null}
 async function list(game){const s=await spec(game);let current={exists:false,files:0,bytes:0};try{if((await fsp.stat(s.folder)).isDirectory()){const w=await walk(s.folder,s.exclude,s.skipExt);current={exists:true,files:w.files.length,bytes:w.bytes}}}catch{}
  let ids=[];try{ids=(await fsp.readdir(path.join(root,game))).filter(n=>BACKUP.test(n))}catch{}
  const backups=(await Promise.all(ids.map(id=>readManifest(path.join(root,game,id))))).filter(Boolean).map(({files,...m})=>({...m,files:files.length})).sort((a,b)=>b.created-a.created);
  return {game,name:s.name,folder:s.folder,note:s.note,detected:!!s.detected,current,backups,running:await isRunning(s.processes)}}
 async function create(game,label,kind='manual',fp=null){const s=await spec(game);
  if(label!=null&&(typeof label!=='string'||label.length>60||/[\u0000-\u001f\u007f]/.test(label)))throw Error('Use a name of up to 60 characters.');
  let st;try{st=await fsp.stat(s.folder)}catch{throw Error('No saves found for '+s.name+'. Play once so the game creates its save folder.')}if(!st.isDirectory())throw Error('The save location is not a folder.');
  const {files,bytes}=await walk(s.folder,s.exclude,s.skipExt);if(!files.length)throw Error('The '+s.name+' save folder is empty.');if(bytes>MAX_BYTES)throw Error('The saves are larger than 4 GB, too large to back up here.');
  const t=now(),stamp=t.toISOString().replace(/\D/g,'').slice(0,14),id=stamp.slice(0,8)+'-'+stamp.slice(8,14)+'-'+crypto.randomBytes(3).toString('hex'),dir=path.join(root,game,id),tmp=dir+'.partial';
  await fsp.mkdir(path.join(tmp,'files'),{recursive:true});
  try{for(const f of files){const to=path.join(tmp,'files',...f.rel.split('/'));await fsp.mkdir(path.dirname(to),{recursive:true});await fsp.copyFile(path.join(s.folder,...f.rel.split('/')),to)}
   const manifest={id,game,name:s.name,label:(label||'').trim()||(kind==='safety'?'Automatic backup before restore':'Backup'),kind,created:t.getTime(),bytes,files:files.map(f=>f.rel),source:s.folder,...(fp?{fingerprint:fp}:{})};
   await fsp.writeFile(path.join(tmp,'backup.json'),JSON.stringify(manifest));await fsp.rename(tmp,dir);const {files:_,...summary}=manifest;return {...summary,files:files.length}}
  catch(e){await fsp.rm(tmp,{recursive:true,force:true}).catch(()=>{});throw Error('The backup could not be completed: '+e.message)}}
 async function restore(game,id,opts={}){const s=await spec(game),dir=dirOf(game,id),m=await readManifest(dir);if(!m||m.game!==game)throw Error('That backup is missing or damaged.');
  if(await isRunning(s.processes))throw Error('Close '+s.name+' before restoring. Saves cannot be replaced while the game is running.');
  const keep=new Set(m.files);for(const rel of keep){if(!safeRel(rel))throw Error('That backup is damaged.');try{await fsp.access(path.join(dir,'files',...rel.split('/')))}catch{throw Error('That backup is incomplete; nothing was changed.')}}
  let safety=null;try{if((await walk(s.folder,s.exclude,s.skipExt)).files.length)safety=await create(game,null,'safety')}catch(e){throw Error('Could not back up your current saves first, so nothing was restored. '+e.message)}
  let removed=0;try{await fsp.mkdir(s.folder,{recursive:true});
  for(const rel of keep){const to=path.join(s.folder,...rel.split('/'));await fsp.mkdir(path.dirname(to),{recursive:true});await fsp.copyFile(path.join(dir,'files',...rel.split('/')),to)}
  if(!opts.merge)for(const f of (await walk(s.folder,s.exclude,s.skipExt)).files)if(!keep.has(f.rel)){await fsp.unlink(path.join(s.folder,...f.rel.split('/')));removed++}}
  catch(e){throw Error('The restore stopped part-way: '+e.message+(safety?' Your saves from before the restore are in the backup "'+safety.label+'".':''))}
  return {restored:keep.size,removed,safety}}
 async function remove(game,id){await spec(game);const dir=dirOf(game,id);if(!await readManifest(dir))throw Error('That backup is missing.');await fsp.rm(dir,{recursive:true,force:true});return {deleted:id}}
 async function folderOf(game,id){await spec(game);return id==null?path.join(root,game):dirOf(game,id)}
 const fingerprint=w=>w.files.length+':'+w.bytes+':'+w.files.reduce((m,f)=>Math.max(m,f.mtime||0),0);
 // Automatic backup before cheats turn on. Returns the backup, or {skipped:reason}. Never throws for "nothing to do".
 async function auto(game){let s;try{s=await spec(game)}catch(e){return {skipped:'no-save-location',reason:e.message}}
  let w;try{if(!(await fsp.stat(s.folder)).isDirectory())return {skipped:'no-saves'};w=await walk(s.folder,s.exclude,s.skipExt)}catch{return {skipped:'no-saves'}}
  if(!w.files.length)return {skipped:'no-saves'};if(w.bytes>MAX_BYTES)return {skipped:'too-large'};
  let ids=[];try{ids=(await fsp.readdir(path.join(root,game))).filter(n=>BACKUP.test(n))}catch{}
  const autos=(await Promise.all(ids.map(id=>readManifest(path.join(root,game,id))))).filter(m=>m&&m.kind==='auto').sort((a,b)=>b.created-a.created);
  const fp=fingerprint(w);if(autos[0]&&autos[0].fingerprint===fp)return {skipped:'unchanged'};if(autos[0]&&now().getTime()-autos[0].created<AUTO_GAP)return {skipped:'recent'};
  const made=await create(game,'Automatic backup before cheats','auto',fp);
  for(const old of autos.slice(AUTO_KEEP-1))await fsp.rm(path.join(root,game,old.id),{recursive:true,force:true}).catch(()=>{});
  return made}
 // Shared save library (0.10.553): the files of one backup, and a backup made from files that came from another member.
 async function exportFiles(game,id){await spec(game);const dir=dirOf(game,id),m=await readManifest(dir);if(!m||m.game!==game)throw Error('That backup is missing or damaged.');
  const files=[];let bytes=0;for(const rel of m.files){if(!safeRel(rel))throw Error('That backup is damaged.');const abs=path.join(dir,'files',...rel.split('/'));let st;try{st=await fsp.stat(abs)}catch{throw Error('That backup is incomplete.')}files.push({rel,abs,size:st.size});bytes+=st.size}
  return {id:m.id,label:m.label,bytes,files}}
 async function importBackup(game,{label,files,shared}){const s=await spec(game);
  if(!Array.isArray(files)||!files.length||files.length>MAX_FILES)throw Error('The shared save has no files.');
  const t=now(),stamp=t.toISOString().replace(/\D/g,'').slice(0,14),id=stamp.slice(0,8)+'-'+stamp.slice(8,14)+'-'+crypto.randomBytes(3).toString('hex'),dir=path.join(root,game,id),tmp=dir+'.partial',base=path.join(tmp,'files');let bytes=0;
  await fsp.mkdir(base,{recursive:true});
  try{for(const f of files){if(!Buffer.isBuffer(f.data)||!safeRel(f.rel))throw Error('a file name is not allowed');const to=path.join(base,...f.rel.split('/'));if(!to.startsWith(base+path.sep))throw Error('a file name is not allowed');await fsp.mkdir(path.dirname(to),{recursive:true});await fsp.writeFile(to,f.data,{flag:'wx'});bytes+=f.data.length}
   const manifest={id,game,name:s.name,label:String(label||'Shared save').replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,60),kind:'shared',created:t.getTime(),bytes,files:files.map(f=>f.rel),source:'shared',shared:{id:String(shared?.id||'').slice(0,40),author:String(shared?.author||'').slice(0,40)}};
   await fsp.writeFile(path.join(tmp,'backup.json'),JSON.stringify(manifest));await fsp.rename(tmp,dir);const {files:_,...summary}=manifest;return {...summary,files:files.length}}
  catch(e){await fsp.rm(tmp,{recursive:true,force:true}).catch(()=>{});throw Error('The shared save could not be stored: '+e.message)}}
 return {list,create,restore,remove,folderOf,auto,exportFiles,importBackup,currentFolder:async game=>(await spec(game)).folder};
}
module.exports={createSaveVault,expand,walk};
