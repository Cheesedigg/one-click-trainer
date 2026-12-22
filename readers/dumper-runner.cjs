'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawn}=require('node:child_process');
function metadataVersion(file){let fd;try{fd=fs.openSync(file,'r');const b=Buffer.alloc(8);if(fs.readSync(fd,b,0,8,0)===8&&b.readUInt32LE(0)===0xfab11baf)return b.readInt32LE(4);}catch{}finally{if(fd!==undefined)fs.closeSync(fd)}return null;}
function failure(log,{version=null,exitCode=null,logFile=null}={}){
 const lines=String(log).split(/\r?\n/),primary=lines.find(l=>/ERROR:|(?:^|\s)(?:System\.)?(?:NotSupportedException|InvalidDataException):/i.test(l)&&!/ReadKey|ConsolePal/.test(l));
 const unsupported=/metadata[^\r\n]*(?:not a supported version|unsupported.*version)/i.test(log);
 const message=unsupported?`Il2CppDumper cannot read this game's metadata${version!==null?' (version '+version+')':''}. This is a reader compatibility error, not a download failure.`:primary?`Il2CppDumper failed: ${primary.trim().slice(0,500)}`:`Il2CppDumper did not produce Assembly-CSharp.dll${exitCode!==null?' (exit '+exitCode+')':''}. See the diagnostic log.`;
 return Object.assign(Error(message),{code:unsupported?'IL2CPP_UNSUPPORTED_METADATA':'IL2CPP_DUMPER_FAILED',detail:primary?.trim()||null,logFile,metadataVersion:version});
}
// Use an isolated copy so the user's tool config remains untouched.
function prepareTool(dumper,out){const dest=path.join(out,'tool');fs.mkdirSync(dest);let total=0,count=0;for(const e of fs.readdirSync(path.dirname(dumper),{withFileTypes:true})){if(!e.isFile()||!/[.](?:exe|dll|json|config|py)$/i.test(e.name))continue;const src=path.join(path.dirname(dumper),e.name),st=fs.statSync(src);total+=st.size;if(++count>128||total>128*1024*1024)throw Error('Il2CppDumper folder exceeds the isolated tool copy limit');fs.copyFileSync(src,path.join(dest,e.name));}const config=path.join(dest,'config.json');let cfg={};try{cfg=JSON.parse(fs.readFileSync(config,'utf8'))}catch{}fs.writeFileSync(config,JSON.stringify({...cfg,RequireAnyKey:false}));return path.join(dest,path.basename(dumper));}
async function runDumper(dumper,binary,metadata,{timeoutMs=180000}={}){
 const out=fs.mkdtempSync(path.join(os.tmpdir(),'cheesedigg-il2cpp-')),logFile=path.join(out,'dumper.log'),version=metadataVersion(metadata);const exe=prepareTool(dumper,out);
 return new Promise((resolve,reject)=>{let log='',settled=false,first='',tail='';
 const child=spawn(exe,[binary,metadata,out],{cwd:path.dirname(exe),windowsHide:true,stdio:['ignore','pipe','pipe']});
 const add=d=>{const t=String(d);first=(first+t).slice(0,16000);tail=(tail+t).slice(-16000);};
 const finish=(error,code)=>{if(settled)return;settled=true;clearTimeout(timer);log=first+(first===tail?'':'\n[latest output]\n'+tail);fs.writeFileSync(logFile,`Metadata version: ${version??'unknown'}\nExit: ${code??'unknown'}\n${log}`);if(error)return reject(Object.assign(error,{logFile}));const dir=path.join(out,'DummyDll'),dll=fs.existsSync(dir)?require('./unity-assemblies.cjs').primaryFile(dir):null;if(dll)resolve({dll,out,log});else reject(failure(log,{version,exitCode:code,logFile}));};
 const timer=setTimeout(()=>{child.kill();finish(Object.assign(Error('Il2CppDumper timed out and was stopped.'),{code:'IL2CPP_DUMPER_TIMEOUT'}));},timeoutMs);
 child.stdout.on('data',add);child.stderr.on('data',add);child.on('error',e=>finish(Object.assign(Error('Could not start Il2CppDumper: '+e.message),{code:'IL2CPP_DUMPER_START'})));child.on('close',code=>finish(null,code));
 });
}
module.exports={runDumper,metadataVersion,failure};
