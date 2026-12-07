// Real Type 2 TS client -> local Rust HTTP issuer -> TS finalize/verification.
// No tokens, vouchers, keys or request/response envelopes are printed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { publicVerif, TokenChallenge } from '../web/node_modules/@cloudflare/privacypass-ts/lib/src/index.js';
import * as c from '../web/src/protocol.ts';

const context=process.platform==='win32'?['--context','desktop-linux']:[];
const child=spawn('docker',[...context,'run','--rm','-i','--pull=never','--network=none','--read-only',
  '--tmpfs','/tmp:rw,nosuid,size=256m',
  '--mount',`type=bind,source=${fileURLToPath(new URL('../rust',import.meta.url))},target=/workspace,readonly`,
  'tokenforge-product-toolchain:rust-1.89.0','/workspace/target/debug/examples/issuer-harness'],{stdio:['pipe','pipe','pipe']});
let pending,childFailure,checks=0,stderrBytes=0;
function fail(error) {
  childFailure=error;
  if(pending) { clearTimeout(pending.timer); const active=pending;pending=undefined;active.reject(error); }
}
child.on('error',()=>fail(new Error('issuer harness spawn failed')));
child.stdin.on('error',()=>fail(new Error('issuer harness input closed')));
child.stderr.on('data',chunk=>{stderrBytes+=chunk.length;});
child.on('exit',code=>fail(new Error(`issuer harness exited ${code}; stderr bytes=${stderrBytes}`)));
const lines=createInterface({input:child.stdout});
lines.on('line',line=>{
  if(!pending) return;
  const active=pending;pending=undefined;clearTimeout(active.timer);
  try { active.resolve(JSON.parse(line)); } catch { active.reject(new Error('invalid harness reply')); }
});
function call(input) {
  if(childFailure) throw childFailure;
  assert.ok(!pending,'serialized bridge');
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{fail(new Error('issuer check timeout'));child.stdin.end();child.kill();},60_000);
    pending={resolve,reject,timer};child.stdin.write(JSON.stringify(input)+'\n');
  });
}
const text=bytes=>new TextDecoder().decode(bytes);
const id=()=>randomBytes(16).toString('hex');
const check=(name,condition)=>{assert.ok(condition,name);checks++;};
const post=(kind,value,privateRoute=false,headers='')=>call({private:privateRoute,path:privateRoute?'/v2/private/register-grant':'/v2/holder/issue',
  body:text(c.encode(kind,value)),headers});
try {
  const config=await call({method:'GET',path:'/v2/holder/config'});
  check('HTTP config succeeds',config.status===200);
  const p=c.decode('Policy',new TextEncoder().encode(config.body));
  await c.validatePolicy(p);
  const clients=[],requests=[];
  const spki=c.unb64(p.issuer_key_spki_b64url,342);
  for(let i=0;i<3;i++) {
    const client=new publicVerif.Client(publicVerif.BlindRSAMode.PSS);
    const challenge=new TokenChallenge(2,new URL(p.issuer_origin).host,randomBytes(32),[new URL(p.gateway_origin).host]);
    const request=await client.createTokenRequest(challenge,spki);
    clients.push(client);requests.push(c.b64(request.serialize()));
  }
  const voucher=Uint8Array.from(randomBytes(32));
  const descriptor={profile:c.spec.profile,registration_id:id(),operation_id:id(),service_id:p.service_id,generation_id:p.generation_id,
    quota_epoch_id:p.quota_epoch_id,policy_digest:await c.policyDigest(p),issuer_key_id:p.issuer_key_id,suite:c.spec.suite,
    batch_count:3,batch_digest:await c.batchDigest(p,requests),voucher_commitment:await c.hash(voucher)};
  const registration={profile:c.spec.profile,admission_principal:'11'.repeat(16),descriptor};
  const registered=await post('RegisterGrant',registration,true);
  check('private registration succeeds',registered.status===200);
  const ack=c.decode('GrantAck',new TextEncoder().encode(registered.body));
  await c.validateAck(ack,descriptor,p);
  check('registration retry keeps ACK', (await post('RegisterGrant',registration,true)).body===registered.body);
  const request={profile:c.spec.profile,grant_id:ack.grant_id,descriptor,voucher_b64url:c.b64(voucher),blinded_requests_b64url:requests};
  const substitute=structuredClone(request);
  substitute.blinded_requests_b64url.reverse();
  substitute.descriptor.batch_digest=await c.batchDigest(p,substitute.blinded_requests_b64url);
  check('stolen voucher cannot substitute batch', (await post('IssueRequest',substitute)).status===409);
  const wrongVoucher={...request,voucher_b64url:c.b64(randomBytes(32))};
  check('wrong voucher refused', (await post('IssueRequest',wrongVoucher)).status===400);
  const issued=await post('IssueRequest',request);
  check('owner gets whole batch',issued.status===200);
  check('issuance no-store',issued.headers.includes('cache-control: no-store'));
  const response=c.decode('IssueResponse',new TextEncoder().encode(issued.body));
  await c.validateIssueResponse(response,request,p);
  check('all ordered responses returned',response.responses_b64url.length===3);
  const issuer=await crypto.subtle.importKey('spki',Uint8Array.from(publicVerif.convertRSASSAPSSToEnc(spki)),{name:'RSA-PSS',hash:'SHA-384'},false,['verify']);
  for(let i=0;i<3;i++) {
    const token=await clients[i].finalize(publicVerif.TokenResponse.deserialize(c.unb64(response.responses_b64url[i],256)));
    check('TS finalizes a real 354-byte Type 2 token',token.serialize().length===354);
    check('TS independently verifies Rust signature',await new publicVerif.Origin(publicVerif.BlindRSAMode.PSS).verify(token,issuer));
  }
  check('exact retry returns identical full result',(await post('IssueRequest',request)).body===issued.body);
  await call({op:'restart'});
  check('issuer process restart preserves result',(await post('IssueRequest',request)).body===issued.body);
  check('restart preserves registration ACK',(await post('RegisterGrant',registration,true)).body===registered.body);
  const over=structuredClone(registration);
  over.descriptor.registration_id=id();over.descriptor.operation_id=id();over.descriptor.voucher_commitment=await c.hash(randomBytes(32));
  check('restart does not refill quota',(await post('RegisterGrant',over,true)).status===403);
  check('changed operation cannot retrieve stored result',(await post('IssueRequest',{...request,descriptor:{...descriptor,operation_id:id()}})).status===409);
  check('unknown grant cannot retrieve stored result',(await post('IssueRequest',{...request,grant_id:id()})).status===403);
  check('public socket cannot register',(await call({path:'/v2/private/register-grant',body:text(c.encode('RegisterGrant',registration))})).status===400);
  check('cookie identity refused',(await post('IssueRequest',request,false,'Cookie: session=x\r\n')).status===400);
  check('noncanonical JSON refused',(await call({path:'/v2/holder/issue',body:text(c.encode('IssueRequest',request))+' '})).status===400);
  check('product readiness remains unavailable',(await call({method:'GET',path:'/health/ready'})).status===503);
  console.log(JSON.stringify({suite:'rust-local-http-issuer',checks,passed:true,client:'@cloudflare/privacypass-ts 0.9.0',
    scope:'real three-token issuance, independent TS finalization, process restart and quota continuity; not gateway/TLS/browser integration'}));
} finally {
  child.stdin.end();lines.close();
  if(child.exitCode===null) await new Promise(resolve=>child.once('exit',resolve));
}
