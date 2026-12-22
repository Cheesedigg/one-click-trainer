// Unity research scanner on a small compiled test assembly (test/fixtures/unity-fixture.dll).
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {readAssembly}=require('../readers/unity-metadata.cjs'),{research,draftOptions}=require('../readers/unity-research.cjs');
const buf=fs.readFileSync(path.join(__dirname,'fixtures','unity-fixture.dll'));
const asm=readAssembly(buf);const player=asm.types.find(t=>t.name==='Player');
assert.equal(player.extends.name,'Living');assert.ok(player.fields.some(f=>f.name==='main'&&f.static&&f.type.name==='Player'));
const flags=asm.types.find(t=>t.name==='CheatFlags');assert.equal(flags.fields.find(f=>f.name==='NoOxygen').value,64);
const r=research(buf),find=(cls,field,mask)=>r.candidates.find(c=>c.target.class===cls&&c.target.field===field&&(mask==null||c.target.mask===mask));
assert.ok(find('Damage','instagib')?.target.static,'static cheat flag');
assert.deepEqual(find('Motor','flyCheatEnabled')?.target.via,['motor'],'reached through Player.main.motor');
assert.deepEqual(find('Health','invincible')?.target.via,['liveMixin'],'field declared on a base class (Living) is followed');
assert.equal(find('GameModes','currentCheats',64)?.kind,'flag','flag enum holder prefers the field named like cheats');
assert.equal(find('Motor','walkSpeed')?.kind,'multiplier');{const cap=find('Motor','maxWalkSpeedLimit');assert.ok(!cap||cap.score<find('Motor','walkSpeed').score,'a speed limit ranks below the speed itself')}
assert.equal(find('Wallet','gold')?.kind,'currency');assert.equal(find('Health','health')?.kind,'vital');
assert.deepEqual(r.consoleCommands.map(c=>c.command),['warp']);
assert.equal(require('../readers/unity-research.cjs').optionName('vital','Curr Health'),'Lock Health');assert.equal(require('../readers/unity-research.cjs').optionName('drain','Curr Rads'),'Keep Rads Low');
const drafts=draftOptions(r);assert.ok(drafts.length>=6&&drafts.every(d=>d.runtimeChecks.length===0&&d.verifications.length===0&&/Not tested yet/.test(d.description)),'drafts are never marked tested');

// Games that hide their state behind generic singletons (SRSingleton<T>, Singleton<T>), auto-properties and
// wrapped values (test/fixtures/unity-fixture-generic.dll, compiled from a small stand-in).
{const g=research(fs.readFileSync(path.join(__dirname,'fixtures','unity-fixture-generic.dll'))),at=(cls,field)=>g.candidates.find(c=>c.target.class===cls&&c.target.field===field);
 assert.deepEqual(g.anchors.map(a=>a.class).sort(),['GameManager','PlayerCharacterController','SceneContext','Shop'],'generic-base singletons, static getters and run-time player lookups are anchors');
 const health=at('PlayerModel','currHealth');assert.equal(health?.kind,'vital');assert.deepEqual(health.target.anchor,{class:'SceneContext',namespace:'',field:'Instance'});assert.deepEqual(health.target.via,['<PlayerState>k__BackingField','_model'],'followed through auto-properties');
 assert.equal(at('PlayerModel','currRads')?.kind,'drain','bad meters are kept low');assert.equal(at('PlayerModel','newbucks')?.kind,'currency');assert.equal(at('PlayerModel','maxHealth')?.kind,'multiplier');
 assert.equal(at('VacuumItem','MaxVacDist')?.kind,'multiplier');assert.equal(at('VacuumItem','ShootCooldown')?.kind,'reduce','cooldowns are reduced');
 assert.equal(at('TimeDirector','pauseWorldTime')?.kind,'toggle');assert.equal(at('TimeDirector','SecsPerGameDay')?.kind,'multiplier');assert.equal(at('GameManager','ImmediateUpgrades')?.kind,'toggle');
 const energy=g.candidates.find(c=>c.target.class==='UnitResource'&&c.name==='Current Energy');assert.equal(energy?.kind,'vital','a wrapped value is judged by its holder');assert.equal(energy.name,'Current Energy');
 const slot=at('AmmoSlot','_count');assert.equal(slot?.kind,'vital','counts in ammo slots are kept');assert.equal(slot.name,'Ammo Slot Count');assert.equal(slot.target.via.at(-1),'Slots[]','reached through every element of the array');
 assert.equal(at('AmmoSlot','MaxCount')?.kind,'multiplier');assert.equal(at('ItemStack','amount')?.target.via.at(-1),'Bag[]','and of a List<T>');assert.ok(!at('ItemStack','SpoilTimer'));
 const maxEnergy=at('ModifiableFloat','BaseValue');assert.equal(maxEnergy?.name,'Max Energy','a generic wrapper value gets its real type and its holder\'s name');assert.equal(maxEnergy.kind,'multiplier');assert.ok(!at('ModifiableFloat','CachedValue'),'cached copies are skipped');
 const pc=g.anchors.find(a=>a.class==='PlayerCharacterController');assert.equal(pc?.field,'<find>','player components without a singleton are found at run time');assert.ok(!g.anchors.some(a=>a.class==='EnemyCharacterController'),'only the player\'s');
 assert.equal(at('PlayerCharacterController','MaxJumpHeight')?.target.anchor.field,'<find>');assert.equal(energy.target.anchor.class,'SceneContext','a singleton path wins over a run-time lookup');assert.equal(g.candidates.find(c=>c.name==='Current Stamina')?.target.anchor.field,'<find>');
 for(const noise of [['HudFader','fadeSpeed'],['HudFader','maxAlpha'],['VacuumItem','_spinningIntensity'],['VacuumItem','_animActiveId'],['TimeDirector','_lastUpdateTime'],['PlayerModel','keys']])assert.ok(!at(...noise),'not a cheat: '+noise.join('.'));}
assert.throws(()=>readAssembly(Buffer.from('not a dll')),/Not a Windows executable/);
console.log('PASS: Unity metadata reader (types, base classes, generic bases, enum values) and research scanner (generic singletons, auto-properties, wrapped values, word rules with noise filtering, static flags, anchored paths, inherited fields, cheat-flag enums, speed/currency/vitals, console commands, untested drafts).');
