'use strict';
// Starts a game through its store. Only games with a trainer module can be launched, and only after the install is found.
// Steam games: steam://rungameid/<app id>. Your builds of games from other stores (Epic, GOG, Xbox, EA, Ubisoft ...):
// Epic through the Epic launcher's launch link (many Epic games need the launcher for sign-in), the others by starting the
// game's own program from the folder you built from (GOG and most other stores start fine that way).
const path=require('node:path');
const EPIC_APP=/^[A-Za-z0-9._-]{1,120}$/;
// 0.10.762 Xbox / Game Pass: the Windows app entry of the installed package (PackageFamilyName!AppId), found by the package
// name from the game's MicrosoftGame.config. Starting it like the Xbox app does gives the game its Xbox sign-in.
const XBOX_PKG=/^[A-Za-z0-9.-]{3,64}$/,AUMID=/^[A-Za-z0-9.-]{3,64}_[a-z0-9]{13}![A-Za-z0-9._-]{1,64}$/;
function xboxAppEntry(name,{execFileImpl=require('node:child_process').execFile}={}){if(!XBOX_PKG.test(String(name||'')))return Promise.resolve(null);
 const ps=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const script=`$p=Get-AppxPackage -Name '${name}' | Select-Object -First 1; if($p){$a=@((Get-AppxPackageManifest $p).Package.Applications.Application)|Select-Object -First 1; if($a){$p.PackageFamilyName+'!'+$a.Id}}`;
 return new Promise(res=>execFileImpl(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:15000,encoding:'utf8'},(e,out)=>{const v=String(out||'').trim();res(!e&&AUMID.test(v)?v:null)}));}
async function launchLocal(definition,installation,{openExternal,spawnImpl=require('node:child_process').spawn,xboxEntry=xboxAppEntry}={}){
 const b=definition?.storeBinding;
 if(b?.store==='epic'&&typeof b.id==='string'&&EPIC_APP.test(b.id)&&openExternal){await openExternal('com.epicgames.launcher://apps/'+encodeURIComponent(b.id)+'?action=launch&silent=true');return true}
 if(b?.store==='xbox'&&typeof b.id==='string'){const entry=await xboxEntry(b.id).catch(()=>null);if(entry){const child=spawnImpl(path.join(process.env.SystemRoot||'C:\\Windows','explorer.exe'),['shell:AppsFolder\\'+entry],{detached:true,stdio:'ignore'});child?.on?.('error',()=>{});child?.unref?.();return true}}
 const exe=installation?.executable;if(typeof exe!=='string'||!/^[A-Za-z]:[\\/]/.test(exe)||!/\.exe$/i.test(exe))return false; // a local drive only: never a network address
 const child=spawnImpl(exe,[],{cwd:path.dirname(exe),detached:true,stdio:'ignore'});child?.on?.('error',()=>{});child?.unref?.();return true}
function createGameLauncher({inspect,launchUrl,openExternal,definition=()=>null,spawnImpl}){const pending=new Map();return async id=>{if(pending.has(id))return pending.get(id);const task=(async()=>{const url=launchUrl(id);
  if(url&&/^steam:\/\/rungameid\/\d{1,10}$/.test(url)){const installation=await inspect(id);if(!installation.installed)throw Error('Install the game through Steam first, then try Play again.');await openExternal(url);return {requested:true,gameId:id}}
  let d=null;try{d=definition(id)}catch{}
  // a game from another store is started with its own starter program from the install folder
  // 0.10.788: official Cheeses made from your builds: Epic and Xbox / Game Pass through their store, others through the
  // program inside the game folder (subfolders allowed, never "..")
  if(d&&!d.privateBuild&&(d.storeBinding?.store==='epic'||d.storeBinding?.store==='xbox')){const installation=await inspect(id);if(!installation.installed)throw Error('Install the game first, then try Play again.');if(await launchLocal(d,installation,{openExternal,spawnImpl}))return {requested:true,gameId:id}}
  const rel=d?.launch?.executable;if(d&&!d.privateBuild&&d.storeBinding&&typeof rel==='string'&&/^[A-Za-z0-9_ .()\\-]{1,120}\.exe$/i.test(rel)&&!rel.split('\\').includes('..')){const installation=await inspect(id);if(!installation.installed||!installation.install)throw Error('Install the game first, then try Play again.');const exe=path.join(installation.install,rel);(spawnImpl||require('node:child_process').spawn)(exe,[],{cwd:installation.install,detached:true,stdio:'ignore'}).on?.('error',()=>{});return {requested:true,gameId:id}}
  if(!d||d.privateBuild!==true||!d.localInstall)throw Error('This game cannot be launched from CheeseDigg yet.');
  const installation=await inspect(id);if(!installation.installed)throw Error('The game was not found in the folder you built it from. Install it again or build it again, then try Play.');
  if(!(await launchLocal(d,installation,{openExternal,spawnImpl})))throw Error('Start the game yourself, then turn on its trainer.');return {requested:true,gameId:id}})();pending.set(id,task);try{return await task}finally{pending.delete(id)}}}
module.exports={createGameLauncher,launchLocal,xboxAppEntry};
