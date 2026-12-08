// Isolated real-process check. Prints only aggregate outcomes, never credentials.
import assert from 'node:assert/strict';
import { execFile,spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { publicVerif,TokenChallenge } from '../web/node_modules/@cloudflare/privacypass-ts/lib/src/index.js';
import * as c from '../web/src/protocol.ts';
import { nonceValidationTime } from '../web/src/sdk-clock.ts';
const exec=promisify(execFile);
const context=process.platform==='win32'?['--context','desktop-linux']:[];
const prefix=`tokenforge-part6-${randomBytes(8).toString('hex')}`;
const volume=`${prefix}-state`,redisName=`${prefix}-redis`,containers=[];
const image='redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe';
const docker=(...args)=>exec('docker',[...context,...args],{timeout:30000,maxBuffer:65536});
let checks=0;
const check=(name,condition)=>{assert.ok(condition,name);checks++;};
const text=bytes=>new TextDecoder().decode(bytes);
const code=response=>JSON.parse(response.body).code;
const id=()=>randomBytes(16).toString('hex');
async function startRedis(){
  const child=spawn('docker',[...context,'run','--rm','--name',redisName,'--pull=never','--network=none','--read-only','--user','0',
    '--tmpfs','/tmp:rw,nosuid,size=32m','--mount',`type=volume,source=${volume},target=/redis`,'--entrypoint','sh',image,'-euc',
    'chmod 700 /redis; exec redis-server --port 0 --unixsocket /redis/redis.sock --unixsocketperm 600 --save "" --appendonly no --maxmemory 33554432 --maxmemory-policy noeviction --protected-mode yes --loglevel notice --databases 1'],{stdio:['ignore','pipe','pipe']});
  containers.push(redisName);child.stderr.resume();
  await new Promise((resolve,reject)=>{
    let log='';const timer=setTimeout(()=>reject(new Error('isolated Redis readiness timeout')),30000);
    child.once('error',()=>{clearTimeout(timer);reject(new Error('Redis spawn failed'));});
    child.once('exit',()=>{clearTimeout(timer);reject(new Error('Redis exited before readiness'));});
    child.stdout.on('data',chunk=>{log=(log+chunk).slice(-8192);if(log.includes('Ready to accept connections')){clearTimeout(timer);resolve();}});
  });
  return child;
}
async function startHarness(label){
  const name=`${prefix}-${label}`;containers.push(name);
  const child=spawn('docker',[...context,'run','--rm','-i','--name',name,'--pull=never','--network=none','--read-only',
    '--tmpfs','/tmp:rw,nosuid,size=256m','--mount',`type=bind,source=${fileURLToPath(new URL('../rust',import.meta.url))},target=/workspace,readonly`,
    '--mount',`type=volume,source=${volume},target=/redis`,'--env','TOKENFORGE_TEST_REDIS_SOCKET=/redis/redis.sock',
    'tokenforge-product-toolchain:rust-1.89.0','/workspace/target/debug/examples/gateway-harness'],{stdio:['pipe','pipe','pipe']});
  let pending,failure,stderr=0,diagnostic='',phase='startup';
  const fail=error=>{failure??=error;if(pending){clearTimeout(pending.timer);const active=pending;pending=undefined;active.reject(failure);}};
  child.on('error',()=>fail(new Error('gateway harness spawn failed')));child.stdin.on('error',()=>fail(new Error('harness input closed')));
  child.stderr.on('data',chunk=>{stderr+=chunk.length;diagnostic=(diagnostic+chunk.toString()).slice(-8192);});
  child.on('close',code=>{
    const location=diagnostic.match(/panicked at ([\w/.-]+:\d+:\d+)/)?.[1]??'unavailable';
    if(code!==0||pending)fail(new Error(`gateway harness exited ${code}; phase=${phase}; stderr bytes=${stderr}; panic location=${location}`));
  });
  const lines=createInterface({input:child.stdout});
  lines.on('line',line=>{if(!pending)return;const active=pending;pending=undefined;clearTimeout(active.timer);
    try{active.resolve(JSON.parse(line));}catch{active.reject(new Error('invalid harness response'));}});
  return {
    call(command){if(failure)throw failure;assert.ok(!pending,'serialized test bridge');return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{fail(new Error('gateway check timeout'));child.stdin.end();},60000);
      phase=command.op??command.path??'gateway';pending={resolve,reject,timer};child.stdin.write(JSON.stringify(command)+'\n');});},
    async stop(){
      child.stdin.end();
      if(child.exitCode===null){
        let timer;const done=await Promise.race([new Promise(resolve=>child.once('close',()=>resolve(true))),new Promise(resolve=>{timer=setTimeout(()=>resolve(false),5000);})]);clearTimeout(timer);
        if(!done){await docker('rm','-f',name);lines.close();throw new Error('gateway harness required forced cleanup');}
      }
      lines.close();
    },
  };
}
const post=(h,kind,value,endpoint,headers='')=>h.call({op:endpoint==='issue'?'issuer':'gateway',path:`/v2/holder/${endpoint}`,body:text(c.encode(kind,value)),headers});
async function wallet(h,count){
  const config=await h.call({op:'issuer',method:'GET',path:'/v2/holder/config'});check('issuer config',config.status===200);
  const p=c.decode('Policy',new TextEncoder().encode(config.body));await c.validatePolicy(p);
  const digest=await c.policyDigest(p),spki=c.unb64(p.issuer_key_spki_b64url,342),entries=[];
  for(let i=0;i<count;i++){
    const key=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
    const holder=c.b64(new Uint8Array(await crypto.subtle.exportKey('spki',key.publicKey)));
    const prepare={profile:c.spec.profile,policy_digest:digest,holder_key_spki_b64url:holder};
    const prepared=await post(h,'PrepareRequest',prepare,'prepare');check('real gateway prepares holder context',prepared.status===200);
    const preparedBody=c.decode('PrepareResponse',new TextEncoder().encode(prepared.body));await c.validatePrepareResponse(preparedBody,prepare,p);
    const challenge=TokenChallenge.deserialize(Uint8Array.from(Buffer.from(preparedBody.challenge_b64url,'base64url')));
    const client=new publicVerif.Client(publicVerif.BlindRSAMode.PSS),request=await client.createTokenRequest(challenge,spki);
    entries.push({key,holder,client,blinded:c.b64(request.serialize())});
  }
  const batch=entries.map(e=>e.blinded),voucher=Uint8Array.from(randomBytes(32));
  const descriptor={profile:c.spec.profile,registration_id:id(),operation_id:id(),service_id:p.service_id,generation_id:p.generation_id,
    quota_epoch_id:p.quota_epoch_id,policy_digest:digest,issuer_key_id:p.issuer_key_id,suite:c.spec.suite,batch_count:count,
    batch_digest:await c.batchDigest(p,batch),voucher_commitment:await c.hash(voucher)};
  const registered=await h.call({op:'issuer',private:true,path:'/v2/private/register-grant',body:text(c.encode('RegisterGrant',{
    profile:c.spec.profile,admission_principal:'11'.repeat(16),descriptor}))});check('private grant registration',registered.status===200);
  const ack=c.decode('GrantAck',new TextEncoder().encode(registered.body));await c.validateAck(ack,descriptor,p);
  const request={profile:c.spec.profile,grant_id:ack.grant_id,descriptor,voucher_b64url:c.b64(voucher),blinded_requests_b64url:batch};
  const issued=await post(h,'IssueRequest',request,'issue');check('actual Rust issuer signs batch',issued.status===200);
  const response=c.decode('IssueResponse',new TextEncoder().encode(issued.body));await c.validateIssueResponse(response,request,p);
  const issuerKey=await crypto.subtle.importKey('spki',Uint8Array.from(publicVerif.convertRSASSAPSSToEnc(spki)),{name:'RSA-PSS',hash:'SHA-384'},false,['verify']);
  for(let i=0;i<count;i++){
    const token=await entries[i].client.finalize(publicVerif.TokenResponse.deserialize(c.unb64(response.responses_b64url[i],256)));
    check('independent TS token signature verification',await new publicVerif.Origin(publicVerif.BlindRSAMode.PSS).verify(token,issuerKey));
    entries[i].token=c.b64(token.serialize());
  }
  return {p,digest,entries};
}
async function proof(h,w,entry,token=entry.token,key=entry.key,holder=entry.holder){
  const request={profile:c.spec.profile,policy_digest:w.digest,token_hash:await c.hash(c.unb64(token,354)),holder_key_spki_b64url:holder};
  const response=await post(h,'NonceRequest',request,'nonce');check('real authenticated nonce',response.status===200);
  const nonce=c.decode('Nonce',new TextEncoder().encode(response.body));
  const context={profile:c.spec.profile,policy_digest:w.digest,token_b64url:token,holder_key_spki_b64url:holder,nonce};
  const signature=new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key.privateKey,await c.proofInput(context,w.p,nonceValidationTime(nonce.body.issued_ms,Date.now()))));
  return {...context,signature_b64url:c.b64(signature)};
}
let redisProcess,first,second;
try{
  await docker('volume','create',volume);redisProcess=await startRedis();first=await startHarness('journey');
  const w=await wallet(first,4),[a,b,originFailure,unused]=w.entries;
  check('a second gateway cannot attach',(await first.call({op:'probe-second-gateway'})).exit===78);
  const attacker=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
  const attackerHolder=c.b64(new Uint8Array(await crypto.subtle.exportKey('spki',attacker.publicKey)));
  const stolen=await proof(first,w,a,a.token,attacker,attackerHolder);
  check('token-only theft cannot substitute holder',(await post(first,'RedeemRequest',stolen,'redeem')).status===403);
  const tampered=c.unb64(a.token,354);tampered[353]^=1;
  const modified=await proof(first,w,a,c.b64(tampered));
  check('modified RSA authenticator refused',(await post(first,'RedeemRequest',modified,'redeem')).status===403);
  const owner=await proof(first,w,a);
  const badSignature={...owner,signature_b64url:c.b64(Uint8Array.from([...new Uint8Array(31),1,...new Uint8Array(31),1]))};
  const badSignatureResult=await post(first,'RedeemRequest',badSignature,'redeem');
  check('invalid holder signature refused',badSignatureResult.status===403&&code(badSignatureResult)==='ACCESS_DENIED');
  const offCurve=c.unb64(a.holder,91);offCurve.fill(0,27);
  check('off-curve holder key refused',(await post(first,'PrepareRequest',{profile:c.spec.profile,policy_digest:w.digest,holder_key_spki_b64url:c.b64(offCurve)},'prepare')).status===400);
  for(const header of ['Cookie: session=private\r\n','Authorization: Bearer private\r\n'])
    check('application identity header refused',(await post(first,'RedeemRequest',owner,'redeem',header)).status===400);
  check('query cannot select another resource',(await first.call({path:'/v2/holder/redeem?resource=other',body:text(c.encode('RedeemRequest',owner))})).status===400);
  check('noncanonical request refused',(await first.call({path:'/v2/holder/redeem',body:text(c.encode('RedeemRequest',owner))+' '})).status===400);
  const forged=structuredClone(owner);forged.nonce.mac='00'.repeat(32);
  check('forged nonce MAC refused',(await post(first,'RedeemRequest',forged,'redeem')).status===403);
  const before=await first.call({op:'stats'});check('attacks never reach origin or spend',before.origin_arrivals===0&&before.spent===0);
  const served=await post(first,'RedeemRequest',owner,'redeem');check('owner receives actual resource',served.status===200&&served.body==='TokenForge protected research brief');
  check('resource response is not cached',served.headers.includes('cache-control: no-store'));
  check('exact proof replay refused',code(await post(first,'RedeemRequest',owner,'redeem'))==='ALREADY_SPENT');
  const fresh=await proof(first,w,a);
  check('fresh nonce does not refill spent token',code(await post(first,'RedeemRequest',fresh,'redeem'))==='ALREADY_SPENT');
  const signature=c.unb64(owner.signature_b64url,64),order=BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
  const other=(order-BigInt('0x'+c.hex(signature.slice(32)))).toString(16).padStart(64,'0');
  const equivalent={...owner,signature_b64url:c.b64(Uint8Array.from(Buffer.from(c.hex(signature.slice(0,32))+other,'hex')))};
  check('equivalent signature is still a replay',code(await post(first,'RedeemRequest',equivalent,'redeem'))==='ALREADY_SPENT');
  const raced=await proof(first,w,b),race=await first.call({op:'race',body:text(c.encode('RedeemRequest',raced))});
  check('twenty copied-proof attempts have one success',race.statuses.length===20&&race.statuses.filter(s=>s===200).length===1);
  check('race only returns success, replay or bounded busy',race.statuses.every(s=>[200,403,503].includes(s)));
  check('race refusals distinguish replay from busy',race.codes.every((value,i)=>race.statuses[i]===200?value===null:race.statuses[i]===403?value==='ALREADY_SPENT':value==='BUSY'));
  const afterRace=await first.call({op:'stats'});check('race has one independent origin arrival',afterRace.origin_arrivals===2&&afterRace.spent===2);
  const failProof=await proof(first,w,originFailure);await first.call({op:'origin-fail'});
  check('origin failure is outcome uncertain',(await post(first,'RedeemRequest',failProof,'redeem')).status===502);
  check('origin failure does not refund',(await post(first,'RedeemRequest',failProof,'redeem')).status===403);
  const failedStats=await first.call({op:'stats'});check('failed resource attempt remains counted and spent',failedStats.origin_arrivals===3&&failedStats.spent===3);
  const pending=await proof(first,w,unused);await first.call({op:'flush'});
  check('missing Redis guard refuses unused token',(await post(first,'RedeemRequest',pending,'redeem')).status===503);
  await first.call({op:'restore-guard'});
  check('restoring old guard cannot reopen closed gateway',(await post(first,'RedeemRequest',pending,'redeem')).status===503);
  check('closure never forwarded unused token',(await first.call({op:'stats'})).origin_arrivals===3);
  check('whole-product readiness remains unavailable',(await first.call({method:'GET',path:'/health/ready'})).status===503);
  await first.stop();first=undefined;
  second=await startHarness('redis-timeout');const w2=await wallet(second,1),queued=await proof(second,w2,w2.entries[0]);
  await second.call({op:'pause'});
  check('Redis timeout suppresses forwarding',(await post(second,'RedeemRequest',queued,'redeem')).status===503);
  await sleep(1200);
  const uncertainty=await second.call({op:'stats'});check('uncertain claim never reaches origin',uncertainty.origin_arrivals===0&&uncertainty.spent<=1);
  check('dependency recovery cannot resurrect gateway',(await post(second,'RedeemRequest',queued,'redeem')).status===503);
  console.log(JSON.stringify({suite:'rust-holder-local-gateway',checks,passed:true,copiedProofRace:{attempts:20,accepted:1,busy:race.statuses.filter(s=>s===503).length,
    originArrivals:1},redisTimeout:{originArrivals:0,observedSpend:uncertainty.spent},scope:'actual Rust issuer/gateway, real isolated Redis, independent counted origin and TS crypto; no product activation/TLS/browser/HA claim'}));
}finally{
  await first?.stop();await second?.stop();
  for(const name of containers.reverse()){assert.ok(name.startsWith(prefix+'-'));await docker('rm','-f',name).catch(()=>{});}
  if(redisProcess){redisProcess.stdout.destroy();redisProcess.stderr.destroy();}
  await docker('volume','rm',volume).catch(()=>{});
}
