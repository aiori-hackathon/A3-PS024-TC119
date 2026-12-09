// Matched current-protocol fixture; not a historical regional migration score.
import assert from'node:assert/strict';import{request}from'node:https';
import{readFile,writeFile}from'node:fs/promises';import{createRequire}from'node:module';
import{performance}from'node:perf_hooks';
import{bridge,start,close,post,acquire,access,scheduled,workload,proc,harnessCall}from'./benchmark-worker.mjs';
import{summary,paired}from'./benchmark-stats.mjs';import * as c from'../web/src/protocol.ts';
const require=createRequire(new URL('../../src/services/gateway/package.json',import.meta.url)),Redis=require('ioredis');
const ca=await readFile('/bench-certs/cert.pem'),pilot=process.argv.includes('--pilot'),checks=[],pairs=[];let reference,front,phase='start';
function transport(t,lane,ports){return async(role,path,body,method='POST')=>{
 const begin=performance.now(),bytes=Buffer.from(c.canonical(body)),host=(role==='issuer'?t.policy.issuer_origin:t.policy.gateway_origin).slice(8);
 return new Promise(resolve=>{let done=false;const finish=v=>{if(done)return;done=true;resolve({...v,ms:performance.now()-begin});};
  const req=request({host:'127.0.0.1',port:ports[lane],servername:host,ca,minVersion:'TLSv1.3',maxVersion:'TLSv1.3',agent:false,method,path,headers:{host,'content-type':'application/json','content-length':bytes.length,connection:'close'}},res=>{
   const chunks=[];let size=0;res.on('data',b=>{size+=b.length;if(size>65536){req.destroy();finish({status:0,category:'oversize'});}else chunks.push(b);});
   res.on('end',()=>{const text=Buffer.concat(chunks).toString();let code;try{code=JSON.parse(text).code;}catch{}finish({status:res.statusCode,category:res.statusCode===200?'accepted':code??'http_refused',body:text,tls:res.socket?.getProtocol()??'TLSv1.3'});});res.on('error',()=>finish({status:0,category:'transport_uncertain'}));
  });req.setTimeout(10000,()=>req.destroy());req.on('error',()=>finish({status:0,category:'transport_uncertain'}));req.end(bytes);
 });
};}
async function proof(t,e){
 const input={profile:c.spec.profile,policy_digest:t.digest,token_hash:await c.hash(c.unb64(e.token,354)),holder_key_spki_b64url:e.holder};
 const r=await post(t,'gateway','nonce',input);assert.equal(r.status,200,'nonce fixture');const nonce=JSON.parse(r.body),context={profile:c.spec.profile,policy_digest:t.digest,token_b64url:e.token,holder_key_spki_b64url:e.holder,nonce};
 return{...context,signature_b64url:c.b64(new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},e.key.privateKey,await c.proofInput(context,t.policy,nonce.body.issued_ms))))};
}
async function resign(t,e,r){const{signature_b64url,...context}=r;return{...context,signature_b64url:c.b64(new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},e.key.privateKey,await c.proofInput(context,t.policy,r.nonce.body.issued_ms))))};}
async function independent(t){
 const redis=new Redis({path:'/redis/redis.sock',protocol:2,enableOfflineQueue:false,retryStrategy:()=>null,maxRetriesPerRequest:0,commandTimeout:1000});
 redis.on('error',()=>{});try{await new Promise((resolve,reject)=>{redis.once('ready',resolve);redis.once('error',reject);});
  const count=(await redis.keys(`tf:holder:product:${t.policy.service_id}:${t.policy.generation_id}:reference:spent:*`)).length;
  return{...await harnessCall({op:'stats'}),reference_spends:count};
 }finally{redis.disconnect();}
}
async function setup(index){
 const t=await start(),env={...process.env,TF_BENCH_ROOT:t.root};reference=bridge(process.execPath,['/repo/product/scripts/benchmark-reference.mjs'],env);
 assert.equal((await reference.ready).ready,true,'TS reference ready');front=bridge(process.execPath,['/repo/product/scripts/benchmark-tls.mjs'],env);const f=await front.ready;assert.equal(f.ready,true);
 const lanes={};for(const lane of['rust','ts'])lanes[lane]={...t,transport:transport(t,lane,f.ports)};
 const issues={rust:[],ts:[]},retries={rust:[],ts:[]};let batch=0;
 t.transport=lanes.rust.transport;t.onIssue=async(registration,ack,req)=>{
  assert.deepEqual(await reference.call({op:'bind',registration,ack}),{bound:true});let response;
  for(const lane of((index+batch++)%2?['rust','ts']:['ts','rust'])){
   const r=await post(lanes[lane],'issuer','issue',req);assert.equal(r.status,200,`${lane} fresh issuance`);issues[lane].push(r.ms);
   if(response!==undefined)assert.equal(r.body,response,'same key and blinded batch produce identical complete response');response=r.body;
   const retry=await post(lanes[lane],'issuer','issue',req);assert.equal(retry.status,200);assert.equal(retry.body,response);retries[lane].push(retry.ms);
   if(batch===1){const changed={...req,voucher_b64url:c.b64(new Uint8Array(32))};assert.notEqual((await post(lanes[lane],'issuer','issue',changed)).status,200,'changed voucher refused');}
  }
 };
 return{t,lanes,issues,retries,pids:{rust:t.pid,ts:reference.child.pid,tls:front.child.pid,controller:process.pid}};
}
async function teardown(){if(front){await front.stop();front=undefined;}if(reference){await reference.stop();reference=undefined;}await close();}
async function invariants(){
 const{t,lanes}=await setup(0);try{const entries=await acquire(t,5);
  for(const lane of['rust','ts']){const target=lanes[lane],e=entries[0],before=await independent(t);
   const r=await proof(target,e),flip=s=>{const b=c.unb64(s,64);b[0]^=1;return c.b64(b);};
   const invalidMac={...r,nonce:{...r.nonce,mac:(r.nonce.mac[0]==='0'?'1':'0')+r.nonce.mac.slice(1)}};
   const corrupted=c.unb64(e.token,354);corrupted[100]^=1;const invalidRsa=await proof(target,{...e,token:c.b64(corrupted)});
   for(const [name,alter]of[
    ['invalid-holder-proof',{...r,signature_b64url:flip(r.signature_b64url)}],
    ['invalid-nonce-mac',await resign(target,e,invalidMac)],
    ['invalid-rsa',invalidRsa],
    ['wrong-policy',{...r,policy_digest:'0'.repeat(64)}],
   ]){const refused=await post(target,'gateway','redeem',alter);assert.notEqual(refused.status,200,name);if(name!=='wrong-policy')assert.equal(refused.category,'ACCESS_DENIED',name+' reaches cryptographic refusal');checks.push({lane,name,passed:true});}
   assert.deepEqual(await independent(t),before,'invalid attempts cannot spend or reach origin');
   const race=await Promise.all(Array.from({length:8},()=>post(target,'gateway','redeem',r)));assert.equal(race.filter(x=>x.status===200).length,1,'copied proof race');
   const after=await independent(t);assert.equal(after.origin_arrivals-before.origin_arrivals,1);assert.equal((lane==='rust'?after.spends-before.spends:after.reference_spends-before.reference_spends),1);
   assert.notEqual((await access(target,e)).status,200,'fresh nonce cannot redeem spent token');checks.push({lane,name:'owner-survives-invalid-attempts-and-race-at-most-once',passed:true});
  }
 }finally{await teardown();}
 // Drop the real Redis successful-claim ACK, independently for each backend.
 for(const lane of['rust','ts']){const{t,lanes}=await setup(1);try{const[e]=await acquire(t,1),r=await proof(lanes[lane],e),before=await independent(t);
  await harnessCall({op:'arm-drop'});assert.notEqual((await post(lanes[lane],'gateway','redeem',r)).status,200);const after=await independent(t);
  assert.equal(after.origin_arrivals,before.origin_arrivals);assert.equal(after.committed_ack_drops-before.committed_ack_drops,1);
  assert.equal(lane==='rust'?after.spends-before.spends:after.reference_spends-before.reference_spends,1);assert.notEqual((await access(lanes[lane],e)).status,200);
  checks.push({lane,name:'lost-claim-ack-spent-without-origin-terminal',passed:true});
 }finally{await teardown();}}
}
try{
 phase='invariants';await invariants();console.log(JSON.stringify({phase:'paired_invariants',checks:checks.length}));
 for(let index=0;index<(pilot?1:5);index++){
  phase='paired-batch';const{t,lanes,issues,retries,pids}=await setup(index);
  try{const entries=[];for(let i=0;i<(pilot?2:10);i++)entries.push(...await acquire(t,5));
   const pair={index,order:index%2?['rust','ts']:['ts','rust'],issuance:{},retry:{},loads:[]};
   for(const lane of['ts','rust']){pair.issuance[lane]={...summary(issues[lane]),samples_ms:issues[lane]};pair.retry[lane]={...summary(retries[lane]),samples_ms:retries[lane]};}
   // Distinct token halves for different loads; each token spent once per world.
   for(const concurrency of[1,8]){const subset=entries.slice(concurrency===1?0:entries.length/2,concurrency===1?entries.length/2:entries.length),load={concurrency,lanes:{}};
    const before=await independent(t);
    for(const lane of pair.order){const processes=Object.fromEntries(await Promise.all(Object.entries(pids).map(async([name,pid])=>[name,await proc(pid)])));
     const s=await scheduled({count:subset.length,rate:concurrency===1?10:40,limit:concurrency,capMs:60000,run:i=>access(lanes[lane],subset[i])});
     load.lanes[lane]={...workload(s),max_active:s.max_active,elapsed_ms:s.elapsed_ms,processes_before:processes,processes_after:Object.fromEntries(await Promise.all(Object.entries(pids).map(async([name,pid])=>[name,await proc(pid)])))};
    }
    const after=await independent(t),a=load.lanes;assert.equal(after.origin_arrivals-before.origin_arrivals,a.rust.accepted+a.ts.accepted);assert.equal(after.spends-before.spends,a.rust.accepted);assert.equal(after.reference_spends-before.reference_spends,a.ts.accepted);
    load.evidence={before,after};pair.loads.push(load);
   }
   pair.reference=await reference.call({op:'stats'});pairs.push(pair);console.log(JSON.stringify({phase:'paired_batch_complete',index}));
   await writeFile('/out/paired-progress.json',JSON.stringify({checks,pairs})+'\n');
  }finally{await teardown();}
 }
 const complete=pairs.every(p=>p.loads.every(l=>Object.values(l.lanes).every(x=>x.accepted===x.offered&&!x.generator_limited)));
 const result={schema:'tf-current-protocol-pairs-1',state:complete?'PASS':'INCONCLUSIVE',pilot,checks,pairs,scope:'B01-v2-reference and B02-v2-memory-vs-durable; constructed current holder-v2 TS backend, not historical regional code or pure language speedup',transport:'common separate Node TLS1.3 HTTP1.1 frontend; real verified self-signed fixture CA/SNI, forced close/no session reuse; AF_UNIX backends; counted 15-byte origin',limits:'shared cpus2/memory1GiB; one signer per backend, four admitted gateway flows; both heartbeat guards share Redis, separate spend namespaces; client WebCrypto unchanged',durability:'Rust SQLite FULL durable issuance versus TS volatile memory; TS has no crash recovery guarantee',samples:'five alternating paired batches; ten fresh five-token issue requests per batch; 25 access samples per load per lane; preparation/admission/binding outside timing'};
 if(!pilot){const ratio=(a,b)=>({...paired(a,b),direction:'TS/Rust paired p50; current-protocol implementations in this fixture only'});result.issuance_ratio=ratio(pairs.map(p=>p.issuance.ts.p50_ms),pairs.map(p=>p.issuance.rust.p50_ms));for(const concurrency of[1,8])result['access_ratio_c'+concurrency]=ratio(pairs.map(p=>p.loads.find(l=>l.concurrency===concurrency).lanes.ts.successful_access_ms.p50_ms),pairs.map(p=>p.loads.find(l=>l.concurrency===concurrency).lanes.rust.successful_access_ms.p50_ms));}
 await writeFile('/out/paired-results.json',JSON.stringify(result)+'\n');console.log(JSON.stringify({phase:'paired_complete',state:result.state}));
}catch(e){
 // Assertion messages may embed complete issuance responses: retain location,
 // never expected/actual values or arbitrary dependency exception messages.
 const category=e.code==='ERR_ASSERTION'?'comparison_invariant_failed':'fixture_failed';
 await writeFile('/out/paired-failure.json',JSON.stringify({state:'FAILED',phase,category,location:e.stack?.match(/benchmark[^\s]+:\d+:\d+/)?.[0],reference:reference?.diagnostics(),front:front?.diagnostics()})+'\n');console.error(JSON.stringify({state:'FAILED',phase,category}));process.exitCode=1;
}finally{await teardown().catch(()=>{});}
