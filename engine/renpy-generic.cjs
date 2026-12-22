'use strict';
// Ren'Py trainer (adapter "renpy-generic"). Before starting the game, CheeseDigg adds one small file to the game's
// "game" folder (zz_cheesedigg.rpy). It opens a local-only connection protected by a secret token and runs a fixed
// set of commands in the game's main thread: read/set numeric story variables, developer console, skip unseen text.
// The file (and its compiled .rpyc) is removed again when the trainer disconnects. Saves are never touched.
const {spawn,execFile}=require('node:child_process'),path=require('node:path'),fs=require('node:fs'),net=require('node:net'),crypto=require('node:crypto');
const OPT=/^[a-z0-9][a-z0-9-]{0,63}$/,VAR=/^var:([A-Za-z_][A-Za-z0-9_]{0,60})$/,FILE='zz_cheesedigg.rpy';
const FIXED={console:{name:'Developer Console (Shift+O)',category:'World',type:'toggle',description:'Turns on Ren’Py’s developer console. Press Shift+O in the game to open it.'},'skip-unseen':{name:'Skip Unseen Text',category:'World',type:'toggle',description:'Lets the Skip button skip text you haven’t read yet.'}};
const RESERVED=/^(config|store|renpy|persistent|preferences|_.*|main_menu|save_name|suppress_overlay|mouse_visible|achievement|gui|style|build|im|ui|layout|library|define|default|python|import|True|False|None)$/;
function slotFor(o){if(!o||o.implementation!=='renpy-generic-v1'||!OPT.test(o.id||''))return null;const c=String(o.renpy?.cheat||'');if(FIXED[c])return {id:o.id,cheat:c};const v=VAR.exec(c);if(v&&!RESERVED.test(v[1]))return {id:o.id,cheat:c};return null}
const friendly=n=>n.replace(/_+/g,' ').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/\b\w/g,c=>c.toUpperCase()).trim();
const MONEY=/money|gold|cash|coin|credit|dollar|yen|gem|wallet|funds/i,STAT=/affection|love|trust|relationship|rel|points?|score|exp|xp|level|lust|corruption|stamina|energy|health|hp|strength|charm|intelligence|stat|karma|reputation|mood|friendship|influence|skill/i;
// Story variables from readable .rpy scripts: numeric defaults that the story changes or that sound like stats
function findVariables(install){const game=path.join(install,'game'),found=new Map();let files=[];const walk=(d,depth)=>{if(depth>5||files.length>400)return;let e=[];try{e=fs.readdirSync(d,{withFileTypes:true})}catch{return}for(const x of e){const p=path.join(d,x.name);if(x.isDirectory()&&!/^(cache|saves|tl|renpy)$/i.test(x.name))walk(p,depth+1);else if(/\.rpy$/i.test(x.name)&&x.name!==FILE)files.push(p)}};walk(game,0);
 let budget=20*1024*1024;const changed=new Set();
 for(const f of files){let t;try{const st=fs.statSync(f);if(st.size>3*1024*1024||(budget-=st.size)<0)break;t=fs.readFileSync(f,'utf8')}catch{continue}
  for(const m of t.matchAll(/^\s*(?:default|define)\s+([A-Za-z_][A-Za-z0-9_]{0,60})\s*=\s*(-?\d+(?:\.\d+)?)\s*(?:#.*)?$/gm))if(!found.has(m[1])&&!RESERVED.test(m[1]))found.set(m[1],Number(m[2]));
  for(const m of t.matchAll(/\$\s*([A-Za-z_][A-Za-z0-9_]{0,60})\s*(?:\+=|-=)\s*-?\d/g))changed.add(m[1])}
 return [...found.entries()].filter(([n])=>changed.has(n)||MONEY.test(n)||STAT.test(n)).sort((a,b)=>(MONEY.test(b[0])-MONEY.test(a[0]))||(changed.has(b[0])-changed.has(a[0]))).slice(0,40).map(([name,initial])=>({name,initial}))}
function optionsFor(vars){const opts=Object.entries(FIXED).map(([id,c])=>({id,name:c.name,category:c.category,type:'toggle',description:c.description,implementation:'renpy-generic-v1',renpy:{cheat:id},allowUntested:true}));const seen=new Set(opts.map(o=>o.id));
 for(const v of vars){let id=('set-'+v.name.toLowerCase().replace(/[^a-z0-9]+/g,'-')).replace(/-+$/,'').slice(0,60);while(seen.has(id))id=id.slice(0,56)+'-'+seen.size;seen.add(id);const money=MONEY.test(v.name);
  opts.push({id,name:'Set '+friendly(v.name),category:money?'Inventory':'Player',type:'number',min:money?0:-999999,max:money?99999999:999999,step:1,default:money?99999:Math.max(100,Math.abs(v.initial)*10||100),description:'Sets the story variable “'+v.name+'”.',implementation:'renpy-generic-v1',renpy:{cheat:'var:'+v.name},allowUntested:true})}return opts}
function gameExecutable(install){let names=[];try{names=fs.readdirSync(install)}catch{return null}const exes=names.filter(n=>/\.exe$/i.test(n)&&!/-32\.exe$/i.test(n)&&!/^(unins\d*|crashpad_handler|zsync|python|pythonw)/i.test(n));const py=new Set(names.filter(n=>/\.py$/i.test(n)).map(n=>n.slice(0,-3).toLowerCase()));return exes.find(e=>py.has(e.slice(0,-4).toLowerCase()))||(exes.length===1?exes[0]:null)}
function profileFor(definition,installed){if(!installed?.installed||!installed.executable)throw Error('Install the game before turning on its trainer.');const slots=(definition.options||[]).map(slotFor).filter(Boolean).slice(0,64);if(!slots.length)throw Error('This game has no cheats the trainer can run yet.');return {executable:installed.executable,install:installed.install||path.dirname(installed.executable),name:String(definition.name||'the game').slice(0,120),slots}}
// The add-on (Python 2 and 3 compatible, so it works on Ren'Py 7 and 8)
function bridge(token,port){return `# CheeseDigg trainer connection. Added by CheeseDigg while its trainer is on; removed again afterwards. Safe to delete.
init -999 python:
    import socket as _cd_socket, threading as _cd_threading, json as _cd_json, numbers as _cd_numbers
    try:
        import Queue as _cd_queue
    except ImportError:
        import queue as _cd_queue
    _cd_token = "${token}"
    _cd_jobs = _cd_queue.Queue()
    def _cd_num(v):
        return isinstance(v, _cd_numbers.Number) and not isinstance(v, bool)
    def _cd_loaded():
        try:
            return renpy.get_screen("main_menu") is None
        except Exception:
            return True
    def _cd_run(req):
        op = req.get("op")
        if op == "status":
            vals = {}
            for name in req.get("vars", [])[:64]:
                try:
                    v = getattr(store, name)
                    vals[name] = v if _cd_num(v) else None
                except Exception:
                    vals[name] = None
            return {"loaded": _cd_loaded(), "values": vals, "console": bool(config.console), "skip": bool(preferences.skip_unseen)}
        if op == "set":
            name = req.get("name")
            if not hasattr(store, name) or not _cd_num(getattr(store, name)):
                raise Exception("This variable isn't in the story yet. Load into your save first.")
            old = getattr(store, name)
            v = req.get("value")
            setattr(store, name, int(v) if isinstance(old, int) and float(v) == int(v) else float(v))
            renpy.restart_interaction()
            return True
        if op == "console":
            config.console = bool(req.get("on"))
            return True
        if op == "skip":
            preferences.skip_unseen = bool(req.get("on"))
            return True
        raise Exception("Unknown request")
    def _cd_tick():
        while True:
            try:
                req, box, ev = _cd_jobs.get_nowait()
            except Exception:
                break
            try:
                box["r"] = {"ok": True, "data": _cd_run(req)}
            except Exception as e:
                box["r"] = {"ok": False, "error": str(e)}
            ev.set()
    config.periodic_callbacks.append(_cd_tick)
    def _cd_client(c):
        buf = b""
        try:
            while True:
                d = c.recv(65536)
                if not d:
                    break
                buf += d
                while b"\\n" in buf:
                    line, buf = buf.split(b"\\n", 1)
                    try:
                        req = _cd_json.loads(line.decode("utf-8"))
                        if req.get("token") != _cd_token:
                            raise Exception("Not allowed")
                        box = {}
                        ev = _cd_threading.Event()
                        _cd_jobs.put((req, box, ev))
                        if not ev.wait(10):
                            box["r"] = {"ok": False, "error": "The game is busy. Try again."}
                        out = box["r"]
                    except Exception as e:
                        out = {"ok": False, "error": str(e)}
                    c.sendall((_cd_json.dumps(out) + "\\n").encode("utf-8"))
        finally:
            c.close()
    def _cd_serve():
        s = _cd_socket.socket(_cd_socket.AF_INET, _cd_socket.SOCK_STREAM)
        s.bind(("127.0.0.1", ${Number(port)}))
        s.listen(2)
        while True:
            c, a = s.accept()
            t = _cd_threading.Thread(target=_cd_client, args=(c,))
            t.daemon = True
            t.start()
    _cd_t = _cd_threading.Thread(target=_cd_serve)
    _cd_t.daemon = True
    _cd_t.start()
`}
const SESSIONS=new Map();// executable -> {port, token} for games CheeseDigg started
function freePort(){return new Promise((res,rej)=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>res(p))});s.on('error',rej)})}
function running(exe){return new Promise(res=>{if(process.platform!=='win32')return res(false);execFile(require('../lib/system.cjs').tasklist,['/FI','IMAGENAME eq '+path.basename(exe),'/NH','/FO','CSV'],{windowsHide:true},(e,out)=>res(!e&&String(out).toLowerCase().includes('"'+path.basename(exe).toLowerCase()+'"')))})}
function removeBridge(install){for(const f of [FILE,FILE+'c'])try{fs.unlinkSync(path.join(install,'game',f))}catch{}}
function createRenpyAdapter({label='Game',spawnProcess=spawn,isRunning=running,getPort=freePort,connectImpl=(port)=>net.connect(port,'127.0.0.1'),waitMs=120000}={}){
 let sock=null,sess=null,install=null,slots=[],buf='',queue=[],chain=Promise.resolve();const on={},saved={};
 function open(port){return new Promise((res,rej)=>{const s=connectImpl(port);s.setEncoding?.('utf8');s.once('connect',()=>res(s));s.once('error',rej)})}
 async function connect(profile){if(sock)return;install=profile.install;const key=String(profile.executable).toLowerCase();sess=SESSIONS.get(key)||null;
  if(sess){try{sock=await open(sess.port)}catch{sess=null;SESSIONS.delete(key)}}
  if(!sock){if(await isRunning(profile.executable))throw Error('Close '+label+' first. CheeseDigg needs to start Ren’Py games itself so it can connect, then load your save.');
   sess={port:await getPort(),token:crypto.randomBytes(24).toString('hex')};fs.writeFileSync(path.join(install,'game',FILE),bridge(sess.token,sess.port));SESSIONS.set(key,sess);
   const c=spawnProcess(profile.executable,[],{cwd:install,detached:true,stdio:'ignore'});c.unref?.();const until=Date.now()+waitMs;
   while(!sock){try{sock=await open(sess.port)}catch{if(Date.now()>until){removeBridge(install);throw Error(label+' did not open in time. Close it, then try again.')}await new Promise(r=>setTimeout(r,800))}}}
  sock.on('data',d=>{buf+=d;let i;while((i=buf.indexOf('\n'))>=0){const line=buf.slice(0,i);buf=buf.slice(i+1);const w=queue.shift();if(!w)continue;clearTimeout(w.t);let r;try{r=JSON.parse(line)}catch{w.reject(Error('Bad answer from the game'));continue}r.ok?w.resolve(r.data):w.reject(Error(r.error||'Game error'))}});
  sock.on('close',()=>{sock=null;for(const w of queue.splice(0))w.reject(Error(label+' closed'))});sock.on('error',()=>{})}
 function ask(req){return new Promise((resolve,reject)=>{if(!sock)return reject(Error('Turn on the '+label+' trainer first'));const w={resolve,reject,t:setTimeout(()=>{const i=queue.indexOf(w);if(i>=0)queue.splice(i,1);reject(Error(label+' did not answer in time'))},12000)};queue.push(w);sock.write(JSON.stringify({token:sess.token,...req})+'\n')})}
 async function status(){const vars=slots.map(s=>VAR.exec(s.cheat)?.[1]).filter(Boolean);const r=await ask({op:'status',vars});const values={};for(const s of slots){const v=VAR.exec(s.cheat);if(v){const x=r.values?.[v[1]];values[s.id]=typeof x==='number'?x:-99999}else values[s.id]=s.cheat==='console'?(r.console?1:0):(r.skip?1:0)}return {connected:true,loaded:!!r.loaded,controls:{...on},values}}
 function handle(action,value){const task=chain.catch(()=>{}).then(async()=>{
  if(action==='attach'){if(!value||!Array.isArray(value.slots))throw Error('Missing game profile');slots=value.slots.filter(s=>s&&OPT.test(s.id)&&(FIXED[s.cheat]||VAR.test(s.cheat))).map(s=>({id:s.id,cheat:s.cheat}));await connect(value);removeBridge(install);return status()}
  if(!sock)throw Error('Turn on the '+label+' trainer first');
  if(action==='status')return status();
  if(action==='control'){const s=slots.find(x=>x.id===value?.id);if(!s)throw Error('Unknown cheat');const v=VAR.exec(s.cheat);
   if(v){if(value.enabled){if(saved[s.id]===undefined){const st=await status();if(st.values[s.id]===-99999)throw Error('Load into your save first');saved[s.id]=st.values[s.id]}await ask({op:'set',name:v[1],value:Number(value.value)||0});on[s.id]=Number(value.value)||0}else{if(saved[s.id]!==undefined)await ask({op:'set',name:v[1],value:saved[s.id]});delete saved[s.id];delete on[s.id]}}
   else{const op=s.cheat==='console'?'console':'skip';if(value.enabled){if(saved[s.id]===undefined)saved[s.id]=(await status()).values[s.id];await ask({op,on:true});on[s.id]=1}else{await ask({op,on:!!saved[s.id]});delete saved[s.id];delete on[s.id]}}
   return status()}
  if(action==='restore'){for(const id of Object.keys(on))await handle0('control',{id,enabled:false});return status()}
  if(action==='detach'){try{for(const id of Object.keys(on))await handle0('control',{id,enabled:false})}catch{}try{sock.end()}catch{}sock=null;return {controls:{}}}
  throw Error('Unknown trainer request')});chain=task;return task}
 // inner calls without re-queuing on the chain
 let handle0;{const inner=async(action,value)=>{const s=slots.find(x=>x.id===value.id);const v=VAR.exec(s.cheat);if(v){if(saved[s.id]!==undefined)await ask({op:'set',name:v[1],value:saved[s.id]})}else await ask({op:s.cheat==='console'?'console':'skip',on:!!saved[s.id]});delete saved[s.id];delete on[s.id]};handle0=inner}
 async function stop(){if(sock)await handle('detach').catch(()=>{});if(install)removeBridge(install)}
 return {handle,stop}}
function moduleFor(id){return {id,generic:true,actions:{},createAdapter:label=>createRenpyAdapter({label:label||'Game'}),prepareAttach:(definition,installed)=>profileFor(definition,installed)}}
module.exports={FIXED,FILE,slotFor,findVariables,optionsFor,gameExecutable,profileFor,bridge,createRenpyAdapter,moduleFor,removeBridge};
