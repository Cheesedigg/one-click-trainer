'use strict';
// Creation Engine adapter (Skyrim) against a fake console bridge: tricks, restore, items and the typed-command guard.
const assert=require('node:assert/strict');const {EventEmitter}=require('node:events');const {PassThrough}=require('node:stream');
const C=require('../engine/creation-live.cjs');
// a pretend Skyrim console
const game={god:false,tim:false,det:true,ai:true,av:{CarryWeight:300,SpeedMult:100,Health:100,Magicka:100,Stamina:100},gs:76,ts:20,items:{},typed:[]};
function reply(c){game.typed.push(c);let m;
 if(c==='tgm'){game.god=!game.god;return 'God Mode '+(game.god?'enabled':'disabled')+'.'}
 if(c==='tim'){game.tim=!game.tim;return 'Immortal Mode '+(game.tim?'enabled':'disabled')+'.'}
 if(c==='tdetect'){game.det=!game.det;return 'AI Detection is  '+(game.det?'On':'Off')}
 if(c==='tai'){game.ai=!game.ai;return 'All AI Processing is  '+(game.ai?'On':'Off')}
 if((m=/^player\.getbaseav (\w+)$/.exec(c)))return 'GetBaseActorValue: '+m[1]+' >> '+game.av[m[1]].toFixed(2);
 if((m=/^player\.setav (\w+) (-?[\d.]+)$/.exec(c))){game.av[m[1]]=Number(m[2]);return ''}
 if(c==='getgs fJumpHeightMin')return 'GameSetting fJumpHeightMin >> '+game.gs.toFixed(2);
 if((m=/^setgs fJumpHeightMin (-?[\d.]+)$/.exec(c))){game.gs=Number(m[1]);return ''}
 if(c==='show timescale')return 'Value = '+game.ts.toFixed(4);
 if((m=/^set timescale to (-?[\d.]+)$/.exec(c))){game.ts=Number(m[1]);return ''}
 if((m=/^player\.getitemcount (\w+)$/.exec(c)))return 'GetItemCount >> '+(game.items[m[1].toUpperCase()]||0).toFixed(2);
 if((m=/^player\.additem (\w+) (\d+)$/.exec(c))){const k=m[1].toUpperCase();game.items[k]=(game.items[k]||0)+Number(m[2]);return ''}
 if((m=/^help "(\w)" 4 (\w{4})$/.exec(c)))return m[2]==='WEAP'?"WEAP:  (00012EB7) 'Iron Sword'\nWEAP:  (000001F6) 'GasTrap Dummy'":m[2]==='ALCH'?"ALCH:  (00064B2E) 'Red Apple'":'';
 return ''}
function fakeSpawn(){const p=new EventEmitter();p.stdin=new PassThrough();p.stdout=new PassThrough();p.stderr=new PassThrough();let buf='';
 p.stdin.on('data',d=>{buf+=d;let i;while((i=buf.indexOf('\n'))>=0){const line=buf.slice(0,i);buf=buf.slice(i+1);let out='ok';
  if(line.startsWith('run ')){const cmds=line.slice(4).split('\x1f');for(const c of cmds)assert.match(c,/^[A-Za-z0-9 ._"'():,-]{1,120}$/,'only plain console commands are typed');out='ok '+Buffer.from(["SetConsoleOutputFilename >> 'cheesedigg_a.txt'",...cmds.map(reply)].join('\n')).toString('base64')}
  p.stdout.write(out+'\n')}});p.kill=()=>{};return p}
const install='X:/Skyrim';
(async()=>{
 const opts=C.TRICKS.filter(t=>!t.games||t.games.includes('skyrim')).map(C.optionFor);assert.equal(opts.length,16);assert.ok(C.TRICKS.some(t=>t.key==='ap'&&t.games.includes('fo4')),'Fallout 4 has action points');assert.ok(opts.every(o=>C.slotFor(o)));
 assert.equal(C.slotFor({id:'x',implementation:'creation-live-v1',cr:{key:'player.kill'}}),null,'unknown keys are refused');
 assert.equal(C.pruneOptions([...opts,{...opts[0],id:'cr-dup'}]).length,opts.length,'the same trick counts once');
 const prof={executable:install+'/SkyrimSE.exe',install,name:'Skyrim',appId:'489830',world:'Tamriel',slots:opts.map(C.slotFor)};
 let hold=0,rel=0;const a=C.createCreationAdapter({label:'Skyrim',spawnProcess:fakeSpawn,findProcs:async()=>[{pid:4242}],sleep:async()=>{},keys:()=>({hold(){hold++},release(){rel++}})});
 await a.handle('attach',prof);await a.handle('discover',{existing:opts});let s=await a.handle('status');
 assert.equal(s.values['cr-carry'],300);assert.equal(s.values['cr-jump'],76);assert.equal(s.values['cr-timescale'],20);
 s=await a.handle('control',{id:'cr-god',enabled:true,value:1});assert.equal(game.god,true);assert.equal(s.controls['cr-god'],1);
 s=await a.handle('control',{id:'cr-detect',enabled:true,value:1});assert.equal(game.det,false,'invisible = AI detection off');
 s=await a.handle('control',{id:'cr-carry',enabled:true,value:5000});assert.equal(game.av.CarryWeight,5000);assert.equal(s.values['cr-carry'],5000);
 s=await a.handle('control',{id:'cr-carry',enabled:true,value:99999999});assert.equal(game.av.CarryWeight,100000,'values are kept in range');
 await a.handle('control',{id:'cr-jump',enabled:true,value:300});assert.equal(game.gs,300);
 await a.handle('control',{id:'cr-timescale',enabled:true,value:100});assert.equal(game.ts,100);
 await a.handle('control',{id:'cr-gold',enabled:true,value:1000});assert.equal(game.items.F,1000);
 const it=await a.handle('items-creation');assert.deepEqual(it.items.map(x=>x.name),['Iron Sword','Red Apple'],'dummy items are left out');
 const g=await a.handle('give-item-creation',{key:'00064B2E',amount:3});assert.deepEqual(g,{before:0,after:3});
 await assert.rejects(a.handle('give-item-creation',{key:'player.kill',amount:1}),/Choose an item/);
 s=await a.handle('control',{id:'cr-carry',enabled:false});assert.equal(game.av.CarryWeight,300,'off puts the game’s own value back');
 await a.handle('detach');assert.equal(game.god,false);assert.equal(game.det,true);assert.equal(game.gs,76);assert.equal(game.ts,20,'detach restores everything');
 assert.ok(hold>0&&hold===rel,'the panel key steps aside only while typing');
 console.log('test-creation-live ok');process.exit(0)})().catch(e=>{console.error(e);process.exit(1)});
