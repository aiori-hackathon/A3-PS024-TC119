// Actual child SIGKILL and HTTP recovery, with continuously live gateway/Redis.
import assert from'node:assert/strict';import{spawn,execFile}from'node:child_process';import{promisify}from'node:util';
import{createInterface}from'node:readline';import{randomBytes,createHash}from'node:crypto';import{fileURLToPath}from'node:url';
import{readFile,mkdir,writeFile,rename}from'node:fs/promises';import{resolve,dirname}from'node:path';
import{publicVerif,TokenChallenge}from'../web/node_modules/@cloudflare/privacypass-ts/lib/src/index.js';
import * as c from'../web/src/protocol.ts';import{nonceValidationTime}from'../web/src/sdk-clock.ts';
const exec=promisify(execFile),context=process.platform==='win32'?['--context','desktop-linux']:[];
const repo=fileURLToPath(new URL('../../',import.meta.url)),prefix=`tokenforge-part8-${randomBytes(8).toString('hex')}`,volume=prefix+'-state',names=[];
const docker=(...args)=>exec('docker',[...context,...args],{timeout:30000,maxBuffer:65536});
const image='redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex'),text=bytes=>new TextDecoder().decode(bytes),id=()=>randomBytes(16).toString('hex');
let child,redisProcess,pending,failure,checks=0;const matrix=[],failures=[];
const check=(name,value)=>{assert.ok(value,name);checks++;};
function fail(){failure=new Error('recovery supervisor stopped');if(pending){clearTimeout(pending.timer);pending.reject(failure);pending=undefined;}}
function call(command){if(failure)throw failure;assert.ok(!pending,'serialized private recovery bridge');return new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{failure=new Error('recovery checkpoint deadline');reject(failure);child.stdin.end();},60000);pending={resolve,reject,timer};child.stdin.write(JSON.stringify(command)+'\n');});}
async function start(){
  await docker('volume','create',volume);names.push(prefix+'-redis');redisProcess=spawn('docker',[...context,'run','--rm','--name',names[0],'--pull=never','--network=none','--read-only','--user','0',
    '--tmpfs','/tmp:rw,size=32m','--mount',`type=volume,source=${volume},target=/redis`,'--entrypoint','sh',image,'-euc',
    'chmod 700 /redis; exec redis-server --port 0 --unixsocket /redis/redis.sock --unixsocketperm 600 --save "" --appendonly no --maxmemory 33554432 --maxmemory-policy noeviction --loglevel notice'],{stdio:['ignore','pipe','pipe']});redisProcess.stderr.resume();
  await new Promise((resolve,reject)=>{let log='';const timer=setTimeout(()=>reject(new Error('Redis startup deadline')),30000);
    redisProcess.once('error',reject);redisProcess.once('exit',()=>{clearTimeout(timer);reject(new Error('Redis exited'));});
    redisProcess.stdout.on('data',chunk=>{log=(log+chunk).slice(-8192);if(log.includes('Ready to accept connections')){clearTimeout(timer);resolve();}});});
  names.push(prefix+'-supervisor');child=spawn('docker',[...context,'run','--rm','-i','--name',names[1],'--pull=never','--network=none','--read-only',
    '--tmpfs','/tmp:rw,size=256m','--mount',`type=bind,source=${fileURLToPath(new URL('../rust',import.meta.url))},target=/workspace,readonly`,
    '--mount',`type=volume,source=${volume},target=/redis`,'--env','TOKENFORGE_TEST_REDIS_SOCKET=/redis/redis.sock','--env','TOKENFORGE_TEST_BIN_DIR=/workspace/target/debug',
    'tokenforge-product-toolchain:rust-1.89.0','/workspace/target/recovery/debug/examples/recovery-harness'],{stdio:['pipe','pipe','pipe']});
  child.stderr.resume();child.on('error',fail);child.stdin.on('error',fail);child.on('exit',fail);
  createInterface({input:child.stdout}).on('line',line=>{if(!pending)return;const active=pending;pending=undefined;clearTimeout(active.timer);
    try{active.resolve(JSON.parse(line));}catch{active.reject(new Error('invalid private checkpoint response'));}});
}
async function prepared(count){
  const {policy:p}=await call({op:'config'});await c.validatePolicy(p);const digest=await c.policyDigest(p),entries=[];
  for(let i=0;i<count;i++){
    const key=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
    const holder=c.b64(new Uint8Array(await crypto.subtle.exportKey('spki',key.publicKey)));
    const input={profile:c.spec.profile,policy_digest:digest,holder_key_spki_b64url:holder};
    const response=await call({op:'gateway',path:'/v2/holder/prepare',body:text(c.encode('PrepareRequest',input))});check('prepare succeeds',response.status===200);
    const body=c.decode('PrepareResponse',new TextEncoder().encode(response.body));await c.validatePrepareResponse(body,input,p);
    const client=new publicVerif.Client(publicVerif.BlindRSAMode.PSS),challenge=TokenChallenge.deserialize(Uint8Array.from(Buffer.from(body.challenge_b64url,'base64url')));
    const blinded=c.b64((await client.createTokenRequest(challenge,c.unb64(p.issuer_key_spki_b64url,342))).serialize());entries.push({key,holder,client,blinded});
  }
  const voucher=Uint8Array.from(randomBytes(32)),requests=entries.map(e=>e.blinded);
  const descriptor={profile:c.spec.profile,registration_id:id(),operation_id:id(),service_id:p.service_id,generation_id:p.generation_id,
    quota_epoch_id:p.quota_epoch_id,policy_digest:digest,issuer_key_id:p.issuer_key_id,suite:c.spec.suite,batch_count:count,
    batch_digest:await c.batchDigest(p,requests),voucher_commitment:await c.hash(voucher)};
  const registration={profile:c.spec.profile,admission_principal:id(),descriptor};
  const registered=await call({op:'issuer',private:true,path:'/v2/private/register-grant',body:text(c.encode('RegisterGrant',registration))});check('grant registration succeeds',registered.status===200);
  const ack=c.decode('GrantAck',new TextEncoder().encode(registered.body));await c.validateAck(ack,descriptor,p);
  const request={profile:c.spec.profile,grant_id:ack.grant_id,descriptor,voucher_b64url:c.b64(voucher),blinded_requests_b64url:requests};
  return{p,digest,entries,request,registration,ack:registered.body,body:text(c.encode('IssueRequest',request))};
}
const starts=events=>events.filter(e=>e.point==='sign-started').length,completed=events=>events.filter(e=>e.point==='sign-completed').length;
async function redeemAll(work,response){
  await c.validateIssueResponse(response,work.request,work.p);
  const issuerKey=await crypto.subtle.importKey('spki',Uint8Array.from(publicVerif.convertRSASSAPSSToEnc(c.unb64(work.p.issuer_key_spki_b64url,342))),{name:'RSA-PSS',hash:'SHA-384'},false,['verify']);
  for(let i=0;i<work.entries.length;i++){
    const entry=work.entries[i],token=await entry.client.finalize(publicVerif.TokenResponse.deserialize(c.unb64(response.responses_b64url[i],256)));
    check('recovered token verifies independently',await new publicVerif.Origin(publicVerif.BlindRSAMode.PSS).verify(token,issuerKey));
    const raw=token.serialize(),nonceRequest={profile:c.spec.profile,policy_digest:work.digest,token_hash:await c.hash(raw),holder_key_spki_b64url:entry.holder};
    const issued=await call({op:'gateway',path:'/v2/holder/nonce',body:text(c.encode('NonceRequest',nonceRequest))});check('continuous gateway issues nonce',issued.status===200);
    const nonce=c.decode('Nonce',new TextEncoder().encode(issued.body)),context={profile:c.spec.profile,policy_digest:work.digest,token_b64url:c.b64(raw),holder_key_spki_b64url:entry.holder,nonce};
    const signature=c.b64(new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},entry.key.privateKey,await c.proofInput(context,work.p,nonceValidationTime(nonce.body.issued_ms,Date.now())))));
    const proof={...context,signature_b64url:signature};const delivered=await call({op:'gateway',path:'/v2/holder/redeem',body:text(c.encode('RedeemRequest',proof))});
    check('recovered token delivers resource',delivered.status===200&&delivered.body==='TokenForge protected research brief');
  }
}
async function crashCase(target,count,repetition=1){
  const work=await prepared(count),before=await call({op:'stats'});
  const first=await call({op:'issue',body:work.body,target,index:['sign-started','sign-completed'].includes(target)?1:0});
  check('actual issuer was killed',first.killed);check('no complete success released',!first.complete);check('ledger remains consistent',first.ledger.integrity_ok&&first.ledger.allocated===count);
  check('gateway and Redis stayed continuous',first.continuous_gateway_redis);
  const expected=target==='before-reservation-commit'?0:1;check('one or zero original reserved operation',first.ledger.operations===expected);
  const cached=['response-committed','before-success-headers','mid-delivery'].includes(target);check('only committed whole batch survives',first.ledger.completed===(cached?1:0));
  if(target==='mid-delivery')check('client received a real truncated prefix',first.status===200&&first.received_bytes===64);
  check('same-state issuer restarts',(await call({op:'restart'})).started);
  const changed=structuredClone(work.request);changed.descriptor.operation_id=id();
  const refused=await call({op:'issue',body:text(c.encode('IssueRequest',changed)),target:'none'});check('changed retry cannot take over',refused.status===409&&starts(refused.events)===0&&refused.ledger.allocated===count);
  const retry=await call({op:'issue',body:work.body,target:'none'});check('exact retry returns full result',retry.status===200&&retry.complete);
  check('no allowance refill or second operation',retry.ledger.allocated===count&&retry.ledger.operations===1&&retry.ledger.completed===1&&retry.ledger.faulted===0);
  check('retry preserves live gateway and Redis',retry.continuous_gateway_redis);
  check('cache retrieval does not sign again',starts(retry.events)===(cached?0:count)&&completed(retry.events)===(cached?0:count));
  const response=c.decode('IssueResponse',new TextEncoder().encode(retry.body));
  const signed=first.events.find(e=>e.point==='batch-signed'),item=first.events.find(e=>e.point==='sign-completed'&&e.index===1);
  const sameBatch=signed?sha(retry.body)===signed.digest:null,sameItem=item?sha(c.unb64(response.responses_b64url[0],256))===item.digest:null;
  if(signed)check('recomputed or cached whole response is identical',sameBatch);if(item)check('recomputed first signature is identical',sameItem);
  const ack=await call({op:'issuer',private:true,path:'/v2/private/register-grant',body:text(c.encode('RegisterGrant',work.registration))});check('registration ACK stays identical',ack.status===200&&ack.body===work.ack);
  const again=await call({op:'issue',body:work.body,target:'none'});check('completed retry has zero private calls',again.body===retry.body&&starts(again.events)===0);
  await redeemAll(work,response);const after=await call({op:'stats'});check('independent origin agrees with all recovered tokens',after.origin_arrivals-before.origin_arrivals===count);
  matrix.push({checkpoint:target,batch:count,repetition,killed:true,client_complete_before_retry:false,client_prefix_bytes:first.received_bytes,
    initial_ledger:first.ledger,recovered_ledger:retry.ledger,call_entry_markers:starts(first.events),call_completion_markers:completed(first.events),
    retry_call_entries:starts(retry.events),retry_call_completions:completed(retry.events),batch_result_matches:sameBatch,first_signature_matches:sameItem,
    gateway_redis_continuous:true,origin_arrivals:count});
}
async function terminalCase(name,target,action,count,status,cached=false){
  await call({op:'fresh'});const work=await prepared(count),before=await call({op:'stats'});
  const first=await call({op:'issue',body:work.body,target,action});
  check('terminal condition releases no success',first.status===status&&first.complete);
  const error=c.decode('Error',new TextEncoder().encode(first.body));c.validateError(error,first.status);
  check('terminal response has the expected category',error.code===(action==='expire'?'EXPIRED':action==='retire'?'GENERATION_RETIRED':'DEPENDENCY_UNCERTAIN'));
  check('terminal condition retains original allocation',first.ledger.allocated===count&&first.ledger.operations===1&&first.ledger.completed===(cached?1:0)&&first.ledger.integrity_ok);
  if(action==='sqlite-full')check('actual SQLite SQLITE_FULL observed',first.events.some(e=>e.point==='sqlite-full'));
  const retry=await call({op:'issue',body:work.body,target:'none'});check('terminal retry cannot sign/refill',retry.status===status&&starts(retry.events)===0&&retry.ledger.allocated===count);
  if(action==='storage-error'||action==='sqlite-full')check('persistent fault prevents restart',(await call({op:'restart'})).started===false&&first.ledger.faulted===1);
  const after=await call({op:'stats'});check('terminal operation never reaches origin',after.origin_arrivals===before.origin_arrivals);
  failures.push({condition:name,batch:count,status,ledger:first.ledger,call_entry_markers:starts(first.events),call_completion_markers:completed(first.events),
    sqlite_full_observed:first.events.some(e=>e.point==='sqlite-full'),gateway_redis_continuous:first.continuous_gateway_redis&&retry.continuous_gateway_redis,origin_arrivals:0});
}
try{
  await start();
  for(const count of[1,3])for(const point of['before-reservation-commit','reservation-committed','sign-started','sign-completed','batch-signed','before-response-commit','response-committed','before-success-headers','mid-delivery']){
    const repeats=point==='before-response-commit'?3:1;for(let repetition=1;repetition<=repeats;repetition++)await crashCase(point,count,repetition);
  }
  await terminalCase('expiry after signing','batch-signed','expire',3,410);
  await terminalCase('issuer retirement after signing','batch-signed','retire',3,410);
  await terminalCase('injected pre-commit storage error','before-response-commit','storage-error',3,503);
  await terminalCase('injected post-commit acknowledgement error','response-committed','storage-error',3,503,true);
  await terminalCase('SQLite page-limit full','reservation-committed','sqlite-full',64,503);
  const commit=(await exec('git',['rev-parse','HEAD'],{cwd:repo})).stdout.trim();
  const files=(await exec('rg',['--files','product/rust','product/contracts','product/scripts','product/web/src'],{cwd:repo,maxBuffer:65536})).stdout.trim().split(/\r?\n/).filter(p=>/\.(rs|toml|lock|lua|mjs|ts|json)$/.test(p)).sort();
  const hashes=[];for(const path of files)hashes.push([path.replaceAll('\\','/'),sha(await readFile(resolve(repo,path)))]);
  const dirty=(await exec('git',['status','--porcelain','--untracked-files=normal','--','product'],{cwd:repo})).stdout.trim().length>0;
  const report={schema:'tf-issuer-recovery-1',at:new Date().toISOString(),source_commit:commit,working_tree_dirty:dirty,source_hash:sha(JSON.stringify(hashes)),checks,passed:true,
    scope:'controlled SIGKILL/HTTP truncation and SQLite/error/clock injection; no physical power-loss/fsync or complete lifecycle claim',
    environment:{rust:'1.89.0',redis_image:image,client:'@cloudflare/privacypass-ts 0.9.0',fault_build:'explicit isolated feature build'},crash_cases:matrix,terminal_cases:failures};
  check('report contains no credential fields',!/("(?:body|token_b64url|voucher_b64url|private_key|responses_b64url|digest)"|BEGIN .*PRIVATE)/.test(JSON.stringify(report)));
  report.checks=checks;const serialized=JSON.stringify(report,null,2)+'\n';
  const flag=process.argv.indexOf('--out'),out=flag<0?resolve(repo,'product/evidence/issuer-recovery.json'):resolve(process.argv[flag+1]);
  await mkdir(dirname(out),{recursive:true});const temp=out+'.'+randomBytes(8).toString('hex')+'.tmp';await writeFile(temp,serialized,{flag:'wx'});await rename(temp,out);
  console.log(JSON.stringify({suite:'issuer-crash-recovery',checks,passed:true,crashCases:matrix.length,terminalCases:failures.length,originArrivals:matrix.reduce((s,c)=>s+c.origin_arrivals,0),report:'written',scope:report.scope}));
}finally{
  if(child){child.stdin.end();if(child.exitCode===null)await Promise.race([new Promise(r=>child.once('exit',r)),new Promise(r=>setTimeout(r,5000))]);}
  for(const name of names.reverse())await docker('rm','-f',name).catch(()=>{});await docker('volume','rm',volume).catch(()=>{});redisProcess?.stdout.destroy();redisProcess?.stderr.destroy();
}
