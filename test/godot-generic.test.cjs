'use strict';
// Godot trainer: reads a Godot pack (global autoload scripts), builds cheats, adds/removes its override.cfg + script
// (keeping the game's own override.cfg), and talks to the in-game script over its token-protected local connection.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{EventEmitter}=require('node:events');const gd=require('../engine/godot-generic.cjs');
const pad=b=>Buffer.concat([b,Buffer.alloc((4-b.length%4)%4)]);const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b},u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b};
function ecfg(entries){const parts=[Buffer.from('ECFG'),u32(entries.length)];for(const [k,v] of entries){const kb=Buffer.from(k);const vb=Buffer.concat([u32(4),u32(Buffer.byteLength(v)),pad(Buffer.from(v))]);parts.push(u32(kb.length),kb,u32(vb.length),vb)}return Buffer.concat(parts)}
// Godot 4 packs (format 2, absolute file base) and Godot 3 packs (format 1, offsets from the start of the pack)
function pck(files,major=4){const names=Object.keys(files),g3=major===3;const head=g3?Buffer.concat([Buffer.from('GDPC'),u32(1),u32(3),u32(5),u32(0)]):Buffer.concat([Buffer.from('GDPC'),u32(2),u32(major),u32(3),u32(0),u32(0)]);
 let dirLen=4;for(const n of names)dirLen+=4+pad(Buffer.from('res://'+n)).length+(g3?32:36);const dataStart=head.length+(g3?0:8)+64+dirLen;let off=g3?dataStart:0;const dir=[u32(names.length)],data=[];
 for(const n of names){const nb=pad(Buffer.from('res://'+n));const b=Buffer.from(files[n]);dir.push(u32(nb.length),nb,u64(off),u64(b.length),Buffer.alloc(16));if(!g3)dir.push(u32(0));data.push(b);off+=b.length}
 return Buffer.concat([head,...(g3?[]:[u64(dataStart)]),Buffer.alloc(64),...dir,...data])}
const root=fs.mkdtempSync(path.join(os.tmpdir(),'cd-godot-'));
const script=`extends Node\nvar money = 250\nvar health: float = 100.0\n@export var max_stamina := 50\nvar player_name = "Bob"\nvar _secret = 5\nfunc _ready():\n\tvar local_gold = 3\n`;
fs.writeFileSync(path.join(root,'MyGame.exe'),Buffer.from('MZ fake'));fs.writeFileSync(path.join(root,'MyGame.pck'),pck({'project.binary':ecfg([['application/config/name','My Game'],['autoload/GameState','*res://scripts/game_state.gd']]),'scripts/game_state.gd':script}));
assert.equal(gd.gameExecutable(root),'MyGame.exe','program next to its .pck');
const read=gd.readGame(root,'MyGame.exe');assert.equal(read.major,4);assert.deepEqual(read.autoloads,{GameState:'res://scripts/game_state.gd'});
assert.deepEqual(read.vars.map(v=>v.name).sort(),['health','max_stamina','money'],'top-level numeric globals only (no locals, private or text)');
const opts=gd.optionsFor(read.vars);assert.equal(opts[0].id,'speed');const money=opts.find(o=>o.godot.cheat==='var:GameState.money');assert(money&&money.category==='Inventory'&&money.default===99999);
assert(opts.every(o=>gd.slotFor(o)),'every option is a valid trainer slot');assert.equal(gd.slotFor({id:'x',implementation:'godot-generic-v1',godot:{cheat:'var:GameState.money; os.execute()'}}),null,'only plain names');
// Embedded pack inside the program
const emb=fs.mkdtempSync(path.join(os.tmpdir(),'cd-godot-e-'));const p=pck({'project.binary':ecfg([['autoload/Stats','*res://stats.gd']]),'stats.gd':'var gold = 9\n'},3);fs.writeFileSync(path.join(emb,'Game.exe'),Buffer.concat([Buffer.from('MZ'+'x'.repeat(100)),p,u64(p.length),Buffer.from('GDPC')]));
assert.equal(gd.gameExecutable(emb),'Game.exe');const r3=gd.readGame(emb,'Game.exe');assert.equal(r3.major,3);assert.deepEqual(r3.vars.map(v=>v.name),['gold']);
// Scripts for both Godot versions
const b4=gd.bridge('tok',4567,4),b3=gd.bridge('tok',4567,3);assert(b4.includes('TCPServer.new()')&&b4.includes('JSON.parse_string')&&b4.includes('PROCESS_MODE_ALWAYS'));assert(b3.includes('TCP_Server.new()')&&b3.includes('parse_json')&&b3.includes('TYPE_REAL'));
for(const b of [b3,b4]){assert(b.includes('"127.0.0.1"')&&b.includes('const TOKEN = "tok"'));assert(!/^ +\S/m.test(b),'GDScript indented with tabs only');}
// override.cfg: the game's own settings are kept and restored
const inst=fs.mkdtempSync(path.join(os.tmpdir(),'cd-godot-i-'));fs.writeFileSync(path.join(inst,'override.cfg'),'[display]\nwindow/size/mode=3\n');
gd.placeBridge(inst,'t',1234,4);const cfg=fs.readFileSync(path.join(inst,'override.cfg'),'utf8');assert(cfg.includes('window/size/mode=3')&&cfg.includes('[autoload]\nCheeseDiggTrainer="*res://zz_cheesedigg.gd"'));assert(fs.existsSync(path.join(inst,gd.FILE)));
gd.removeBridge(inst);assert.equal(fs.readFileSync(path.join(inst,'override.cfg'),'utf8'),'[display]\nwindow/size/mode=3\n','original restored');assert(!fs.existsSync(path.join(inst,gd.FILE))&&!fs.existsSync(path.join(inst,gd.BACKUP)));
const inst2=fs.mkdtempSync(path.join(os.tmpdir(),'cd-godot-j-'));gd.placeBridge(inst2,'t',1,3);gd.removeBridge(inst2);assert(!fs.existsSync(path.join(inst2,'override.cfg')),'no leftover when the game had none');
// Adapter against a fake game that speaks the script's protocol
(async()=>{const game={GameState:{money:250,health:100},RunData:{players_data:[{gold:7,effects:{stat_max_hp:3}}]},'@player':{hp:30}},walk=(t,n)=>{const ps=t.split('.');let c=game[ps[0]];for(let i=1;i<n;i++)c=c?.[ps[i]];return c},speed={v:1};let token=null,spawned=0;
 const connectImpl=()=>{const s=new EventEmitter();s.setEncoding=()=>{};s.write=line=>{const req=JSON.parse(line);token=token||req.token;let out;
  if(req.token!==token)out={ok:false,error:'Not allowed'};else if(req.op==='status'){const values={};for(const t of req.targets){values[t]=walk(t,t.split('.').length)??null}out={ok:true,data:{values,speed:speed.v,player:true,paused:false,focused:true}}}
  else if(req.op==='set'){const ps=req.target.split('.');walk(req.target,ps.length-1)[ps[ps.length-1]]=req.value;out={ok:true,data:true}}else if(req.op==='speed'){speed.v=req.value;out={ok:true,data:true}}
  else if(req.op==='discover')out={ok:true,data:[{path:'GameState.money',value:250},{path:'@player.hp',value:30},{path:'GameState.bad name',value:1},{path:'Keys.gold_hash',value:1234567890},{path:'Keys.empty',value:3},{path:'Util.get_player_gold',value:4},{path:'Keys.GOLD_BIT',value:8},{path:'DebugService.starting_gold',value:5},{path:'ItemService.update_data_list.0.dlc_data.anvil_armor',value:2},{path:'ProgressData.settings.endless_score_storing',value:1},{path:'RunData.players_data.0.gold',value:7},{path:'RunData.players_data.0.effects.stat_max_hp',value:3},{path:'RunData.players_data.0.effects.987654',value:4,label:'stat_armor'}]};
  setImmediate(()=>s.emit('data',JSON.stringify(out)+'\n'))};s.end=()=>{};setImmediate(()=>s.emit('connect'));return s};
 const gi=fs.mkdtempSync(path.join(os.tmpdir(),'cd-godot-k-'));const exe=path.join(gi,'MyGame.exe');
 const a=gd.createGodotAdapter({label:'My Game',spawnProcess:()=>{spawned++;assert(fs.existsSync(path.join(gi,'override.cfg')),'files are in place when the game starts');return {unref(){}}},isRunning:async()=>false,getPort:async()=>5555,connectImpl});
 const def={name:'My Game',godot:{major:4},options:opts};const st=await a.handle('attach',gd.profileFor(def,{installed:true,executable:exe,install:gi}));
 assert.equal(spawned,1);assert(fs.existsSync(path.join(gi,'override.cfg'))&&fs.existsSync(path.join(gi,gd.FILE)),'trainer files stay so the game can be started any way');assert.equal(st.values[money.id],250);assert.equal(st.values.speed,1);assert(st.paused===false&&st.focused===true,'reports whether the game is paused / focused');
 const added=await a.handle('discover',{existing:opts});assert.deepEqual(added.map(o=>o.godot.cheat),['var:RunData.players_data.0.effects.stat_max_hp','var:RunData.players_data.0.gold','var:RunData.players_data.0.effects.987654','var:@player.hp'],'only new, real game values (hashes, ids, function-like names, constants, debug/settings data skipped; player run data first)');
 const armor=added.find(o=>o.godot.cheat.endsWith('.987654'));assert.equal(armor.name,'Armor','hash-keyed stats get their real name');
 const gold=added.find(o=>o.godot.cheat.endsWith('.gold'));assert.equal(gold.name,'Gold');await a.handle('control',{id:gold.id,enabled:true,value:999});assert.equal(game.RunData.players_data[0].gold,999,'nested values can be set');
 await a.handle('control',{id:money.id,enabled:true,value:99999});assert.equal(game.GameState.money,99999);await a.handle('control',{id:'speed',enabled:true,value:3});assert.equal(speed.v,3);
 await a.handle('control',{id:added.find(o=>o.godot.cheat==='var:@player.hp').id,enabled:true,value:500});assert.equal(game['@player'].hp,500);
 await a.handle('restore');assert.equal(game.GameState.money,250,'turning off puts the old value back');assert.equal(speed.v,1);assert.equal(game['@player'].hp,30);assert.equal(game.RunData.players_data[0].gold,7);
 await a.stop();assert(fs.existsSync(path.join(gi,gd.FILE)),'still there after the trainer turns off');
 // reconnecting later (game started from Steam) uses the same token and port and does not start the game again
 const a2=gd.createGodotAdapter({label:'My Game',spawnProcess:()=>{spawned++;return {unref(){}}},isRunning:async()=>true,getPort:async()=>9999,connectImpl});await a2.handle('attach',gd.profileFor(def,{installed:true,executable:exe,install:gi}));assert.equal(spawned,1,'connects to the running game without restarting it');await a2.stop();
 gd.removeBridge(gi);assert(!fs.existsSync(path.join(gi,gd.FILE))&&!fs.existsSync(path.join(gi,'override.cfg')),'deleting the build removes them');
 console.log('PASS Godot: reads packs (separate and inside the program), Godot 3 and 4 scripts, override.cfg kept and restored, live cheats + discovery');})().catch(e=>{console.error(e);process.exit(1)});
