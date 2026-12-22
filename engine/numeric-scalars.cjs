'use strict';
const TYPES=Object.freeze({int8:{scan:'i8',width:1,min:-128,max:127,integer:true},uint8:{scan:'u8',width:1,min:0,max:255,integer:true},int16:{scan:'i16',width:2,min:-32768,max:32767,integer:true},uint16:{scan:'u16',width:2,min:0,max:65535,integer:true},int32:{scan:'i32',width:4,min:-2147483648,max:2147483647,integer:true},uint32:{scan:'u32',width:4,min:0,max:4294967295,integer:true},float32:{scan:'f32',width:4,min:-1e9,max:1e9,integer:false},float64:{scan:'f64',width:8,min:-1e12,max:1e12,integer:false}});
for(const value of Object.values(TYPES))Object.freeze(value);
function forScan(scan){return Object.entries(TYPES).find(([,d])=>d.scan===scan)?.[0]||null;}
function valid(type,n){const d=TYPES[type];return !!d&&Number.isFinite(n)&&n>=d.min&&n<=d.max&&(!d.integer||Number.isInteger(n));}
function normalize(type,n){return type==='float32'?Math.fround(n):n;}
module.exports={TYPES,forScan,valid,normalize};
