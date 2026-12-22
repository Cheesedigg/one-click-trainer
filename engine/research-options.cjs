'use strict';
// Only identical research targets are duplicates. Similar labels can describe different objects.
function targetKey(option){const r=option?.research,t=r?.target;if(!r?.kind||!t?.class||!t?.field)return null;return JSON.stringify([r.kind,t.namespace||'',t.class,t.field,t.static===true,t.mask??null,t.anchor?[t.anchor.namespace||'',t.anchor.class,t.anchor.field]:null,t.via||[],t.on??null,t.off??null]);}
const evidence=o=>(o.verifications?.length||0)+(o.runtimeChecks?.length||0);
const human=s=>String(s||'').replace(/<(.+)>k__BackingField/,'$1').replace(/([a-z0-9])([A-Z])/g,'$1 $2').replace(/_/g,' ').trim();
function normalize(options){
 const kept=[],seen=new Map();let removed=0,renamed=0;
 for(const original of options){const key=targetKey(original),previous=key&&seen.get(key);if(previous){if(!evidence(original)){removed++;continue;}if(!evidence(previous.option)){kept[previous.index]=original;previous.option=original;removed++;continue;}}
  const index=kept.length;kept.push(original);if(key&&!previous)seen.set(key,{option:original,index});
 }
 const groups=new Map();for(const o of kept){if(!o.research)continue;const base=o.research.displayBase||o.name,key=String(base).trim().toLowerCase();if(!groups.has(key))groups.set(key,[]);groups.get(key).push({o,base});}
 const result=new Map();for(const group of groups.values()){if(group.length<2)continue;const labels=new Set();for(const {o,base} of group){const t=o.research.target||{};let context=human(String(t.class||'').replace(/(Data|Definition|Config|Configuration|Settings|Manager|Asset|Info|Component|Behaviour)$/,''))||human(t.class)||o.id;let name=base+' ('+context+')';if(labels.has(name.toLowerCase())){context=[t.namespace,t.class,...(t.via||[])].filter(Boolean).map(human).join(' / ');name=base+' ('+context+')';}if(labels.has(name.toLowerCase()))name=base+' ('+o.id+')';labels.add(name.toLowerCase());if(name!==o.name){renamed++;result.set(o,{...o,name,research:{...o.research,displayBase:base}});}}}
 return {options:kept.map(o=>result.get(o)||o),removed,renamed};
}
module.exports={targetKey,normalize};
