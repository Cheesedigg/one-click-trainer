'use strict';
// Godot trainer (adapter "godot-generic"). Godot reads an "override.cfg" file next to the game's program at start-up.
// Before starting the game, CheeseDigg puts two small files there: override.cfg (adds one autoload) and
// zz_cheesedigg.gd (the autoload script). The script opens a local-only connection protected by a secret token and
// runs a fixed set of commands on the game's main thread: read/set numeric script variables of the game's global
// (autoload) nodes and of its "player" node, and the game speed. Both files stay while the player has this build, so the game can be started
// any way; they are removed (and any original override.cfg restored) when the build is deleted. Saves and the game's own files are never changed.
const {spawn,execFile}=require('node:child_process'),path=require('node:path'),fs=require('node:fs'),net=require('node:net'),crypto=require('node:crypto');
const OPT=/^[a-z0-9][a-z0-9-]{0,63}$/,IDENT=/^[A-Za-z_][A-Za-z0-9_]{0,60}$/,VAR=/^var:(@player|[A-Za-z_][A-Za-z0-9_]{0,60})((?:\.[A-Za-z0-9_]{1,60}){1,5})$/,SEG=/^[A-Za-z0-9_]{1,60}$/;
const {cleanPos}=require('./teleport.cjs');
const FILE='zz_cheesedigg.gd',CFG='override.cfg',BACKUP='override.cfg.cheesedigg-backup',KEY='CheeseDiggTrainer';
const FIXED={speed:{name:'Game Speed',category:'World',type:'number',min:0.1,max:10,step:0.1,default:2,description:'Speeds the whole game up or slows it down (1 = normal speed).'}};
const MONEY=/money|gold|cash|coin|credit|dollar|gem|wallet|funds|currency|bank|savings|silver|crystal|soul|scrap|token/i;
const STAT=/health|hp|stamina|energy|mana|mp|ammo|bullet|xp|exp|level|lives|life|score|points?|strength|speed|jump|damage|attack|defen[cs]e|armou?r|oxygen|hunger|thirst|food|water|fuel|wood|stone|ore|iron|seeds?|potion|key|bomb|arrow|skill|karma|reputation|luck|max_?\w+/i;
const RESERVED=/^(name|owner|process_mode|pause_mode|position|rotation|scale|transform|visible|modulate|z_index|global_\w+|editor_\w+|script|filename|scene_file_path|unique_name_in_owner|_.*)$/i;
function slotFor(o){if(!o||o.implementation!=='godot-generic-v1'||!OPT.test(o.id||''))return null;const c=String(o.godot?.cheat||'');if(FIXED[c])return {id:o.id,cheat:c};const v=VAR.exec(c);if(v&&!RESERVED.test(v[2].split('.').pop()))return {id:o.id,cheat:c};return null}
const friendly=n=>n.replace(/_+/g,' ').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/\b\w/g,c=>c.toUpperCase()).trim();
// Names are matched word by word (snake_case / camelCase split): "empty" does not match "mp".
// Technical values are skipped: hashes, ids, colours, bit flags, indexes, icons and function-like names.
const WORDS='money|gold|cash|coins?|credits?|dollars?|gems?|wallet|funds|currency|silver|crystals?|souls?|scrap|tokens?|materials?|health|hp|stamina|energy|mana|mp|ammo|bullets?|xp|exp|experience|level|lives|life|score|points?|strength|speed|damage|dmg|attack|defen[cs]e|armou?r|oxygen|hunger|thirst|food|water|fuel|wood|stone|ore|iron|seeds?|potions?|bombs?|arrows?|skill|karma|reputation|luck|lifesteal|regen|regeneration|crit|dodge|harvesting';
const WORD_RE=new RegExp('(^|_)('+WORDS+')(_|$|\\d)','i'),BAD_RE=/(^|_)(last|wave|enemy|enemies|type|duration|next|tick|deny|denied|obtained|species|lost|spent|total|earned|accumulated|hash|id|ids|uid|color|colour|bit|bits|index|idx|icon|key|keys|path|scene|signal|timer|tween|anim\w*|version|seed|count|spread|randomization|variance|offset|jitter)(_|$)|^(get|set|add|remove|is|has|can|on|init|update|reset|compile|empty)(_|$)/i;
// Global nodes and data that are settings, debug or engine plumbing, not the player's game state
const BAD_NODE=/^(TempStats|LinkedStats|Debug\w*|ModLoader\w*|Mod\w*Loader|Keys|Utils|Util|Steam\w*|Platform\w*|Analytics\w*|Translation\w*|Input\w*|Sound\w*|Music\w*|Audio\w*|Coop\w*|Achievement\w*|ChallengeService|Log\w*)$/i,BAD_SEG=/^(dummy\w*|\w*_end_of_wave|\w*_last_wave|\w*_each_wave|total_\w+|\w*_refs?|\w*saved\w*|start_\w*_state|last_\w+|settings|options|\w*_options|config\w*|default_\w+|dlc_data|update_data_list|debug\w*|log\w*|stats_history|history|achievements?|challenges?|unlocks?|rumou?rs?|current_rumou?rs|quests?|bestiary|codex|enemies|enemy\w*)$/i;
const score=parts=>{const p=parts.join('.').toLowerCase();let n=0;if(/player|@player/.test(p))n+=4;if(/run/.test(p))n+=2;if(/effects?\./.test(p))n+=2;const last=parts[parts.length-1];if(MONEY.test(last))n+=3;if(/health|hp|life|lives/i.test(last))n+=2;if(/accessibility/.test(p))n-=1;if(/progress|data\./.test(p)&&!/player|run/.test(p))n-=3;return n};
const snake=n=>String(n).replace(/([a-z0-9])([A-Z])/g,'$1_$2').toLowerCase();
const wanted=n=>{const w=snake(n);return WORD_RE.test(w)&&!BAD_RE.test(w)&&!RESERVED.test(n)&&!/^[A-Z0-9_]+$/.test(n)};

// ---- Reading the game (PCK file next to the program, or packed inside the program) ----
const u64=(b,o=0)=>Number(b.readBigUInt64LE(o));
function openFile(file){const fd=fs.openSync(file,'r'),size=fs.fstatSync(fd).size;return {size,read(pos,len){const b=Buffer.alloc(len);if(len)fs.readSync(fd,b,0,len,pos);return b},close(){fs.closeSync(fd)}}}
function embeddedStart(r){if(r.size<16)return null;const t=r.read(r.size-12,12);if(t.toString('ascii',8,12)!=='GDPC')return null;const len=u64(t,0),start=r.size-12-len;if(start<0)return null;return r.read(start,4).toString('ascii')==='GDPC'?start:null}
// Lists the files in a Godot pack: {major, encrypted, files: Map(name -> read())}
function readPack(file){const r=openFile(file);try{let start=r.read(0,4).toString('ascii')==='GDPC'?0:embeddedStart(r);if(start===null)throw Error('This is not a Godot pack');
  const h=r.read(start,20),format=h.readUInt32LE(4),major=h.readUInt32LE(8),out={major,format,encrypted:false,files:new Map()};if(![1,2,3].includes(format))return {...out,unsupported:true};
  let pos=start+20,base=0;if(format>=2){const x=r.read(pos,12),flags=x.readUInt32LE();base=u64(x,4);pos+=12;if(flags&1)return {...out,encrypted:true};if(format>=3||(flags&2))base+=start;if(format>=3){if(flags&4)return {...out,unsupported:true};pos=start+u64(r.read(pos,8))}else pos+=64}else{base=start;pos+=64}// Godot 3: file offsets count from the start of the pack
 
  const count=r.read(pos,4).readUInt32LE();pos+=4;if(count>200000)throw Error('Unreadable Godot pack');
  for(let i=0;i<count;i++){const len=r.read(pos,4).readUInt32LE();pos+=4;if(len>4096)throw Error('Unreadable Godot pack');const name=r.read(pos,len).toString('utf8').replace(/\0+$/,'');pos+=len;const dd=r.read(pos,format>=2?36:32),offset=base+u64(dd),size=u64(dd,8),flags=format>=2?dd.readUInt32LE(32):0;pos+=dd.length;
   if(flags&1){out.encrypted=true;continue}if(size<=8*1024*1024&&offset+size<=r.size)out.files.set(name.replace(/^res:\/\//,''),{offset,size})}
  const files=new Map();for(const [n,e] of out.files)files.set(n,()=>{const rr=openFile(file);try{return rr.read(e.offset,e.size)}finally{rr.close()}});out.files=files;return out}finally{r.close()}}
// project.binary: binary project settings. Returns the autoloads {Name: 'res://path'}.
function autoloadsFrom(buf){const out={};if(!buf||buf.toString('ascii',0,4)!=='ECFG')return out;let p=8;const count=buf.readUInt32LE(4);
 for(let i=0;i<count&&p+8<=buf.length;i++){const kl=buf.readUInt32LE(p);p+=4;const key=buf.toString('utf8',p,p+kl);p+=kl;const vl=buf.readUInt32LE(p);p+=4;const v=buf.subarray(p,p+vl);p+=vl;
  const m=/^autoload\/([A-Za-z_][A-Za-z0-9_]{0,60})$/.exec(key);if(m&&v.length>=8&&(v.readUInt32LE(0)&0xffff)===4){const sl=v.readUInt32LE(4),s=v.toString('utf8',8,8+sl).replace(/^\*/,'');if(/^res:\/\//.test(s))out[m[1]]=s}}return out}
// Godot 3 compiled scripts (.gdc): the identifier table (names are stored XOR 0xb6)
function gdcIdentifiers(buf){const out=[];try{if(buf.toString('ascii',0,4)!=='GDSC')return out;const ver=buf.readUInt32LE(4);if(ver>13)return out;let p=8;const n=buf.readUInt32LE(p);p+=16;if(ver>=13)p+=0;
  for(let i=0;i<Math.min(n,20000)&&p+4<=buf.length;i++){const len=buf.readUInt32LE(p);p+=4;if(len>4096)break;const raw=Buffer.from(buf.subarray(p,p+len)).map(b=>b^0xb6);p+=len;const s=raw.toString('utf8').replace(/\0+$/,'');if(IDENT.test(s))out.push(s)}}catch{}return out}
// Top-level numeric variables in a readable script
function textVariables(src){const out=[];for(const m of String(src).matchAll(/^(?:@export(?:_[a-z_]+)?(?:\([^)]*\))?\s+|export(?:\([^)]*\))?\s+|@onready\s+|onready\s+)*var\s+([A-Za-z_][A-Za-z0-9_]{0,60})\s*(?::\s*(int|float)\s*)?(?::?=\s*(-?\d+(?:\.\d+)?)\b)?/gm)){const numeric=!!m[2]||m[3]!==undefined;if((numeric||wanted(m[1]))&&!RESERVED.test(m[1]))out.push({name:m[1],initial:m[3]!==undefined?Number(m[3]):null,numeric})}return out}
function gameExecutable(install){let names=[];try{names=fs.readdirSync(install)}catch{return null}const exes=names.filter(n=>/\.exe$/i.test(n)&&!/\.console\.exe$/i.test(n)&&!/^(unins\d*|crashpad_handler|UnityCrashHandler|steamerrorreporter)/i.test(n));
 const packs=new Set(names.filter(n=>/\.pck$/i.test(n)).map(n=>n.slice(0,-4).toLowerCase()));const byPack=exes.find(e=>packs.has(e.slice(0,-4).toLowerCase()));if(byPack)return byPack;
 for(const e of exes){try{const r=openFile(path.join(install,e));try{if(embeddedStart(r)!==null)return e}finally{r.close()}}catch{}}return exes.length===1&&packs.size===1?exes[0]:null}
function packFor(install,exe){const pck=path.join(install,exe.replace(/\.exe$/i,'.pck'));if(fs.existsSync(pck))return pck;let names=[];try{names=fs.readdirSync(install)}catch{}const one=names.filter(n=>/\.pck$/i.test(n));return one.length===1?path.join(install,one[0]):path.join(install,exe)}
// What the builder needs: Godot version and the global variables it could read
function readGame(install,exe){const pack=readPack(packFor(install,exe));const result={major:pack.major,encrypted:!!pack.encrypted,autoloads:{},vars:[]};if(pack.encrypted||pack.unsupported)return result;
 const get=n=>{const f=pack.files.get(n);try{return f?f():null}catch{return null}};result.autoloads=autoloadsFrom(get('project.binary'));
 const seen=new Set();for(const [node,res] of Object.entries(result.autoloads)){let rel=res.replace(/^res:\/\//,'');if(!/\.gd$/i.test(rel))continue;
  let vars=[];const text=get(rel);if(text&&!/^GDSC/.test(text.toString('latin1',0,4)))vars=textVariables(text.toString('utf8'));
  else{const remap=get(rel+'.remap');const target=remap&&/path="res:\/\/([^"]+)"/.exec(remap.toString('utf8'))?.[1];/* compiled (.gdc): its identifier list mixes variables, functions and constants, so the cheats come from the live scan in the game instead */void target}
  for(const v of vars){const k=node+'.'+v.name;if(!seen.has(k)){seen.add(k);result.vars.push({node,...v})}}}
 result.vars.sort((a,b)=>(MONEY.test(b.name)-MONEY.test(a.name))||(b.numeric-a.numeric));result.vars=result.vars.slice(0,40);return result}
// Readable names from the value's place in the game: "@player.current_stats.health" -> "Player Current Health",
// "@player.max_stats.health" -> "Player Max Health", "RunData.players_data.0.gold" -> "Gold".
const PARENT={current_stats:'Current',max_stats:'Max',stats:'Base',base_stats:'Base',bonus_stats:'Bonus'},GENERIC_PARENT=/^(data|players?_data|run_data|state|run_state|game_state|save|save_data|vars?|values?|inventory)$/i;
function labelFor(node,path){const segs=String(path).split('.').filter(x=>!/^\d+$/.test(x)),leaf=segs[segs.length-1]||'',parent=segs.length>1?segs[segs.length-2]:'';
 const parts=[];if(node==='@player')parts.push('Player');if(/weapon/i.test(segs.slice(0,-1).join('.')))parts.push('Weapon');
 if(parent&&!GENERIC_PARENT.test(parent)&&!/weapon/i.test(parent))parts.push(PARENT[parent.toLowerCase()]||friendly(parent));parts.push(friendly(leaf));return parts.join(' ').replace(/\s+/g,' ').trim()}
// Sensible limits around the game's own value: huge numbers break games (speed 99999 = teleporting).
// Money: 0..99,999,999. Other values: 0 up to 5x the normal value (or 1,000 if unknown); suggested value 2x normal.
// Basic stats (health, armor, damage...) can go high; movement stays near normal so the player runs instead of teleporting
const BIG=/(health|hp|armou?r|damage|dmg|defen[cs]e|shield|mana|stamina|strength|luck|harvest|regen|lifesteal|life_steal|crit|attack_speed|level|xp|experience|power|attack)/i,MOVE=/(speed|velocity|accel|jump|gravity|move|dash|knockback)/i;
// Values the game recalculates or only keeps as a record: changing them does nothing
const LEAF_BAD=/(_end_of_wave|_last_wave|_each_wave|^total_\w+|^decaying_\w+|_gained_this_wave|^old_\w+)$/i;
// One cheat per stat: a game often keeps base, max and current copies of the same value (only the current one matters),
// and when it has a real stat table (stat_armor, stat_max_hp...) the player's copies are rebuilt from it
const STAT_BOX=/^(stats|base_stats|max_stats|current_stats|live_stats)$/i,BOX_RANK={current_stats:0,live_stats:0,max_stats:1,stats:2,base_stats:2};
const FROM_TABLE={armor:'armor',armour:'armor',dodge:'dodge',speed:'speed',damage:'percent_damage',max_health:'max_hp',health:null};
function dedupeStats(list){const table=new Set(list.filter(v=>v.label&&/^stat_/i.test(v.label)).map(v=>v.label.slice(5).toLowerCase()));const best=new Map(),drop=new Set();
 list.forEach((v,i)=>{const segs=v.path.split('.'),box=segs.length>=2?segs[segs.length-2]:'';if(!STAT_BOX.test(box))return;const leaf=segs[segs.length-1].toLowerCase(),key=v.node+'|'+segs.slice(0,-2).join('.')+'|'+leaf;
  // copies the game rebuilds from its stat table
  if(table.size&&segs.length===2&&leaf in FROM_TABLE){const t=FROM_TABLE[leaf];if(t===null?box.toLowerCase()!=='current_stats'&&box.toLowerCase()!=='live_stats':table.has(t)){drop.add(i);return}}
  const r=BOX_RANK[box.toLowerCase()]??3,b=best.get(key);if(!b||r<b.r){if(b)drop.add(b.i);best.set(key,{i,r})}else drop.add(i)});
 for(const i of [...drop].sort((a,b)=>b-a))list.splice(i,1);return list}
// Clean a whole build: drops repeated copies and recalculated values (used after new values are found)
function pruneOptions(options){const vars=[];options.forEach((o,i)=>{const m=/^var:(@player|[A-Za-z_]\w*)\.(.+)$/.exec(o?.godot?.cheat||'');if(m)vars.push({node:m[1],path:m[2],label:o.godot.label,i})});
 const keep=new Set(dedupeStats(vars.slice()).map(v=>v.i));return options.filter((o,i)=>{const v=vars.find(x=>x.i===i);if(!v)return true;if(!keep.has(i))return false;const leaf=v.label||v.path.split('.').pop();return !LEAF_BAD.test(leaf)})}
function rangeFor(money,initial,leaf){if(money)return {min:0,max:99999999,step:1,default:99999};const n=Number(initial),base=Number.isFinite(n)?Math.abs(n):0,whole=!Number.isFinite(n)||Number.isInteger(n),k=String(leaf||'').replace(/([a-z0-9])([A-Z])/g,'$1_$2'),big=BIG.test(k)&&!(MOVE.test(k)&&!/attack_speed/i.test(k));
 const max=big?Math.max(99999,Math.ceil(base*5)):base>=1?Math.max(Math.ceil(base*5),10):base>0?Math.max(Math.round(base*5*100)/100,1):1000,def=base>0?(whole?Math.max(1,Math.round(base*2)):Math.round(base*2*100)/100):10;return {min:0,max,step:whole?1:0.01,default:Math.min(def,max),normal:Number.isFinite(n)?n:undefined}}
const STAT_NAMES={max_hp:'Max HP',hp_regeneration:'HP Regeneration',percent_damage:'Damage %',melee_damage:'Melee Damage',ranged_damage:'Ranged Damage',elemental_damage:'Elemental Damage',attack_speed:'Attack Speed',crit_chance:'Crit Chance',lifesteal:'Life Steal',double_lifesteal_bonus:'Double Life Steal Bonus'};
function statName(k){const b=String(k).replace(/^stat_/i,'').toLowerCase();return STAT_NAMES[b]||b.split('_').filter(Boolean).map(w=>w==='hp'?'HP':w==='xp'?'XP':w[0].toUpperCase()+w.slice(1)).join(' ')}
function optionFor(node,name,initial,seen,path,names,keyLabel){path=path||name;let label=keyLabel?statName(keyLabel):labelFor(node,path);if(names){let n=label,k=2;while(names.has(n))n=label+' ('+(k++)+')';names.add(n);label=n}
 let id=('set-'+(node==='@player'?'player-':node.toLowerCase()+'-')+String(path).toLowerCase().replace(/[^a-z0-9]+/g,'-')).replace(/-+$/,'').slice(0,60);while(seen.has(id))id=id.slice(0,56)+'-'+seen.size;seen.add(id);const leaf=keyLabel||String(path).split('.').pop(),money=MONEY.test(leaf);
 return {id,name:label,category:money?'Inventory':/(^|\.)(stats|base_stats|max_stats)\.[^.]+$/.test(path)?'Base & max values':node==='@player'?'Player':'Game',type:'number',...rangeFor(money,initial,leaf),description:'Sets “'+String(path).replace(/\.\d+\./g,'.')+'” in the game'+(node==='@player'?'’s player':' (global “'+node+'”)')+'.',implementation:'godot-generic-v1',godot:keyLabel?{cheat:'var:'+node+'.'+path,label:keyLabel}:{cheat:'var:'+node+'.'+path},allowUntested:true}}
// One cheat from an AI pick (name, category and description written by the AI)
function aiOption(c,pick,seen,names){const o=optionFor(c.node,c.label||String(c.path).split('.').pop(),c.value,seen,c.path,names,c.label);const n=String(pick.name||'').replace(/[\u0000-\u001f<>]/g,'').trim().slice(0,40);if(n&&!names.has(n)){names.delete(o.name);o.name=n;names.add(n)}return {...o,category:['Player','Movement','Inventory','World','Combat'].includes(pick.category)?pick.category:o.category,description:String(pick.description||o.description).slice(0,160),aiPicked:true}}
function optionsFor(vars,existing=[]){const opts=existing.length?[]:Object.entries(FIXED).map(([id,c])=>({id,...c,implementation:'godot-generic-v1',godot:{cheat:id},allowUntested:true}));const seen=new Set([...existing,...opts].map(o=>o.id)),have=new Set(existing.map(o=>o.godot?.cheat)),names=new Set([...existing,...opts].map(o=>o.name));
 for(const v of vars){const rest=v.path||v.name,cheat='var:'+v.node+'.'+rest;if(have.has(cheat)||!VAR.test(cheat)||!(v.node==='@player'||IDENT.test(v.node)))continue;have.add(cheat);opts.push(optionFor(v.node,v.label||rest.split('.').pop(),v.initial,seen,v.path,names,v.label))}return opts}
function profileFor(definition,installed){if(!installed?.installed||!installed.executable)throw Error('Install the game before turning on its trainer.');const slots=(definition.options||[]).map(slotFor).filter(Boolean).slice(0,96);if(!slots.length)throw Error('This game has no cheats the trainer can run yet.');return {executable:installed.executable,install:installed.install||path.dirname(installed.executable),name:String(definition.name||'the game').slice(0,120),slots,major:Number(definition.godot?.major)===3?3:4}}

// ---- The autoload script (one for Godot 4, one for Godot 3) ----
const PATTERN=(MONEY.source+'|'+STAT.source);
function bridge(token,port,major){const g4=major!==3;return `# CheeseDigg trainer connection (local only, needs a secret token). Stays while you have a CheeseDigg build for this game and is removed when you delete that build. Safe to delete.
extends Node
const TOKEN = "${token}"
const PORT = ${Number(port)}
var _srv = ${g4?'TCPServer.new()':'TCP_Server.new()'}
var _peers = []
var _we_paused = false
var _pause_until = 0
var _re = RegEx.new()
var _bad = RegEx.new()
var _camel = RegEx.new()
var _seg = RegEx.new()
var _hashnames = {}
func _ready():
	${g4?'process_mode = Node.PROCESS_MODE_ALWAYS':'pause_mode = Node.PAUSE_MODE_PROCESS'}
	_re.compile("${WORD_RE.source.replace(/\\/g,'\\\\').replace(/"/g,'\\"')}")
	_bad.compile("${BAD_RE.source.replace(/\\/g,'\\\\').replace(/"/g,'\\"')}")
	_camel.compile("([a-z0-9])([A-Z])")
	_seg.compile("^[A-Za-z0-9_]{1,60}$")
	_srv.listen(PORT, "127.0.0.1")
func _num(v):
	return typeof(v) == TYPE_INT or typeof(v) == ${g4?'TYPE_FLOAT':'TYPE_REAL'}
func _node(n):
	if n == "@player":
		for g in ["player", "Player", "players"]:
			var list = get_tree().get_nodes_in_group(g)
			if list.size() > 0:
				return list[0]
		var cs = get_tree().current_scene
		if cs != null:
			var f = cs.${g4?'find_child':'find_node'}("*Player*", true, false)
			if f != null and f.get_script() != null:
				return f
		return null
	if not has_node("/root/" + n):
		return null
	return get_node("/root/" + n)
func _isint(x):
	return ${g4?'x.is_valid_int()':'x.is_valid_integer()'}
func _child(cur, seg):
	if cur == null:
		return null
	var t = typeof(cur)
	if t == TYPE_ARRAY:
		if not _isint(seg):
			return null
		var i = int(seg)
		return cur[i] if i >= 0 and i < cur.size() else null
	if t == TYPE_DICTIONARY:
		if cur.has(seg):
			return cur[seg]
		if _isint(seg) and cur.has(int(seg)):
			return cur[int(seg)]
		return null
	if t == TYPE_OBJECT and is_instance_valid(cur):
		return cur.get(seg)
	return null
func _walk(parts, n):
	var cur = _node(parts[0])
	for i in range(1, n):
		cur = _child(cur, parts[i])
		if cur == null:
			return null
	return cur
func _read(t):
	var parts = t.split(".")
	if parts.size() < 2 or parts.size() > 6:
		return null
	var v = _walk(parts, parts.size())
	return v if _num(v) else null
var _log_lines = 0
func _log(msg):
	# A short record of what the trainer changed, kept next to the game and replaced every time the game starts (helps fix cheats that don't stick)
	if _log_lines > 300:
		return
	var p = OS.get_executable_path().get_base_dir() + "/zz_cheesedigg.log"
	var line = str(${g4?'Time.get_ticks_msec()':'OS.get_ticks_msec()'}) + " " + str(msg)
${g4?`	var f = FileAccess.open(p, FileAccess.WRITE if _log_lines == 0 or not FileAccess.file_exists(p) else FileAccess.READ_WRITE)
	if f == null:
		return
	f.seek_end()
	f.store_line(line)
	f.close()`:`	var f = File.new()
	if f.open(p, File.WRITE if _log_lines == 0 or not f.file_exists(p) else File.READ_WRITE) != OK:
		return
	f.seek_end()
	f.store_line(line)
	f.close()`}
	_log_lines += 1
func _write(t, value):
	var parts = t.split(".")
	if parts.size() < 2 or parts.size() > 6:
		return false
	var parent${g4?': Variant':''} = _walk(parts, parts.size() - 1)
	var key = parts[parts.size() - 1]
	var old = _child(parent, key)
	if not _num(old):
		return false
	var v = int(value) if typeof(old) == TYPE_INT else float(value)
	var pt = typeof(parent)
	if pt == TYPE_ARRAY:
		parent[int(key)] = v
	elif pt == TYPE_DICTIONARY:
		if parent.has(key):
			parent[key] = v
		else:
			parent[int(key)] = v
	else:
		parent.set(key, v)
	_notify(parts, parent, key, v)
	_log("set " + t + " " + str(old) + " -> " + str(v) + " now " + str(_child(parent, key)))
	return true
func _notify(parts, parent, key, v):
	var idx = 0
	for p in parts:
		if _isint(p):
			idx = int(p)
	var targets = [_node(parts[0])]
	if typeof(parent) == TYPE_OBJECT and is_instance_valid(parent) and not targets.has(parent):
		targets.append(parent)
	for t in targets:
		if t == null or not is_instance_valid(t):
			continue
		for sname in [key + "_changed", key + "_updated"]:
			if not t.has_signal(sname):
				continue
			var n = -1
			for sg in t.get_signal_list():
				if str(sg.name) == sname:
					n = sg.args.size()
			if n == 0:
				t.emit_signal(sname)
			elif n == 1:
				t.emit_signal(sname, v)
			elif n == 2:
				for sg in t.get_signal_list():
					if str(sg.name) == sname and sg.args.size() == 2 and str(sg.args[1].name).to_lower().find("index") >= 0:
						t.emit_signal(sname, v, idx)
			elif n == 3 and t is Node:
				# e.g. health_updated(unit, current_health, max_health)
				for sg in t.get_signal_list():
					if str(sg.name) == sname and sg.args.size() == 3:
						var a0 = str(sg.args[0].name).to_lower()
						if a0.find("unit") >= 0 or a0.find("node") >= 0 or a0.find("entity") >= 0 or a0.find("player") >= 0 or a0.find("owner") >= 0 or a0.find("source") >= 0:
							t.emit_signal(sname, t, _cur(t, key, v), _max(t, key, v))
	# A value kept in global game data: ask the player to recalculate its stats, like the game does after buying an item
	if str(parts[0]) != "@player":
		_recalc(_node("@player"))
func _cur(t, key, v):
	var cs = t.get("current_stats")
	if typeof(cs) == TYPE_OBJECT and cs != null:
		var c = cs.get(key)
		if c != null and _num(c):
			return c
	return v
func _max(t, key, v):
	var ms = t.get("max_stats")
	if typeof(ms) == TYPE_OBJECT and ms != null:
		var m = ms.get(key)
		if m != null and _num(m):
			return max(m, v)
	var m2 = t.get("max_" + key)
	if m2 != null and _num(m2):
		return max(m2, v)
	return v
var _recalc_re = null
var _cache_re = null
func _recalc(t):
	if t == null or not is_instance_valid(t):
		_log("recalc: no player found")
		return
	if _recalc_re == null:
		_recalc_re = RegEx.new()
		_recalc_re.compile("^(update|refresh|recalculate|recompute|recalc)_([A-Za-z0-9_]*_)?stats$")
		_cache_re = RegEx.new()
		_cache_re.compile("^(reset|clear|invalidate)_([A-Za-z0-9_]*_)?stats?_caches?$")
	# Games often keep a cache of computed stats: clear it first so the new value is used
	for c in get_tree().get_root().get_children():
		if c == self or c.get_script() == null:
			continue
		for m in c.get_method_list():
			if _cache_re.search(str(m.name)) != null and m.args.size() == m.default_args.size():
				_log("clear " + str(c.name) + "." + str(m.name))
				c.call(str(m.name))
	for m in t.get_method_list():
		var mn = str(m.name)
		if _recalc_re.search(mn) == null:
			continue
		var need = m.args.size() - m.default_args.size()
		if need == 0:
			_log("recalc " + str(t.name) + "." + mn)
			t.call(mn)
			return
	_log("recalc: nothing to call on " + str(t.name))
func _pos():
	# Teleport: where the player is now, and which scene (level) that is
	var who = _node("@player")
	if who == null or not is_instance_valid(who):
		return null
	var gp = who.get("global_position")
	var cs = get_tree().current_scene
	var scene = ""
	if cs != null:
		scene = str(cs.${g4?'scene_file_path':'filename'})
	if typeof(gp) == TYPE_VECTOR2:
		return {"x": gp.x, "y": gp.y, "z": 0, "dims": 2, "scene": scene}
	if typeof(gp) == TYPE_VECTOR3:
		return {"x": gp.x, "y": gp.y, "z": gp.z, "dims": 3, "scene": scene}
	return null
var _all = false
func _wanted(n):
	var w = _camel.sub(n, "$1_$2", true).to_lower()
	if _all:
		return _bad.search(w) == null
	return _re.search(w) != null and _bad.search(w) == null
func _scan(cur, path, depth, out):
	if cur == null or out.size() >= 400:
		return
	var t = typeof(cur)
	if t == TYPE_DICTIONARY:
		var k = 0
		for key in cur.keys():
			k += 1
			if k > 500 or out.size() >= 400:
				return
			var ks = str(key)
			if _seg.search(ks) == null:
				continue
			var v = cur[key]
			var label = ks
			if typeof(key) == TYPE_INT and _hashnames.has(key):
				label = _hashnames[key]
			if _num(v) and _wanted(label):
				out.append({"path": path + "." + ks, "value": v, "label": label})
		return
	if t == TYPE_ARRAY:
		if cur.size() > 0 and cur.size() <= 8 and depth < 3:
			_scan(cur[0], path + ".0", depth + 1, out)
		return
	if t != TYPE_OBJECT or not is_instance_valid(cur) or cur.get_script() == null:
		return
	for p in cur.get_property_list():
		if out.size() >= 400:
			return
		if not (p.usage & PROPERTY_USAGE_SCRIPT_VARIABLE):
			continue
		var n = str(p.name)
		if n.begins_with("_") or _seg.search(n) == null:
			continue
		var v = cur.get(n)
		if _num(v):
			if _wanted(n):
				out.append({"path": path + "." + n, "value": v})
		elif depth < 3:
			var vt = typeof(v)
			if vt == TYPE_DICTIONARY or vt == TYPE_ARRAY or (vt == TYPE_OBJECT and is_instance_valid(v) and not (v is Node)):
				_scan(v, path + "." + n, depth + 1, out)
func _handle(line):
	var req = ${g4?'JSON.parse_string(line)':'parse_json(line)'}
	if typeof(req) != TYPE_DICTIONARY or req.get("token", "") != TOKEN:
		return {"ok": false, "error": "Not allowed"}
	var op = req.get("op", "")
	if op == "status":
		var vals = {}
		for t in req.get("targets", []):
			vals[t] = _read(str(t))
		return {"ok": true, "data": {"values": vals, "speed": Engine.time_scale, "player": _node("@player") != null, "pid": OS.get_process_id(), "paused": get_tree().paused, "focused": ${g4?'DisplayServer.window_is_focused()':'OS.is_window_focused()'}}}
	if op == "set":
		if not _write(str(req.get("target", "")), float(req.get("value", 0))):
			return {"ok": false, "error": "This value isn't in the game right now. Load into your save first."}
		return {"ok": true, "data": true}
	if op == "speed":
		Engine.time_scale = clamp(float(req.get("value", 1)), 0.05, 20.0)
		return {"ok": true, "data": true}
	if op == "pause":
		if req.get("on", false) == true:
			if not get_tree().paused:
				get_tree().paused = true
				_we_paused = true
			if _we_paused:
				_pause_until = ${g4?'Time.get_ticks_msec()':'OS.get_ticks_msec()'} + 5000
		elif _we_paused:
			get_tree().paused = false
			_we_paused = false
		return {"ok": true, "data": {"paused": get_tree().paused, "ours": _we_paused}}
	if op == "pos":
		var pp = _pos()
		if pp == null:
			return {"ok": false, "error": "The player isn't in the game world right now. Load into your save first."}
		return {"ok": true, "data": pp}
	if op == "setpos":
		var who = _node("@player")
		if who == null or not is_instance_valid(who):
			return {"ok": false, "error": "The player isn't in the game world right now. Load into your save first."}
		var cur = who.get("global_position")
		var nx = float(req.get("x", 0))
		var ny = float(req.get("y", 0))
		var nz = float(req.get("z", 0))
		if is_nan(nx) or is_nan(ny) or is_nan(nz) or abs(nx) > 10000000.0 or abs(ny) > 10000000.0 or abs(nz) > 10000000.0:
			return {"ok": false, "error": "Bad position"}
		if typeof(cur) == TYPE_VECTOR2:
			who.set("global_position", Vector2(nx, ny))
			if typeof(who.get("velocity")) == TYPE_VECTOR2:
				who.set("velocity", Vector2.ZERO)
		elif typeof(cur) == TYPE_VECTOR3:
			who.set("global_position", Vector3(nx, ny, nz))
			if typeof(who.get("velocity")) == TYPE_VECTOR3:
				who.set("velocity", Vector3.ZERO)
		else:
			return {"ok": false, "error": "This player has no position CheeseDigg can change."}
		_log("teleport to " + str(nx) + "," + str(ny) + "," + str(nz))
		return {"ok": true, "data": _pos()}
	if op == "discover":
		_all = req.get("all", false) == true
		var out = []
		var root = get_tree().get_root()
		# Some games key their stats by hash numbers kept in a global (e.g. stat_armor_hash = 123456): learn those names
		_hashnames = {}
		for c in root.get_children():
			if c == self or c.get_script() == null:
				continue
			for p in c.get_property_list():
				if not (p.usage & PROPERTY_USAGE_SCRIPT_VARIABLE):
					continue
				var hn = str(p.name)
				if hn.ends_with("_hash"):
					var hv = c.get(hn)
					if typeof(hv) == TYPE_INT and not _hashnames.has(hv):
						_hashnames[hv] = hn.substr(0, hn.length() - 5)
		for c in root.get_children():
			if c != self and c != get_tree().${g4?'current_scene':'current_scene'}:
				_scan(c, str(c.name), 0, out)
		_scan(_node("@player"), "@player", 0, out)
		return {"ok": true, "data": out}
	return {"ok": false, "error": "Unknown request"}
func _process(_d):
	if _we_paused and ${g4?'Time.get_ticks_msec()':'OS.get_ticks_msec()'} > _pause_until:
		get_tree().paused = false
		_we_paused = false
	while _srv.is_connection_available():
		_peers.append({"p": _srv.take_connection(), "buf": ""})
	for c in _peers.duplicate():
		var p = c["p"]
		${g4?'p.poll()':''}
		if p.get_status() != StreamPeerTCP.STATUS_CONNECTED:
			_peers.erase(c)
			continue
		var n = p.get_available_bytes()
		if n <= 0:
			continue
		var got = p.get_data(n)
		c["buf"] += got[1].get_string_from_utf8()
		while c["buf"].find("\\n") >= 0:
			var i = c["buf"].find("\\n")
			var line = c["buf"].substr(0, i)
			c["buf"] = c["buf"].substr(i + 1${g4?'':', -1'})
			var out = _handle(line)
			p.put_data((${g4?'JSON.stringify(out)':'to_json(out)'} + "\\n").${g4?'to_utf8_buffer()':'to_utf8()'})
`.replace(/\n\t\t\n/g,'\n')}
// override.cfg: keep the game's own settings, add our autoload
function overrideText(existing){const line=KEY+'="*res://'+FILE+'"';const src=String(existing||'');if(/^\[autoload\]\s*$/m.test(src))return src.replace(/^\[autoload\]\s*$/m,m=>m+'\n'+line);return (src.trim()?src.replace(/\s*$/,'\n\n'):'')+'[autoload]\n'+line+'\n'}
function placeBridge(install,token,port,major){removeBridge(install);const cfg=path.join(install,CFG);let existing=null;try{existing=fs.readFileSync(cfg,'utf8')}catch{}if(existing!==null)fs.writeFileSync(path.join(install,BACKUP),existing);
 fs.writeFileSync(path.join(install,FILE),bridge(token,port,major));fs.writeFileSync(cfg,overrideText(existing))}
function removeBridge(install){try{fs.unlinkSync(path.join(install,FILE))}catch{}try{fs.unlinkSync(path.join(install,'zz_cheesedigg.log'))}catch{}const backup=path.join(install,BACKUP),cfg=path.join(install,CFG);
 if(fs.existsSync(backup)){try{fs.copyFileSync(backup,cfg);fs.unlinkSync(backup)}catch{}}else{try{const t=fs.readFileSync(cfg,'utf8');if(t.includes(KEY+'="*res://'+FILE+'"')){const rest=t.replace(new RegExp('^'+KEY+'=.*\\r?\\n?','m'),'').replace(/\[autoload\]\s*$/,'').trim();if(rest)fs.writeFileSync(cfg,rest+'\n');else fs.unlinkSync(cfg)}}catch{}}}

function freePort(){return new Promise((res,rej)=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>res(p))});s.on('error',rej)})}
function running(exe){return new Promise(res=>{if(process.platform!=='win32')return res(false);execFile(require('../lib/system.cjs').tasklist,['/FI','IMAGENAME eq '+path.basename(exe),'/NH','/FO','CSV'],{windowsHide:true},(e,out)=>res(!e&&String(out).toLowerCase().includes('"'+path.basename(exe).toLowerCase()+'"')))})}
function createGodotAdapter({label='Game',spawnProcess=spawn,isRunning=running,getPort=freePort,connectImpl=(port)=>net.connect(port,'127.0.0.1'),waitMs=120000}={}){
 let lastScan=[],sock=null,sess=null,install=null,slots=[],buf='',queue=[],chain=Promise.resolve();const on={},saved={};
 function open(port){return new Promise((res,rej)=>{const s=connectImpl(port);s.setEncoding?.('utf8');s.once('connect',()=>res(s));s.once('error',rej)})}
 // The trainer files stay in the game folder while you have this build (removed when the build is deleted), so the game
 // can be started any way (Play, Steam, desktop) and the trainer still connects. The token + port are read from the script.
 const current=dir=>{try{const t=fs.readFileSync(path.join(dir,FILE),'utf8');const tk=/const TOKEN = "([0-9a-f]{48})"/.exec(t),pt=/const PORT = (\d{2,5})/.exec(t);return tk&&pt?{token:tk[1],port:Number(pt[1]),text:t}:null}catch{return null}};
 async function connect(profile){if(sock)return;install=profile.install;const cur=current(install);
  if(cur){try{sock=await open(cur.port);sess=cur}catch{}}
  /* 2026-12-08: the Cheese files are already in the game folder, so a game that is running (often just started by CheeseDigg, still loading)
     opens its connection by itself a little later. Keep trying while it loads instead of telling the player to close it. */
  if(!sock&&cur&&await isRunning(profile.executable)){const until=Date.now()+Math.min(waitMs,150000);while(!sock&&Date.now()<until&&await isRunning(profile.executable)){await new Promise(r=>setTimeout(r,1500));try{sock=await open(cur.port);sess=cur}catch{}}}
  if(!sock){if(profile.waitForClose)for(let t=0;t<15&&await isRunning(profile.executable);t++)await new Promise(r=>setTimeout(r,2000));
   if(await isRunning(profile.executable))throw Error(profile.waitForClose?'Close '+label+' completely (check the taskbar and tray), then try again. The trainer connects the next time the game starts.':cur?label+' was already running before its trainer was ready. Close the game, then try again.':label+' was started before its trainer was set up. Close the game, then try again. After that, starting it from Steam works too.');
   sess=cur&&cur.text===bridge(cur.token,cur.port,profile.major)?cur:{port:await getPort(),token:crypto.randomBytes(24).toString('hex')};if(sess!==cur)placeBridge(install,sess.token,sess.port,profile.major);
   const c=spawnProcess(profile.executable,[],{cwd:install,detached:true,stdio:'ignore'});c.unref?.();const until=Date.now()+waitMs;
   while(!sock){try{sock=await open(sess.port)}catch{if(Date.now()>until)throw Error(label+' did not connect in time. If the game opened, close it and try again.');await new Promise(r=>setTimeout(r,800))}}}
  sock.on('data',d=>{buf+=d;let i;while((i=buf.indexOf('\n'))>=0){const line=buf.slice(0,i);buf=buf.slice(i+1);const w=queue.shift();if(!w)continue;clearTimeout(w.t);let r;try{r=JSON.parse(line)}catch{w.reject(Error('Bad answer from the game'));continue}r.ok?w.resolve(r.data):w.reject(Error(r.error||'Game error'))}});
  sock.on('close',()=>{sock=null;for(const w of queue.splice(0))w.reject(Error(label+' closed'))});sock.on('error',()=>{})}
 function ask(req){return new Promise((resolve,reject)=>{if(!sock)return reject(Error('Turn on the '+label+' trainer first'));const w={resolve,reject,t:setTimeout(()=>{const i=queue.indexOf(w);if(i>=0)queue.splice(i,1);reject(Error(label+' did not answer in time'))},12000)};queue.push(w);sock.write(JSON.stringify({token:sess.token,...req})+'\n')})}
 const target=s=>{const v=VAR.exec(s.cheat);return v?v[1]+v[2]:null};
 async function status(){const targets=slots.map(target).filter(Boolean);const r=await ask({op:'status',targets});const values={};for(const s of slots){const t=target(s);if(t){const x=r.values?.[t];values[s.id]=typeof x==='number'?x:-99999}else values[s.id]=Number(r.speed)||1}return {connected:true,loaded:true,pid:Number.isInteger(r.pid)?r.pid:undefined,player:!!r.player,paused:r.paused===true,focused:r.focused!==false,controls:{...on},values}}
 async function setSlot(s,value){const t=target(s);if(t)await ask({op:'set',target:t,value});else await ask({op:'speed',value})}
 async function off(id){const s=slots.find(x=>x.id===id);if(s&&saved[id]!==undefined)await setSlot(s,saved[id]);delete saved[id];delete on[id]}
 function handle(action,value){const task=chain.catch(()=>{}).then(async()=>{
  if(action==='attach'){if(!value||!Array.isArray(value.slots))throw Error('Missing game profile');slots=value.slots.filter(s=>s&&OPT.test(s.id)&&(FIXED[s.cheat]||VAR.test(s.cheat))).map(s=>({id:s.id,cheat:s.cheat}));await connect(value);return status()}
  if(!sock)throw Error('Turn on the '+label+' trainer first');
  if(action==='status')return status();
  if(action==='scan')return lastScan; /* every useful value found by the last discover (for “Improve with AI”) */
  // Builder only: the numeric game variables that exist right now (global nodes and the player), as new cheats
  if(action==='discover'||action==='scan-all'){const all=action==='scan-all';const found=await ask({op:'discover',all});const list=[];for(const f of Array.isArray(found)?found:[]){const parts=String(f?.path||'').split('.');if(parts.length<2||parts.length>6||!(parts[0]==='@player'||IDENT.test(parts[0]))||!parts.slice(1).every(x=>SEG.test(x)))continue;const label=typeof f.label==='string'&&IDENT.test(f.label)?f.label:null;if(label&&!(/^stat_/i.test(label)||/^(gold|money|coins?|cash|materials)$/i.test(label)))continue;const last=label||parts[parts.length-1],val=Number(f.value);
    // skip technical values: wrong-looking names, or huge numbers (hashes / ids)
    if((!all&&!wanted(last))||LEAF_BAD.test(last)||!Number.isFinite(val)||Math.abs(val)>1e7||BAD_NODE.test(parts[0])||parts.slice(1,-1).some(x=>BAD_SEG.test(x)))continue;list.push({node:parts[0],name:last,label:label||undefined,path:parts.slice(1).join('.'),initial:val,score:score([...parts.slice(0,-1),last])})}
   dedupeStats(list);
   // the most useful values first (the player's own run data, money, health), at most 60
   list.sort((a,b)=>b.score-a.score);lastScan=list.slice(0,300).map(v=>({node:v.node,path:v.path,label:v.label,value:v.initial}));if(all)return lastScan; /* every number the game shows (for “Improve with AI”), not only the ones with cheat-like names */list.splice(60);
   const opts=optionsFor(list,value?.existing||[]);for(const o of opts){const s=slotFor(o);if(s&&!slots.some(x=>x.cheat===s.cheat))slots.push(s)}return opts}
  if(action==='control'){const s=slots.find(x=>x.id===value?.id);if(!s)throw Error('Unknown cheat');
   if(value.enabled){if(saved[s.id]===undefined){const st=await status();if(st.values[s.id]===-99999)throw Error('Load into your save first');saved[s.id]=st.values[s.id]}const n=Number(value.value);await setSlot(s,Number.isFinite(n)?n:0);on[s.id]=Number.isFinite(n)?n:0}else await off(s.id);
   return status()}
  // Teleport (v0.10.453): the player's position and scene; moving the player keeps the game's own vector type
  if(action==='position'||action==='teleport'){try{if(action==='position')return cleanPos(await ask({op:'pos'}));const p=cleanPos(value||{});return cleanPos(await ask({op:'setpos',x:p.x,y:p.y,z:p.z}))}catch(e){if(/Unknown request/.test(e.message))throw Error('Teleport needs the newest CheeseDigg game files. Close '+label+' and try again.');throw e}}
  if(action==='pause'){try{return await ask({op:'pause',on:value?.paused===true})}catch(e){if(/Unknown request/.test(e.message))throw Error('Pause needs the newest CheeseDigg game files. Close '+label+' and try again.');throw e}}
 if(action==='restore'){try{await ask({op:'pause',on:false})}catch{}for(const id of Object.keys(on))await off(id);return status()}
  if(action==='detach'){try{await ask({op:'pause',on:false})}catch{}try{for(const id of Object.keys(on))await off(id)}catch{}try{sock.end()}catch{}sock=null;return {controls:{}}}
  throw Error('Unknown trainer request')});chain=task;return task}
 async function stop(){if(sock)await handle('detach').catch(()=>{})}
 return {handle,stop}}
function moduleFor(id){return {id,generic:true,actions:{},createAdapter:label=>createGodotAdapter({label:label||'Game'}),prepareAttach:(definition,installed)=>profileFor(definition,installed)}}
module.exports={packFor,aiOption,pruneOptions,dedupeStats,rangeFor,FIXED,FILE,CFG,BACKUP,slotFor,readPack,autoloadsFrom,gdcIdentifiers,textVariables,readGame,gameExecutable,optionsFor,profileFor,bridge,overrideText,placeBridge,removeBridge,createGodotAdapter,moduleFor};
