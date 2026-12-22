'use strict';
// One trainer for every Unreal Engine game (definitions with adapter "unreal-generic"). UnrealGenericBridge.exe reads
// and writes the game's memory from outside the game; it finds the engine's layout itself, using the object-list and
// name-pool addresses Research found for this exact executable. Cheats are data: research.target names an anchor
// (your pawn, its movement component, your player controller, or the world settings), optional object steps, and a
// property, all by name.
const path=require('node:path');
const {createUnityGenericAdapter}=require('./unity-generic.cjs');
const KINDS={toggle:1,multiplier:3,bonus:3,reduce:3,vital:4,currency:5,drain:6,mode:7};
const ANCHORS=['pawn','movement','controller','world'];
const PROP=/^[A-Za-z0-9_]{1,120}$/,STEP=/^[A-Za-z0-9_]{1,120}(?:\[\d{1,3}\])?$/,OPT=/^[a-z0-9][a-z0-9-]{0,63}$/,HEX=/^0x[0-9a-f]{1,9}$/i,MAX_SLOTS=128;
// Every Unreal game has these: they live in the engine's own Actor, Character movement and World settings classes.
const STANDARD=[
 {id:'god-mode',name:'God Mode',category:'Player',kind:'toggle',target:{anchor:'pawn',field:'bCanBeDamaged',via:[],on:0},reason:'Your character can no longer be damaged (Actor.bCanBeDamaged). Some games use their own health rules too.'},
 {id:'walk-speed',name:'Walk Speed',category:'Movement',kind:'multiplier',target:{anchor:'movement',field:'MaxWalkSpeed',via:[]},reason:'Character movement MaxWalkSpeed.'},
 {id:'jump-height',name:'Jump Height',category:'Movement',kind:'multiplier',target:{anchor:'movement',field:'JumpZVelocity',via:[]},reason:'Character movement JumpZVelocity.'},
 {id:'gravity',name:'Gravity',category:'Movement',kind:'reduce',target:{anchor:'movement',field:'GravityScale',via:[]},reason:'Character movement GravityScale: below 1 is floatier.'},
 {id:'fly-mode',name:'Fly Mode',category:'Movement',kind:'mode',target:{anchor:'movement',field:'MovementMode',via:[],on:5,off:1},reason:'Switches character movement to flying (MOVE_Flying) and back to walking.'},
 {id:'fly-speed',name:'Fly Speed',category:'Movement',kind:'multiplier',target:{anchor:'movement',field:'MaxFlySpeed',via:[]},reason:'Character movement MaxFlySpeed (for Fly Mode).'},
 {id:'swim-speed',name:'Swim Speed',category:'Movement',kind:'multiplier',target:{anchor:'movement',field:'MaxSwimSpeed',via:[]},reason:'Character movement MaxSwimSpeed.'},
 {id:'game-speed',name:'Game Speed',category:'World',kind:'multiplier',target:{anchor:'world',field:'TimeDilation',via:[]},reason:'World TimeDilation: below 1 is slow motion, above 1 speeds the whole game up.'},
 {id:'player-speed',name:'Player Speed',category:'Player',kind:'multiplier',target:{anchor:'pawn',field:'CustomTimeDilation',via:[]},reason:'Your character alone runs faster or slower (Actor.CustomTimeDilation).'}
];
const SHAPES={bonus:{type:'number',min:0.25,max:10,step:0.25,default:2},multiplier:{type:'number',min:0.25,max:5,step:0.25,default:2},reduce:{type:'number',min:0,max:1,step:0.05,default:0.5},currency:{type:'number',min:0,max:999999,step:1,default:99999}};
const SHAPE_OVERRIDES={'game-speed':{min:0.1,max:5,step:0.1,default:0.5}};
const optionShape=(kind,id)=>({...(SHAPES[kind]||{type:'toggle',min:1,max:1,step:1,default:1}),...(SHAPE_OVERRIDES[id]||{})});
// Unreal Engine 3 (v0.10.684) keeps movement values on the Pawn itself and the game clock on WorldInfo. A game that
// renamed one of these simply fails that trick's Check in game (it is hidden), the others still work.
const STANDARD3=[
 {id:'god-mode',name:'God Mode',category:'Player',kind:'toggle',target:{anchor:'controller',field:'bGodMode',via:[]},reason:'The engine\'s own god mode switch (Controller.bGodMode). Some games use their own health rules too.'},
 {id:'health',name:'Health',category:'Player',kind:'vital',target:{anchor:'pawn',field:'Health',via:[]},reason:'Pawn.Health is kept from going down.'},
 {id:'walk-speed',name:'Walk Speed',category:'Movement',kind:'multiplier',target:{anchor:'pawn',field:'GroundSpeed',via:[]},reason:'Pawn.GroundSpeed.'},
 {id:'jump-height',name:'Jump Height',category:'Movement',kind:'multiplier',target:{anchor:'pawn',field:'JumpZ',via:[]},reason:'Pawn.JumpZ.'},
 {id:'swim-speed',name:'Swim Speed',category:'Movement',kind:'multiplier',target:{anchor:'pawn',field:'WaterSpeed',via:[]},reason:'Pawn.WaterSpeed.'},
 {id:'game-speed',name:'Game Speed',category:'World',kind:'multiplier',target:{anchor:'world',field:'TimeDilation',via:[]},reason:'WorldInfo.TimeDilation: below 1 is slow motion, above 1 speeds the whole game up.'},
 {id:'player-speed',name:'Player Speed',category:'Player',kind:'multiplier',target:{anchor:'pawn',field:'CustomTimeDilation',via:[]},reason:'Your character alone runs faster or slower (Actor.CustomTimeDilation).'}
];
// Standard cheats as Research candidates (score 9: engine fields, present in every Unreal game).
const standardCandidates=(engine)=>(engine===3?STANDARD3:STANDARD).map(s=>({...s,score:9,valueType:null,target:{...s.target,via:[...s.target.via]}}));
function slotFor(option){
 if(!option||option.implementation!=='unreal-generic-v1'||!OPT.test(option.id||''))return null;
 const r=option.research,t=r?.target,kind=KINDS[r?.kind];if(!kind||!t||!ANCHORS.includes(t.anchor)||!PROP.test(t.field||''))return null;
 // a step may name a list entry, "Currency[0]" (Unreal Engine 3 lists; the newer Unreal trainer refuses such steps)
 const via=Array.isArray(t.via)?t.via:[];if(via.length>4||via.some(v=>typeof v!=='string'||!STEP.test(v)))return null;
 const slot={id:option.id,kind,anchor:t.anchor,field:t.field,via:via.slice()};
 for(const k of ['on','off'])if(t[k]!==undefined){if(!Number.isFinite(t[k])||Math.abs(t[k])>1e9)return null;slot[k]=t[k]}
 return slot;
}
// Game actions (0.10.612): an option of kind 'action' runs one of the game's own no-argument functions once.
// The bridge gets 'anchor|via.via|Function' and checks everything again in the running game.
const CALL_FN=/^[A-Za-z][A-Za-z0-9_]{0,79}$/;
function callFor(option){if(!option||option.implementation!=='unreal-generic-v1'||option.research?.kind!=='action')return null;const c=option.research.call||{};const via=Array.isArray(c.via)?c.via:[];
 if(!ANCHORS.includes(c.anchor)||via.length>3||via.some(v=>typeof v!=='string'||!PROP.test(v))||!CALL_FN.test(c.function||''))return null;return c.anchor+'|'+via.join('.')+'|'+c.function}
function profileFor(definition,installed){
 const relative=definition?.observedBuild?.executable,exe=typeof relative==='string'?relative.split('/').pop():'';
 if(!/\.exe$/i.test(exe||''))throw Error('This game has no tested executable yet.');
 const sha=String(installed?.sha256||definition.observedBuild?.sha256||'').toUpperCase();if(!/^[A-F0-9]{64}$/.test(sha))throw Error('Install the game before turning on its trainer.');
 const buildId=(b=>/^\d{1,12}$/.test(b)?b:'')(String(installed?.build||definition.observedBuild?.steamBuildId||''));
 // Unreal Engine 3: the trainer finds the engine's tables in the running game, no addresses are needed
 if(definition.unreal?.engine===3)return {engine:3,process:exe,name:String(definition.name||'the game').slice(0,120),sha256:sha,buildId,slots:(definition.options||[]).map(slotFor).filter(Boolean).slice(0,MAX_SLOTS)};
 /* v0.10.723: engines before 4.23 keep their tables in a shape the file search cannot point at. Rather than
    turning the game away, the addresses are left empty and the trainer finds them in the running game. */
 const a=definition.unreal?.addresses||{};const objects=HEX.test(a.objects||'')?a.objects:'0',names=HEX.test(a.names||'')?a.names:'0';
 const slots=(definition.options||[]).map(slotFor).filter(Boolean).slice(0,MAX_SLOTS);
 return {process:exe,name:String(definition.name||'the game').slice(0,120),sha256:sha,buildId:(b=>/^\d{1,12}$/.test(b)?b:'')(String(installed?.build||definition.observedBuild?.steamBuildId||'')), /* other stores: 'hash-…' builds are identified by sha256 alone (the bridge only accepts Steam build numbers) */addresses:{objects,names},slots};
}
function createUnrealGenericAdapter(options={}){return createUnityGenericAdapter({timeoutMs:30000,bridge:path.join(__dirname,'../trainer-runtime/UnrealGenericBridge.exe'),actions:['attach','status','control','restore','detach','probe','pause','pause-state','photo','position','teleport','scan','call','call-off','call-info','fn-survey','struct-info','tables','table-rows','giver','give-item-ue','count-item-ue','item-list-ue'],missing:'The Unreal trainer is not built yet. Run: npm run build -- unreal (scripts\\build-unreal-native.ps1)',...options})}
function moduleFor(id,{createAdapter=createUnrealGenericAdapter}={}){
 return {id,generic:true,actions:{},createAdapter:label=>createAdapter({label:label||'Game'}),
  prepareAttach:(definition,installed)=>{const p=profileFor(definition,installed);if(!p.slots.length&&!(definition.options||[]).some(callFor))throw Error('This game has no cheats the trainer can run yet.');return p},
  prepareControl:(payload,option)=>{if(option?.research?.kind!=='action')return null;if(!payload.enabled)return {action:'call-off',value:{id:payload.id}};const call=callFor(option);if(!call)throw Error('This action cheat is not valid.');return {action:'call',value:{call,id:payload.id}}}};
}
module.exports={STANDARD,standardCandidates,optionShape,slotFor,callFor,profileFor,createUnrealGenericAdapter,moduleFor,KINDS};
