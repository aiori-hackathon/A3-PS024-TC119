// Private child of judge-demo.mjs only. No listener, logging, key export or CLI.
import {request} from 'node:https';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {publicVerif,TokenChallenge} from '../web/node_modules/@cloudflare/privacypass-ts/lib/src/index.js';
import * as c from '../web/src/protocol.ts';
import {nonceValidationTime} from '../web/src/sdk-clock.ts';

const role=process.argv[2];
const isMain=Boolean(process.argv[1]&&fileURLToPath(import.meta.url).toLowerCase()===resolve(process.argv[1]).toLowerCase());
const bytes=s=>new TextEncoder().encode(s);
let policy,ca,digest,entries=[],stolen,busy=false,configured=false;
export function policiesEqual(actual,expected){return Buffer.from(c.canonical(actual)).equals(c.canonical(expected));}
function keys(value,allowed){if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!allowed.includes(k)))throw Error('invalid command');}
async function http(host,path,body,headers={}){
  if(!['app.localhost','issuer.localhost','gateway.localhost'].includes(host))throw Error('unapproved host');
  return new Promise((resolvePromise,reject)=>{
    const data=body===undefined?undefined:typeof body==='string'?Buffer.from(body,'utf8'):Buffer.from(body);
    let settled=false;
    const fail=err=>{if(settled)return;settled=true;reject(err);};
    const req=request({hostname:'127.0.0.1',port:8443,servername:host,ca,agent:false,minVersion:'TLSv1.3',maxVersion:'TLSv1.3',path,
      method:data===undefined?'GET':'POST',headers:{host:host+':8443',origin:'https://app.localhost:8443',connection:'close',
        ...(data===undefined?{}:{'content-type':'application/json','content-length':data.length}),...headers}},res=>{
      let size=0;const chunks=[];res.on('data',b=>{size+=b.length;if(size>65536)req.destroy(Error('response bound'));else chunks.push(b);});
      res.on('error',()=>fail(Error('response unavailable')));
      res.on('close',()=>{if(!settled&&!res.complete)fail(Error('response incomplete'));});
      res.on('end',()=>{if(settled)return;settled=true;resolvePromise({status:res.statusCode,body:Buffer.concat(chunks).toString(),headers:res.headers});});
    });req.setTimeout(5000,()=>req.destroy(Error('request deadline')));req.on('error',()=>fail(Error('transport unavailable')));req.end(data);
  });
}
async function post(host,kind,value,path){return http(host,path,c.encode(kind,value));}
function decoded(kind,result){if(result.status!==200)throw Error('request refused');return c.decode(kind,bytes(result.body));}
async function setup(input){
  keys(input,role==='owner'?['policy','ca','code']:['policy','ca','copy']);
  if(configured)throw Error('already configured');
  if(typeof input.ca!=='string'||input.ca.length>8192)throw Error('invalid CA');ca=input.ca;
  policy=Object.freeze(structuredClone(input.policy));await c.validatePolicy(policy);
  if(policy.issuer_origin!=='https://issuer.localhost:8443'||policy.gateway_origin!=='https://gateway.localhost:8443')throw Error('wrong fixture origins');
  digest=await c.policyDigest(policy);
  if(role==='thief'){
    keys(input.copy,['token_b64url','holder_key_spki_b64url']);
    c.unb64(input.copy.token_b64url,354);c.unb64(input.copy.holder_key_spki_b64url,91);stolen=structuredClone(input.copy);configured=true;return {configured:true};
  }
  if(typeof input.code!=='string'||!/^[a-f0-9]{64}$/.test(input.code))throw Error('invalid code');
  const actual=decoded('Policy',await http('issuer.localhost',c.spec.routes.config));
  if(!policiesEqual(actual,policy))throw Error('policy mismatch');
  const login=await http('app.localhost','/app/login',c.canonical({code:input.code}));
  if(login.status!==200)throw Error('login refused');
  const cookie=login.headers['set-cookie']?.[0]?.split(';')[0];if(!cookie)throw Error('session unavailable');
  const session=await http('app.localhost','/app/session',undefined,{cookie});if(session.status!==200)throw Error('session refused');
  const csrf=JSON.parse(session.body).csrf;if(typeof csrf!=='string'||!/^[a-f0-9]{64}$/.test(csrf))throw Error('invalid session');
  const spki=c.unb64(policy.issuer_key_spki_b64url,342);
  for(let i=0;i<policy.quota;i++){
    const key=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
    const holder=c.b64(new Uint8Array(await crypto.subtle.exportKey('spki',key.publicKey)));
    const prepare={profile:c.spec.profile,policy_digest:digest,holder_key_spki_b64url:holder};
    const prepared=decoded('PrepareResponse',await post('gateway.localhost','PrepareRequest',prepare,c.spec.routes.prepare));await c.validatePrepareResponse(prepared,prepare,policy);
    const challenge=c.unb64(prepared.challenge_b64url,2+2+policy.issuer_origin.length-8+1+32+2+policy.gateway_origin.length);
    const client=new publicVerif.Client(publicVerif.BlindRSAMode.PSS);
    const blinded=c.b64((await client.createTokenRequest(TokenChallenge.deserialize(challenge),spki)).serialize());
    entries.push({key,holder,challenge,client,blinded});
  }
  const batch=entries.map(e=>e.blinded),voucher=Uint8Array.from(randomBytes(32)),id=()=>randomBytes(16).toString('hex');
  const descriptor={profile:c.spec.profile,registration_id:id(),operation_id:id(),service_id:policy.service_id,generation_id:policy.generation_id,
    quota_epoch_id:policy.quota_epoch_id,policy_digest:digest,issuer_key_id:policy.issuer_key_id,suite:c.spec.suite,batch_count:batch.length,
    batch_digest:await c.batchDigest(policy,batch),voucher_commitment:await c.hash(voucher)};
  const admission=await http('app.localhost','/app/admit',c.encode('GrantDescriptor',descriptor),{cookie,'x-tokenforge-csrf':csrf});
  const ack=decoded('GrantAck',admission);await c.validateAck(ack,descriptor,policy);
  const issue={profile:c.spec.profile,grant_id:ack.grant_id,descriptor,voucher_b64url:c.b64(voucher),blinded_requests_b64url:batch};
  const issued=decoded('IssueResponse',await post('issuer.localhost','IssueRequest',issue,c.spec.routes.issue));await c.validateIssueResponse(issued,issue,policy);
  const issuerKey=await crypto.subtle.importKey('spki',Uint8Array.from(publicVerif.convertRSASSAPSSToEnc(spki)),{name:'RSA-PSS',hash:'SHA-384'},false,['verify']);
  for(let i=0;i<entries.length;i++){
    const entry=entries[i],token=await entry.client.finalize(publicVerif.TokenResponse.deserialize(c.unb64(issued.responses_b64url[i],256)));
    const serialized=token.serialize();
    if(!await new publicVerif.Origin(publicVerif.BlindRSAMode.PSS).verify(token,issuerKey)||c.hex(serialized.slice(34,66))!==await c.hash(entry.challenge))throw Error('invalid finalized token');
    entry.token=c.b64(serialized);
  }
  configured=true;return {issued:entries.length,nonextractable:entries.every(e=>e.key.privateKey.extractable===false)};
}
export async function signProof(privateKey,proof){return c.b64(new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},privateKey,proof)));}
async function makeProof(token,holder,privateKey){
  const input={profile:c.spec.profile,policy_digest:digest,token_hash:await c.hash(c.unb64(token,354)),holder_key_spki_b64url:holder};
  const nonce=decoded('Nonce',await post('gateway.localhost','NonceRequest',input,c.spec.routes.nonce));
  const now=nonceValidationTime(nonce.body.issued_ms,Date.now());
  await c.validateNonce(nonce,policy,input.token_hash,await c.holderKeyHash(holder),now);
  const context={profile:c.spec.profile,policy_digest:digest,token_b64url:token,holder_key_spki_b64url:holder,nonce};
  const proof=await c.proofInput(context,policy,now);
  const signature=await signProof(privateKey,proof);
  return {...context,signature_b64url:signature};
}
async function submit(proof){
  const r=await post('gateway.localhost','RedeemRequest',proof,c.spec.routes.redeem);
  if(r.status===200)return {status:200,code:null,resource:r.body==='TokenForge protected research brief'};
  const error=c.decode('Error',bytes(r.body));c.validateError(error,r.status);return {status:r.status,code:error.code,resource:false};
}
async function command(op,input){
  if(op==='setup')return setup(input);
  if(!configured)throw Error('not configured');
  if(role==='thief'){
    keys(input,[]);if(!['wrong-key','substitution'].includes(op))throw Error('unsupported thief command');
    const attacker=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
    const holder=op==='wrong-key'?stolen.holder_key_spki_b64url:c.b64(new Uint8Array(await crypto.subtle.exportKey('spki',attacker.publicKey)));
    return submit(await makeProof(stolen.token_b64url,holder,attacker.privateKey));
  }
  keys(input,['index']);if(!Number.isSafeInteger(input.index)||input.index<0||input.index>=entries.length)throw Error('invalid entry');
  const e=entries[input.index];
  if(op==='copy')return {token_b64url:e.token,holder_key_spki_b64url:e.holder};
  if(op==='redeem'){
    if(e.used)throw Error('already dispatched');e.used=true;
    const proof=await makeProof(e.token,e.holder,e.key.privateKey),result=await submit(proof);
    return {result,proof}; // Private IPC only; parent retains this solely for replay.
  }
  if(op==='race'){
    if(e.used)throw Error('already dispatched');e.used=true;
    const proof=await makeProof(e.token,e.holder,e.key.privateKey);
    return {results:await Promise.all(Array.from({length:20},()=>submit(proof)))};
  }
  throw Error('unsupported owner command');
}
if(isMain){
  if(!process.send||!['owner','thief'].includes(role))process.exit(78);
  process.on('message',async message=>{
    if(busy)return process.disconnect();busy=true;
    let id;
    try{keys(message,['id','op','input']);id=message.id;if(!Number.isSafeInteger(id)||typeof message.op!=='string')throw Error('invalid RPC');
      const data=await command(message.op,message.input);if(process.connected)process.send({id,ok:true,data});
    }catch{if(process.connected)process.send({id:Number.isSafeInteger(id)?id:0,ok:false,error:'actor-operation-failed'});}
    finally{busy=false;}
  });
  process.on('disconnect',()=>process.exit(0));
}
