'use strict';
// Community board key for a game, the same on every PC:
//   Steam: the Steam app id ("1062520")
//   Other stores: "<store>-<first 20 hex of SHA-256 of the store's game id>" (Epic AppName, GOG id, Xbox package, ...).
//   This is also the id store discovery gives the installed game (store-discovery.cjs idFor), so library games match.
// Plain folders that no store knows about have no key: other players could not match them.
const crypto=require('node:crypto');
const STORES=['epic','gog','xbox','ea','ubisoft','battlenet','rockstar','amazon','itch'];
const KEY=/^(?:\d{1,10}|(?:epic|gog|xbox|ea|ubisoft|battlenet|rockstar|amazon|itch)-[0-9a-f]{20})$/;
const BUILD=/^(?:\d{1,12}|hash-[0-9A-F]{16})$/;
function keyFor(store,storeId){if(store==='steam')return /^\d{1,10}$/.test(String(storeId||''))?String(storeId):null;if(!STORES.includes(store)||typeof storeId!=='string'||!storeId||storeId.length>200)return null;return store+'-'+crypto.createHash('sha256').update(storeId).digest('hex').slice(0,20)}
function keyOfDefinition(d){if(/^\d{1,10}$/.test(String(d?.steamAppId||'')))return String(d.steamAppId);const b=d?.storeBinding;return b?keyFor(b.store,b.id):null}
// The build id your copy of a non-Steam game gets in Build Cheats (game-builder localIdentity), from the same store identity
function localBuildId(store,storeId){return 'my-9'+String(parseInt(crypto.createHash('sha256').update(store+':'+storeId).digest('hex').slice(0,12),16)%1e9).padStart(9,'0')}
module.exports={STORES,KEY,BUILD,keyFor,keyOfDefinition,localBuildId};
