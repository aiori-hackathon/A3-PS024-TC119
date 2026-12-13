// TEST ONLY: actual copied controller in its own process, like normal CLI startup.
// Private bounded IPC, not an HTTP API; no Playwright or image processing here.
import {pathToFileURL} from 'node:url';import {join} from 'node:path';
import {createHash} from 'node:crypto';import {mkdir,writeFile} from 'node:fs/promises';
import {verifyFiveRelease} from './verify-five-release.mjs';import {instrumentFiveRuntime} from './five-test-timing.mjs';import {auditFiveTopology} from './audit-five-topology.mjs';import {root} from './separated-runtime.mjs';
let service,runtime,kitRoot,closed=false,preparing,closing;const receipts=root+'product/.runtime/five-worker-'+process.pid+'.json';
const send=value=>{if(process.connected)process.send(value);};
async function close(){
 if(closing)return closing;closed=true;if(runtime)runtime.supervising=false;
 preparing?.reject(Error('preparation cancelled'));preparing=null;
 closing=(async()=>{let confirmed=false;try{await service?.close();confirmed=service?.controller.snapshot().cleanup.removed??true;}catch{/* uncertainty retained */}
  await mkdir(root+'product/.runtime',{recursive:true});await writeFile(receipts,JSON.stringify({schema:'tf-five-worker-close-1',removed:confirmed,prefix:runtime?.prefix??null,timing:runtime?.testTiming?.()??null})+'\n',{mode:0o600});return confirmed;})();return closing;
}
process.on('disconnect',()=>{closed=true;if(runtime)runtime.supervising=false;const limit=setTimeout(()=>process.exit(1),15000);close().then(ok=>{clearTimeout(limit);process.exit(ok?0:1);},()=>process.exit(1));});
process.on('SIGTERM',()=>{closed=true;if(runtime)runtime.supervising=false;close().finally(()=>process.exit());});
let busy=false;
process.on('message',message=>{(async()=>{
 if(!message||typeof message!=='object'||JSON.stringify(message).length>4096||!Number.isSafeInteger(message.id))throw Error('invalid IPC');
 const {id,op}=message;
 if(op==='prepared'){if(!preparing)throw Error('unexpected preparation');preparing.resolve();preparing=null;send({id,ok:true});return;}
 if(closed||busy)throw Error('worker unavailable');busy=true;
 try{
  let data;
  if(op==='init'){
   if(service||typeof message.directory!=='string'||typeof message.native!=='boolean')throw Error('invalid init');
   const kit=await verifyFiveRelease(message.directory),module=name=>pathToFileURL(join(kit.directory,'product/scripts',name)).href;kitRoot=kit.directory;
   const {createControlServer}=await import(module('serve-five-clients.mjs')),{FiveClientRuntime}=await import(module('five-client-runtime.mjs')),{FiveClientController}=await import(module('five-client-controller.mjs'));
   const controller=new FiveClientController({runtimeFactory:()=>{
    if(closed)throw Error('cancelled');runtime=instrumentFiveRuntime(new FiveClientRuntime(message.native?{nativeBrowserProbe:true,beforeActivate:async r=>{
     if(closed)throw Error('cancelled');await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{preparing=null;reject(Error('preparation deadline'));},60000);
      preparing={resolve:()=>{clearTimeout(timer);resolve();},reject:e=>{clearTimeout(timer);reject(e);}};
      send({event:'prepare',run:r.prefix,ca:r.ca,port:r.nativeProxyPort,code:r.seed.codes[0],coordinator_started:!!r.coordinator});});if(closed)throw Error('cancelled');
    }}:{}));
    const coordinator=runtime.startCoordinator.bind(runtime);runtime.startCoordinator=async()=>{if(closed)throw Error('cancelled');return coordinator();};
    const supervise=runtime.supervise.bind(runtime);runtime.supervise=async()=>{if(closed)throw Error('cancelled');return supervise();};
    const start=runtime.startNetwork.bind(runtime);runtime.startNetwork=async()=>{await start();if(closed)throw Error('cancelled');};return runtime;
   }});
   service=await createControlServer({controller,port:0,observeMs:0});data={url:service.url,origin:service.origin,snapshot:controller.snapshot(),receipt:receipts};
  }else{
   if(!service)throw Error('not initialized');
   if(op==='wait'){await service.controller.job;await service.controller.diagnostics;data={snapshot:service.controller.snapshot(),startup:service.controller.startupFailure??null};}
   else if(op==='submit'){data=service.controller.submit(message.action);}
   else if(op==='identity')data=await runtime.serviceIdentity();
   else if(op==='observe')data=await runtime.observeNetwork();
   else if(op==='path-stats'&&Number.isInteger(message.client)&&message.client>=0&&message.client<5)data=await runtime.clients[message.client].call('path-stats');
   else if(op==='audit')data=await auditFiveTopology(runtime,{configFile:join(kitRoot,'product/deploy/nginx-separated.conf')});
   else if(op==='close'){data={confirmed:await close(),snapshot:service.controller.snapshot(),timing:runtime?.testTiming?.()??null};}
   else throw Error('unknown IPC');
  }
  send({id,ok:true,data});
 }finally{busy=false;}
})().catch(()=>{send({id:message?.id??0,ok:false});});});
