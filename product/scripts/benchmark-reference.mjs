// BENCHMARK ONLY: synthetic holder-v2 reference. Never copied to runtime images.
// Private UDS + parent pipe, one signer thread, four admitted gateway requests.
import{readFile,mkdir,lstat,chmod}from'node:fs/promises';import{createServer,request as httpRequest}from'node:http';
import{createRequire}from'node:module';import{createInterface}from'node:readline';import{randomBytes,createHash}from'node:crypto';
import{Worker,isMainThread,parentPort,workerData}from'node:worker_threads';import{performance}from'node:perf_hooks';
import{publicVerif,Token,TokenChallenge,TOKEN_TYPES}from'../web/node_modules/@cloudflare/privacypass-ts/lib/src/index.js';
import * as c from'../web/src/protocol.ts';
process.on('uncaughtException',e=>{console.error(JSON.stringify({reference_startup_error:String(e.message),location:e.stack?.match(/benchmark-reference\.mjs:\d+:\d+/)?.[0]}));process.exit(1);});
const bytes=b=>Uint8Array.from(b),id=()=>randomBytes(16).toString('hex'),text=b=>Buffer.from(b).toString();
async function privateFile(path,max=65536){const m=await lstat(path);if(!m.isFile()||m.isSymbolicLink()||m.nlink!==1||m.uid!==process.getuid()||(m.mode&0o777)!==0o600||m.size>max)throw Error('private input refused');return bytes(await readFile(path));}
if(!isMainThread){
 const key=await crypto.subtle.importKey('pkcs8',await privateFile(workerData.root+'/secrets/issuer-key.der',4096),{name:'RSA-PSS',hash:'SHA-384'},true,['sign']);
 const p=JSON.parse(text(await readFile(workerData.root+'/policy.json'))),pub=await crypto.subtle.importKey('spki',bytes(publicVerif.convertRSASSAPSSToEnc(c.unb64(p.issuer_key_spki_b64url,342))),{name:'RSA-PSS',hash:'SHA-384'},true,['verify']);
 const issuer=new publicVerif.Issuer(publicVerif.BlindRSAMode.PSS,p.issuer_origin.slice(8),key,pub);
 parentPort.on('message',async batch=>{try{const responses=[];for(const b of batch)responses.push(c.b64((await issuer.issue(publicVerif.TokenRequest.deserialize(TOKEN_TYPES.BLIND_RSA,c.unb64(b,259)))).serialize()));parentPort.postMessage({responses});}catch{parentPort.postMessage({failed:true});}});
 parentPort.postMessage({ready:true});
}else{
 const root=process.env.TF_BENCH_ROOT;if(!/^\/tmp\/tokenforge-issuer-[a-f0-9]{32}$/.test(root??''))throw Error('synthetic root required');
 const m=await lstat(root);if(!m.isDirectory()||m.uid!==process.getuid()||(m.mode&0o777)!==0o700)throw Error('private root refused');
 const p=Object.freeze(JSON.parse(text(await readFile(root+'/policy.json'))));await c.validatePolicy(p);const digest=await c.policyDigest(p);
 const contextKey=await privateFile(root+'/gateway-secrets/context.key',32),nonceKey=await privateFile(root+'/gateway-secrets/nonce.key',32);
 const pub=await crypto.subtle.importKey('spki',bytes(publicVerif.convertRSASSAPSSToEnc(c.unb64(p.issuer_key_spki_b64url,342))),{name:'RSA-PSS',hash:'SHA-384'},false,['verify']);
 const require=createRequire(new URL('../../src/services/gateway/package.json',import.meta.url)),Redis=require('ioredis');
 // Match Rust's RESP2 connection and the test fault proxy's framing exactly.
 const redis=new Redis({path:root+'/redis-proxy.sock',protocol:2,lazyConnect:true,enableOfflineQueue:false,enableReadyCheck:false,disableClientInfo:true,retryStrategy:()=>null,maxRetriesPerRequest:0,autoResendUnfulfilledCommands:false,commandTimeout:250,connectTimeout:250});
 let closed=false,started=false,lease=0,lastWall=Date.now(),lastMono=performance.now(),gatewayActive=0,issuerActive=0;
 const counts={fresh_batches:0,cached_batches:0,physical_signatures:0,claims:0,origin_attempts:0,prepared_successes:0};
 const close=()=>{closed=true;};redis.on('error',close);redis.on('close',()=>{if(started)close();});await redis.connect();
 const info=await redis.info('server'),runId=info.match(/run_id:([a-f0-9]+)/)?.[1];if(!runId)throw Error('Redis identity unavailable');
 const prefix=`tf:holder:product:${p.service_id}:${p.generation_id}:reference`,guard=prefix+':guard',owner=id(),lua=await readFile(new URL('../rust/gateway/src/claim.lua',import.meta.url),'utf8');
 const config=await redis.config('GET','appendonly','save','maxmemory-policy','maxmemory');const settings=Object.fromEntries(Array.from({length:config.length/2},(_,i)=>[config[2*i],config[2*i+1]]));
 if(settings.appendonly!=='no'||settings.save!==''||settings['maxmemory-policy']!=='noeviction'||Number(settings.maxmemory)<=0)throw Error('Redis configuration refused');
 let chain=Promise.resolve();const serialized=fn=>{const task=chain.then(fn);chain=task.catch(()=>{});return task;};
 class Refusal extends Error{constructor(code){super(code);this.code=code;}}
 const refuse=code=>{throw new Refusal(code);};
 function now(){const wall=Date.now(),mono=performance.now();if(closed||(started&&mono>=lease)||wall<lastWall||Math.abs(wall-(lastWall+mono-lastMono))>1000){close();refuse('DEPENDENCY_UNCERTAIN');}lastWall=wall;lastMono=mono;if(wall<p.window_start_ms||wall>=p.window_end_ms)refuse('EXPIRED');return wall;}
 async function command(mode,{spend='unused',nonceEnd=p.window_end_ms,wallDeadline,deadline}={}){
  const sampled=now();wallDeadline??=sampled+2000;deadline??=performance.now()+2000;
  return serialized(async()=>{if(closed||performance.now()>=deadline){close();refuse('DEPENDENCY_UNCERTAIN');}
   let result;try{result=await redis.eval(lua,2,guard,`${prefix}:spent:${p.generation_id}:${spend}`,mode,owner,p.generation_id,digest,runId,String(p.window_start_ms),String(p.window_end_ms),String(sampled),String(nonceEnd),String(wallDeadline),'managed');}catch{close();refuse('DEPENDENCY_UNCERTAIN');}
   if(closed||performance.now()>=deadline){close();refuse('DEPENDENCY_UNCERTAIN');}
   if(result===0)refuse('ALREADY_SPENT');if(result===-2)refuse('EXPIRED');if(result!==1){close();refuse('DEPENDENCY_UNCERTAIN');}return result;
  });
 }
 const staged=await redis.eval("if redis.call('EXISTS',KEYS[1])~=0 then return 0 end;redis.call('HSET',KEYS[1],'phase','STAGED','run_id',ARGV[1],'generation',ARGV[2],'policy',ARGV[3],'start',ARGV[4],'end',ARGV[5],'last_now','0');return 1",1,guard,runId,p.generation_id,digest,String(p.window_start_ms),String(p.window_end_ms));
 if(staged!==1)throw Error('reference guard cannot be reused');await command('attach');await command('activate');started=true;lease=performance.now()+1500;
 let renewing=false;const heartbeat=setInterval(async()=>{if(renewing||closed)return;renewing=true;try{now();await command('renew');if(performance.now()>=lease){close();return;}lease=performance.now()+1500;}catch{close();}finally{renewing=false;}},250);
 const signer=new Worker(new URL(import.meta.url),{workerData:{root}});let signPending;
 await new Promise((resolve,reject)=>{signer.once('error',reject);signer.once('message',m=>m.ready?resolve():reject(Error('signer unavailable')));});
 signer.on('message',m=>{const pending=signPending;signPending=undefined;if(pending)m.failed?pending.reject(Error('signer failed')):pending.resolve(m.responses);});signer.on('error',()=>{close();if(signPending){signPending.reject(Error('signer failed'));signPending=undefined;}});
 const sign=batch=>new Promise((resolve,reject)=>{if(signPending)return reject(Error('signer capacity'));signPending={resolve,reject};signer.postMessage(batch);});
 const grants=new Map(),registrations=new Map(),commitments=new Set(),quotas=new Map();
 async function bind(registration,ack){
  now();await c.validateRegistration(registration,p);await c.validateAck(ack,registration.descriptor,p);const encoded=text(c.canonical(registration)),d=registration.descriptor,key=p.service_id+':'+registration.admission_principal+':'+p.quota_epoch_id;
  const existing=registrations.get(d.registration_id);if(existing){if(existing.input!==encoded||text(c.canonical(existing.ack))!==text(c.canonical(ack)))refuse('ISSUANCE_CONFLICT');return;}
  if(commitments.has(d.voucher_commitment)||grants.has(ack.grant_id)||((quotas.get(key)??0)+d.batch_count)>p.quota)refuse('ADMISSION_DENIED');
  // No await between availability checks and reservation/accounting updates.
  quotas.set(key,(quotas.get(key)??0)+d.batch_count);commitments.add(d.voucher_commitment);registrations.set(d.registration_id,{input:encoded,ack});grants.set(ack.grant_id,{descriptor:text(c.canonical(d)),state:'AUTHORIZED'});
 }
 async function issue(r){
  now();await c.validateIssue(r,p);const g=grants.get(r.grant_id),encoded=text(c.canonical(r));
  if(!g||g.descriptor!==text(c.canonical(r.descriptor)))refuse('ISSUANCE_CONFLICT');
  if(g.request!==undefined&&g.request!==encoded)refuse('ISSUANCE_CONFLICT');
  if(g.state==='COMPLETED'){now();counts.cached_batches++;return g.response;}
  if(g.state==='RESERVED')refuse('ISSUANCE_BUSY');
  g.request=encoded;g.state='RESERVED';const responses=await sign(r.blinded_requests_b64url);counts.physical_signatures+=responses.length;now();
  const result={profile:c.spec.profile,grant_id:r.grant_id,operation_id:r.descriptor.operation_id,policy_digest:digest,descriptor_digest:await c.descriptorDigest(r.descriptor),responses_b64url:responses};
  await c.validateIssueResponse(result,r,p);now();g.response=c.encode('IssueResponse',result);g.state='COMPLETED';counts.fresh_batches++;return g.response;
 }
 async function origin(deadline){
  now();if(performance.now()>=deadline){close();refuse('DEPENDENCY_UNCERTAIN');}counts.origin_attempts++;
  return new Promise((resolve,reject)=>{const finishError=()=>reject(new Refusal('RESOURCE_OUTCOME_UNCERTAIN'));
   const req=httpRequest({socketPath:root+'/origin/resource.sock',host:'protected-origin.local',path:'/v2/private/resource',method:'GET',agent:false,headers:{host:'protected-origin.local',connection:'close'}},res=>{
    const chunks=[];let size=0;res.on('data',b=>{size+=b.length;if(size>65536){req.destroy();finishError();}else chunks.push(b);});res.on('error',finishError);
    res.on('end',()=>{try{if(res.statusCode!==200||res.headers['content-type']!=='text/plain')return finishError();const body=Buffer.concat(chunks);new TextDecoder('utf8',{fatal:true}).decode(body);now();if(performance.now()>=deadline)return finishError();counts.prepared_successes++;resolve(body);}catch{finishError();}});
   });req.on('error',finishError);req.setTimeout(2000,()=>{req.destroy();finishError();});req.end();
  });
 }
 async function gateway(path,r){
  const start=now(),deadline=performance.now()+2000;
  if(path.endsWith('/prepare')){await c.validatePrepareRequest(r,p);await command('check',{deadline});return c.encode('PrepareResponse',{profile:c.spec.profile,policy_digest:digest,holder_key_hash:await c.holderKeyHash(r.holder_key_spki_b64url),challenge_b64url:c.b64(await c.challenge(p,r.holder_key_spki_b64url,contextKey))});}
  if(path.endsWith('/nonce')){await c.validateNonceRequest(r,p);await command('check',{deadline});const body={profile:c.spec.profile,service_id:p.service_id,generation_id:p.generation_id,policy_digest:digest,token_hash:r.token_hash,holder_key_hash:await c.holderKeyHash(r.holder_key_spki_b64url),issued_ms:start,expires_ms:Math.min(start+30000,p.window_end_ms),random_b64url:c.b64(randomBytes(32))};return c.encode('Nonce',{body,mac:await c.mac(nonceKey,c.nonceInput(body))});}
  if(r.nonce?.body?.expires_ms<=start)refuse('EXPIRED');await c.validateRedeem(r,p,start);const context=c.redeemContext(r),token=c.unb64(r.token_b64url,354);
  try{await c.checkMac(nonceKey,c.nonceInput(r.nonce.body),r.nonce.mac);await c.checkHolderContext(context,p,contextKey);
   if(!await new publicVerif.Origin(publicVerif.BlindRSAMode.PSS).verify(Token.deserialize(TOKEN_TYPES.BLIND_RSA,token),pub))refuse('ACCESS_DENIED');
   const holder=await crypto.subtle.importKey('spki',c.unb64(r.holder_key_spki_b64url,91),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
   if(!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},holder,c.unb64(r.signature_b64url,64),await c.proofInput(context,p,start)))refuse('ACCESS_DENIED');
  }catch(e){if(e instanceof Refusal)throw e;refuse('ACCESS_DENIED');}
  const current=now();if(r.nonce.body.expires_ms<=current)refuse('EXPIRED');await c.validateNonce(r.nonce,p,await c.hash(token),await c.holderKeyHash(r.holder_key_spki_b64url),current);
  await command('claim',{spend:await c.spendId(context,p),nonceEnd:r.nonce.body.expires_ms,wallDeadline:start+2000,deadline});counts.claims++;return origin(deadline);
 }
 function response(res,status,body,mime='application/json'){res.writeHead(status,{'content-type':mime,'content-length':body.length,connection:'close','cache-control':'no-store'});res.end(body);}
 const servers=[];await mkdir(root+'/reference',{mode:0o700});
 for(const role of['issuer','gateway']){
  let connections=0;const server=createServer({maxHeaderSize:8192,headersTimeout:2000,requestTimeout:10000},async(req,res)=>{
   let held=false;try{
    const pairs=req.rawHeaders.map((_,i,a)=>i%2===0?a[i].toLowerCase():null).filter(Boolean),h=req.headers;
    const expectedHost=(role==='issuer'?p.issuer_origin:p.gateway_origin).slice(8),path=req.url;
    if(new Set(pairs).size!==pairs.length||pairs.length>32||h.host!==expectedHost||req.httpVersion!=='1.1'||Object.keys(h).some(k=>['cookie','authorization','proxy-authorization','transfer-encoding','content-encoding','expect','forwarded'].includes(k)||k.startsWith('x-forwarded-')))refuse('INVALID_REQUEST');
    if(role==='issuer'&&req.method==='GET'&&path==='/v2/holder/config'){now();return response(res,200,c.encode('Policy',p));}
    const kind=role==='issuer'&&path==='/v2/holder/issue'?'IssueRequest':role==='gateway'?({'/v2/holder/prepare':'PrepareRequest','/v2/holder/nonce':'NonceRequest','/v2/holder/redeem':'RedeemRequest'}[path]):undefined;
    if(req.method!=='POST'||!kind||h['content-type']!=='application/json'||!/^(0|[1-9][0-9]*)$/.test(h['content-length']??'')||Number(h['content-length'])>65536)refuse('INVALID_REQUEST');
    let size=0;const chunks=[];const timer=setTimeout(()=>req.destroy(),2000);try{for await(const b of req){size+=b.length;if(size>65536)refuse('INVALID_REQUEST');chunks.push(b);}}finally{clearTimeout(timer);}
    if(size!==Number(h['content-length']))refuse('INVALID_REQUEST');const value=c.decode(kind,bytes(Buffer.concat(chunks)));
    if(role==='issuer'){if(issuerActive>=1)refuse('ISSUANCE_BUSY');issuerActive++;}else{if(gatewayActive>=4)refuse('BUSY');gatewayActive++;}held=true;
    const result=role==='issuer'?await issue(value):await gateway(path,value);response(res,200,result,path==='/v2/holder/redeem'?'text/plain':'application/json');
   }catch(e){const v=c.error(e instanceof Refusal?e.code:'INVALID_REQUEST');response(res,v.status,c.encode('Error',v.body));}finally{if(held){if(role==='issuer')issuerActive--;else gatewayActive--;}}
  });server.on('connection',socket=>{if(connections>=32)return socket.destroy();connections++;socket.setTimeout(10000,()=>socket.destroy());socket.once('close',()=>connections--);});
  const path=root+'/reference/'+role+'.sock';await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(path,resolve);});await chmod(path,0o600);servers.push(server);
 }
 process.stdout.write(JSON.stringify({ready:true,pid:process.pid,prefix})+'\n');
 for await(const line of createInterface({input:process.stdin})){
  try{const v=JSON.parse(line);let result;if(v.op==='bind'){await bind(v.registration,v.ack);result={bound:true};}else if(v.op==='stats'){result={...counts,closed,gateway_active:gatewayActive,issuer_active:issuerActive};}else if(v.op==='close'){close();result={closed:true};}else throw Error('private command refused');process.stdout.write(JSON.stringify(result)+'\n');}
  catch{process.stdout.write('{"refused":true}\n');}
 }
 close();clearInterval(heartbeat);redis.disconnect(false);for(const server of servers)server.close();await signer.terminate();
}
