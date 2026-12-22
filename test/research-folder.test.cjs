// Research a game folder: engine detection, Unity Mono scan, IL2CPP via Il2CppDumper (a stand-in dumper is
// used off Windows), and the clear message when the dumper is missing.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {detect,researchFolder}=require('../readers/research-folder.cjs');
const fixture=path.join(__dirname,'fixtures','unity-fixture.dll'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'cd-research-'));
const mono=path.join(tmp,'MonoGame'),il=path.join(tmp,'IlGame'),out=path.join(tmp,'out');
fs.mkdirSync(path.join(mono,'MonoGame_Data','Managed'),{recursive:true});fs.copyFileSync(fixture,path.join(mono,'MonoGame_Data','Managed','Assembly-CSharp.dll'));
fs.mkdirSync(path.join(il,'IlGame_Data','il2cpp_data','Metadata'),{recursive:true});fs.writeFileSync(path.join(il,'GameAssembly.dll'),'x');fs.writeFileSync(path.join(il,'IlGame_Data','il2cpp_data','Metadata','global-metadata.dat'),'x');
(async()=>{
 assert.equal(detect(mono).engine,'unity-mono');assert.equal(detect(il).engine,'unity-il2cpp');assert.equal(detect(tmp).engine,'unknown');
 const r=await researchFolder(mono,{outDir:out});assert.equal(r.engine,'unity-mono');assert.ok(r.drafts>=6&&fs.existsSync(r.saved));
 await assert.rejects(researchFolder(il,{outDir:out}),e=>e.code==='NEEDS_IL2CPPDUMPER');
 await assert.rejects(researchFolder(il,{outDir:out,dumper:path.join(tmp,'evil.exe')}),e=>e.code==='NEEDS_IL2CPPDUMPER','only a file named Il2CppDumper.exe is run');
 await assert.rejects(researchFolder(path.join(tmp,'nope'),{outDir:out}),/Folder not found/);
 if(process.platform!=='win32'){
  const fake=path.join(tmp,'Il2CppDumper.exe');fs.writeFileSync(fake,`#!/bin/sh\nmkdir -p "$3/DummyDll"; cp "${fixture}" "$3/DummyDll/Assembly-CSharp.dll"; echo "Press any key to exit..."; read x\n`,{mode:0o755});
  const d=await researchFolder(il,{outDir:out,dumper:fake});assert.equal(d.engine,'unity-il2cpp');assert.ok(d.candidates.some(c=>c.target.field==='flyCheatEnabled'));assert.match(d.message,/Il2CppDumper/);
 }
 console.log('PASS: research folder detection, Mono scan, IL2CPP through Il2CppDumper'+(process.platform==='win32'?' (dumper run skipped on Windows)':'')+', missing-dumper message, safe dumper name check.');
})().catch(e=>{console.error(e);process.exit(1)});
