'use strict';
// Plain-language descriptions for cheats found automatically (their names come from the game's own variable names).
// Used when a cheat has no hand-written description. Matches whole words of the name (snake_case / camelCase).
const words=s=>String(s||'').replace(/([a-z0-9])([A-Z])/g,'$1 $2').replace(/[_.\-]+/g,' ').toLowerCase().split(/\s+/).filter(Boolean);
const RULES=[
 [w=>w.includes('speed')&&w.includes('game'),'Speeds the whole game up or slows it down. 1 is normal speed, 2 is twice as fast, 0.5 is half speed.'],
 [w=>w.some(x=>/^(gold|money|cash|coins?|credits?|dollars?|currency|funds|wallet)$/.test(x))&&w.some(x=>/^(bonus|starting|start)$/.test(x)),'Extra or starting money the game adds at a certain moment (for example at the start of a wave or run).'],
 [w=>w.some(x=>/^(gold|money|cash|coins?|credits?|dollars?|currency|funds|wallet)$/.test(x)),'Your money. Set a high number to buy anything you want.'],
 [w=>w.some(x=>/^(gems?|crystals?|souls?|tokens?|scrap|materials?)$/.test(x)),'A currency or resource you collect. Set a high number to have plenty.'],
 [w=>w.includes('max')&&w.some(x=>/^(health|hp|life)$/.test(x)),'Your maximum health. Raise it to survive more hits.'],
 [w=>w.some(x=>/^(health|hp|life)$/.test(x))&&w.some(x=>/^(regen|regeneration)$/.test(x)),'How fast health comes back on its own.'],
 [w=>w.some(x=>/^(health|hp)$/.test(x))&&w.includes('enemy'),'Enemy health. Lower it to make enemies easier to kill.'],
 [w=>w.some(x=>/^(health|hp)$/.test(x))&&w.includes('accessibility'),'Difficulty setting for enemy health. Lower numbers make enemies weaker.'],
 [w=>w.some(x=>/^(health|hp)$/.test(x)),'Your health. Set it high so you don’t die. Some games save this value and only use it at certain moments.'],
 [w=>w.includes('lives'),'How many lives you have left.'],
 [w=>w.some(x=>/^(stamina|energy)$/.test(x)),'Your stamina/energy. Set it high so you never run out.'],
 [w=>w.some(x=>/^(mana|mp)$/.test(x)),'Your mana. Set it high to use abilities without running out.'],
 [w=>w.some(x=>/^(ammo|bullets?|arrows?|bombs?)$/.test(x)),'Your ammunition. Set it high so you don’t need to reload or collect more.'],
 [w=>w.some(x=>/^(xp|exp|experience)$/.test(x)),'Your experience points. Raise it to level up faster.'],
 [w=>w.includes('level'),'Your level. Raising it may unlock things, but some games only check it at certain moments.'],
 [w=>w.includes('damage')&&w.includes('enemy'),'Enemy damage. Lower it so enemies hurt you less.'],
 [w=>w.includes('damage')&&w.includes('accessibility'),'Difficulty setting for enemy damage. Lower numbers make enemies hit softer.'],
 [w=>w.some(x=>/^(damage|dmg|attack|strength)$/.test(x)),'How much damage you deal. Raise it to defeat enemies faster.'],
 [w=>w.some(x=>/^(armou?r|defen[cs]e)$/.test(x)),'Your armor/defense. Raise it to take less damage.'],
 [w=>w.includes('speed')&&w.includes('enemy'),'Enemy speed. Lower it to slow enemies down.'],
 [w=>w.includes('speed')&&w.includes('accessibility'),'Difficulty setting for enemy speed. Lower numbers make enemies slower.'],
 [w=>w.includes('speed'),'Movement or action speed. Raise it to go faster.'],
 [w=>w.some(x=>/^(cd|cooldown)$/.test(x)),'Time between attacks or uses. Lower numbers mean faster attacks.'],
 [w=>w.includes('base')&&w.includes('player'),'Your base value before items and bonuses. The game may recalculate the current value from it.'],
 [w=>w.includes('luck'),'Your luck. Raise it for better drops and chances.'],
 [w=>w.includes('crit'),'Critical hits. Raise it for more or stronger critical hits.'],
 [w=>w.includes('dodge'),'Your chance to dodge attacks. Raise it to avoid more hits.'],
 [w=>w.includes('lifesteal'),'Health you get back when you deal damage.'],
 [w=>w.some(x=>/^(score|points?)$/.test(x)),'Your score or points.'],
 [w=>w.some(x=>/^(oxygen|hunger|thirst|food|water|fuel)$/.test(x)),'A survival meter. Set it high so it never runs out.'],
 [w=>w.some(x=>/^(wood|stone|ore|iron|seeds?|potions?)$/.test(x)),'An item or resource you own. Set a high number to have plenty.'],
];
function describe(name,path){const w=words(String(path||'')+' '+String(name||''));for(const [test,text] of RULES)if(test(w))return text;return ''}
module.exports={describe};
