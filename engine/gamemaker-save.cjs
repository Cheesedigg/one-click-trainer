'use strict';
// GameMaker save editor (adapter "gamemaker-save"). GameMaker games can't load add-ons, so instead of live cheats
// CheeseDigg edits the game's save file while the game is closed: it finds the save folder from the game's data.win,
// reads saves written as INI, JSON or base64-encoded JSON, and turns numeric values such as money, health or items
// into cheats. Every save is backed up before the first change, and only files inside the save folder are touched.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{execFile}=require('node:child_process');
const OPT=/^[a-z0-9][a-z0-9-]{0,63}$/,ROOTS=['localappdata','appdata','install'],EXT=/\.(ini|json|sav|save|dat|txt)$/i;
const MONEY=/money|gold|cash|coin|credit|dollar|gem|wallet|funds|currency|bank|silver|crystal|soul|scrap|token|points?/i;
const STAT=/health|hp|stamina|energy|mana|ammo|bullet|xp|exp|level|lives|life|score|strength|damage|attack|defen[cs]e|armou?r|hunger|thirst|food|water|fuel|wood|stone|ore|iron|seed|potion|key|bomb|arrow|skill|karma|reputation|luck|max_?\w+|inventory|item|count|amount|qty/i;
const wanted=n=>MONEY.test(n)||STAT.test(n);
const friendly=n=>String(n).replace(/[_\-.]+/g,' ').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/\b\w/g,c=>c.toUpperCase()).trim();

// ---- data.win: the game's project name, used for its save folder (%LOCALAPPDATA%\<name>) ----
function gameNames(dataWin){const out=[];let fd;try{fd=fs.openSync(dataWin,'r');const size=fs.fstatSync(fd).size,read=(p,n)=>{const b=Buffer.alloc(n);fs.readSync(fd,b,0,n,p);return b};
  const h=read(0,8);if(h.toString('ascii',0,4)!=='FORM')return out;let pos=8;const end=Math.min(size,h.readUInt32LE(4)+8);
  while(pos+8<=end){const c=read(pos,8),tag=c.toString('ascii',0,4),len=c.readUInt32LE(4);if(tag==='GEN8'){const g=read(pos+8,Math.min(len,128));const str=ptr=>{if(!ptr||ptr<8||ptr+4>size)return '';const n=read(ptr-4,4).readUInt32LE();return n>0&&n<200?read(ptr,n).toString('utf8'):''};
    for(const off of [40,100])if(g.length>=off+4){const s=str(g.readUInt32LE(off));if(s&&!out.includes(s))out.push(s)}break}pos+=8+len}}catch{}finally{if(fd!==undefined)fs.closeSync(fd)}return out.filter(s=>/^[^\\/:*?"<>|]{1,80}$/.test(s))}
function gameExecutable(install){let names=[];try{names=fs.readdirSync(install)}catch{return null}if(!names.some(n=>/^data\.win$/i.test(n)))return null;const exes=names.filter(n=>/\.exe$/i.test(n)&&!/^(unins\d*|crashpad_handler|UnityCrashHandler|steamerrorreporter|options|launcher)/i.test(n));
 return exes.map(n=>({n,s:(()=>{try{return fs.statSync(path.join(install,n)).size}catch{return 0}})()})).sort((a,b)=>b.s-a.s)[0]?.n||null}
function rootDir(root,install,env=process.env){return root==='localappdata'?(env.LOCALAPPDATA||path.join(os.homedir(),'AppData','Local')):root==='appdata'?(env.APPDATA||path.join(os.homedir(),'AppData','Roaming')):install}
function saveFolders(install,env=process.env){const names=gameNames(path.join(install,'data.win'));const out=[];for(const n of names)for(const root of ['localappdata','appdata']){const dir=path.join(rootDir(root,install,env),n);if(fs.existsSync(dir))out.push({root,base:n,dir})}out.push({root:'install',base:'',dir:install});return out}

// ---- Save formats ----
function parseIni(text){const vals=[];let sec='';for(const line of text.split(/\r?\n/)){const s=/^\s*\[([^\]]{1,80})\]\s*$/.exec(line);if(s){sec=s[1];continue}const kv=/^\s*([^=;#\s][^=]{0,80}?)\s*=\s*"?(-?\d+(?:\.\d+)?)"?\s*$/.exec(line);if(kv&&sec)vals.push({key:[sec,kv[1]],value:Number(kv[2])})}return vals}
function setIni(text,[sec,key],value){let cur='',done=false;const lines=text.split(/(\r?\n)/);for(let i=0;i<lines.length;i+=2){const line=lines[i];const s=/^\s*\[([^\]]{1,80})\]\s*$/.exec(line);if(s){cur=s[1];continue}
  if(cur!==sec||done)continue;const m=/^(\s*)([^=]+?)(\s*=\s*)("?)(-?\d+(?:\.\d+)?)("?)(\s*)$/.exec(line);if(!m||m[2]!==key)continue;const dec=/\.(\d+)$/.exec(m[5]);lines[i]=m[1]+m[2]+m[3]+m[4]+(dec?Number(value).toFixed(dec[1].length):String(Math.round(Number(value))))+m[6]+m[7];done=true}
 if(!done)throw Error('That value is no longer in the save');return lines.join('')}
function walk(obj,pathKeys,out,depth){if(depth>6||out.length>400)return;if(Array.isArray(obj)){obj.slice(0,200).forEach((v,i)=>walk(v,[...pathKeys,i],out,depth+1));return}if(obj&&typeof obj==='object'){for(const [k,v] of Object.entries(obj).slice(0,400))walk(v,[...pathKeys,k],out,depth+1);return}if(typeof obj==='number'&&Number.isFinite(obj))out.push({key:pathKeys,value:obj})}
const B64=/^[A-Za-z0-9+/=\r\n]{16,}$/;
function decode(text,ext){const t=text.replace(/^﻿/,'');if(/\.ini$/i.test(ext)||/^\s*\[[^\]]+\]/.test(t))return {format:'ini',values:parseIni(t)};
 try{const j=JSON.parse(t);if(j&&typeof j==='object'){const v=[];walk(j,[],v,0);return {format:'json',values:v,data:j,pretty:/\n/.test(t.trim())}}}catch{}
 if(B64.test(t.trim())){try{const raw=Buffer.from(t.trim(),'base64').toString('utf8').replace(/\0+$/,'');const j=JSON.parse(raw);if(j&&typeof j==='object'){const v=[];walk(j,[],v,0);return {format:'b64json',values:v,data:j}}}catch{}}
 return null}
function setPath(obj,keys,value){let o=obj;for(const k of keys.slice(0,-1)){if(o==null||typeof o!=='object')throw Error('That value is no longer in the save');o=o[k]}const last=keys.at(-1);if(o==null||typeof o[last]!=='number')throw Error('That value is no longer in the save');o[last]=Number.isInteger(o[last])&&Number.isInteger(value)?value:Number(value)}
function getPath(obj,keys){let o=obj;for(const k of keys){if(o==null||typeof o!=='object')return undefined;o=o[k]}return o}
function encode(dec,text,keys,value){if(dec.format==='ini')return setIni(text,keys,value);const copy=JSON.parse(JSON.stringify(dec.data));setPath(copy,keys,value);
 if(dec.format==='json')return dec.pretty?JSON.stringify(copy,null,2):JSON.stringify(copy);return Buffer.from(JSON.stringify(copy),'utf8').toString('base64')}

// ---- Finding cheats in the saves (used when building) ----
function listSaves(install,env=process.env){const out=[];for(const f of saveFolders(install,env)){const files=[];const visit=(d,depth)=>{if(depth>2||files.length>200)return;let e=[];try{e=fs.readdirSync(d,{withFileTypes:true})}catch{return}for(const x of e){const p=path.join(d,x.name);if(x.isDirectory()&&f.root!=='install')visit(p,depth+1);else if(x.isFile()&&EXT.test(x.name))files.push(p)}};visit(f.dir,0);
  for(const p of files){let st;try{st=fs.statSync(p)}catch{continue}if(st.size>2*1024*1024||st.size<4)continue;if(f.root==='install'&&!/save|slot|profile|progress|player/i.test(path.basename(p)))continue;let text;try{text=fs.readFileSync(p,'utf8')}catch{continue}const dec=decode(text,p);if(!dec||!dec.values.length)continue;
   const rel=path.relative(rootDir(f.root,install,env),p).split(path.sep).join('/');out.push({root:f.root,rel,format:dec.format,values:dec.values,mtime:st.mtimeMs})}}return out}
function optionsFor(saves){const opts=[];const seen=new Set();const files=saves.filter(s=>s.values.some(v=>wanted(String(v.key.at(-1)))));const many=files.length>1;
 for(const s of files.sort((a,b)=>b.mtime-a.mtime).slice(0,6)){const fileLabel=path.basename(s.rel);
  for(const v of s.values.filter(v=>wanted(String(v.key.at(-1)))).slice(0,30)){const label=friendly(v.key.filter(k=>typeof k==='string').slice(-2).join(' '));let id=('save-'+String(v.key.at(-1)).toLowerCase().replace(/[^a-z0-9]+/g,'-')+(many?'-'+fileLabel.toLowerCase().replace(/[^a-z0-9]+/g,'-'):'')).replace(/-+/g,'-').replace(/-+$/,'').slice(0,60);while(seen.has(id))id=id.slice(0,56)+'-'+seen.size;seen.add(id);const money=MONEY.test(String(v.key.at(-1)));
   opts.push({id,name:'Set '+label+(many?' ('+fileLabel+')':''),category:money?'Inventory':'Player',type:'number',min:money?0:-999999,max:money?99999999:999999,step:1,default:money?99999:Math.max(100,Math.abs(v.value)*10||100),description:'Changes “'+v.key.join(' › ')+'” in your save file '+fileLabel+'. Close the game first; a backup is made before the first change.',implementation:'gamemaker-save-v1',save:{root:s.root,rel:s.rel,format:s.format,key:v.key},allowUntested:true})}}return opts}

// ---- The trainer: read and change values in the save (game closed) ----
function slotFor(o){if(!o||o.implementation!=='gamemaker-save-v1'||!OPT.test(o.id||''))return null;const s=o.save||{};if(!ROOTS.includes(s.root)||typeof s.rel!=='string'||!s.rel||s.rel.length>240||/(^|[\\/])\.\.([\\/]|$)/.test(s.rel)||path.isAbsolute(s.rel)||!EXT.test(s.rel)||!['ini','json','b64json'].includes(s.format)||!Array.isArray(s.key)||!s.key.length||s.key.length>8||!s.key.every(k=>typeof k==='string'&&k.length<=80||Number.isInteger(k)&&k>=0&&k<100000))return null;
 return {id:o.id,root:s.root,rel:s.rel,format:s.format,key:[...s.key],min:o.min,max:o.max}}
function profileFor(definition,installed){if(!installed?.installed||!installed.executable)throw Error('Install the game before turning on its save editor.');const slots=(definition.options||[]).map(slotFor).filter(Boolean).slice(0,96);if(!slots.length)throw Error('This game has no save values the editor can change yet.');return {executable:installed.executable,install:installed.install||path.dirname(installed.executable),name:String(definition.name||'the game').slice(0,120),appId:String(definition.steamAppId||''),slots}}
function running(exe){return new Promise(res=>{if(process.platform!=='win32')return res(false);execFile(require('../lib/system.cjs').tasklist,['/FI','IMAGENAME eq '+path.basename(exe),'/NH','/FO','CSV'],{windowsHide:true},(e,out)=>res(!e&&String(out).toLowerCase().includes('"'+path.basename(exe).toLowerCase()+'"')))})}
function createSaveAdapter({label='Game',isRunning=running,env=process.env,backupDir=null}={}){let prof=null;const on={},saved={},backedUp=new Set();
 const fileOf=s=>{const base=path.resolve(rootDir(s.root,prof.install,env)),full=path.resolve(base,s.rel);if(full!==base&&!full.startsWith(base+path.sep))throw Error('Not allowed');return full};
 function read(s){const full=fileOf(s);let text;try{text=fs.readFileSync(full,'utf8')}catch{return {value:-99999}}const dec=decode(text,full);if(!dec||dec.format!==s.format)return {value:-99999};
  if(dec.format==='ini'){const v=dec.values.find(x=>x.key[0]===s.key[0]&&x.key[1]===s.key[1]);return {value:v?v.value:-99999,text,dec,full}}const v=getPath(dec.data,s.key);return {value:typeof v==='number'?v:-99999,text,dec,full}}
 function backup(full){if(backedUp.has(full)||!backupDir)return;const dir=path.join(backupDir,(prof.appId||'game').replace(/[^0-9a-z]/gi,''));fs.mkdirSync(dir,{recursive:true});fs.copyFileSync(full,path.join(dir,new Date().toISOString().replace(/[:.]/g,'-')+'-'+path.basename(full)));backedUp.add(full);
  try{const all=fs.readdirSync(dir).sort();for(const f of all.slice(0,Math.max(0,all.length-30)))fs.unlinkSync(path.join(dir,f))}catch{}}
 async function write(s,value){if(await isRunning(prof.executable))throw Error('Close '+label+' first. Save changes are made while the game is closed, then load your save.');const r=read(s);if(r.value===-99999)throw Error('That value isn’t in your save. Play until the game saves it, then try again.');
  const v=Math.max(s.min??-1e12,Math.min(s.max??1e12,Number(value)));backup(r.full);const out=encode(r.dec,r.text,s.key,v);const tmp=r.full+'.cheesedigg-tmp';fs.writeFileSync(tmp,out);fs.renameSync(tmp,r.full);if(read(s).value!==v&&Math.abs(read(s).value-v)>1e-6)throw Error('The save didn’t keep the change');return r.value}
 const status=()=>{const values={};for(const s of prof.slots)values[s.id]=read(s).value;return {connected:true,loaded:true,saveEditor:true,controls:{...on},values}};
 async function handle(action,value){
  if(action==='attach'){if(!value||!Array.isArray(value.slots))throw Error('Missing game profile');prof={...value,slots:value.slots.map(x=>slotFor({id:x.id,implementation:'gamemaker-save-v1',min:x.min,max:x.max,save:x})).filter(Boolean)};return status()}
  if(!prof)throw Error('Turn on the '+label+' save editor first');
  if(action==='status')return status();
  if(action==='control'){const s=prof.slots.find(x=>x.id===value?.id);if(!s)throw Error('Unknown cheat');if(value.enabled){const n=Number(value.value);const old=await write(s,Number.isFinite(n)?n:0);if(saved[s.id]===undefined)saved[s.id]=old;on[s.id]=Number.isFinite(n)?n:0}else{if(saved[s.id]!==undefined)await write(s,saved[s.id]);delete saved[s.id];delete on[s.id]}return status()}
  // Save changes stay when the editor is closed (that is the point); only "restore" puts the old values back
  if(action==='restore'){for(const id of Object.keys(on)){const s=prof.slots.find(x=>x.id===id);if(s&&saved[id]!==undefined)await write(s,saved[id]);delete saved[id];delete on[id]}return status()}
  if(action==='detach'){prof=null;return {controls:{}}}
  throw Error('Unknown trainer request')}
 return {handle,stop:async()=>{prof=null},read:s=>prof?read(s).value:-99999}}
function moduleFor(id){return {id,generic:true,actions:{},createAdapter:label=>createSaveAdapter({label:label||'Game',backupDir:path.join(require('../lib/data-dir.cjs')(),'save-backups')}),prepareAttach:(definition,installed)=>profileFor(definition,installed)}}
module.exports={gameNames,gameExecutable,saveFolders,parseIni,setIni,decode,encode,listSaves,optionsFor,slotFor,profileFor,createSaveAdapter,moduleFor};
