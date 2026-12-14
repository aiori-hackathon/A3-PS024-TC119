// Loopback-only operator control. Runtime Docker access stays on the trusted host.
import {createServer} from 'node:http';
import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';
import {readFile,mkdir,open,unlink,readdir,stat} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {FiveClientController,ControlError} from './five-client-controller.mjs';
import {validateFiveClientReport} from './five-client-report.mjs';
import {readSecurityReceipt} from './five-security-receipt.mjs';
import {packaged} from './five-package-config.mjs';
import {verifyFiveRelease} from './verify-five-release.mjs';
import {verifyFinalDelivery} from './verify-final-delivery.mjs';
const assets=new URL('../control/',import.meta.url),evidence=new URL('../evidence/',import.meta.url);
const equal=(a,b)=>typeof a==='string'&&a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
async function jsonBody(req){
  if(req.headers['content-type']!=='application/json'||req.headers['content-encoding'])throw new ControlError('JSON_REQUIRED',415);
  let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>1024)throw new ControlError('BODY_TOO_LARGE',413);chunks.push(chunk);}
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new ControlError('INVALID_JSON');}
}
async function topologyReceipt(){
  const dirs=(await readdir(evidence)).filter(n=>/^five-clients-[a-f0-9]{10}$/.test(n));
  const candidates=await Promise.all(dirs.map(async name=>({name,time:(await stat(new URL(name+'/',evidence))).mtimeMs})));
  for(const {name}of candidates.sort((a,b)=>b.time-a.time)){
    try{
      const base=new URL(name+'/',evidence),path=new URL('report.json',base);if((await stat(path)).size>65536)continue;
      const bytes=await readFile(path);const checksum=(await readFile(new URL('report.sha256',base),'utf8')).trim();
      if(createHash('sha256').update(bytes).digest('hex')!==checksum)continue;
      const r=validateFiveClientReport(JSON.parse(bytes.toString()),{requirePass:true});
      return {recorded:true,at:r.at,source:r.source,topology:r.topology,routing:r.routing,events:r.events,cleanup:r.cleanup};
    }catch{/* incomplete receipts are not promoted */}
  }
  return {recorded:false};
}
export const CHECKOUT_RELEASE_BIN_DIR='product/rust/target/demo-flow/release';
const BUILD_RECEIPT_REL='product/.runtime/demo-flow-build.json';
export async function createControlServer({issuerStorage=packaged?.default_issuer_storage??(packaged?'sqlite':'redis'),binariesDir=packaged?null:CHECKOUT_RELEASE_BIN_DIR,controller=new FiveClientController({issuerStorage,binariesDir}),port=8787,observeMs=15000}={}){
  if(packaged)await (packaged.schema==='tf-five-runtime-2'?verifyFinalDelivery:verifyFiveRelease)(fileURLToPath(new URL('../../',import.meta.url)));
  const bootstrap=randomBytes(32).toString('hex'),session=randomBytes(32).toString('hex'),csrf=randomBytes(32).toString('hex');
  const content=new Map();for(const [path,name,type]of [['/','index.html','text/html'],['/control.js','control.js','text/javascript'],['/control.css','control.css','text/css']])content.set(path,{body:await readFile(new URL(name,assets)),type});
  let origin,closing=false,revision=0;const streams=new Set();
  const state=()=>({...controller.snapshot(),csrf,revision});
  const publish=()=>{revision++;if(!streams.size)return;const payload='event: state\ndata: '+JSON.stringify(state())+'\n\n';for(const res of streams)if(!res.write(payload))res.destroy();};
  const unsubscribe=controller.subscribe(publish);
  const server=createServer({maxHeaderSize:4096},(req,res)=>{(async()=>{
    const send=(status,value,type='application/json')=>{res.writeHead(status,{'content-type':type+'; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff',
      'content-security-policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'referrer-policy':'no-referrer','cross-origin-resource-policy':'same-origin'});res.end(typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value));};
    try{
      if(closing)throw new ControlError('CLOSING',503);
      if(!['127.0.0.1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)||req.headers.host!==new URL(origin).host)throw new ControlError('LOCAL_HOST_REQUIRED',403);
      if(req.headers['sec-fetch-site']&&!['same-origin','none'].includes(req.headers['sec-fetch-site']))throw new ControlError('SAME_ORIGIN_REQUIRED',403);
      if(req.headers.origin&&req.headers.origin!==origin)throw new ControlError('ORIGIN_REFUSED',403);
      if(req.method==='GET'&&content.has(req.url)){const {body,type}=content.get(req.url);send(200,body,type);return;}
      if(req.method==='POST'&&req.url==='/api/session'){
        if(req.headers.origin!==origin)throw new ControlError('ORIGIN_REQUIRED',403);
        const b=await jsonBody(req);if(!b||Object.keys(b).join(',')!=='key'||!equal(b.key,bootstrap))throw new ControlError('LOCAL_AUTH_REQUIRED',403);
        res.setHeader('set-cookie','tf_control='+session+'; HttpOnly; SameSite=Strict; Path=/api');send(200,{authenticated:true});return;
      }
      const cookies=(req.headers.cookie??'').split(';').map(x=>x.trim());
      if(!cookies.some(x=>equal(x,'tf_control='+session)))throw new ControlError('LOCAL_AUTH_REQUIRED',401);
      if(req.method==='GET'&&req.url==='/api/state'){send(200,state());return;}
      if(req.method==='GET'&&req.url==='/api/events'){
        if(streams.size>=8)throw new ControlError('STREAM_LIMIT',429);
        res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','x-accel-buffering':'no','cross-origin-resource-policy':'same-origin'});
        streams.add(res);res.on('close',()=>streams.delete(res));
        res.write('retry: 1000\nevent: state\ndata: '+JSON.stringify(state())+'\n\n');return;
      }
      if(req.method==='GET'&&req.url==='/api/receipt'){send(200,await topologyReceipt());return;}
      if(req.method==='GET'&&req.url==='/api/security'){send(200,await readSecurityReceipt(fileURLToPath(evidence)));return;}
      if(req.method==='POST'&&req.url==='/api/action'){
        if(req.headers.origin!==origin||!equal(req.headers['x-tokenforge-csrf'],csrf))throw new ControlError('LOCAL_CSRF_REQUIRED',403);
        send(202,controller.submit(await jsonBody(req)));return;
      }
      throw new ControlError('NOT_FOUND',404);
    }catch(error){if(!res.headersSent)send(error instanceof ControlError?error.status:503,{error:error instanceof ControlError?error.message:'CONTROL_UNAVAILABLE'});else res.destroy();}
  })().catch(()=>res.destroy());});
  server.requestTimeout=5000;server.headersTimeout=5000;server.keepAliveTimeout=1000;server.maxHeadersCount=20;server.maxConnections=16;
  await new Promise((yes,no)=>{server.once('error',no);server.listen(port,'127.0.0.1',yes);});origin='http://127.0.0.1:'+server.address().port;
  const timer=observeMs?setInterval(()=>{if(!controller.busy&&!controller.observing)controller.refreshDiagnostics();},observeMs):null;
  const heartbeat=setInterval(()=>{for(const res of streams)if(!res.write(': keepalive\n\n'))res.destroy();},15000);heartbeat.unref();
  return {origin,url:origin+'/#'+bootstrap,controller,
    sseCount(){return streams.size;},
    dropStreams(){for(const res of streams)res.destroy();streams.clear();},
    async close(){closing=true;clearInterval(timer);clearInterval(heartbeat);unsubscribe();for(const res of streams)res.end();streams.clear();try{await controller.close();}finally{server.closeAllConnections();await new Promise(done=>server.close(done));}}};
}
export function parseServeArgs(argv,{isPackaged=Boolean(packaged)}={}){
  let issuerStorage=isPackaged?(packaged?.default_issuer_storage??'sqlite'):'redis',binariesDir=null,seenStorage=false,seenBin=false;
  for(let i=0;i<argv.length;i++){
    const arg=argv[i];
    if(arg==='--issuer-storage'){
      if(seenStorage||i+1>=argv.length)throw Error('invalid-args');
      seenStorage=true;issuerStorage=argv[++i];
      if(!['sqlite','redis'].includes(issuerStorage))throw Error('invalid-args');
    }else if(arg==='--binaries-dir'){
      if(seenBin||i+1>=argv.length)throw Error('invalid-args');
      seenBin=true;binariesDir=argv[++i];
      if(!binariesDir||binariesDir.startsWith('/')||binariesDir.includes('..')||!binariesDir.startsWith('product/rust/target/'))throw Error('invalid-args');
    }else throw Error('invalid-args');
  }
  if(isPackaged){
    if(packaged?.schema!=='tf-five-runtime-2'&&issuerStorage!=='sqlite')throw Error('packaged-sqlite-only');
    if(seenBin)throw Error('packaged-binaries-fixed');
    return {issuerStorage,binariesDir:null,explicitBinariesDir:false};
  }
  return {issuerStorage,binariesDir:binariesDir??CHECKOUT_RELEASE_BIN_DIR,explicitBinariesDir:seenBin};
}
export async function verifyCheckoutBinaries(cli,repoRoot=fileURLToPath(new URL('../../',import.meta.url))){
  const binRoot=resolve(repoRoot,cli.binariesDir);
  for(const rel of ['tokenforge-admin','tokenforge-issuer','tokenforge-gateway','tokenforge-example-app','tokenforge-operator','examples/separated-fixture']){
    if(!existsSync(resolve(binRoot,rel)))throw Error('missing-binary:'+cli.binariesDir+'/'+rel);
  }
  if(!cli.explicitBinariesDir){
    const receiptPath=resolve(repoRoot,BUILD_RECEIPT_REL);
    if(!existsSync(receiptPath))throw Error('missing-build-receipt');
    const [{verifyDemoFlowBuild}]=await Promise.all([import('./build-demo-flow.mjs')]);
    await verifyDemoFlowBuild(repoRoot);
  }
}
if(process.argv[1]&&resolve(process.argv[1]).toLowerCase()===fileURLToPath(import.meta.url).toLowerCase()){
  let cli;try{cli=parseServeArgs(process.argv.slice(2));}catch(err){
    console.error(err?.message==='packaged-sqlite-only'
      ?'Packaged offline kit supports only the default sqlite issuer backend.'
      :err?.message==='packaged-binaries-fixed'
        ?'Packaged offline kit does not accept --binaries-dir overrides.'
        :'Usage: node product/scripts/serve-five-clients.mjs [--issuer-storage redis|sqlite] [--binaries-dir product/rust/target/<dir>/<release|debug>]');
    process.exitCode=1;cli=null;
  }
  if(cli){
    let ready=true;
    if(!packaged){
      try{await verifyCheckoutBinaries(cli);}catch{
        console.error('Prepared checkout release binaries are missing or out of date under '+cli.binariesDir+'. Run: node product/scripts/build-demo-flow.mjs');
        process.exitCode=1;ready=false;
      }
    }
    if(ready){
      const dir=new URL('../.runtime/',import.meta.url),path=new URL('five-control.lock',dir);await mkdir(dir,{recursive:true});
      let lock,service;try{
        try{lock=await open(path,'wx',0o600);}catch(e){
          if(e?.code==='EEXIST'){
            let pidStr='unknown',alive='unknown';
            try{pidStr=(await readFile(path,'utf8')).trim();const pid=Number(pidStr);if(Number.isInteger(pid)&&pid>0){try{process.kill(pid,0);alive='alive';}catch{alive='not running';}}}catch{}
            throw Object.assign(Error('lock-exists'),{detail:`Controller lock exists at product/.runtime/five-control.lock (PID ${pidStr}, ${alive}). Inspect whether the owner is still running before removing it.`});
          }
          throw e;
        }
        await lock.writeFile(String(process.pid));
        try{service=await createControlServer({issuerStorage:cli.issuerStorage,binariesDir:cli.binariesDir});}catch(e){
          if(e?.code==='EADDRINUSE')throw Object.assign(Error('port-in-use'),{detail:'Port 8787 is already in use. Stop the existing listener on 127.0.0.1:8787 before starting.'});
          throw e;
        }
        const modeDesc=packaged
          ?('packaged '+cli.issuerStorage+' offline kit ('+(cli.issuerStorage==='redis'?15:14)+' roles)')
          :(cli.issuerStorage==='redis'?'redis primary checkout storage, 15 roles':'explicit sqlite checkout storage, 14 roles');
        console.log('Open this local operator window ('+modeDesc+'; keep the fragment private):\n'+service.url);
        let stopping=false;for(const signal of ['SIGINT','SIGTERM'])process.on(signal,async()=>{if(stopping)return;stopping=true;
          try{await service.close();}catch{console.error('Shutdown could not be confirmed; inspect owned runtime before restarting.');process.exitCode=1;}
          finally{await lock.close();await unlink(path);}});
      }catch(err){console.error(err?.detail??'Control startup unavailable. Check port 8787, cached prerequisites and the local controller lock.');
        process.exitCode=1;if(lock){await lock.close();await unlink(path);}if(service)await service.close();}
    }
  }
}
