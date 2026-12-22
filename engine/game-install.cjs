'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {createReadStream}=require('node:fs'),{execFile}=require('node:child_process');
function value(text,key){const escaped=key.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');return text.match(new RegExp('"'+escaped+'"\\s*"([^"\\r\\n]*)"'))?.[1]||null;}
function libraries(text){return [...text.matchAll(/"path"\s*"([^"\r\n]+)"/g)].map(m=>m[1].replace(/\\\\/g,'\\'));}
async function hashFile(file){const hash=crypto.createHash('sha256');for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest('hex').toUpperCase();}
// The game executable is large and inspect() runs before every trainer command, so the digest is reused until the file changes.
const digests=new Map();// a few games' executables are kept, so switching games does not re-hash
// 0.10.762 Xbox / Game Pass games protect their program file (Windows refuses to let other programs read it). Such a file
// gets a stand-in fingerprint from its size, its date and the package version in the game's MicrosoftGame.config: an
// update changes them, so "your game was updated" still works. Readable files are hashed as before.
async function protectedPrint(file,stat){let ver='';for(const dir of [path.dirname(file),path.dirname(path.dirname(file))])try{const x=await fs.readFile(path.join(dir,'MicrosoftGame.config'),'utf8');ver=x.match(/<Identity\b[^>]*\bVersion\s*=\s*"([^"]{1,40})"/i)?.[1]||'';break}catch{}
 return crypto.createHash('sha256').update('xbox-protected|'+path.basename(file).toLowerCase()+'|'+stat.size+'|'+Math.round(stat.mtimeMs)+'|'+ver).digest('hex').toUpperCase();}
async function sha256(file){const stat=await fs.stat(file),key=stat.size+':'+stat.mtimeMs,cached=digests.get(file);if(cached?.key===key)return cached.digest;let digest;try{digest=await hashFile(file)}catch(e){if(!['EACCES','EPERM'].includes(e.code))throw e;digest=await protectedPrint(file,stat)}const after=await fs.stat(file);if(after.size+':'+after.mtimeMs===key){digests.delete(file);digests.set(file,{key,digest});while(digests.size>64)digests.delete(digests.keys().next().value);}return digest;}
// Steam is not always in Program Files. Ask the registry once, and fall back to the default folder.
let registryRoot;
function steamFromRegistry(){if(registryRoot!==undefined)return registryRoot;if(process.platform!=='win32')return registryRoot=Promise.resolve(null);const reg=path.join(process.env.SystemRoot||'C:\\Windows','System32','reg.exe');return registryRoot=new Promise(resolve=>execFile(reg,['query','HKCU\\Software\\Valve\\Steam','/v','SteamPath'],{windowsHide:true,timeout:5000},(error,stdout)=>{const found=error?null:String(stdout).match(/SteamPath\s+REG_SZ\s+([^\r\n]+)/)?.[1]?.trim();resolve(found&&path.win32.isAbsolute(found)?path.win32.normalize(found):null)}));}
// Every Steam library folder on this PC (the Steam folder itself plus the extra libraries it lists).
async function steamLibraries({steamRoot}={}){
 const starts=steamRoot?[steamRoot]:[await steamFromRegistry(),path.join(process.env['ProgramFiles(x86)']||'C:\\Program Files (x86)','Steam')].filter(Boolean);
 let roots=[];for(const start of starts){roots.push(start);try{roots.push(...libraries(await fs.readFile(path.join(start,'steamapps','libraryfolders.vdf'),'utf8')))}catch(e){if(e.code!=='ENOENT'&&steamRoot)throw e}}
 return [...new Map(roots.map(r=>[path.resolve(r).toLowerCase(),r])).values()];
}
// Finds a Steam game from its definition (steamAppId and the tested executable path) and identifies the installed build.
// Your own builds of games from other stores (Epic, GOG, Xbox, EA, Ubisoft, Battle.net, ... or a game folder): the build is
// identified by the install folder you built from and the game program's SHA-256 ("hash-<first 16>"), so an update means "build again".
async function inspectLocal(definition){const relative=definition?.observedBuild?.executable,install=definition?.localInstall?.path;
 if(typeof install!=='string'||!/^[A-Za-z]:[\\/]/.test(install))throw Error('This build has no game folder.'); // a local drive only: a network address is never opened
 if(typeof relative!=='string'||!relative||relative.split('/').some(part=>!part||part==='.'||part==='..'||/[\\:]/.test(part)))throw Error('This game definition has an invalid executable path.');
 const executable=path.join(install,...relative.split('/'));let digest;try{digest=await sha256(executable)}catch(e){if(['ENOENT','ENOTDIR'].includes(e.code))return {installed:false,status:'not-installed',supported:false};throw e}
 const build='hash-'+digest.slice(0,16),ob=definition.observedBuild;const detected={installed:true,install,executable,build,sha256:digest,status:build===ob.steamBuildId&&digest===String(ob.sha256).toUpperCase()?'identified':'unrecognized'};
 const compatibility=require('./trainer-compatibility.cjs').assess(definition,detected);return {...detected,supported:compatibility.availableCount>0,availableOptions:compatibility.availableCount,verifiedOptions:compatibility.compatibleCount,researchOptions:definition.options.filter(o=>!o.implementation).length};}
// 0.10.673 games from other stores: the install folder
// comes from the store inventory (definition.storeBinding {store, id}), then the build is identified by the exe hash.
let storeCache=null;
async function storeInstall(binding){
 if(!storeCache||Date.now()-storeCache.at>120000)storeCache={at:Date.now(),list:require('./store-discovery.cjs').scanInstalled().then(r=>r.games||r).catch(()=>[])};
 const list=await storeCache.list;const hit=(Array.isArray(list)?list:[]).find(g=>g&&g.store===binding.store&&g.storeId===binding.id&&typeof g.install==='string'&&path.isAbsolute(g.install));return hit?hit.install:null;
}
async function inspectGame(definition,{steamRoot}={}){
 if(definition?.privateBuild===true&&!definition.steamAppId&&definition.localInstall)return inspectLocal(definition);
 const sb=definition?.storeBinding;
 if(!definition?.steamAppId&&!definition?.privateBuild&&sb&&typeof sb.store==='string'&&typeof sb.id==='string'){const install=await storeInstall(sb);if(!install)return {installed:false,status:'not-installed',supported:false};return inspectLocal({...definition,localInstall:{path:install}});}
 const appId=definition?.steamAppId,relative=definition?.observedBuild?.executable;
 if(typeof appId!=='string'||!/^\d{1,10}$/.test(appId))throw Error('This game has no Steam app id.');
 if(typeof relative!=='string'||!relative||relative.split('/').some(part=>!part||part==='.'||part==='..'||/[\\:]/.test(part)))throw Error('This game definition has an invalid executable path.');
 const roots=await steamLibraries({steamRoot});
 for(const root of [...new Map(roots.map(r=>[path.resolve(r).toLowerCase(),r])).values()]){
  let acf;try{acf=await fs.readFile(path.join(root,'steamapps','appmanifest_'+appId+'.acf'),'utf8')}catch(e){if(e.code==='ENOENT')continue;throw e}
  if(value(acf,'appid')!==appId)continue;
  const dir=value(acf,'installdir');if(!dir||dir==='.'||dir==='..'||/[\\/:]/.test(dir))throw Error('Invalid Steam install directory');
  const build=value(acf,'buildid'),install=path.join(root,'steamapps','common',dir),executable=path.join(install,...relative.split('/'));
  let digest;try{digest=await sha256(executable)}catch(e){if(e.code==='ENOENT')return {installed:false,status:'incomplete',build,supported:false};throw e}
  const detected={installed:true,install,executable,build,sha256:digest,status:[definition.observedBuild,...(Array.isArray(definition.native?.builds)?definition.native.builds.map(b=>({steamBuildId:b.buildId,sha256:b.sha256})):[])].some(b=>b&&build===b.steamBuildId&&digest===String(b.sha256).toUpperCase())?'identified':'unrecognized'};if(definition.requireModuleIdentity){detected.moduleIdentities={};for(const [relative,expected] of Object.entries(definition.observedModules||{})){if(!relative||relative.split('/').some(p=>!p||p==='.'||p==='..'||/[\\:]/.test(p))||!expected||!/^[a-f0-9]{64}$/i.test(expected.sha256))throw Error('Invalid required module identity');try{const actual=await sha256(path.join(install,...relative.split('/')));detected.moduleIdentities[relative]=actual;if(actual!==expected.sha256.toUpperCase())detected.identityMismatch=true;}catch(e){if(e.code!=='ENOENT')throw e;detected.identityMismatch=true;detected.moduleIdentities[relative]=null;}}if(detected.identityMismatch)detected.status='module-mismatch';}const compatibility=require('./trainer-compatibility.cjs').assess(definition,detected);return {...detected,supported:compatibility.availableCount>0,availableOptions:compatibility.availableCount,verifiedOptions:compatibility.compatibleCount,researchOptions:definition.options.filter(o=>!o.implementation).length};
 }
 return {installed:false,status:'not-installed',supported:false};
}
module.exports={inspectGame,libraries,value,steamLibraries,sha256};
if(require.main===module)inspect().then(s=>console.log(JSON.stringify(s,null,2))).catch(e=>{console.error(e.message);process.exitCode=1});
