// Linux-only private benchmark driver. Never packaged with runtime services.
// Actual HTTP/1.1 over UDS, forced close. Timed requests never cross Docker CLI.
import assert from 'node:assert/strict';
import{pathToFileURL}from'node:url';
import{spawn}from'node:child_process';import{createInterface}from'node:readline';
import{request}from'node:http';import{connect}from'node:net';
import{readFile,writeFile}from'node:fs/promises';import{randomBytes,createHash,verify as nativeVerify,createPublicKey}from'node:crypto';
import{performance}from'node:perf_hooks';import{cpus,release,totalmem}from'node:os';
import{publicVerif,TokenChallenge,Token,TOKEN_TYPES}from'../web/node_modules/@cloudflare/privacypass-ts/lib/src/index.js';
import * as c from '../web/src/protocol.ts';import{nonceValidationTime}from'../web/src/sdk-clock.ts';
import{summary,paired,admissionDecision,waitUntil}from'./benchmark-stats.mjs';
const plan=JSON.parse(await readFile(new URL('../tests/benchmark.json',import.meta.url),'utf8'));
const pilot=process.argv.includes('--pilot'),primitiveOnly=process.argv.includes('--primitives-only'),out='/out',campaignStart=performance.now();let phase='startup';
const sleep=ms=>new Promise(r=>setTimeout(r,Math.max(0,ms))),hex=b=>Buffer.from(b).toString('hex'),sha=b=>createHash('sha256').update(b).digest('hex');
const allowedErrors=new Set(['INVALID_REQUEST','ACCESS_DENIED','ALREADY_SPENT','BUSY','EXPIRED','DEPENDENCY_UNCERTAIN','RESOURCE_OUTCOME_UNCERTAIN','GENERATION_RETIRED','ADMISSION_DENIED','ISSUANCE_CONFLICT']);
const id=()=>randomBytes(16).toString('hex');let h,lastHttp;
function bridge(binary,args=[],env=process.env){
 const child=spawn(binary,args,{env,stdio:['pipe','pipe','pipe']}),queue=[];let dead=false,diagnosticBytes=0,tail='',exitCode,exitSignal;
 child.stderr.on('data',b=>{diagnosticBytes+=b.length;tail=(tail+b.toString()).slice(-8192);});
 const lines=createInterface({input:child.stdout});
 const fail=()=>{dead=true;for(const p of queue.splice(0)){clearTimeout(p.timer);p.reject(Error(`private runner closed; stderr_bytes=${diagnosticBytes}`));}};
 child.on('error',fail);child.on('exit',(code,signal)=>{exitCode=code;exitSignal=signal;fail();});child.stdin.on('error',fail);
 lines.on('line',line=>{const p=queue.shift();if(!p)return;clearTimeout(p.timer);try{p.resolve(JSON.parse(line));}catch{p.reject(Error('invalid private runner reply'));}});
 const next=()=>new Promise((resolve,reject)=>{if(dead)return reject(Error('runner unavailable'));const timer=setTimeout(()=>{reject(Error('private runner timeout'));child.kill('SIGKILL');},120000);queue.push({resolve,reject,timer});});
 return{child,ready:next(),diagnostics(){return{exit_code:exitCode,exit_signal:exitSignal,stderr_bytes:diagnosticBytes,rust_locations:[...tail.matchAll(/[a-zA-Z0-9_-]+\.rs:\d+:\d+/g)].map(m=>m[0]),fault_labels:[...tail.matchAll(/tf-fault:([a-z-]+)/g)].map(m=>m[1]),thread_resource_failure:/Resource temporarily unavailable|failed to spawn thread/.test(tail)};},call(v){const p=next();child.stdin.write(JSON.stringify(v)+'\n');return p;},async stop(){child.stdin.end();if(child.exitCode===null)await Promise.race([new Promise(r=>child.once('exit',r)),sleep(10000).then(()=>child.kill('SIGKILL'))]);lines.close();}};
}
async function start(){
 phase='managed-startup';
 h=bridge('/repo/product/rust/target/release/examples/lifecycle-harness');assert.equal((await h.ready).ready,true);
 const t=await h.call({op:'benchmark-targets'});assert.equal((await h.call({op:'admin',action:'activate'})).state,'ACTIVE');
 Object.freeze(t.policy); // Match the actual SDK's immutable approved policy.
 return{...t,digest:await c.policyDigest(t.policy),connections:{},acquisition:[]};
}
async function close(){if(h){try{
 const observed=await h.call({op:'benchmark-observation'});
 if(observed.available&&!observed.process_exited)await h.call({op:'admin',action:'fence'});
 // An unavailable supervisor cannot ACK fencing. Stop/wait the owning process
 // through the test supervisor; discard this synthetic deployment, never resume.
 }finally{await h.stop();h=undefined;}}}
async function http(t,role,path,body,method='POST'){
 if(t.transport&&role!=='admission')return t.transport(role,path,body,method);
 const start=performance.now(),socketPath=t.root+({gateway:'/gateway/gateway.sock',issuer:'/public/issuer.sock',admission:'/private/admission.sock'}[role]);
 const host=role==='admission'?'issuer-admission.local':(role==='gateway'?t.policy.gateway_origin:t.policy.issuer_origin).slice(8),bytes=body===undefined?Buffer.alloc(0):Buffer.from(c.canonical(body));
 t.connections[role]=(t.connections[role]??0)+1;
 return new Promise(resolve=>{
  let done=false,timer;const finish=result=>{if(done)return;done=true;clearTimeout(timer);lastHttp={role,path,status:result.status,category:result.category};resolve({...result,ms:performance.now()-start});};
  const req=request({socketPath,host,method,path,agent:false,headers:{host,'content-type':'application/json','content-length':bytes.length,'connection':'close'}},res=>{
   const chunks=[];let size=0;res.on('data',b=>{size+=b.length;if(size>65536){req.destroy();finish({status:0,category:'oversize'});}else chunks.push(b);});
   res.on('end',()=>{const body=Buffer.concat(chunks).toString('utf8');let code;try{code=JSON.parse(body).code;}catch{}
    finish({status:res.statusCode,category:res.statusCode===200?'accepted':allowedErrors.has(code)?code:'http_refused',body});});
   res.on('error',()=>finish({status:0,category:'transport_uncertain'}));
  });
  req.on('error',()=>finish({status:0,category:'transport_uncertain'}));
  timer=setTimeout(()=>{finish({status:0,category:'timeout'});req.destroy();},plan.http_timeout_ms);req.end(bytes);
 });
}
async function post(t,role,endpoint,input){return http(t,role,`/v2/${role==='admission'?'private':'holder'}/${endpoint}`,input);}
async function acquire(t,count=5){
 const begin=performance.now(),entries=[],times={keygen_ms:0,prepare_http_ms:0,blind_ms:0,admission_http_ms:0,issuance_http_ms:0,finalize_verify_ms:0,retry_http_ms:0};
 const p=t.policy,spki=c.unb64(p.issuer_key_spki_b64url,342);
 for(let i=0;i<count;i++){
  let a=performance.now();const key=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
  const holder=c.b64(new Uint8Array(await crypto.subtle.exportKey('spki',key.publicKey)));times.keygen_ms+=performance.now()-a;
  const input={profile:c.spec.profile,policy_digest:t.digest,holder_key_spki_b64url:holder},prepared=await post(t,'gateway','prepare',input);
  assert.equal(prepared.status,200,'prepare benchmark fixture');times.prepare_http_ms+=prepared.ms;
  const value=c.decode('PrepareResponse',new TextEncoder().encode(prepared.body));await c.validatePrepareResponse(value,input,p);
  a=performance.now();const client=new publicVerif.Client(publicVerif.BlindRSAMode.PSS);
  const blinded=c.b64((await client.createTokenRequest(TokenChallenge.deserialize(Uint8Array.from(Buffer.from(value.challenge_b64url,'base64url'))),spki)).serialize());
  times.blind_ms+=performance.now()-a;entries.push({key,holder,client,blinded});
 }
 const batch=entries.map(e=>e.blinded),voucher=randomBytes(32);
 const descriptor={profile:c.spec.profile,registration_id:id(),operation_id:id(),service_id:p.service_id,generation_id:p.generation_id,quota_epoch_id:p.quota_epoch_id,
  policy_digest:t.digest,issuer_key_id:p.issuer_key_id,suite:c.spec.suite,batch_count:count,batch_digest:await c.batchDigest(p,batch),voucher_commitment:await c.hash(voucher)};
 const registrationInput={profile:c.spec.profile,admission_principal:id(),descriptor};
 const registration=await post(t,'admission','register-grant',registrationInput);
 assert.equal(registration.status,200,'benchmark admission');times.admission_http_ms=registration.ms;
 const ack=c.decode('GrantAck',new TextEncoder().encode(registration.body));await c.validateAck(ack,descriptor,p);
 const req={profile:c.spec.profile,grant_id:ack.grant_id,descriptor,voucher_b64url:c.b64(voucher),blinded_requests_b64url:batch};
 if(t.onIssue)await t.onIssue(registrationInput,ack,req);
 const issue=await post(t,'issuer','issue',req);assert.equal(issue.status,200,'benchmark issuance');times.issuance_http_ms=issue.ms;
 const response=c.decode('IssueResponse',new TextEncoder().encode(issue.body));await c.validateIssueResponse(response,req,p);
 const issuerKey=await crypto.subtle.importKey('spki',Uint8Array.from(publicVerif.convertRSASSAPSSToEnc(spki)),{name:'RSA-PSS',hash:'SHA-384'},false,['verify']);
 const a=performance.now();for(let i=0;i<count;i++){
  const token=await entries[i].client.finalize(publicVerif.TokenResponse.deserialize(c.unb64(response.responses_b64url[i],256)));
  assert.equal(await new publicVerif.Origin(publicVerif.BlindRSAMode.PSS).verify(token,issuerKey),true,'independent token verify');entries[i].token=c.b64(token.serialize());
 }times.finalize_verify_ms=performance.now()-a;times.wallet_ready_ms=performance.now()-begin;
 const retry=await post(t,'issuer','issue',req);assert.equal(retry.status,200);assert.equal(retry.body,issue.body,'identical durable batch retry');times.retry_http_ms=retry.ms;
 t.acquisition.push(times);return entries;
}
async function access(t,e,bad=false){
 const begin=performance.now(),input={profile:c.spec.profile,policy_digest:t.digest,token_hash:await c.hash(c.unb64(e.token,354)),holder_key_spki_b64url:e.holder};
 const n=await post(t,'gateway','nonce',input);if(n.status!==200)return{status:n.status,category:n.category,full_ms:performance.now()-begin,nonce_ms:n.ms};
 const nonce=c.decode('Nonce',new TextEncoder().encode(n.body)),now=nonceValidationTime(nonce.body.issued_ms,Date.now());
 await c.validateNonce(nonce,t.policy,input.token_hash,await c.holderKeyHash(e.holder),now);
 const context={profile:c.spec.profile,policy_digest:t.digest,token_b64url:e.token,holder_key_spki_b64url:e.holder,nonce};
 const a=performance.now(),message=await c.proofInput(context,t.policy,now);
 const signature=new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},e.key.privateKey,message));
 if(bad)signature[0]^=1;
 const sign_ms=performance.now()-a,result=await post(t,'gateway','redeem',{...context,signature_b64url:c.b64(signature)});
 const accepted=result.status===200;
 if(accepted)assert.equal(result.body,t.origin_body,'protected origin body');
 return{status:result.status,category:result.category,full_ms:performance.now()-begin,nonce_ms:n.ms,sign_ms,redeem_ms:result.ms};
}
async function scheduled({count,rate,limit,capMs,run,classify}){
 const records=[],pending=new Set(),start=performance.now();let maxActive=0;
 for(let i=0;i<count;i++){
  const kind=classify?.(i),planned=i*1000/rate;if(planned>=capMs){records.push({index:i,kind,not_started:'batch_cap',planned_ms:planned});continue;}
  await waitUntil(start+planned);const lag=performance.now()-start-planned;
  const decision=admissionDecision(pending.size,limit,lag,plan.scheduler_max_lag_ms);
  if(decision!=='start'){records.push({index:i,kind,planned_ms:planned,lag_ms:lag,not_started:decision});continue;}
  const actual=performance.now();let task;
  task=(async()=>{try{const result=await run(i);records.push({index:i,planned_ms:planned,lag_ms:lag,...result,actual_ms:performance.now()-actual,scheduled_ms:performance.now()-start-planned});}
   catch{records.push({index:i,kind,planned_ms:planned,lag_ms:lag,status:0,category:'driver_failure',actual_ms:performance.now()-actual,scheduled_ms:performance.now()-start-planned});}})().finally(()=>pending.delete(task));
  pending.add(task);maxActive=Math.max(maxActive,pending.size);
 }await Promise.all(pending);
 return{records:records.sort((a,b)=>a.index-b.index),elapsed_ms:performance.now()-start,max_active:maxActive};
}
function workload(scheduledResult,kind='legitimate'){
 const r=scheduledResult.records.filter(r=>!r.kind||r.kind===kind),started=r.filter(x=>!x.not_started),success=started.filter(x=>x.status===200);
 const outcomes={};for(const x of r){const k=x.not_started?`not_started_${x.not_started}`:x.category;outcomes[k]=(outcomes[k]??0)+1;}
 return{offered:r.length,started:started.length,accepted:success.length,outcomes,successful_access_ms:summary(success.map(x=>x.actual_ms)),
  successful_scheduled_ms:summary(success.map(x=>x.scheduled_ms)),scheduler_lag_ms:summary(r.filter(x=>x.lag_ms!==undefined).map(x=>x.lag_ms)),
  nonce_ms:summary(success.map(x=>x.nonce_ms).filter(Number.isFinite)),holder_sign_ms:summary(success.map(x=>x.sign_ms).filter(Number.isFinite)),
  redemption_http_ms:summary(success.map(x=>x.redeem_ms).filter(Number.isFinite)),successes_per_second:success.length/(scheduledResult.elapsed_ms/1000),
  generator_limited:r.some(x=>x.not_started==='scheduler_late'),records:r};
}
async function proc(pid){
 try{
 const [stat,status,io]=await Promise.all([readFile(`/proc/${pid}/stat`,'utf8'),readFile(`/proc/${pid}/status`,'utf8'),readFile(`/proc/${pid}/io`,'utf8')]);
 const fields=stat.slice(stat.lastIndexOf(')')+2).split(' '),n=key=>Number(status.match(new RegExp(`^${key}:\\s+(\\d+)`,'m'))?.[1]??0);
 return{available:true,user_ticks:Number(fields[11]),system_ticks:Number(fields[12]),rss_kib:n('VmRSS'),lifetime_peak_rss_kib:n('VmHWM'),write_bytes:Number(io.match(/^write_bytes:\s+(\d+)/m)?.[1]??0)};
 }catch{return{available:false};}
}
async function redisDiagnostic(t){
 const key=`tf:holder:product:${t.policy.service_id}:${t.policy.generation_id}:guard`;
 const script="local t=redis.call('TIME');return cjson.encode({phase=redis.call('HGET',KEYS[1],'phase'),last_now=redis.call('HGET',KEYS[1],'last_now'),lease_end=redis.call('HGET',KEYS[1],'lease_end'),seconds=t[1],microseconds=t[2]})";
 return new Promise(resolve=>{const s=connect('/redis/redis.sock');let data='',done=false;
  const finish=v=>{if(done)return;done=true;clearTimeout(timer);s.destroy();resolve(v);};const timer=setTimeout(()=>finish({available:false}),2000);
  s.on('error',()=>finish({available:false}));s.on('connect',()=>{const a=['EVAL',script,'1',key];s.write(`*${a.length}\r\n`+a.map(x=>`$${Buffer.byteLength(x)}\r\n${x}\r\n`).join(''));});
  s.on('data',b=>{data+=b.toString();if(data.length>4096)return finish({available:false});const split=data.indexOf('\r\n');if(split<0)return;const n=Number(data.slice(1,split));if(data[0]!=='$'||!Number.isInteger(n)||n<0)return finish({available:false});
   if(data.length>=split+2+n+2){try{finish({available:true,...JSON.parse(data.slice(split+2,split+2+n)),host_ms:Date.now()});}catch{finish({available:false});}}});
 });
}
async function prepare(t,count){
 const start=performance.now(),entries=[];
 while(entries.length<count&&performance.now()-start<plan.preparation_cap_seconds*1000){entries.push(...await acquire(t,Math.min(5,count-entries.length)));}
 return{entries,ms:performance.now()-start,complete:entries.length===count};
}
async function batch(count,load,index){
 const t=await start();try{
  phase='acquisition';
  const prep=await prepare(t,count);const before=await proc(t.pid),clientBefore=process.cpuUsage();
  phase='scheduled-access';
  const s=await scheduled({count:prep.entries.length,rate:load.requests_per_second,limit:load.concurrency,capMs:plan.batch_cap_seconds*1000,run:i=>access(t,prep.entries[i])});
  const client=process.cpuUsage(clientBefore),after=await proc(t.pid),evidence=await h.call({op:'stats'}),observation=await h.call({op:'benchmark-observation'}),metrics=observation.snapshot;
  const result=workload(s);assert.equal(evidence.origin_arrivals,result.accepted,'independent origin reconciliation');assert.equal(evidence.spends,result.accepted,'Redis spend reconciliation');
  return{index,load,target:count,prepared:prep.entries.length,preparation_ms:prep.ms,complete:prep.complete&&result.accepted===count,
   ...result,elapsed_ms:s.elapsed_ms,max_active:s.max_active,connections:t.connections,acquisition:t.acquisition,evidence,
   service_process:{before,after,tick_hz:100,scope:'managed issuer+gateway process, Linux USER_HZ=100; not whole-host CPU'},client_cpu_us:client,observer:observation,operational_snapshot:metrics};
 }catch(error){const redis=await redisDiagnostic(t),observation=await h?.call({op:'benchmark-observation'}).catch(()=>null);await writeFile(`${out}/batch-failure.json`,JSON.stringify({index,load,phase,last_http:lastHttp,redis,observation,runner:h?.diagnostics(),client_rss_bytes:process.memoryUsage().rss})+'\n');throw error;}finally{await close();}
}
async function primitives(){
 const t=await start();let runner;
 try{
  const entries=await acquire(t,1),e=entries[0],spki=c.unb64(t.policy.issuer_key_spki_b64url,342),token=c.unb64(e.token,354),message=randomBytes(256);
  const proof=new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},e.key.privateKey,message));
  const pub=await crypto.subtle.importKey('spki',Uint8Array.from(publicVerif.convertRSASSAPSSToEnc(spki)),{name:'RSA-PSS',hash:'SHA-384'},false,['verify']);
  const native=createPublicKey({key:Buffer.from(c.unb64(e.holder,91)),format:'der',type:'spki'}),origin=new publicVerif.Origin(publicVerif.BlindRSAMode.PSS),tok=Token.deserialize(TOKEN_TYPES.BLIND_RSA,token);
  // Benchmark-only synthetic private key stays in tmpfs/private child pipes.
  phase='primitive-key-import';const keyBytes=await readFile(t.root+'/secrets/issuer-key.der');
  const privateKey=await crypto.subtle.importKey('pkcs8',keyBytes,{name:'RSA-PSS',hash:'SHA-384'},true,['sign']);
  const issuer=new publicVerif.Issuer(publicVerif.BlindRSAMode.PSS,'issuer.example',privateKey,pub);
  const blind=publicVerif.TokenRequest.deserialize(TOKEN_TYPES.BLIND_RSA,c.unb64(e.blinded,259));
  // No unsolicited ready line in primitive runner; use a response-only bridge.
  runner=bridge('/repo/product/rust/target/release/examples/benchmark-crypto');
  // Standard bridge.call already registers response waiters. Remove its initial
  // ready waiter by using it for the first command; later calls use call().
  let first=true;async function rust(v){if(first){first=false;runner.child.stdin.write(JSON.stringify(v)+'\n');return runner.ready;}return runner.call(v);}
  const pairs=[];
  phase='primitive-pairs';
  for(let i=0;i<5;i++){
   const order=i%2===0?['ts','rust']:['rust','ts'],pair={index:i,order,verify:{},sign:{}};
   for(const impl of order){
    for(const mode of ['verify','sign']){
     const count=mode==='verify'?plan.primitive_verify_samples:plan.primitive_sign_samples;
     if(impl==='rust'){
      const input=mode==='verify'?{op:mode,count,spki:hex(spki),token:hex(token),holder:hex(c.unb64(e.holder,91)),proof:hex(proof),message:hex(message)}:{op:mode,count,key:hex(keyBytes),request:hex(c.unb64(e.blinded,259))};
      const result=await rust(input);pair[mode][impl]={...summary(result.samples_us.map(x=>x/1000)),samples_ms:result.samples_us.map(x=>x/1000)};
      if(mode==='sign')pair.sign.rust.response_digest=result.response_digest;
     }else{
      const samples=[];let response;
      for(let j=0;j<count+10;j++){
       const a=performance.now();
       if(mode==='verify'){assert.ok(nativeVerify('sha256',message,{key:native,dsaEncoding:'ieee-p1363'},proof));assert.ok(await origin.verify(tok,pub));}
       else response=(await issuer.issue(blind)).serialize();
       if(j>=10)samples.push(performance.now()-a);
      }pair[mode][impl]={...summary(samples),samples_ms:samples};if(mode==='sign')pair.sign.ts.response_digest=sha(response);
     }
    }
   }
   assert.equal(pair.sign.ts.response_digest,pair.sign.rust.response_digest,'same blind input/key must give same mathematical result');pairs.push(pair);
  }
  return{scope:'primitive P-256/SHA256 + RSA2048/PSS384 verify and blind RSA signing; same keys/inputs, import excluded, warmup10, concurrency1; NO HTTP/Redis/durability/legacy endpoint comparison',pairs,
   verify_ratio:paired(pairs.map(x=>x.verify.ts.p50_ms),pairs.map(x=>x.verify.rust.p50_ms)),sign_ratio:paired(pairs.map(x=>x.sign.ts.p50_ms),pairs.map(x=>x.sign.rust.p50_ms))};
 }finally{if(runner)await runner.stop();await close();}
}
async function slow(t){
 const start=performance.now();return new Promise(resolve=>{
  const s=connect(t.root+'/gateway/gateway.sock');let done=false;
  const end=()=>{if(done)return;done=true;s.destroy();resolve({status:0,category:'slow_peer_closed',full_ms:performance.now()-start});};
  s.on('connect',()=>s.write(`POST /v2/holder/prepare HTTP/1.1\r\nHost: ${t.policy.gateway_origin.slice(8)}\r\nContent-Type: application/json\r\nContent-Length: 65536\r\n\r\n`));s.on('error',end);s.on('close',end);setTimeout(end,plan.slow_peer_ms);
 });
}
async function hostile(){
 const t=await start();try{
  const count=plan.hostile_seconds*plan.hostile_legitimate_rps,prep=await prepare(t,count+1),entries=prep.entries;
  assert.equal(prep.complete,true,'hostile preparation');const attacker=entries.pop();
  const perSec=plan.hostile_legitimate_rps+plan.hostile_attacker_rps,total=plan.hostile_seconds*perSec;
  phase='hostile-workload';const before=await proc(t.pid),cpu=process.cpuUsage();
  const classify=i=>{const slot=i%perSec;if(slot<plan.hostile_legitimate_rps)return 'legitimate';const j=slot-plan.hostile_legitimate_rps;return j%4===3?'attack_slow':j%4===2?'attack_crypto':'attack_prepare';};
  const s=await scheduled({count:total,rate:perSec,limit:plan.hostile_concurrency,capMs:plan.hostile_seconds*1000,classify,run:async i=>{
   const slot=i%perSec,second=Math.floor(i/perSec);
   if(slot<plan.hostile_legitimate_rps)return{kind:'legitimate',...await access(t,entries[second*plan.hostile_legitimate_rps+slot])};
   const j=slot-plan.hostile_legitimate_rps;
   if(j%4===3)return{kind:'attack_slow',...await slow(t)};
   if(j%4===2)return{kind:'attack_crypto',...await access(t,attacker,true)};
   const a=performance.now(),input={profile:c.spec.profile,policy_digest:t.digest,holder_key_spki_b64url:attacker.holder};
   const r=await post(t,'gateway','prepare',input);return{kind:'attack_prepare',status:r.status,category:r.category,full_ms:performance.now()-a};
  }});
  const client=process.cpuUsage(cpu),after=await proc(t.pid);await sleep(plan.drain_seconds*1000);
  const settled=await proc(t.pid),evidence=await h.call({op:'stats'}),observation=await h.call({op:'benchmark-observation'}),metrics=observation.snapshot;
  const honest=workload(s,'legitimate'),bad=s.records.filter(x=>x.kind==='attack_crypto');
  assert.equal(bad.filter(x=>x.status===200).length,0,'invalid signature must not pass');assert.equal(evidence.origin_arrivals,honest.accepted);assert.equal(evidence.spends,honest.accepted);
  const drained=!!metrics&&Object.values(metrics.metrics.pools).every(p=>p.active===0);
  return{duration_seconds:plan.hostile_seconds,drain_seconds:plan.drain_seconds,composition:'50% prepare (Redis+context),25% invalid proof,25% incomplete HTTP body; no TLS in this run',legitimate:honest,
   attack_records:s.records.filter(x=>x.kind!=='legitimate'),evidence,service_process:{before,after,settled},client_cpu_us:client,observer:observation,operational_snapshot:metrics,
   safety:'PASS',pools_drained:drained?true:null,availability:honest.accepted===count?'all offered legitimate requests completed':'supported offered workload not met; do not claim saturation availability'};
 }finally{await close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)try{
 let result;
 if(pilot){const batchResult=await batch(plan.pilot_tokens,plan.loads[0],0);const projected=batchResult.preparation_ms/plan.pilot_tokens*plan.target_tokens_per_batch;
  result={schema:'tf-benchmark-pilot-1',batch:batchResult,projected_preparation_1000_ms:projected,recommended_tokens:projected<=60000?plan.target_tokens_per_batch:plan.fallback_tokens_per_batch};
 }else if(primitiveOnly){
  result={schema:'tf-benchmark-results-1',at:new Date().toISOString(),state:'INCONCLUSIVE',primitive:await primitives(),batches:[],hostile:null,
   scope:'primitive-only monotonic timings; no gateway/issuance transport or capacity score',pending:{B01:'NOT_RUN: no legacy endpoint parity',B02:'NOT_RUN: no paired durable-vs-memory transport',B03:'NOT_RUN: VM clock rollback prerequisite failed',B04:'NOT_RUN: VM clock rollback prerequisite failed',B05:'NOT_RUN: legacy IP/ARC context remains separate'}};
 }else{
  const frozen=JSON.parse(await readFile('/out/frozen-plan.json','utf8'));assert.ok([plan.target_tokens_per_batch,plan.fallback_tokens_per_batch].includes(frozen.tokens));
  const primitive=await primitives(),batches=[];
  await writeFile(`${out}/progress.json`,JSON.stringify({state:'RUNNING',primitive,batches})+'\n');
  for(let i=0;i<plan.batches;i++)for(const load of (i%2?[...plan.loads].reverse():plan.loads)){
   assert.ok(performance.now()-campaignStart<plan.campaign_cap_seconds*1000,'campaign cap');batches.push(await batch(frozen.tokens,load,i));
   await writeFile(`${out}/progress.json`,JSON.stringify({state:'RUNNING',primitive,batches})+'\n');
   console.log(JSON.stringify({phase:'batch_complete',batch:i,concurrency:load.concurrency,accepted:batches.at(-1).accepted}));
  }
  const mix=await hostile();
  result={schema:'tf-benchmark-results-1',at:new Date().toISOString(),state:batches.every(x=>x.complete&&!x.generator_limited&&x.observer.available&&x.observer.snapshot.ready_at_capture===true)&&mix.pools_drained===true&&!mix.legitimate.generator_limited?'PASS':'INCONCLUSIVE',
   environment:{node:process.version,openssl:process.versions.openssl,kernel:release(),visible_cpu_model:cpus()[0]?.model,visible_logical_cpus:cpus().length,visible_memory_bytes:totalmem(),worker_threads:process.env.TOKIO_WORKER_THREADS,
    rust_profile:'release default opt-level3; no LTO override',transport:'Linux HTTP/1.1 AF_UNIX forced-close, no TLS/sessions/resumption; real Redis via test pass-through proxy',origin:'independent counted fixed GET protected brief; serialized test origin',redis:'pinned Redis image; memory-only, noeviction32MiB, private Unix socket',client_service_container:'shared cpus2/memory1GiB; not isolated client CPU'},
   frozen,primitive,batches,hostile:mix,pending:{B01:'NOT_RUN: legacy regional-v1 endpoint parity adapter and matched TLS not implemented; primitive results are not B01',B02:'NOT_RUN: historical in-memory issuer transport differs; primitive signing and v2 durable/cache timings reported separately, not B02',B03_browser:'NOT_RUN: native browser/TLS journey timing follows deployment in Part13',B04_delayed_redis:'NOT_RUN: healthy Redis hostile workload only; no delayed-dependency capacity claim',B05:'NOT_RUN: legacy IP/ARC unchanged; preserved regional evidence remains separate'},elapsed_ms:performance.now()-campaignStart};
 }
 await writeFile(`${out}/${pilot?'pilot':'results'}.json`,JSON.stringify(result)+'\n',{mode:0o600});console.log(JSON.stringify({phase:'complete',pilot,state:result.state??'pilot'}));
}catch(error){const location=error?.stack?.match(/benchmark-worker\.mjs:(\d+):(\d+)/)?.[0]??'unavailable';
 await writeFile(`${out}/failure.json`,JSON.stringify({state:'FAILED',phase,location,runner:h?.diagnostics(),client_rss_bytes:process.memoryUsage().rss})+'\n');
 console.error(JSON.stringify({state:'FAILED',phase,location,message:'no PASS report emitted; numeric progress preserved'}));process.exitCode=1;}
finally{await close().catch(()=>{});}
export{bridge,start,close,http,post,acquire,access,scheduled,workload,proc,batch};
export const harnessCall=v=>h.call(v);
