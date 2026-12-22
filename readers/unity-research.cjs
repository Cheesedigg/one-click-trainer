'use strict';
// Finds likely cheats in a Unity Mono game's own code and drafts them as untested definition options.
// Read-only: it reads names and types, never runs game code. Every draft still needs the bots (or you) to
// confirm it on the exact build before customers can use it.
const crypto=require('node:crypto');
const {readAssembly}=require('./unity-metadata.cjs');

const ANCHOR=/^(main|_main|instance|_instance|s_instance|m_instance|singleton|_singleton|current|_current|Main|Instance|Singleton|Current|I|Inst)$/;
const RULES=[
 {kind:'toggle',type:['bool'],category:'Cheats',score:9,re:/cheat|god_?mode|invincib|invulnerab|instagib|one_?hit|one_?shot|no_?clip|infinite|unlimited/i},
 {kind:'toggle',type:['bool'],category:'Player',score:7,re:/^(_?fly|fly(ing)?Cheat|canFly|debugFly|ghost|invisible|isInvisible)$|flyCheat/i},
 {kind:'toggle',type:['bool'],category:'Cheats',score:6,re:/no_?(cost|damage|hunger|thirst|fall|oxygen|cooldown|reload|recoil|spread)|ignore_?(damage|cost|cooldown)|freeze_?time|debug_?freeze|unlock_?all|all_?unlocked|fast_?(build|scan|craft|grow|hatch|travel|research)/i},
 {kind:'multiplier',type:['float','double'],category:'Player',score:6,re:/^(?!.*(max|min|threshold|limit|decay|smooth|anim)).*((walk|run|move|movement|swim|sprint|fly|forward|strafe)_?(speed|max_?speed|velocity)|speed_?mult(iplier)?|move_?speed)$/i},
 {kind:'multiplier',type:['float','double'],category:'World',score:6,re:/^_?(time_?scale|day_?night_?speed|day_?length_?mult|time_?speed|game_?speed)$/i},
 {kind:'multiplier',type:['float','double'],category:'Combat',score:5,re:/^_?(damage_?mult(iplier)?|attack_?mult(iplier)?|xp_?mult(iplier)?|exp_?mult(iplier)?|loot_?mult(iplier)?|drop_?rate)$/i},
 {kind:'vital',type:['float','int','double'],category:'Player',score:5,re:/^(m_|_)?(health|hp|cur_?health|current_?health|oxygen|o2|stamina|energy|food|hunger|water|thirst|sanity|mana|mp|battery|charge)$/i},
 {kind:'currency',type:['int','long','float','double','uint'],category:'Inventory',score:5,re:/^(m_|_)?(money|gold|coins?|credits|cash|currency|gems|diamonds|points|scrap)$/i},
 {kind:'toggle',type:['bool'],category:'Debug',score:3,re:/^(m_|_)?debug[A-Z_].*|^(m_|_)?(dev|developer|debug)_?mode$/i}
];
const humanize=s=>s.replace(/^(m_|_)/,'').replace(/<|>k__BackingField/g,'').replace(/_/g,' ').replace(/([a-z0-9])([A-Z])/g,'$1 $2').replace(/\s+/g,' ').trim().replace(/^./,c=>c.toUpperCase());
const slug=s=>s.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,60)||'cheat';
const plain=n=>n.replace(/^<(.+)>k__BackingField$/,'$1').replace(/^(m_|_)/,'');
const typeKind=f=>f.type.kind==='class'||f.type.kind==='valuetype'?null:f.type.kind;


// Word-based rules. Field names are split into words (MaxVacDist -> max vac dist, <CurrHealth>k__BackingField ->
// curr health) and judged by meaning, so they work whatever naming style a game uses.
const words=n=>plain(n).replace(/([a-z0-9])([A-Z])/g,'$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g,'$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(w=>/^(multipier|multiplyer|multipler|multiplicator|mulitplier)$/.test(w)?'multiplier':w);
const NUM=['float','double','int','long','uint','short'];
const W={
 vital:/^(health|hp|energy|stamina|oxygen|o2|food|water|mana|mp|shield|shields|armor|armour|fuel|battery|charge|durability|sanity|breath|ammo|hydration|nutrition|satiety|life|lives)$/,
 bad:/^(rads|radiation|toxicity|toxin|poison|fatigue|exhaustion|tiredness|stress|wanted|corruption|infection|infected|wetness|bleeding|bleed|hunger|thirst|insanity|drunkenness|encumbrance)$/,
 money:/^(money|wallet|funds|gold|coins?|credits?|cash|currency|currencies|gems?|diamonds?|newbucks|bucks|dollars?|souls|essence|scrap|shards?|tokens?|crystals?|silver|copper)$/,
 more:/^(dist|distance|range|radius|reach|speed|velocity|force|strength|power|capacity|limit|yield|amount|production|jump|height|regen|regeneration|recovery|efficiency|bonus|multiplier|mult|luck|chance|xp|exp|experience|damage|knockback|duration|stack|slots|carry|magnet|throw|thrust|boost|acceleration|growth|harvest|gather|loot|drop|reward|income|profit|accuracy)$/,
 less:/^(cooldown|cost|costs|price|delay|consumption|depletion|depleted|drain|drained|decay|penalty|reload|spread|recoil|wait|cost|upkeep|charge_?time|loss|fall)$/,
 time:/^(time|day|days|hour|hours|secs|seconds|minutes|game)$/,
 noise:/^(input|shown|displayed|chat|cursor|highlighter|follow|fog|grain|creator|tooltip|remote|network|look|snap|capsule|collision|oneshot|override|vibration|haptic|map|ground|crouching|laying|inertia|sharpness|anim|animation|id|ids|alpha|fade|volume|audio|sound|shader|offset|threshold|noise|seed|timer|last|next|prev|previous|old|cached|cache|index|idx|frame|frames|layer|mask|color|colour|tint|blend|lerp|smooth|smoothing|ui|hud|camera|cam|fov|sensitivity|debug|log|logging|interval|epsilon|tolerance|lod|culling|cull|batch|raycast|ray|bounds|pixel|pixels|width|texture|material|particle|particles|vfx|fx|bulge|wobble|squash|jitter|shake|bob|sway|grid|density|priority|version|count|counter|start|end|begin|initial|default|base|original|target|desired|min|minimum|elapsed|remaining|progress|current|curr|cur|normalized|percent|ratio|weight|axis|direction|dir|angle|rotation|position|pos|scale|capsule|rumble|sample|best|worst|check|terrain|geometry|detection|generation|fallback|joint|spring|yaw|pitch|transition|expire|expiration|masking|footprint|nudge|placement|visible|adjusted|snooze|mag|awe|sharpness|drag|threshold|hdr|window|bg|lighting|cloud|rain|wind|fog|sky|sun|moon|light|shadow|outline|glow|bloom|blur|mesh|bone|ik|ragdoll|cull|draw|preview|placeholder|ghost|sdf|tornado|cyclone|vortex|meteor|fx|update|sphere|controller|collider|trigger|interpolation|dof|focus|planet|orbit|region|landing|sqr|temp|k|escape|pod|subtitle|subtitles|quick|active|visit|ping|scattering|clouds|inspect|property|sorting|waypoints|arrive)$/
};
const WEAK_CLASS=/(Emitter|Haptic|Grain|Fog|Highlighter|ChatBox|Cursor|CharacterCreator|Creator|Tutorial|Window|Menu|Sky|PostProcessing|Subtitles|ErrorMessage|PhotoTour|Ping|StoryGoal|Spawner|Leviathan|Emperor|Info$|Performance|Bookmark|Gamepad|Rumble|Feedback|Animator|Monitor|Spring|SDF|Visibility|Generation|PointDirector|Helper|Prefab|Metadata|Motor|Boss|Arena|Kiosk|Conversation|Dialog|Prompt|Notification|Weather.*VFX|VFX|Tornado|Vortexer|Cyclone|Wind|Thunder|Placement|Preview|UI|Hud|HUD|Menu|Popup|Audio|Sound|Music|Camera|Cam|FX|Vfx|VFX|Effect|Effects|Shader|Material|Analytics|Tutorial|Map|Raycast|Batcher|Render|Graphics|Light|Cloud|Water(Biome)?|Ambiance|Cutscene|Intro|Credits|Debug|Input|Loader|Pool|Cue|Wobble|Particle|Screen|Display|Font|Localiz|Achievement|Telemetry|Save|Options|Settings$)/;
// A rule-shaped verdict for a field, or null.
function judge(f,k,owner,via){
 let w=words(f.name);if(w.length>1&&w[w.length-1]==='base'&&/^(speed|height|force|power|damage|capacity|range|jump)$/.test(w[w.length-2]))w=w.slice(0,-1);if(!w.length||w.length>7)return null;const has=re=>w.some(x=>re.test(x)),last=w[w.length-1],all=w.join(' ');
 const weakPath=via.some(v=>/^(_?last|_?current|_?curr|_?selected|_?targeted|_?watched|_?hovered|_?pending|_?temp|_?cached|_?prefab)/i.test(plain(v))&&!/(equipment|weapon|tool|gun|nozzle|vehicle)/i.test(v));
 let r=null;
 if(k==='bool'&&(/(^| )(by default|default unlocked|unlocked default|starts unlocked|initially unlocked)( |$)/.test(all)||last==='default'))return null;
 // Screen / menu / input states ("cheatMenuOpen", "unlockWindowOpen", "inventoryShowing"): flipping them makes the game think a menu is open
 // and lock movement, and putting the value back does not undo that. Requirement flags ("unlockedWithLevel") are data, not cheats.
 if(k==='bool'&&(/^(open|opened|opening|showing|shown|visible|displayed|hidden|focused|selected|hovered|paused)$/.test(last)||has(/^(menu|menus|window|windows|panel|popup|dialog|screen|hud|ui|tooltip|cursor|input)$/)&&!has(/^(cheat|cheats|god|godmode)$/)||/^(unlock|unlocked)$/.test(w[0])&&has(/^(with|at|by|when|after|level|requires|required|requirement)$/)))return null;
 if(k==='bool'){
  if(/^(pause|freeze|frozen|stop)$/.test(w[0])&&has(W.time))r={kind:'toggle',category:'World',score:6};
  else if(/^(immediate|instant|free|unlimited|infinite|unlock|unlocked|skip|ignore|disable|no)$/.test(w[0])&&w.length>1&&!has(/^(input|log|logs|logging|audio|sound|ui|camera|tutorial|analytics|music|fx|vfx|pause|fade|mouse|smooth|smoothing|look|vsync|cursor|animation|anim|intro|cutscene|save|autosave)$/))r={kind:'toggle',category:'Cheats',score:5.5};
  else if(has(/^(cheat|cheats|godmode|invincible|invulnerable|immortal|noclip)$/)||all.includes('god mode'))r={kind:'toggle',category:'Cheats',score:7};
 }else if(NUM.includes(k)){
  const lead=w.filter(x=>!/^(m|s|k|the|player|is|has|my)$/.test(x));
  if(lead.length===1&&/^(count|amount|quantity|qty|stack|uses|charges)$/.test(lead[0])&&/(Ammo|Magazine|Clip|Slot|Stack|Item|Inventory|Consumable|Charge|Quiver|Bag)/.test(owner)&&k!=='double'&&!via.some(v=>/prefab|preview|ghost|definition|template/i.test(v)))return {kind:'vital',category:'Inventory',score:WEAK_CLASS.test(owner)?4:6.5};/* 0.10.785: property-style names (Green Hell m_HPProp = the player's health) */const core=lead.filter(x=>!/^(curr|current|cur|now|value|amount|prop|property|var|val)$/.test(x));
  if(core.length===1&&W.vital.test(core[0])&&lead.length<=2)r={kind:'vital',category:'Player',score:7};
  else if(core.length===1&&W.bad.test(core[0])&&lead.length<=2)r={kind:'drain',category:'Player',score:5.5};
  else if((core.length===1||(core.length===2&&!W.noise.test(core[0])&&!/^(max|maximum|min|cost|price|reward|bonus|per|total|earned|spent)$/.test(core[0])))&&W.money.test(core[core.length-1])&&lead.length<=2&&k!=='double')r={kind:'currency',category:'Economy',score:7};
  else if(has(/^(per)$/)&&(has(W.less)||has(/^(depleted|lost|drained|used|spent|consumed)$/))&&!has(W.noise))r={kind:'reduce',category:'Gameplay',score:5};
  else if(/^(secs|seconds|minutes)$/.test(w[0])&&has(/^per$/)&&has(/^(day|game|hour)$/))r={kind:'multiplier',category:'World',score:6};
  else if(has(W.less)&&!has(W.noise)&&!has(/^(max|maximum)$/)&&(k==='float'||k==='double'||k==='int'))r={kind:'reduce',category:has(/^(cost|costs|price|upkeep)$/)?'Economy':'Gameplay',score:5};
  else if((w[0]==='max'||w[0]==='maximum')&&w.length>1&&w.length<=3&&!w.slice(1).some(x=>x!=='count'&&W.noise.test(x))&&(W.vital.test(w[1])||W.bad.test(w[1])||W.money.test(w[1])||W.more.test(w[1])||/^(count|carry|items|inventory|slots?|stack|level|lives|ammo|vac|jump|speed|health|energy|units|storage)$/.test(w[1])))r={kind:'multiplier',category:'Inventory',score:5.5};
  // Damage on weapons and tools helps the player; on hazards and creatures it hurts, so only weapons count.
  // Hazards (radiation leaks, damage zones, lava) get stronger with "more", so they never count as a cheat.
  else if(/(DamagePlayer|Radiate|Hazard|Hurt|Harm|Leak|Poison|Lava|Fire|Damager|Trap|Explosion)/.test(owner))r=null;
  else if(last==='damage'&&!/(Weapon|Gun|Tool|Knife|Melee|Attack|Projectile|Bullet|Blade|Sword|Bow|Rifle|Player|Pistol|Launcher)/.test(owner))r=null;
  else if(/^(modifier|multiplier|mult|scale|factor)$/.test(last)&&w.length>=2&&w.length<=4&&w.slice(0,-1).some(x=>W.more.test(x)||/^(sprint|turbo|move|movement|walk|walking|run|running|swim|swimming|wash|clean|soap|land)$/.test(x))&&!has(W.noise)&&(k==='float'||k==='double'))r={kind:'multiplier',category:/^(speed|sprint|move|movement|walk|run|jump)$/.test(w[0])?'Movement':'Gameplay',score:5.5};
  else if(w.length===3&&w[1]==='per'&&/^(second|sec|minute)$/.test(last)&&!W.noise.test(w[0])&&!W.less.test(w[0])&&(k==='int'||k==='float'))r={kind:'multiplier',category:'Gameplay',score:5.5};
  else if(W.more.test(last)&&!has(W.noise)&&(k==='float'||k==='double'||(k==='int'&&/^(capacity|limit|amount|yield|slots|slot|stack|carry|damage|reward|loot|drop|jump|production)$/.test(last))))r={kind:'multiplier',category:/^(speed|velocity|jump|height|thrust|acceleration)$/.test(last)?'Movement':/^(damage|knockback|accuracy)$/.test(last)?'Combat':/^(capacity|limit|stack|slots?|carry|amount)$/.test(last)?'Inventory':'Gameplay',score:5};
 }
 if(!r)return null;
 if(WEAK_CLASS.test(owner))r.score-=3;if(weakPath)r.score-=1.5;return r;
}

function research(buf,{maxCandidates=200}={}){
 // 0.10.728 a class model read from the running game (unity-live-classes.cjs) instead of code files
 const live=buf&&!Buffer.isBuffer(buf)&&!Array.isArray(buf)&&buf.live?buf:null;
 const inputs=Array.isArray(buf)?buf:null,asm=live?live:inputs?require('./unity-assemblies.cjs').mergeAssemblies(inputs):readAssembly(buf),hash=crypto.createHash('sha256');
 if(live)hash.update(String(live.source||'')).update(JSON.stringify([live.typeCount,live.fieldCount,live.methodCount]));else if(inputs){for(const a of inputs)hash.update(JSON.stringify([a.name,a.buffer.length])).update(a.buffer);}else hash.update(buf);
 const sha256=hash.digest('hex').toUpperCase();
 const byDef=new Map(asm.types.map(t=>[t.index,t]));
 const usable=t=>t&&t.name&&!t.name.startsWith('<')&&!t.name.includes('`')&&!t.declaringType;
 // Unity components derive from MonoBehaviour; their objects die with scenes, so the runtime checks they are alive.
 const playerAnchor=a=>!!a&&a.field==='<find>'&&/(Player|Character|Hero|Avatar|Survivor)/.test(a.class)&&!/(Bandit|Zombie|Enemy|Npc|NPC|Monster|Animal|Creature|Mob|AI[A-Z]|Ai[A-Z]|Villager|Trader)/.test(a.class);
 const unityBase=t=>{for(let k=0,x=t;x&&k<12;k++){const e=x.extends;if(!e)return null;if(/^(MonoBehaviour|Behaviour|Component|ScriptableObject)$/.test(e.name)&&!e.def)return e.name;if(/^(NetworkBehaviour|NetworkedBehaviour|MonoBehaviourPun|MonoBehaviourPunCallbacks|MonoBehaviourPunObservable|SerializedMonoBehaviour|SimulationBehaviour|NetworkTransform)$/.test(e.name)&&!e.def)return 'MonoBehaviour';x=e.def?byDef.get(e.def):null}return null};
 const enumOf=t=>t.extends?.name==='Enum'&&!t.extends.def;
 // instance fields including those declared on game base classes (Player extends Living, which holds liveMixin)
 // Fields declared on generic bases are typed T; give them the real type from the base's arguments
 // (ModifiableFloat : ModifiableValue<float,...> -> BaseValue is a float).
 const allFields=t=>{const list=[];let args=null;for(let k=0,x=t;x&&k<8;k++){for(const f of x.fields){if(f.type.kind==='genericparam'&&!f.type.method&&args){const a=args[f.type.number];list.push(a&&a.kind!=='genericparam'?{...f,type:a}:f)}else list.push(f)}
  const e=x.extends;if(!e?.def)break;args=e.generic?e.args.map(a=>a.kind==='genericparam'&&!a.method&&args?args[a.number]||a:a):null;x=byDef.get(e.def)}return list};
 // 1. anchors: classes that keep a static reference to their one live object (Player.main, GameManager.Instance...)
 const anchors=[];
 // Any static field that holds the class's own type is a singleton, whatever it is called (Inventory.inv, NPCManager.manage).
 for(const t of asm.types){if(!usable(t))continue;const own=t.fields.filter(f=>f.static&&!f.literal&&f.type.kind==='class'&&f.type.def===t.index&&!f.name.startsWith('<'));const pick=own.find(f=>ANCHOR.test(f.name))||(own.length===1?own[0]:own.find(f=>/^(_?inst|_?manage|_?manager|_?main|_?current|_?singleton|_?self|_?me)/i.test(f.name))||null);if(pick)anchors.push({class:t.name,namespace:t.namespace,field:pick.name,type:t})}
 // ...or only a static getter (public static Game Instance => ...), or inherit one from a generic base like
 // SRSingleton<SceneContext> / Singleton<GameManager>, where the static Instance lives on the base class.
 const prop=m=>m.name.startsWith('get_')&&m.static&&m.params===0&&ANCHOR.test(m.name.slice(4));
 const has=new Set(anchors.map(a=>a.type.index));
 const deferFind=[];
 for(const t of asm.types){if(!usable(t)||has.has(t.index))continue;
  const own=t.methods.find(m=>prop(m)&&m.returns?.kind==='class'&&m.returns.def===t.index);if(own){anchors.push({class:t.name,namespace:t.namespace,field:own.name.slice(4),type:t,getter:true});has.add(t.index);continue}
  for(let k=0,x=t;x&&k<4&&!has.has(t.index);k++){const e=x.extends;if(!e)break;if(e.generic&&e.def&&e.args?.some(a=>a.def===t.index)){const base=byDef.get(e.def),slot=e.args.findIndex(a=>a.def===t.index);
    for(let j=0,g=base;g&&j<4;j++){const m=g.methods.find(m=>prop(m)&&m.returns?.kind==='genericparam'&&!m.returns.method&&m.returns.number===slot),f=g.fields.find(f=>f.static&&!f.literal&&f.type.kind==='genericparam'&&f.type.number===slot&&ANCHOR.test(f.name));
     if(m||f){anchors.push({class:t.name,namespace:t.namespace,field:m?m.name.slice(4):f.name,type:t,getter:!!m,base:base.name});has.add(t.index);break}g=g.extends?.def&&!g.extends.generic?byDef.get(g.extends.def):null}}x=e.def?byDef.get(e.def):null}}
 // ...and the player's own components (character controller, health, inventory) when no singleton points at them:
 // the helper finds those with Unity's FindObjectOfType. Field "<find>" marks such an anchor.
 {const want=/^(\w{0,4}(Player|Character|FirstPerson|ThirdPerson|Hero|Avatar|Survivor)\w*?(Controller|Motor|Movement|Mover|Health|Stats|Vitals|Inventory|Character|Status|Needs|Survival|Body)|Player|PlayerCharacter|PlayerAvatar)$/;let n=0;
  // A base class could hand back an enemy that shares it, so only classes nothing else derives from are looked up.
  const parents=new Set(asm.types.map(x=>x.extends?.def).filter(Boolean));
  for(const t of asm.types){if(n>=40)break;if(!usable(t)||has.has(t.index)||parents.has(t.index)||!want.test(t.name)||/(UI|Hud|Camera|Audio|Animator|Anim|Debug|Editor|Preview|Ghost|Dummy|Remote|Network|Npc|NPC|AI$|Cinematic|Cutscene|Intro|Tutorial)/.test(t.name)||unityBase(t)!=='MonoBehaviour')continue;anchors.push({class:t.name,namespace:t.namespace,field:'<find>',type:t,find:true});has.add(t.index);n++}
  // FindObjectOfType(Base) also returns the subclass, so a base that has a found subclass is left out.
  const finds=anchors.filter(a=>a.find),below=new Set();for(const a of finds)for(let k=0,x=a.type;x&&k<8;k++){const e=x.extends;if(!e?.def)break;below.add(e.def);x=byDef.get(e.def)}
  for(let i=anchors.length-1;i>=0;i--)if(anchors[i].find&&below.has(anchors[i].type.index))anchors.splice(i,1)}
 // 2. reachable objects: from each anchor, follow fields that point at other game classes (two steps)
 // A field typed as a base class holds one of its subclasses at runtime, so their fields are followed too.
 const kids=new Map();for(const t of asm.types){const d=t.extends?.def;if(d!=null&&usable(t)){if(!kids.has(d))kids.set(d,[]);kids.get(d).push(t)}}
 const withKids=t=>{const k=(kids.get(t.index)||[]).filter(c=>!(kids.get(c.index)||[]).length);return k.length&&k.length<=4?[t,...k]:[t]};
 const reach=[];const seen=new Set();
 const sibling=new Map(); /* 2026-12-08 (7 Days to Die): the walk stops at 40,000 places; start with the routes most likely to reach the player */const anchorPri=a=>(/(Player|Hero|Character|Survivor)/.test(a.class)&&!/(Bandit|Zombie|Enemy|Npc|NPC|Monster|Animal|AI[A-Z])/.test(a.class)?3:0)+(/^(Game|World|Scene|Level|Session|Main|Run|Match|Stage)\w*?(Manager|Director|Controller|State|Context|Main)?$/.test(a.class)?2:0);
 for(const a of [...anchors].sort((x,y)=>anchorPri(y)-anchorPri(x))){const queue=[{type:a.type,via:[]}];while(queue.length){const {type,via}=queue.shift();/* 2026-12-08 (7 Days to Die EntityStats.Health/Stamina/Water/Food are all Stat): up to 6 sibling routes into one class */const base0=a.class+'>'+type.index,key=base0+'>'+(via[via.length-1]||'');if(seen.has(key))continue;const nSeen=(seen.get?0:0)+(sibling.get(base0)||0);if(nSeen>=6)continue;sibling.set(base0,nSeen+1);seen.add(key);reach.push({anchor:a,type,via});
  if(via.length>=3||reach.length>40000)continue;for(const f of allFields(type)){if(f.static||f.literal)continue;
   // Into every element of a T[] or List<T> of game objects ("Slots[]"); one list per path, so paths stay small.
   const el=f.type.kind==='array'&&f.type.of?.kind==='class'?f.type.of:f.type.kind==='generic'&&/^List`1$/.test(f.type.base?.name||'')&&f.type.args?.[0]?.kind==='class'?f.type.args[0]:null;
   if(el){if(!el.def||via.some(v=>v.endsWith('[]')))continue;const next=byDef.get(el.def);if(usable(next)&&!enumOf(next)&&!unityBase(next)?.startsWith('Mono'))queue.push({type:next,via:[...via,f.name+'[]']});continue}
   if(f.type.kind!=='class'||!f.type.def)continue;const next=byDef.get(f.type.def);if(usable(next)&&!enumOf(next))for(const n of withKids(next))queue.push({type:n,via:[...via,f.name]})}}}
 // 3. candidates
 const out=[],keys=new Set();
 // UI, debug and cutscene objects are poor anchors: prefer gameplay objects like Player.main.
 const weakAnchor=a=>/^(u?GUI|uGUI_|Debug|Intro|Cinematic|Credits|Menu|Ingame|MainCamera|Graphics|Atmosphere|WaterBiome)/i.test(a?.class||'')||/(Debug|Helper|Boss|Arena|Kiosk|Bookmark|Capture|Performance|Util|Comparer|Pool|Handler|VFX|Weather|Music|Audio|Achievement|Analytics|Tutorial|Cutscene|Intro|Loader|Lock)/.test(a?.class||'');
 // Central gameplay hubs (SceneContext, GameManager, Player.main...) hold the objects that last a whole session.
 const hubAnchor=a=>!!a&&/^(Scene|Game|World|Level|Session|Player|Main|Run|Match|Stage)\w*?(Context|Manager|Director|Controller|State|Model|Data|Main)?$/.test(a.class)&&!weakAnchor(a);
 // "Count" alone means little in a list: name it after its owner (AmmoSlot._count -> "Ammo Slot Count").
 function nameFor(t,f,label){const n=humanize(label||f.name);if(label||!/^(count|amount|max amount|max count|quantity|value|capacity|limit|size|max|uses|charges)$/i.test(n))return n;return (humanize(t.name.replace(/(Definition|Data|Config|Settings|Model|Info|Component|Behaviour)$/,''))+' '+n).slice(0,80)}
 // Screen / menu state switches are never cheats, whichever rule matched them ("cheatMenuOpen" contains "cheat").
 const uiState=(f)=>{if(typeKind(f)!=='bool')return false;const w=words(f.name),last=w[w.length-1];return /^(open|opened|opening|showing|shown|visible|displayed|hidden|focused|hovered)$/.test(last)||w.some(x=>/^(menu|window|panel|popup|dialog|screen|hud|ui|tooltip|cursor|input)$/.test(x))};
   // Wide list (0.10.562, deep search of "Ask for a cheat"): every number / on-off field the reader can reach, without the
  // name rules. Never drafted as a cheat by itself: only the AI may pick from it for one wish, then Check in game decides.
  const wide=new Map(),WIDE_T=[...NUM,'bool'];
  function addWide(t,f,target){const k=typeKind(f);if(!WIDE_T.includes(k)||f.use?.reads===0||uiState(f)||(/^</.test(f.name)&&!/>k__BackingField$/.test(f.name)))return;const a=target.anchor||null,via=target.via||[];if(!target.static&&!a)return;
   const rank=via.length+(weakAnchor(a)?2:0)-(hubAnchor(a)?1.5:0)-(playerAnchor(a)?2.5:0)+(a?.field==='<find>'&&!playerAnchor(a)?1:0);const key=(t.namespace||'')+'.'+t.name+'.'+f.name,cur=wide.get(key);
   if(!cur||rank<cur.rank)wide.set(key,{rank,n:t.namespace||'',c:t.name,f:f.name,t:k,...(target.static?{s:1}:{a:[a.class,a.namespace||'',a.field],v:via})})}
function add(rule,t,f,target,base,label){if(!label&&uiState(f))return;
  // The game's own code (Mono): never read = can never work; added to something = a multiplier on 0 does nothing, so it becomes a bonus.
  if(!label&&f.use){if(f.use.reads===0)return;if(rule.kind==='multiplier'&&f.use.additive>0&&/(Base|Buff|Bonus|Offset|Extra|Dif|Add)(?:>k__BackingField)?$/.test(f.name))rule={...rule,kind:'bonus'};}const display=nameFor(t,f,label),id=slug(display);const key=(target.anchor?target.anchor.class+'.'+target.anchor.field+'>':'')+t.name+'.'+f.name+'@'+JSON.stringify(target.via||[]);if(keys.has(key))return;keys.add(key);
  let score=rule.score+(target.static?1:0)-(target.via?.length||0)*0.5+(base?0.5:0)-(weakAnchor(target.anchor)?2:0)+(hubAnchor(target.anchor)?1.5:0)-(target.anchor?.field==='<find>'?1:0);if(/debug/i.test(f.name))score-=1;const sideWay=(target.via||[]).some(v=>words(v).some(w=>/^(window|convo|conversation|dialog|dialogue|sign|talking|bin|trash|preview|template|prefab|trap|hitting|hit|target|enemy|attacker|placeable|ghost|dummy|audio|sound|haptic|haptics|rumble|vibration|visual|visuals|vfx|fx|camera|cam|ui|hud|emitter|message|messages|tutorial|network|telemetry|analytics|cosmetic|cosmetics|anim|animator|input|xr|highlight|render)$/.test(w)))||/(Emitter|Haptic|Visuals?|Vfx|Audio|Camera|Message|Cosmetic|Network|Input|Render)/.test(t.name);if(sideWay)score-=3;else if(playerAnchor(target.anchor)){score+=2.5;if(/Settings$/.test(t.name))score+=3}const asset=unityBase(t)==='ScriptableObject'||(target.via||[]).some(v=>/(Manifest|Database|Catalog|Collection|Library|Registry|Definitions?)/i.test(v));if(asset&&!playerAnchor(target.anchor))score-=1.5;if(target.static&&/^(Anim|Animator)|(Names|Ids|IDs|Hashes|Keys|Strings|Constants|Params|Parameters|Tags|Layers)$/.test(t.name))return;if(/^</.test(f.name))score+=0.5;
  out.push({id,name:display,...(label?{wrapped:true}:{}),category:rule.category,kind:rule.kind,valueType:typeKind(f),score:Math.round(score*10)/10,target:{class:t.name,namespace:t.namespace,field:f.name,static:!!target.static,anchor:target.anchor||null,via:target.via||[]},reason:`${rule.kind} · ${typeKind(f)} ${t.name}.${f.name}`+(target.anchor?` reached from ${target.anchor.class}.${target.anchor.field}${target.via.length?'.'+target.via.join('.'):''}`:' (static)')})}
 for(const t of asm.types){if(!usable(t)||enumOf(t))continue;for(const f of t.fields){if(!f.static||f.literal)continue;const k=typeKind(f);let hit=false;addWide(t,f,{static:true});for(const rule of RULES){if(rule.type.includes(k)&&rule.re.test(plain(f.name))&&rule.kind!=='vital'&&rule.kind!=='currency'){add(rule,t,f,{static:true});hit=true;break}}if(!hit){const j=judge(f,k,t.name,[]);if(j&&j.kind!=='vital'&&j.kind!=='currency'&&j.kind!=='drain')add(j,t,f,{static:true})}}}
 for(const r of reach){const base=unityBase(r.type);for(const f of allFields(r.type)){if(f.static||f.literal)continue;
  // A copy of another value ("wallet = walletSlot.stack"): the cheat goes on the original instead.
  if(f.use?.mirror&&r.via.length<3){const A=allFields(r.type).find(x=>x.name===f.use.mirror[0]&&!x.static&&x.type.kind==='class'&&x.type.def),At=A&&byDef.get(A.type.def),B=At&&allFields(At).find(x=>x.name===f.use.mirror[1]&&!x.static);if(B&&NUM.includes(typeKind(B))){const j=judge(f,typeKind(B),r.type.name,r.via);if(j){add(j,At,B,{anchor:{class:r.anchor.class,namespace:r.anchor.namespace,field:r.anchor.field},via:[...r.via,A.name]},unityBase(At),humanize(plain(f.name)));continue}}}
  const k=typeKind(f);const target={anchor:{class:r.anchor.class,namespace:r.anchor.namespace,field:r.anchor.field},via:r.via};let hit=false;addWide(r.type,f,target);for(const rule of RULES){if(rule.type.includes(k)&&rule.re.test(plain(f.name))){add(rule,r.type,f,target,base);hit=true;break}}if(!hit){let j=judge(f,k,r.type.name,r.via),label=null;
   if(!j&&r.via.length&&/^(value|val|amount)$/.test(words(f.name).at(-1)||'')&&!words(f.name).some(x=>/^(cached|last|prev|previous|old|default|initial|display|target)$/.test(x))&&(allFields(r.type).filter(x=>!x.static&&NUM.includes(typeKind(x))).length<=3||/* 2026-12-08 (7 Days to Die Stat.m_value under Health) */words(f.name).filter(x=>x!=='m').join(' ')==='value')){label=r.via[r.via.length-1];j=judge({name:label},k,r.type.name,r.via.slice(0,-1))}
   if(!j&&f.type.kind==='valuetype'&&f.type.def!=null){const st=byDef.get(f.type.def),nums=st&&!enumOf(st)&&usable(st)?st.fields.filter(x=>!x.static&&!x.literal):[];if(nums.length===1&&NUM.includes(typeKind(nums[0]))){const ik=typeKind(nums[0]);let wj=judge({name:f.name},ik,r.type.name,r.via);if(wj&&wj.kind==='reduce'&&/(price|cost)/i.test(f.name)&&!r.via.some(v=>v.endsWith('[]')))wj=null;if(wj){const before=out.length;add(wj,r.type,{...nums[0],name:f.name+'.'+nums[0].name},target,base,humanize(plain(f.name)));if(out.length>before&&(st.methods||[]).some(mm=>/^(ToDecimal|FromDecimal|ToFloat|FromFloat|ToDouble)$/.test(mm.name))&&ik!=='float'&&ik!=='double')out[out.length-1].valueScale=100;}}}
   if(j)add(j,r.type,f,target,base,label)}}}
 // 4. cheat-flag enums (e.g. GameModeOption NoCost / NoOxygen) and the static field that holds the active flags
 const flagEnums=[];
 for(const t of asm.types){if(!enumOf(t))continue;const members=t.fields.filter(f=>f.static&&f.literal&&Number.isInteger(f.value));const cheaty=members.filter(m=>/^(No[A-Z]|Infinite|Unlimited|God|Free|Fast|Instant)/.test(m.name)&&m.value>0&&(m.value&(m.value-1))===0);
  if(cheaty.length<2)continue;const holders=[];for(const h of asm.types){if(!usable(h))continue;for(const f of h.fields)if(f.static&&!f.literal&&f.type.kind==='valuetype'&&f.type.def===t.index)holders.push({class:h.name,namespace:h.namespace,field:f.name})}
  flagEnums.push({enum:t.name,holders,flags:cheaty.map(m=>({name:m.name,value:m.value}))});
  holders.sort((a,b)=>Number(/cheat/i.test(b.field))-Number(/cheat/i.test(a.field)));for(const h of holders.slice(0,1))for(const m of cheaty){const key='flag:'+h.class+'.'+h.field+':'+m.value;if(keys.has(key))continue;keys.add(key);out.push({id:slug(humanize(m.name)),name:humanize(m.name),category:'Cheats',kind:'flag',valueType:'int',score:8,target:{class:h.class,namespace:h.namespace,field:h.field,static:true,mask:m.value,anchor:null,via:[]},reason:`flag ${t.name}.${m.name} (${m.value}) in ${h.class}.${h.field}`})}}
 // 5. developer console commands the game already has
 const commands=[];for(const t of asm.types){if(!usable(t))continue;for(const m of t.methods){const x=/^(OnConsoleCommand_|ConsoleCommand_|Cmd_?|Command_)(\w+)$/.exec(m.name);if(x)commands.push({command:x[2].toLowerCase(),class:t.name,method:m.name})}}
 // 6. Entitas (ECS) games: numbers live in components, not on objects. The generated code gives every context
 // (Contexts.sharedInstance.gameState) unique components (gameState.gold / ReplaceGold) and entities with typed getters;
 // the player's entity carries a flag (isPlayerControlled). Targets: anchor Contexts.<entitas>, via [context] for unique
 // components or [context, playerFlag] for the player's components; class = component name, field = its one number.
 {const ctxs=asm.types.find(t=>usable(t)&&t.name==='Contexts'&&t.methods.some(m=>m.name==='get_sharedInstance'&&m.static&&m.params===0));
  const lc=s=>s.charAt(0).toLowerCase()+s.slice(1),byName=new Map(asm.types.filter(usable).map(t=>[t.name,t]));
  const PFLAG=/^get_is(PlayerControlled|Player|LocalPlayer|Player1|PlayerCharacter|MainPlayer|ControlledByPlayer|Hero)$/;
  const XP=/^(experience|exp|xp|level|skill points?|skillpoints|talent points?|perk points?|points|souls|karma)$/i;
  if(ctxs)for(const g of ctxs.methods){if(g.static||g.params!==0||!/^get_[a-z]\w*$/.test(g.name)||g.returns?.kind!=='class'||!g.returns.def)continue;const ctxName=g.name.slice(4),ct=byDef.get(g.returns.def);if(!ct||!/Context$/.test(ct.name))continue;
   const et=byName.get(ct.name.replace(/Context$/,'Entity'));const flag=et&&et.methods.find(m=>PFLAG.test(m.name)&&m.params===0&&!m.static);
   for(const [holder,via,unique] of [[ct,[ctxName],true],[et,flag?[ctxName,flag.name.slice(4)]:null,false]]){if(!holder||!via)continue;
    for(const m of holder.methods){const x=/^Replace([A-Z]\w*)$/.exec(m.name);if(!x||m.params!==1||m.static)continue;const comp=x[1];if(!holder.methods.some(k=>k.name==='get_'+lc(comp)&&k.params===0))continue;
     const cp=byName.get(comp+'Component')||byName.get(comp);if(!cp)continue;const nums=allFields(cp).filter(f=>!f.static&&!f.literal);if(nums.length!==1||!NUM.includes(typeKind(nums[0])))continue;const k=typeKind(nums[0]);
     if(/(Timer|Cooldown|Delay|Duration|Index|Id|ID|Count|Seed|Version|Layer|Sorting|Order|Frame|Tick)$/.test(comp)||/^(Input|Ui|UI|Gui|GUI|Camera|Audio|Sound|Music|Debug|Spawn|Spawner|Grid|Portal|Checkpoint|Quest|Tutorial)/.test(comp))continue;
     let rule=judge({name:comp},k,comp,[]);if(!rule&&XP.test(words(comp).join(' '))&&k!=='double')rule={kind:'currency',category:'Player',score:6};if(!rule||!['vital','currency','multiplier','bonus'].includes(rule.kind))continue;
     // Player components only for the flagged entity; unique context components are the game's own single values.
     if(!unique&&!['vital','currency'].includes(rule.kind))continue;
     const key='entitas:'+ctxName+':'+comp+':'+via.length;if(keys.has(key))continue;keys.add(key);const display=humanize(comp);
     out.push({id:slug(display),name:display,category:rule.category,kind:rule.kind,valueType:k,score:8.5,entitas:true,target:{class:comp,namespace:'',field:nums[0].name,static:false,anchor:{class:'Contexts',namespace:ctxs.namespace||'',field:'<entitas>'},via},reason:`${rule.kind} · Entitas ${unique?'unique':'player'} component ${comp}.${nums[0].name} in ${ctxName}`})}}}}
   // Actions (0.10.565): functions with no inputs and no result on the game's manager objects (singletons / the player's own
  // components). Only names; never run here. Life-cycle, network, property and destructive-looking names are left out.
  const ACT_SKIP=/^(Awake|Start|Update|FixedUpdate|LateUpdate|OnEnable|OnDisable|OnDestroy|OnGUI|OnValidate|Reset|Finalize|Dispose|Main)$|^(OnApplication|get_|set_|add_|remove_|Cmd|Rpc|Target|UserCode_|InvokeUserCode_|Serialize|Deserialize|OnSerialize|OnDeserialize|OnStartClient|OnStartServer|OnStopClient|OnStopServer|Weaved|MirrorProcessed|op_|_)/,ACT_BAD=/(Delete|Wipe|Erase|Reset|Clear|Quit|Exit|Uninstall|NewGame|Overwrite|Purge|Destroy|Remove|Kick|Ban|Disconnect|Shutdown|Crash|Upload|Report|Purchase|Buy(?!back)|Logout|SignOut|Unlink|Abandon|Forfeit|Restart|Host|Server|Client|Lobby|Invite|Matchmak|Steam|Multiplayer|Online|Network)/i;
  const actionList=()=>{const q=require('./research-quality.cjs'),out=[],seen=new Set();for(const a of anchors){const t=a.type;if(!t||!usable(t)||ACT_BAD.test(t.name))continue;if(!q.gameplayCandidate({kind:'toggle',target:{class:t.name,namespace:t.namespace,field:'x',anchor:{class:a.class,namespace:a.namespace},via:[]}}))continue;for(const m of t.methods){if(m.params!==0||m.returns?.kind!=='void'||!/^[A-Za-z][A-Za-z0-9_]{2,79}$/.test(m.name)||ACT_SKIP.test(m.name)||ACT_BAD.test(m.name))continue;const key=t.namespace+'.'+t.name+'.'+m.name;if(seen.has(key))continue;seen.add(key);out.push({n:t.namespace||'',c:t.name,a:m.static?'':a.field,m:m.name});if(out.length>=8000)return out}}return out};
  const wideList=()=>{const q=require('./research-quality.cjs');return [...wide.values()].filter(w=>q.gameplayCandidate({kind:'multiplier',target:{class:w.c,namespace:w.n,field:w.f,anchor:w.a?{class:w.a[0],namespace:w.a[1]}:null,via:w.v||[]}})).sort((x,y)=>x.rank-y.rank).slice(0,20000).map(({rank,...w})=>w)};
// rank, keep the best per id
 out.sort((a,b)=>b.score-a.score||a.target.via.length-b.target.via.length||a.name.localeCompare(b.name));const ids=new Map(),candidates=[],same=new Set();
 for(const c of out){if(!require('./research-quality.cjs').gameplayCandidate(c))continue;const field=c.target.class+'.'+c.target.field+(c.target.mask?':'+c.target.mask:'')+(c.wrapped?'#'+c.name:'');if(same.has(field))continue;same.add(field);let id=c.id;if(ids.has(id)){const n=ids.get(id)+1;ids.set(id,n);id=id+'-'+n}else ids.set(id,1);candidates.push({...c,id});if(candidates.length>=maxCandidates)break}
 const normalized=require('../engine/research-options.cjs').normalize(candidates.map(c=>({...c,research:{kind:c.kind,target:c.target}}))).options;
 // "Gold (Gold)" only because a weak duplicate (score < 5, never drafted) shares the name: keep the plain name.
 const base=c=>c.research?.displayBase,strong=normalized.filter(c=>c.score>=5);for(const c of strong){const b=base(c);if(b&&strong.filter(x=>base(x)===b).length===1)c.name=b}
 return {engine:'unity-mono',assemblySha256:sha256,stats:{types:asm.typeCount,fields:asm.fieldCount,methods:asm.methodCount,anchors:anchors.length,reachableClasses:reach.length},anchors:anchors.map(({class:c,namespace,field})=>({class:c,namespace,field})),candidates:normalized.map(({research,...c})=>({...c,description:require('../engine/option-descriptions.cjs').usageDescription(c,{draft:true})})),flagEnums,consoleCommands:commands.slice(0,300),wide:wideList(),actions:actionList()};
}

// Draft options for a definition. Drafts carry no test records, so the app keeps them unavailable.
// Draft options for a definition. Drafts carry no test records, so the app keeps them unavailable.
const SHAPES={bonus:{type:'number',min:0,max:20,step:0.5,default:5},multiplier:{type:'number',min:0.25,max:5,step:0.25,default:2},reduce:{type:'number',min:0,max:1,step:0.05,default:0.25},currency:{type:'number',min:0,max:999999,step:1,default:99999}};
const optionShape=kind=>SHAPES[kind]||{type:'toggle',min:1,max:1,step:1,default:1};
// "Curr Health" -> "Lock Health", "Curr Rads" -> "Keep Rads Low", "Gold" -> "Set Gold".
const ABBR=[[/\bMultipier\b/g,'Multiplier'],[/\bWallet\b/g,'Money'],[/\bLand Speed Base\b/g,'Walk Speed'],[/\b(\w+) Base$/g,'$1'],[/\bPrimary Currency\b/g,'Money'],[/\bSoft Currency\b/g,'Money'],[/\bHard Currency\b/g,'Premium Currency'],[/\bDist\b/g,'Distance'],[/\bMult\b/g,'Multiplier'],[/\bSpd\b/g,'Speed'],[/\bDmg\b/g,'Damage'],[/\bHp\b/g,'HP'],[/\bRegen\b/g,'Regeneration'],[/\bCd\b/g,'Cooldown'],[/\bAmt\b/g,'Amount'],[/\bQty\b/g,'Quantity'],[/\bMax\b/g,'Max'],[/\bMin\b/g,'Min'],[/\bPos\b/g,'Position'],[/\bVel\b/g,'Velocity'],[/\bAccel\b/g,'Acceleration'],[/\bInv\b/g,'Inventory'],[/\bXp\b/g,'XP']];
function friendly(kind,name){let n=String(name||'').replace(/\s+/g,' ').trim();for(const [re,to] of ABBR)n=n.replace(re,to);if(kind==='toggle'||kind==='flag'){const s=n.replace(/\s+(On|Enabled|Enable|Active|Flag|Toggle|Is On)$/i,'').trim()||n;const t=s.replace(/^(Cheats?|Debug|Dev)\s+/i,'').trim();n=t.split(' ').length>=2?t:s;}return n.replace(/\b([a-z])/g,(m,c)=>c.toUpperCase());}
// "Speed" alone says nothing: name the game object when it is not the player ("NPC Travel Speed", "Animal Water Speed Multiplier").
function contextName(c){const n=optionName(c.kind,c.name),cls=String(c.target?.class||'');if(/(Player|Char|Character|Hero|Avatar|Survivor|Controller|Movement|Motor)/.test(cls))return n;if(!/^(Set |Lock |Keep )?(Speed|Velocity|Forward Speed|Travel Speed|Turn Speed|Water Speed Multiplier|Speed Multiplier|Multiplier|Amount|Value|Power|Force|Range)( Bonus)?$/i.test(n.replace(/\s*\(.*\)$/,'')))return n;
 const who=cls.replace(/(AI|Manager|Script|Data|Info|Component|Behaviour|Settings|Config)$/,'').replace(/([a-z0-9])([A-Z])/g,'$1 $2').replace(/^NPC\s*/,'NPC ').trim()||cls;return (who+' '+n.replace(/\s*\(.*\)$/,'')).replace(/\s+/g,' ').slice(0,80);}
function optionName(kind,name){const n=friendly(kind,String(name||'').replace(/^(Curr|Current|Cur)\s+/,'').replace(/(?<=[A-Za-z0-9])\s*(Prop|Property)$/,''));if(kind==='bonus')return (n.replace(/\s+(Bonus|Buff|Base|Offset|Add|Extra)$/i,'')+' Bonus').slice(0,80);return kind==='vital'?'Lock '+n:kind==='drain'?'Keep '+n+' Low':kind==='currency'?'Set '+n:n}
const STEM_NOISE=/^(multiplier|mult|reduced|refresh|base|default|initial|modifier|scale|factor|value|amount|current|curr|global)$/;
function stemOf(c){return (c.target?.class||'')+'|'+String(c.name||'').toLowerCase().split(/[^a-z0-9]+/).filter(w=>w&&!STEM_NOISE.test(w)).join(' ');}
function collapse(list){const best=new Map();for(const c of list){const k=stemOf(c),cur=best.get(k);if(!cur||c.score>cur.score||(c.score===cur.score&&String(c.name).length<String(cur.name).length))best.set(k,c);}const keep=new Set(best.values());return list.filter(c=>keep.has(c));}
function draftOptions(result,{minScore=5}={}){
 return collapse(result.candidates.filter(c=>c.score>=minScore)).map(c=>({
  id:c.id,name:contextName(c),category:c.category,...optionShape(c.kind),...(c.valueScale>1?{valueScale:c.valueScale}:{}),
  description:c.description||require('../engine/option-descriptions.cjs').usageDescription(c,{draft:true}),
  research:{kind:c.kind,target:c.target,score:c.score},verifications:[],runtimeChecks:[]}));
}
module.exports={research,draftOptions,optionShape,optionName,contextName,friendly,collapse};
