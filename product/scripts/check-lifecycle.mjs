// Real private CLI/HTTP/Redis campaign. No host ports, production volumes or downloads.
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes, createHash } from 'node:crypto';
import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { publicVerif, TokenChallenge } from '../web/node_modules/@cloudflare/privacypass-ts/lib/src/index.js';
import * as c from '../web/src/protocol.ts';
import { nonceValidationTime } from '../web/src/sdk-clock.ts';
const context = process.platform === 'win32' ? ['--context','desktop-linux'] : [];
const prefix = `tokenforge-part9-${randomBytes(8).toString('hex')}`;
const volume = `${prefix}-redis`, redisName = `${prefix}-redis`, containers = [];
const docker = (...args) => promisify(execFile)('docker',[...context,...args],{timeout:30000,maxBuffer:65536});
let checks = 0;
const check = (name, condition) => { assert.ok(condition,name); checks++; };
const text = bytes => new TextDecoder().decode(bytes);
const id = () => randomBytes(16).toString('hex');
const repo = fileURLToPath(new URL('../../',import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
async function sourceHash() {
  const {stdout} = await promisify(execFile)('rg',['--files','product/rust','product/contracts','product/scripts','product/web/src'],{cwd:repo,maxBuffer:65536});
  const files=stdout.trim().split(/\r?\n/).filter(p=>/\.(rs|toml|lock|lua|mjs|js|ts|css|html|json)$/.test(p)).sort();
  const hashes=[];for(const path of files)hashes.push([path.replaceAll('\\','/'),sha(await readFile(resolve(repo,path)))]);
  return sha(JSON.stringify(hashes));
}
async function startRedis() {
  containers.push(redisName);
  const child = spawn('docker',[...context,'run','--rm','--name',redisName,'--pull=never','--network=none','--read-only','--user','0',
    '--tmpfs','/tmp:rw,nosuid,size=32m','--mount',`type=volume,source=${volume},target=/redis`,'--entrypoint','sh',
    'redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe','-euc',
    'chmod 700 /redis; exec redis-server --port 0 --unixsocket /redis/redis.sock --unixsocketperm 600 --save "" --appendonly no --maxmemory 33554432 --maxmemory-policy noeviction --protected-mode yes --loglevel notice --databases 1'],{stdio:['ignore','pipe','pipe']});
  child.stderr.resume();
  await new Promise((resolve,reject) => {
    const timer = setTimeout(()=>reject(new Error('isolated Redis startup timeout')),30000);
    let output = '';
    child.once('error',()=>{clearTimeout(timer);reject(new Error('Redis spawn failed'));});
    child.once('exit',()=>{clearTimeout(timer);reject(new Error('Redis exited before readiness'));});
    child.stdout.on('data',chunk=>{output=(output+chunk).slice(-8192);if(output.includes('Ready to accept connections')){clearTimeout(timer);resolve();}});
  });
}
async function harness(label) {
  const name = `${prefix}-${label}`; containers.push(name);
  const child = spawn('docker',[...context,'run','--rm','-i','--name',name,'--pull=never','--network=none','--read-only',
    '--tmpfs','/tmp:rw,nosuid,size=256m','--mount',`type=bind,source=${fileURLToPath(new URL('../rust',import.meta.url))},target=/workspace,readonly`,
    '--mount',`type=volume,source=${volume},target=/redis`,'--env','TOKENFORGE_TEST_REDIS_SOCKET=/redis/redis.sock',
    'tokenforge-product-toolchain:rust-1.89.0','/workspace/target/debug/examples/lifecycle-harness'],{stdio:['pipe','pipe','pipe']});
  let pending, failure, stderr = 0;
  const fail = error => { failure=error; if(pending){clearTimeout(pending.timer);pending.reject(error);pending=undefined;} };
  child.once('error',()=>fail(new Error('lifecycle harness spawn failed')));
  child.stdin.on('error',()=>fail(new Error('lifecycle harness input closed')));
  child.stderr.on('data',chunk=>{stderr+=chunk.length;});
  child.once('exit',code=>fail(new Error(`lifecycle harness exited ${code}; diagnostic bytes=${stderr}`)));
  const lines = createInterface({input:child.stdout});
  const wait = () => new Promise((resolve,reject)=>{
    assert.ok(!pending,'serialized bridge');
    pending={resolve,reject,timer:setTimeout(()=>fail(new Error('lifecycle bridge timeout')),60000)};
  });
  const ready = wait();
  lines.on('line',line=>{
    if(!pending)return;
    const active=pending;pending=undefined;clearTimeout(active.timer);
    try{active.resolve(JSON.parse(line));}catch{active.reject(new Error('invalid lifecycle bridge output'));}
  });
  assert.equal((await ready).ready,true);
  return {
    name,
    call(command){if(failure)throw failure;const result=wait();child.stdin.write(JSON.stringify(command)+'\n');return result;},
    async stop(){child.stdin.end();if(child.exitCode===null)await new Promise(resolve=>child.once('exit',resolve));lines.close();},
  };
}
const post = (h,kind,value,endpoint) => h.call({op:endpoint==='issue'?'issuer':'gateway',path:`/v2/holder/${endpoint}`,body:text(c.encode(kind,value))});
async function wallet(h,count,admitStatus=200) {
  const p=await h.call({op:'policy'});await c.validatePolicy(p);
  const digest=await c.policyDigest(p),spki=c.unb64(p.issuer_key_spki_b64url,342),entries=[];
  for(let i=0;i<count;i++) {
    const key=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
    const holder=c.b64(new Uint8Array(await crypto.subtle.exportKey('spki',key.publicKey)));
    const prepared=await post(h,'PrepareRequest',{profile:c.spec.profile,policy_digest:digest,holder_key_spki_b64url:holder},'prepare');
    check('managed gateway authenticates holder context',prepared.status===200);
    const challenge=TokenChallenge.deserialize(Uint8Array.from(Buffer.from(JSON.parse(prepared.body).challenge_b64url,'base64url')));
    const client=new publicVerif.Client(publicVerif.BlindRSAMode.PSS),request=await client.createTokenRequest(challenge,spki);
    entries.push({key,holder,client,blinded:c.b64(request.serialize())});
  }
  const batch=entries.map(e=>e.blinded),voucher=Uint8Array.from(randomBytes(32));
  const descriptor={profile:c.spec.profile,registration_id:id(),operation_id:id(),service_id:p.service_id,generation_id:p.generation_id,
    quota_epoch_id:p.quota_epoch_id,policy_digest:digest,issuer_key_id:p.issuer_key_id,suite:c.spec.suite,batch_count:count,
    batch_digest:await c.batchDigest(p,batch),voucher_commitment:await c.hash(voucher)};
  const registered=await h.call({op:'issuer',private:true,path:'/v2/private/register-grant',body:text(c.encode('RegisterGrant',{
    profile:c.spec.profile,admission_principal:'11'.repeat(16),descriptor}))});
  check('managed issuer applies retained quota',registered.status===admitStatus);
  if(admitStatus!==200)return {denied:true};
  const ack=c.decode('GrantAck',new TextEncoder().encode(registered.body));await c.validateAck(ack,descriptor,p);
  const request={profile:c.spec.profile,grant_id:ack.grant_id,descriptor,voucher_b64url:c.b64(voucher),blinded_requests_b64url:batch};
  const issued=await post(h,'IssueRequest',request,'issue');check('active managed issuer signs batch',issued.status===200);
  const response=c.decode('IssueResponse',new TextEncoder().encode(issued.body));await c.validateIssueResponse(response,request,p);
  const issuerKey=await crypto.subtle.importKey('spki',Uint8Array.from(publicVerif.convertRSASSAPSSToEnc(spki)),{name:'RSA-PSS',hash:'SHA-384'},false,['verify']);
  for(let i=0;i<count;i++) {
    const token=await entries[i].client.finalize(publicVerif.TokenResponse.deserialize(c.unb64(response.responses_b64url[i],256)));
    check('independent TS verifies managed issuer token',await new publicVerif.Origin(publicVerif.BlindRSAMode.PSS).verify(token,issuerKey));
    entries[i].token=c.b64(token.serialize());
  }
  return {p,digest,entries,request,response};
}
async function proof(h,w,entry) {
  const request={profile:c.spec.profile,policy_digest:w.digest,token_hash:await c.hash(c.unb64(entry.token,354)),holder_key_spki_b64url:entry.holder};
  const response=await post(h,'NonceRequest',request,'nonce');check('managed gateway issues nonce',response.status===200);
  const context={profile:c.spec.profile,policy_digest:w.digest,token_b64url:entry.token,holder_key_spki_b64url:entry.holder,nonce:JSON.parse(response.body)};
  const signature=new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},entry.key.privateKey,await c.proofInput(context,w.p,nonceValidationTime(context.nonce.body.issued_ms,Date.now()))));
  return {...context,signature_b64url:c.b64(signature)};
}
const activate = async h => { check('explicit activation ACK',(await h.call({op:'admin',action:'activate'})).state==='ACTIVE'); };
export {harness,startRedis,docker,volume,post,wallet,proof,sourceHash};
export async function cleanup() {
  for(const name of containers.reverse())await docker('rm','-f',name).catch(()=>{});
  await docker('volume','rm',volume).catch(()=>{});
}
if(resolve(process.argv[1]??'').toLowerCase()===fileURLToPath(import.meta.url).toLowerCase()) {
let h;
try {
  const source_hash=await sourceHash();
  const source_commit=(await promisify(execFile)('git',['rev-parse','HEAD'],{cwd:repo})).stdout.trim();
  const working_tree_dirty=Boolean((await promisify(execFile)('git',['status','--porcelain','--untracked-files=normal','--','product'],{cwd:repo})).stdout.trim());
  await docker('volume','create',volume);await startRedis();
  h=await harness('healthy');
  check('issuer staged is not ready',(await h.call({op:'issuer',method:'GET',path:'/health/ready'})).status===503);
  check('gateway staged is not ready',(await h.call({op:'gateway',method:'GET',path:'/health/ready'})).status===503);
  const stagedPolicy=await h.call({op:'policy'});
  const earlyKey=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
  const earlyHolder=c.b64(new Uint8Array(await crypto.subtle.exportKey('spki',earlyKey.publicKey)));
  check('pre-activation request refuses without poisoning stage',(await post(h,'PrepareRequest',{
    profile:c.spec.profile,policy_digest:await c.policyDigest(stagedPolicy),holder_key_spki_b64url:earlyHolder},'prepare')).status===503);
  check('stale CAS activation refused',Boolean((await h.call({op:'admin',action:'activate',stale:true})).error));
  await activate(h);
  check('issuer active readiness',(await h.call({op:'issuer',method:'GET',path:'/health/ready'})).status===200);
  check('gateway active readiness',(await h.call({op:'gateway',method:'GET',path:'/health/ready'})).status===200);
  check('duplicate activation cannot reset',Boolean((await h.call({op:'admin',action:'activate'})).error));
  const w=await wallet(h,2), first=await proof(h,w,w.entries[0]), unused=await proof(h,w,w.entries[1]);
  check('managed resource delivery',(await post(h,'RedeemRequest',first,'redeem')).status===200);
  check('managed replay refusal',(await post(h,'RedeemRequest',first,'redeem')).status===403);
  check('independent origin before fence',(await h.call({op:'stats'})).origin_arrivals===1);
  const fenced=await h.call({op:'admin',action:'fence'});
  check('real fence completed',fenced.state==='RETIRED'&&fenced.fence_complete===true);
  check('no post-ACK unused-token acceptance',(await post(h,'RedeemRequest',unused,'redeem')).status===503);
  check('issuer not ready after fence',(await h.call({op:'issuer',method:'GET',path:'/health/ready'})).status===503);
  check('no post-ACK origin arrivals',(await h.call({op:'stats'})).origin_arrivals===1);
  check('same-window fresh successor staged',(await h.call({op:'rotate-successor'})).staged);
  await activate(h);
  check('old generation proof fails after fresh activation',(await post(h,'RedeemRequest',unused,'redeem')).status!==200);
  const successor=await wallet(h,3), newProof=await proof(h,successor,successor.entries[0]);
  check('fresh successor token works',(await post(h,'RedeemRequest',newProof,'redeem')).status===200);
  check('rotation cannot refill old allowance',(await wallet(h,1,403)).denied);
  check('successor independent origin evidence',(await h.call({op:'stats'})).origin_arrivals===2);
  check('successor fence completes',(await h.call({op:'admin',action:'fence'})).fence_complete);
  check('retired successor restart refuses',(await h.call({op:'crash-restart'})).restart_exit===78);
  await h.stop();h=undefined;

  h=await harness('inflight-fence');await activate(h);
  const running=await wallet(h,1), inFlight=await proof(h,running,running.entries[0]);
  const race=await h.call({op:'fence-inflight',body:text(c.encode('RedeemRequest',inFlight))});
  check('fence drains actual in-flight origin worker',race.ack.state==='RETIRED'&&race.ack.fence_complete&&race.elapsed_ms>=100);
  check('already sent request is reported separately',race.already_sent===1&&race.response_status!==200);
  check('drained worker cannot claim again',(await post(h,'RedeemRequest',inFlight,'redeem')).status!==200);
  check('fence did not undo or duplicate origin arrival',(await h.call({op:'stats'})).origin_arrivals===1);
  await h.stop();h=undefined;

  h=await harness('claim-ack-loss');await activate(h);
  const lost=await wallet(h,1), signed=await proof(h,lost,lost.entries[0]);
  await h.call({op:'arm-drop'});
  check('lost Redis claim ACK refuses resource',(await post(h,'RedeemRequest',signed,'redeem')).status!==200);
  const evidence=await h.call({op:'stats'});
  check('real claim committed before ACK drop',evidence.committed_ack_drops===1&&evidence.spends===1);
  check('uncertain claim never reached origin',evidence.origin_arrivals===0);
  check('no retry after claim uncertainty',(await post(h,'RedeemRequest',signed,'redeem')).status!==200);
  check('closed generation retires',(await h.call({op:'recover-retire'})).fence_complete===true);
  check('cannot resume retired claim generation',(await h.call({op:'crash-restart'})).restart_exit===78);
  await h.stop();h=undefined;

  h=await harness('supervisor-crash');await activate(h);await wallet(h,1);
  check('SIGKILL cannot resume ACTIVE generation',(await h.call({op:'crash-restart'})).restart_exit===78);
  check('exclusive offline recovery retires',(await h.call({op:'recover-retire'})).fence_complete===true);
  await h.stop();h=undefined;

  h=await harness('lease-expiry');await activate(h);
  const leased=await wallet(h,1), leasedProof=await proof(h,leased,leased.entries[0]);
  await h.call({op:'expire-lease'});
  check('paused supervisor cannot renew expired lease',(await post(h,'RedeemRequest',leasedProof,'redeem')).status!==200);
  check('expired lease yielded no origin arrival',(await h.call({op:'stats'})).origin_arrivals===0);
  check('expired lease needs retirement',(await h.call({op:'recover-retire'})).fence_complete===true);
  await h.stop();h=undefined;

  h=await harness('redis-flush');await activate(h);
  const flush=await wallet(h,1), before=await proof(h,flush,flush.entries[0]);
  await h.call({op:'save-guard'});await h.call({op:'flush'});
  check('missing Redis guard refuses',(await post(h,'RedeemRequest',before,'redeem')).status!==200);
  await h.call({op:'restore-guard'});
  check('restored stale guard cannot resurrect local authority',(await post(h,'RedeemRequest',before,'redeem')).status!==200);
  check('flush does not reopen empty state',(await post(h,'RedeemRequest',before,'redeem')).status!==200);
  check('flush yielded no origin arrival',(await h.call({op:'stats'})).origin_arrivals===0);
  check('flush recovery retires',(await h.call({op:'recover-retire'})).fence_complete===true);
  await h.stop();h=undefined;

  h=await harness('redis-restart');await activate(h);
  const restarting=await wallet(h,1), restartProof=await proof(h,restarting,restarting.entries[0]);
  await docker('rm','-f',redisName);await startRedis();
  check('Redis incarnation restart refuses old proof',(await post(h,'RedeemRequest',restartProof,'redeem')).status!==200);
  check('Redis restart yielded no origin arrival',(await h.call({op:'stats'})).origin_arrivals===0);
  check('Redis restart needs durable retirement',(await h.call({op:'recover-retire'})).fence_complete===true);
  check('old generation cannot attach new Redis',(await h.call({op:'crash-restart'})).restart_exit===78);
  await h.stop();h=undefined;
  check('source did not change during campaign',await sourceHash()===source_hash);
  const report={schema:'tf-lifecycle-1',at:new Date().toISOString(),source_commit,working_tree_dirty,source_hash,
    profile:c.spec.profile,state:'PASS',assertions:checks,claims_with_lost_ack:1,uncertain_claim_origin_arrivals:0,
    cases:['explicit-activation-and-cas','replay-and-real-fence','fresh-key-rotation-without-quota-refill','inflight-origin-drain','post-commit-claim-ack-loss','supervisor-sigkill','lease-expiry','redis-flush-and-stale-guard','redis-incarnation-restart'],
    limitations:['single managed process; no separate issuer-process continuation in this mode','no physical power-loss or rollback-safe restoration proof','local Unix HTTP; deployed TLS remains a later gate']};
  check('report contains no credential fields',!/("(?:body|token_b64url|voucher_b64url|private_key|responses_b64url)"|BEGIN .*PRIVATE)/.test(JSON.stringify(report)));
  report.assertions=checks;
  const out=resolve(repo,'product/evidence/lifecycle.json');await mkdir(dirname(out),{recursive:true});
  const temp=out+'.'+randomBytes(8).toString('hex')+'.tmp';await writeFile(temp,JSON.stringify(report,null,2)+'\n',{flag:'wx'});await rename(temp,out);
  console.log(JSON.stringify({state:report.state,assertions:checks,cases:report.cases.length,report:'product/evidence/lifecycle.json'}));
} finally {
  if(h)await h.stop().catch(()=>{});
  await cleanup();
}
}
