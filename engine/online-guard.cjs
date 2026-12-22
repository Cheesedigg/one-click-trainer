'use strict';
// CheeseDigg is for offline / single-player games. A game is refused when:
//   - anti-cheat files sit in its folder (BattlEye, Easy Anti-Cheat, Vanguard ...), which means online play is protected, or
//   - its store page lists it as an MMO / battle royale, or it has no single-player mode at all.
// Co-op games with a single-player mode are allowed, with a note to play solo. There is no switch to turn this off.
// Filename evidence only: game files are never opened, loaded or changed.
const fs=require('node:fs/promises'),path=require('node:path');
// Folder names that mean the same, whatever is inside
const FOLDERS={easyanticheat:'easy-anticheat',battleye:'battleye',eaanticheat:'ea-anticheat'};
const ANTI_CHEAT=[
 {id:'battleye',name:'BattlEye',file:/^(?:BEService(?:_x64)?\.exe|BEClient(?:_x64)?\.dll|BEDaisy\.sys|BELauncher\.ini)$/i},
 {id:'easy-anticheat',name:'Easy Anti-Cheat',file:/^(?:EasyAntiCheat(?:_EOS)?(?:_Setup)?\.exe|EACLauncher\.exe|start_protected_game\.exe|EasyAntiCheat(?:_x64|_x86|_EOS)?\.(?:dll|sys))$/i},
 {id:'ea-anticheat',name:'EA AntiCheat',file:/^EAAntiCheat\..*\.(?:exe|dll|sys|cfg)$/i},
 {id:'mhyprot',name:'HoYoverse anti-cheat',file:/^(?:mhyprot\d*|HoYoKProtect)\.sys$/i},
 {id:'netease',name:'NetEase anti-cheat',file:/^NEP2\.dll$/i},
 {id:'vanguard',name:'Riot Vanguard',file:/^(?:vgc\.exe|vgk\.sys|vgtray\.exe)$/i},
 {id:'faceit',name:'FACEIT Anti-Cheat',file:/^(?:FACEITService\.exe|FACEITClient\.exe|FACEIT\.sys|faceitclient\.dll)$/i},
 {id:'punkbuster',name:'PunkBuster',file:/^(?:PnkBstr[AB]\.exe|pbcl\.dll|pbsv\.dll|pbclgame\.dll)$/i},
 {id:'equ8',name:'EQU8',file:/^(?:equ8_client(?:_x64|_x86)?\.dll|equ8-launcher\.exe)$/i},
 {id:'xigncode',name:'XIGNCODE',file:/^(?:xhunter1\.sys|x3\.xem|xcorona\.xem)$/i},
 {id:'nprotect',name:'nProtect GameGuard',file:/^(?:GameGuard\.des|GameMon(?:64)?\.des|npggNT\.des)$/i},
 {id:'ace',name:'Anti-Cheat Expert',file:/^(?:ACE-Base\.sys|ACE-BASE64\.sys|SGuard64\.exe)$/i}
];
async function antiCheat(dir,{maxFiles=30000,maxDepth=5}={}){
 const found=new Map();let seen=0;
 const hit=(id,full)=>{const s=ANTI_CHEAT.find(x=>x.id===id);if(!found.has(id))found.set(id,{id,name:s.name,file:path.relative(dir,full)})};
 // level by level, so files near the top are always read before the limit is reached
 async function walk(root){let level=[root];for(let depth=0;depth<=maxDepth&&level.length;depth++){const next=[];
  for(const d of level){let entries;try{entries=await fs.readdir(d,{withFileTypes:true})}catch{continue}
   for(const e of entries){if(++seen>maxFiles)return;const full=path.join(d,e.name);
    if(e.isDirectory()){const id=FOLDERS[e.name.toLowerCase()];if(id)hit(id,full);if(!/^(\$|\.)/.test(e.name))next.push(full);continue}
    for(const s of ANTI_CHEAT)if(s.file.test(e.name))hit(s.id,full);}}
  level=next}}
 if(dir)await walk(dir);return [...found.values()];
}
const words=list=>(Array.isArray(list)?list:[]).map(x=>String(x).toLowerCase());
function storeReasons({features,genres,tags,genre}={}){
 const f=words(features),g=[...words(genres),...String(genre||'').toLowerCase().split(/\s*\/\s*/)],t=words(tags),all=[...g,...t];const reasons=[];
 if(all.some(x=>/^(massively multiplayer|mmo|mmorpg|mmofps|battle royale)$/.test(x)))reasons.push('It is an online multiplayer game (MMO / battle royale).');
 const single=f.some(x=>/^single-?player$/.test(x)),multi=f.some(x=>/(multi-?player|online pvp|pvp|co-op|mmo)/.test(x));
 if(f.length&&!single&&multi)reasons.push('It has no single-player mode.');
 if(f.some(x=>/anti-?cheat/.test(x)))reasons.push('Its store page says it uses an anti-cheat system.');
 return reasons;
}
// Well-known games that are only or mainly played online. Used when there is no Steam store page to read (Battle.net, Epic, Riot, Xbox ... builds):
// many of them protect online play on their servers instead of shipping anti-cheat files, so the file scan alone misses them.
const ONLINE_ONLY=/^(?:world of warcraft|overwatch|hearthstone|heroes of the storm|diablo iv|diablo immortal|call of duty|fortnite|valorant|league of legends|legends of runeterra|teamfight tactics|apex legends|destiny 2|rocket league|warframe|street fighter 6|genshin impact|honkai|zenless zone zero|wuthering waves|the finals|rainbow six siege|tom clancy'?s rainbow six siege|counter-strike|dota 2|pubg|playerunknown'?s battlegrounds|final fantasy xiv|the elder scrolls online|elder scrolls online|guild wars 2|lost ark|new world|marvel rivals|the division 2|tom clancy'?s the division 2|fall guys|roblox|escape from tarkov|path of exile|black desert|throne and liberty|sea of thieves|ea sports fc|fifa \d+|battlefield 2042|xdefiant|halo infinite|gran turismo|grand theft auto online|red dead online|world of tanks|world of warships|war thunder|smite|paladins|naraka|delta force|the first descendant|once human|dune: awakening)\b/i;
function nameReasons(name){return name&&ONLINE_ONLY.test(String(name).trim())?['It is an online game.']:[]}
async function check({installPath,storeDetails,tags,genre,name}={}){

 const ac=await antiCheat(installPath);const reasons=[];
 if(ac.length)reasons.push('It ships '+ac.map(a=>a.name).join(', ')+', an anti-cheat system for online play.');
 reasons.push(...nameReasons(name));
 reasons.push(...storeReasons({features:storeDetails?.features,genres:storeDetails?.genres,tags,genre}));
 const f=words(storeDetails?.features),notes=[];if(!reasons.length&&f.some(x=>/(co-op|multi-?player|pvp)/.test(x)))notes.push('Use cheats in single-player only, never in online sessions with other players.');
 if(!reasons.length&&!f.length)notes.push('No store page confirmed that this game is single-player. Only use it offline.');
 return {allowed:!reasons.length,reasons,notes,antiCheat:ac};
}
const message=r=>'CheeseDigg only works with offline single-player games. '+r.reasons.join(' ');
module.exports={check,antiCheat,storeReasons,nameReasons,message,ANTI_CHEAT};
