'use strict';
const {parentPort,workerData}=require('node:worker_threads');
try{parentPort.postMessage({ok:true,data:require('./engine-learning.cjs').scan(workerData.folder,workerData.options)});}catch(e){parentPort.postMessage({ok:false,error:e.message});}
