 'use strict';
const SUPPORTED=Object.freeze(['trainer-controls-v1','unity-generic-v1','unreal-generic-v1','portable-numeric-v1','portable-numeric-scalars-v2','overlay-widgets-v1']);
function assess(definition){const required=definition?.requiredRuntimeCapabilities??[];if(!Array.isArray(required)||required.length>16||required.some(x=>typeof x!=='string'||! /^[a-z][a-z0-9-]{1,63}$/.test(x)))return {supported:false,missing:[],message:'This trainer has an invalid runtime requirement. Check for a reviewed catalog update.'};const missing=required.filter(x=>!SUPPORTED.includes(x));return {supported:missing.length===0,missing,message:missing.length?'Update CheeseDigg to use this trainer. Its game support needs a newer app runtime.':''};}
module.exports={SUPPORTED,assess};
