'use strict';
// 0.10.729 Minimal WebSocket client for Chrome DevTools on 127.0.0.1 only. Node's built-in WebSocket cannot open a
// connection to the very old Chromium inside older NW.js games (Construct 2 exports from 2014-2016), so this speaks the
// plain protocol itself: one HTTP upgrade, masked text frames out, unmasked (possibly fragmented) frames in.
const net=require('node:net'),crypto=require('node:crypto');
const LIMIT=64*1024*1024;
function connect(url,{timeout=8000}={}){
 const u=new URL(url);if(u.protocol!=='ws:'||u.hostname!=='127.0.0.1')return Promise.reject(Error('Only local game connections are allowed'));
 return new Promise((resolve,reject)=>{
  const sock=net.connect({host:'127.0.0.1',port:Number(u.port)});const key=crypto.randomBytes(16).toString('base64');
  let buf=Buffer.alloc(0),open=false,parts=[],closed=false;const handlers={message:()=>{},close:()=>{}};
  const t=setTimeout(()=>{sock.destroy();reject(Error('The game did not answer'))},timeout);
  const api={send(text){if(closed)return;const data=Buffer.from(String(text),'utf8'),mask=crypto.randomBytes(4);let head;
    if(data.length<126){head=Buffer.from([0x81,0x80|data.length])}else if(data.length<65536){head=Buffer.alloc(4);head[0]=0x81;head[1]=0x80|126;head.writeUInt16BE(data.length,2)}else{head=Buffer.alloc(10);head[0]=0x81;head[1]=0x80|127;head.writeBigUInt64BE(BigInt(data.length),2)}
    const body=Buffer.alloc(data.length);for(let i=0;i<data.length;i++)body[i]=data[i]^mask[i&3];sock.write(Buffer.concat([head,mask,body]))},
   close(){if(closed)return;closed=true;try{sock.write(Buffer.from([0x88,0x80,0,0,0,0]))}catch{}sock.end();setTimeout(()=>sock.destroy(),500)},
   on(ev,f){handlers[ev]=f},get open(){return open&&!closed}};
  const frames=()=>{for(;;){if(buf.length<2)return;const op=buf[0]&0x0f,fin=!!(buf[0]&0x80),masked=!!(buf[1]&0x80);let len=buf[1]&0x7f,p=2;
    if(len===126){if(buf.length<4)return;len=buf.readUInt16BE(2);p=4}else if(len===127){if(buf.length<10)return;const big=buf.readBigUInt64BE(2);if(big>BigInt(LIMIT)){sock.destroy();return}len=Number(big);p=10}
    const mk=masked?buf.subarray(p,p+4):null;if(masked)p+=4;if(buf.length<p+len)return;let data=buf.subarray(p,p+len);buf=buf.subarray(p+len);
    if(mk){const d=Buffer.alloc(data.length);for(let i=0;i<data.length;i++)d[i]=data[i]^mk[i&3];data=d}
    if(op===0x8){api.close();return}if(op===0x9){/* ping -> pong */const h=Buffer.from([0x8a,0x80|Math.min(data.length,125)]);sock.write(Buffer.concat([h,Buffer.alloc(4),data.subarray(0,125)]));continue}
    if(op===0x1||op===0x0||op===0x2){parts.push(data);if(parts.reduce((a,b)=>a+b.length,0)>LIMIT){sock.destroy();return}if(fin){const m=Buffer.concat(parts).toString('utf8');parts=[];try{handlers.message(m)}catch{}}}}};
  sock.on('connect',()=>sock.write('GET '+u.pathname+u.search+' HTTP/1.1\r\nHost: 127.0.0.1:'+u.port+'\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: '+key+'\r\nSec-WebSocket-Version: 13\r\n\r\n'));
  sock.on('data',chunk=>{buf=Buffer.concat([buf,chunk]);if(!open){const end=buf.indexOf('\r\n\r\n');if(end<0)return;const head=buf.subarray(0,end).toString('latin1');buf=buf.subarray(end+4);
    const want=crypto.createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    if(!/^HTTP\/1\.1 101/.test(head)||!head.toLowerCase().includes(want.toLowerCase())){clearTimeout(t);sock.destroy();return reject(Error('The game refused the connection'))}
    open=true;clearTimeout(t);resolve(api)}frames()});
  sock.on('error',e=>{clearTimeout(t);if(!open)reject(Error('Could not connect to the game'))});
  sock.on('close',()=>{closed=true;try{handlers.close()}catch{}})})}
module.exports={connect};
