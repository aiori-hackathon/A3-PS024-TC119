import { publicVerif,Token,TokenChallenge,TOKEN_TYPES } from '@cloudflare/privacypass-ts';
import * as c from './protocol.ts';
import {nonceValidationTime} from './sdk-clock.ts';
import type { Policy,GrantDescriptor,GrantAck,IssueRequest,IssueResponse,PrepareResponse,Nonce,ProofContext,TokenContext,Error as WireError } from './models.ts';

export type ClientState='ready'|'acquiring'|'usable'|'issuance-retry-available'|'expired'|'refused'|'resource-outcome-uncertain'|'disposed';
export interface ClientStatus {state:ClientState;available:number;pending:boolean;expiresMs:number;quotaEndMs:number;voucherExpiresMs:number|null;tokenExpiriesMs:readonly number[]}
export class TokenForgeError extends Error {
  constructor(public readonly code:string,public readonly retry:'none'|'same-issuance'='none'){super(code);this.name='TokenForgeError';}
}
type PrivacyClient=InstanceType<typeof publicVerif.Client>;
type Entry={key:CryptoKeyPair;holder:string;challenge:Uint8Array<ArrayBuffer>;client:PrivacyClient;blinded:string;token?:Uint8Array<ArrayBuffer>;context?:TokenContext};
type Admit=(descriptor:Readonly<GrantDescriptor>)=>Promise<GrantAck>;
type Pending={items:Entry[];descriptor:GrantDescriptor;voucher:string;admit:Admit;ack?:GrantAck;request?:IssueRequest;response?:IssueResponse;terminal?:boolean};
const PROFILE=c.spec.profile as Policy['profile'];
const randomId=()=>c.hex(crypto.getRandomValues(new Uint8Array(16)));
async function bounded(response:Response):Promise<Uint8Array<ArrayBuffer>> {
  if(!response.body)throw new TokenForgeError('INVALID_RESPONSE');
  const reader=response.body.getReader(),chunks:Uint8Array[]= [];let size=0;
  try{for(;;){const item=await reader.read();if(item.done)break;size+=item.value.length;
    if(size>65536)throw new TokenForgeError('INVALID_RESPONSE');chunks.push(item.value);}}
  finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}return bytes;
}
async function request(url:string,body?:Uint8Array<ArrayBuffer>):Promise<Uint8Array<ArrayBuffer>> {
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),5000);
  try{
    const response=await fetch(url,{method:body?'POST':'GET',body,headers:body?{'content-type':'application/json'}:undefined,
      credentials:'omit',cache:'no-store',redirect:'error',mode:'cors',referrerPolicy:'no-referrer',signal:controller.signal});
    const bytes=await bounded(response);
    if(!response.ok){const error=c.decode<WireError>('Error',bytes);c.validateError(error,response.status);throw new TokenForgeError(error.code,error.retry);}
    return bytes;
  }catch(error){if(error instanceof TokenForgeError)throw error;throw new TokenForgeError('TRANSPORT_UNCERTAIN','same-issuance');}
  finally{clearTimeout(timer);}
}

/** Tab-local wallet. No Node runtime, key export, storage or automatic retries. */
export async function createClient(config:{policy:Policy;onState?:(status:Readonly<ClientStatus>)=>void;onEvent?:(stage:string)=>void}){
  const event=(stage:string)=>{try{config.onEvent?.(stage);}catch{/* An observer cannot alter protocol work. */}};
  const policy=Object.freeze(structuredClone(config.policy));await c.validatePolicy(policy);
  const approved=c.encode('Policy',policy),actual=await request(policy.issuer_origin+c.spec.routes.config);
  if(c.hex(actual)!==c.hex(approved))throw new TokenForgeError('POLICY_CHANGED');
  const issuerKey=await crypto.subtle.importKey('spki',Uint8Array.from(publicVerif.convertRSASSAPSSToEnc(c.unb64(policy.issuer_key_spki_b64url,342))),
    {name:'RSA-PSS',hash:'SHA-384'},false,['verify']);
  const digest=await c.policyDigest(policy);
  let state:ClientState='ready',wallet:Entry[]=[],pending:Pending|undefined,busy=false,disposed=false,holderProbeEntry:Entry|undefined;
  const snapshot=():Readonly<ClientStatus>=>{const now=Date.now(),active=wallet.filter(e=>now<(e.context?.expires_ms??policy.window_end_ms));return Object.freeze({state:!disposed&&now>=policy.window_end_ms?'expired':state,available:now<policy.window_end_ms?active.length:0,pending:!!pending,expiresMs:active.length?Math.min(...active.map(e=>e.context?.expires_ms??policy.window_end_ms)):policy.window_end_ms,quotaEndMs:c.quotaBounds(policy,now)[1],voucherExpiresMs:pending?.ack?.expires_ms??null,tokenExpiriesMs:Object.freeze(active.map(e=>e.context?.expires_ms??policy.window_end_ms))});};
  function publish(next:ClientState){if(disposed&&next!=='disposed')return;state=next;try{config.onState?.(snapshot());}catch{/* UI observers cannot alter wallet authority. */}}
  function live(){if(disposed)throw new TokenForgeError('DISPOSED');const now=Date.now();wallet=wallet.filter(e=>now<(e.context?.expires_ms??policy.window_end_ms));if(now<policy.window_start_ms||now>=policy.window_end_ms){wallet=[];pending=undefined;publish('expired');throw new TokenForgeError('EXPIRED');}}
  async function prepare(count:number,admit:Admit):Promise<Pending>{
    const items:Entry[]=[];
    for(let i=0;i<count;i++){
      live();const key=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
      event('holder_key_prepared');
      const holder=c.b64(new Uint8Array(await crypto.subtle.exportKey('spki',key.publicKey)));
      const input={profile:PROFILE,policy_digest:digest,holder_key_spki_b64url:holder};
      const response=c.decode<PrepareResponse>('PrepareResponse',await request(policy.gateway_origin+c.spec.routes.prepare,c.encode('PrepareRequest',input)));
      await c.validatePrepareResponse(response,input,policy);live();
      event('challenge_received');
      const size=2+2+(policy.issuer_origin.length-8)+1+32+2+policy.gateway_origin.length;
      const challenge=c.unb64(response.challenge_b64url,size),client=new publicVerif.Client(publicVerif.BlindRSAMode.PSS);
      const blinded=c.b64((await client.createTokenRequest(TokenChallenge.deserialize(challenge),c.unb64(policy.issuer_key_spki_b64url,342))).serialize());
      event('request_blinded');
      c.validateTokenContext(policy,response.token_context,response.token_context?nonceValidationTime(response.token_context.not_before_ms,Date.now()):Date.now());
      items.push({key,holder,challenge,client,blinded,...(response.token_context?{context:response.token_context}:{})});
    }
    const voucher=c.b64(crypto.getRandomValues(new Uint8Array(32))),batch=items.map(item=>item.blinded);
    const descriptor:GrantDescriptor={profile:PROFILE,registration_id:randomId(),operation_id:randomId(),service_id:policy.service_id,
      generation_id:policy.generation_id,quota_epoch_id:await c.quotaEpoch(policy,Date.now()),policy_digest:digest,issuer_key_id:policy.issuer_key_id,suite:c.spec.suite as GrantDescriptor['suite'],
      batch_count:count,batch_digest:await c.batchDigest(policy,batch),voucher_commitment:await c.hash(c.unb64(voucher,32))};
    return {items,descriptor,voucher,admit};
  }
  async function acquire(options:{admit:Admit;count?:number}):Promise<number>{
    if(busy)throw new TokenForgeError('CLIENT_BUSY');live();
    const count=options.count??policy.quota;
    if(!Number.isInteger(count)||count<1||count>policy.quota)throw new TokenForgeError('INVALID_COUNT');
    busy=true;
    try{
    // Only a known terminal operation can be discarded at a later epoch. An
    // uncertain operation retains its exact original envelope across rollover.
    if(pending?.terminal&&policy.rolling&&pending.descriptor.quota_epoch_id!==await c.quotaEpoch(policy,Date.now()))pending=undefined;
    if(pending?.terminal)throw new TokenForgeError('PENDING_OPERATION_REFUSED');
    if(pending&&pending.descriptor.batch_count!==count)throw new TokenForgeError('PENDING_COUNT_CHANGED');
    publish('acquiring');
      if(!pending)pending=await prepare(count,options.admit);
      live();const operation=pending;
      // Once admission may have run, every retry retains these exact values.
      if(!operation.ack){
        const ack=await operation.admit(Object.freeze(structuredClone(operation.descriptor)));live();
        await c.validateAck(ack,operation.descriptor,policy);operation.ack=structuredClone(ack);
        event('allowance_registered');
      }
      if(Date.now()>=operation.ack.expires_ms)throw new TokenForgeError('EXPIRED');
      if(!operation.request)operation.request={profile:PROFILE,grant_id:operation.ack.grant_id,descriptor:operation.descriptor,
        voucher_b64url:operation.voucher,blinded_requests_b64url:operation.items.map(item=>item.blinded)};
      if(!operation.response){
        const response=c.decode<IssueResponse>('IssueResponse',await request(policy.issuer_origin+c.spec.routes.issue,c.encode('IssueRequest',operation.request)));
        live();await c.validateIssueResponse(response,operation.request!,policy);operation.response=response;
        event('issuance_response_received');
      }
      for(let i=0;i<operation.items.length;i++){
        const item=operation.items[i];live();
        try{
          if(!item.token)item.token=Uint8Array.from((await item.client.finalize(publicVerif.TokenResponse.deserialize(c.unb64(operation.response.responses_b64url[i],256)))).serialize());
          if(item.token.length!==354||c.hex(item.token.slice(34,66))!==await c.hash(item.challenge)
            ||!await new publicVerif.Origin(publicVerif.BlindRSAMode.PSS).verify(Token.deserialize(TOKEN_TYPES.BLIND_RSA,item.token),issuerKey))throw new Error('invalid token');
        }catch{operation.terminal=true;throw new TokenForgeError('FINALIZATION_FAILED');}
      }
      live();for(const item of operation.items)c.validateTokenContext(policy,item.context,item.context?nonceValidationTime(item.context.not_before_ms,Date.now()):Date.now());wallet.push(...operation.items);pending=undefined;event('tokens_finalized');publish('usable');return operation.items.length;
    }catch(error){
      if(!disposed){
        const terminal=error instanceof TokenForgeError&&error.retry==='none';
        if(pending&&terminal)pending.terminal=true;
        publish(pending&&!terminal?'issuance-retry-available':state==='expired'?'expired':'refused');
      }
      throw error instanceof TokenForgeError?error:new TokenForgeError('ACQUISITION_UNCERTAIN','same-issuance');
    }finally{busy=false;}
  }
  async function resourceAttempt(probe=false):Promise<string>{
    if(busy)throw new TokenForgeError('CLIENT_BUSY');live();
    // Positive control must use the exact credential that survived the probe.
    // Expiry cannot silently substitute the next token in the wallet.
    if(!probe&&holderProbeEntry){const same=wallet[0]===holderProbeEntry;holderProbeEntry=undefined;if(!same)throw new TokenForgeError('EXPIRED');}
    if(!wallet.length)throw new TokenForgeError('WALLET_EMPTY');busy=true;
    let attempted=false,testedEntry:Entry|undefined;
    try{
      const entry=wallet[0],token=entry.token!;
      testedEntry=entry;
      const input={profile:PROFILE,policy_digest:digest,token_hash:await c.hash(token),holder_key_spki_b64url:entry.holder,...(entry.context?{token_context:entry.context}:{})};
      const nonce=c.decode<Nonce>('Nonce',await request(policy.gateway_origin+c.spec.routes.nonce,c.encode('NonceRequest',input)));
      event('nonce_received');
      let nonceNow:number;try{nonceNow=nonceValidationTime(nonce.body.issued_ms,Date.now());}catch{throw new TokenForgeError('CLIENT_CLOCK_SKEW');}
      try{await c.validateNonce(nonce,policy,input.token_hash,await c.holderKeyHash(entry.holder),nonceNow);}
      catch{throw new TokenForgeError('INVALID_NONCE');}live();
      if(c.hex(c.canonical(nonce.body.token_context??null))!==c.hex(c.canonical(entry.context??null)))throw new TokenForgeError('INVALID_NONCE');
      const context:ProofContext={profile:PROFILE,policy_digest:digest,token_b64url:c.b64(token),holder_key_spki_b64url:entry.holder,nonce};
      let proof:Uint8Array<ArrayBuffer>;try{proof=await c.proofInput(context,policy,nonceValidationTime(nonce.body.issued_ms,Date.now()));}catch{throw new TokenForgeError('INVALID_PROOF_CONTEXT');}
      let signature:string;try{const signingKey=probe?(await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify'])).privateKey:entry.key.privateKey;
        signature=c.b64(new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},signingKey,proof)));}
      catch{throw new TokenForgeError('HOLDER_SIGNING_FAILED');}
      event(probe?'unrelated_proof_created':'holder_proof_created');
      live();if(wallet[0]!==entry)throw new TokenForgeError('EXPIRED');if(!probe)wallet.shift();attempted=true; // No automatic redemption retry.
      const bytes=await request(policy.gateway_origin+c.spec.routes.redeem,c.encode('RedeemRequest',{...context,signature_b64url:signature}));
      event('resource_response_received');
      if(probe)throw new TokenForgeError('PROOF_CHECK_UNEXPECTED_ACCEPTANCE');
      live();publish(wallet.length?'usable':'ready');return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    }catch(error){
      if(probe&&attempted&&error instanceof TokenForgeError&&error.code==='ACCESS_DENIED'){holderProbeEntry=testedEntry;event('unrelated_proof_refused');publish(wallet.length?'usable':'ready');return 'EXPECTED_PROOF_REFUSAL';}
      // An unexpected/uncertain probe outcome cannot authorize an owner retry.
      if(probe&&attempted)wallet.shift();
      const refused=error instanceof TokenForgeError&&['ACCESS_DENIED','ALREADY_SPENT','EXPIRED','GENERATION_RETIRED','INVALID_REQUEST','BUSY','DEPENDENCY_UNCERTAIN'].includes(error.code);
      publish(attempted&&!refused?'resource-outcome-uncertain':'refused');
      if(attempted&&!refused)throw new TokenForgeError('RESOURCE_OUTCOME_UNCERTAIN');throw error;
    }finally{busy=false;}
  }
  const readResource=()=>resourceAttempt(false);
  // Controlled negative check of this wallet's own credential. Nothing exports
  // token bytes or holder keys; the unrelated signer is fresh and nonextractable.
  const checkHolderProof=()=>resourceAttempt(true);
  publish('ready');
  return Object.freeze({get status(){return snapshot();},acquire,readResource,checkHolderProof,
    dispose(){disposed=true;wallet=[];pending=undefined;holderProbeEntry=undefined;publish('disposed');}});
}
export type TokenForgeClient=Awaited<ReturnType<typeof createClient>>;
