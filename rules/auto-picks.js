'use strict';
// Default tricks. When Check in game reads the game's own values (Unreal scan rows today), the obvious
// gameplay numbers are picked by name and become tricks right away: money, health, mana, stamina, ammo and skill /
// attribute points. Strict whole-word names only; anything unclear is left for Improve with AI. Every pick still has to
// pass the normal Check in game (applied, read back, restored) or it is hidden.

const words=s=>String(s||'').replace(/^m_(?:[a-z]{1,3}(?=[A-Z]))?/,'').replace(/^b(?=[A-Z])/,'').replace(/\[\d+\]$/,'')
  .replace(/([a-z0-9])([A-Z])/g,'$1 $2').replace(/([A-Z])([A-Z][a-z])/g,'$1 $2').replace(/[_\s]+/g,' ').trim().toLowerCase();
// fields that only hold "the value" of their owner: the name comes from the step before (HealthPool.Data.CurrentValue)
const GENERIC=/^(current|cur)? ?(value|amount|count|quantity|val)$|^current$/;
// a step that carries no meaning of its own
const FILLER=/^(data|state|info|component|comp|stats?|attributes?|attribute set|set|values?|resource|pool|struct)$/;
const BAD=/\b(max|maximum|min|minimum|last|previous|prev|old|reserved|base|applied|regen|regeneration|rate|delay|threshold|cost|damage|mult|multiplier|modifier|percent|percentage|pct|ratio|scale|time|timer|count ?down|cooldown|effect|limit|cap|capacity|needed|next|per|from|added|gain|loss|lost|spent|total|earned|bonus|reward|drop|price|offset|index|id|debug|ui|hud|widget|display|text|sound|anim|fx|vfx|camera|default|initial|start|starting|target|desired|pending|temp|cached?|log|enemy|npc|ai|boss)\b/;
const MONEY=/^(money|gold|coins?|cash|credits?|currency|funds|wallet|gold coins|bucks|dollars|silver|gil|zenny|caps|bottle caps|souls|scrap|eridium|gems)$/;
const VITAL=/^(health|hp|hit points|life|mana|mp|magic|stamina|energy|oxygen|o2|shield|shields|armor|armour|fuel|battery|focus|rage|sanity|hunger|thirst|ammo|ammunition)$/;
const POINTS=/^(skill|attribute|mastery|perk|ability|talent|upgrade|research|stat|merit|tech|level up|passive|active) points?$/;

function statOf(field,via){let s=words(field).replace(/^(current|cur)\s+/,'').replace(/\s+(var|value|amount)$/,'');
  if(!s||GENERIC.test(words(field))){const steps=(via||[]).slice().reverse().map(v=>({w:words(v),idx:/\[(\d+)\]$/.exec(v)?.[1]}));
    const st=steps.find(x=>x.w&&!FILLER.test(x.w));if(!st)return null;
    s=st.w.replace(/\s+(pool|component|comp|state|data|info)$/,'').replace(/^(player|character|hero|pc)\s+/,'');
    if(st.idx!==undefined&&st.idx!=='0')return null; /* Currency[1..] are other currencies: only the first one is the main money */}
  return s.replace(/^(player|character|hero|pc|my|the)\s+/,'').trim()||null}

// money and points that sit on an item, weapon or shop are prices, not yours (TQ2 RerollCosts.GoldAmount, a weapon's CashValue)
const NOT_YOURS=/\b(weapon|item|loot|pickup|equipment|gear|shop|vendor|store|merchant|chest|crafting|craft|reroll|recipe|quest|mission|bounty|enemy|npc)\b/;
const sing=s=>s.replace(/\b(\w{3,})s\b/g,'$1');
function kindOf(stat,row){if(!stat||BAD.test(stat)||BAD.test(sing(words(row.field))))return null;
  const path=(row.via||[]).map(v=>sing(words(v))).join(' ');if((row.via||[]).some(v=>BAD.test(sing(words(v)))&&!FILLER.test(words(v))))return null;
  const v=Number(row.value);if(!Number.isFinite(v)||v<0)return null;const type=String(row.type||'');
  if(/bool|byte|enum|name|str|object/i.test(type))return null;
  if((MONEY.test(stat)||POINTS.test(stat))&&NOT_YOURS.test(path))return null;
  if(MONEY.test(stat))return /int/i.test(type)||Number.isInteger(v)?{kind:'currency',cat:'Inventory',group:'money'}:null;
  if(POINTS.test(stat))return Number.isInteger(v)&&v<100000?{kind:'currency',cat:'Player',group:stat}:null;
  if(VITAL.test(stat))return v>0?{kind:'vital',cat:/ammo/.test(stat)?'Combat':'Player',group:stat.replace(/^(hp|hit points|life)$/,'health').replace(/^(mp|magic)$/,'mana').replace(/^ammunition$/,'ammo').replace(/^o2$/,'oxygen').replace(/^shields$/,'shield').replace(/^armour$/,'armor')}:null;
  return null}

const title=s=>s.replace(/\b[a-z]/g,c=>c.toUpperCase());
function nameOf(k,stat){if(k.group==='money')return 'Set '+(/^(money|currency|cash|funds|wallet)$/.test(stat)?'Money':title(stat));
  if(k.kind==='currency')return 'Set '+title(stat);if(k.group==='ammo')return 'Infinite Ammo';return 'Lock '+title(k.group)}
const DESC={currency:'Sets this number in your game. Found by CheeseDigg in the game\'s own values.',vital:'Keeps this value from going down while the trick is on. Found by CheeseDigg in the game\'s own values.'};

// rows: [{anchor,via,field,class,type,value}] from the Unreal bridge scan. Returns targets for new tricks.
function unreal(rows,{max=8,have=()=>false}={}){const best=new Map();
  for(const r of Array.isArray(rows)?rows:[]){if(!r||!['pawn','controller'].includes(r.anchor)||!Array.isArray(r.via)||r.via.length>3)continue;
    const stat=statOf(r.field,r.via),k=kindOf(stat,r);if(!k)continue;
    const target={namespace:'',class:String(r.class||'').slice(0,80),field:r.field,anchor:r.anchor,via:r.via.slice()};if(have(target))continue;
    // pawn before controller, fewer steps, a pool value over the engine's display copy (HealthVar), a non-zero value
    const score=(r.anchor==='pawn'?2:0)-r.via.length+(GENERIC.test(words(r.field))?2:0)-(/var$/i.test(r.field)?2:0)+(Number(r.value)!==0?1:0);
    const prev=best.get(k.group);if(!prev||score>prev.score)best.set(k.group,{score,k,stat,target})}
  const order=['money','health','ammo','mana','stamina','energy','shield'];
  return [...best.values()].sort((a,b)=>((order.indexOf(a.k.group)+1||9)-(order.indexOf(b.k.group)+1||9))||b.score-a.score).slice(0,max)
    .map(x=>({name:nameOf(x.k,x.stat),kind:x.k.kind,category:x.k.cat,description:DESC[x.k.kind],target:x.target}))}

// 2026-12-16 the game's own movement code. Many Unreal games move the player with their own component instead of the
// engine's CharacterMovement (ASTRONEER: pawn.AstroCharacterMovement.MaxSpeed / JumpVerticalImpulse / Gravity), so the
// engine's Walk Speed, Jump Height, Gravity, Fly Speed and Swim Speed change nothing there. Here the same tricks are
// picked from the game's own movement values; they carry the engine trick's name, and Check in game keeps whichever works.
const MOVE_HOST=/(movement|locomotion|motor)(component|comp)?$/i,NOT_HOST=/param|setting|config|data|turn|override/i,STD_HOST=/^CharacterMovement(Component)?$/;
const MOVES=[
 {name:'Walk Speed',kind:'multiplier',re:/^(max)?(walk|run|ground|move|movement|base)?speed$|^(max)?(walk|run|move)speed$/i,min:50},
 {name:'Jump Height',kind:'multiplier',re:/^jump(z)?(velocity|vertical ?impulse|impulse|power|force|speed|strength|height|z)$/i,min:50},
 {name:'Gravity',kind:'reduce',re:/^(custom)?gravity(scale)?$/i,min:0.05},
 {name:'Fly Speed',kind:'multiplier',re:/(fly|flying|flight).*speed|^max ?fly/i,min:0.05},
 {name:'Swim Speed',kind:'multiplier',re:/swim(ming)?.*speed|^max ?swim/i,min:0.05}];
const MOVE_DESC='The game\'s own movement value for this, found by CheeseDigg (the engine\'s standard one does nothing in this game).';
function movement(rows,{have=()=>false}={}){const best=new Map();
  for(const r of Array.isArray(rows)?rows:[]){if(!r||r.anchor!=='pawn'||!Array.isArray(r.via)||r.via.length!==1)continue;
    const host=String(r.via[0]||''),cls=String(r.class||'');if(STD_HOST.test(host)||STD_HOST.test(cls)||NOT_HOST.test(host)||NOT_HOST.test(cls)||!(MOVE_HOST.test(host)||MOVE_HOST.test(cls)))continue;
    if(/bool|byte|enum|name|str|object|int/i.test(String(r.type||'')))continue;const v=Number(r.value);if(!Number.isFinite(v))continue;
    const f=String(r.field||'').replace(/^m_/,'');if(/min|crouch|slid|sprint ?mult|threshold|accel|time|delay|interp|override|limit|max.*scalar$|damage/i.test(f.replace(/^Max(?=Speed$)/,'')))continue;
    const m=MOVES.find(x=>x.re.test(words(f).replace(/ /g,'')));if(!m||v<m.min)continue;
    const target={namespace:'',class:cls.slice(0,80),field:r.field,anchor:'pawn',via:r.via.slice()};if(have(target))continue;
    const score=-r.via.length+(/^max/i.test(f)?1:0);const prev=best.get(m.name);if(!prev||score>prev.score)best.set(m.name,{score,m,target})}
  return [...best.values()].map(x=>({name:x.m.name,kind:x.m.kind,category:'Movement',description:MOVE_DESC,target:x.target}))}

module.exports={unreal,movement,statOf,kindOf,words};
