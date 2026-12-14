import { publicVerif,Token,TokenChallenge,TOKEN_TYPES } from '@cloudflare/privacypass-ts';
import * as c from './protocol.ts';
import {nonceValidationTime} from './sdk-clock.ts';
import type { Policy,GrantDescriptor,GrantAck,IssueRequest,IssueResponse,PrepareResponse,Nonce,ProofContext,TokenContext,VoucherDescriptor,VoucherAck,BindIssueRequest,BindIssueResponse,Error as WireError } from './models.ts';

export type ClientState='ready'|'acquiring'|'usable'|'issuance-retry-available'|'expired'|'refused'|'resource-outcome-uncertain'|'disposed';
export type VoucherState='NONE'|'PENDING_ADMISSION'|'AVAILABLE'|'BOUND_PENDING'|'USED'|'EXPIRED'|'RETIRED_GENERATION'|'TERMINAL_UNCERTAIN';
export interface VoucherStatus {state:VoucherState;authorizedCount:number;expiresMs:number|null;expiredTestable:boolean;availableCount?:number;pendingTokens?:number}
export interface ClientStatus {state:ClientState;available:number;pending:boolean;expiresMs:number;quotaEndMs:number;voucherExpiresMs:number|null;tokenExpiriesMs:readonly number[];voucher:VoucherStatus}
export interface RaceSlotOutcome {status:number|null;gateway:string|null;delivered:boolean;code:string;uncertain:boolean;resource:string|null}
export interface RaceResult {a:RaceSlotOutcome;b:RaceSlotOutcome;remaining:number}
// Only the trusted, isolated lab broker may transfer this controlled token copy.
// No private holder key is included. Never expose it in HTTP control snapshots/logs.
export interface ControlledTokenCopy {token_b64url:string;holder_key_spki_b64url:string;token_context?:TokenContext}
export class TokenForgeError extends Error {
  constructor(public readonly code:string,public readonly retry:'none'|'same-issuance'='none'){super(code);this.name='TokenForgeError';}
}
type PrivacyClient=InstanceType<typeof publicVerif.Client>;
type Entry={key:CryptoKeyPair;holder:string;challenge:Uint8Array<ArrayBuffer>;client:PrivacyClient;blinded:string;token?:Uint8Array<ArrayBuffer>;context?:TokenContext};
type Admit=(descriptor:Readonly<GrantDescriptor>)=>Promise<GrantAck>;
type AdmitVoucher=(descriptor:Readonly<VoucherDescriptor>)=>Promise<VoucherAck>;
type Pending={items:Entry[];descriptor:GrantDescriptor;voucher:string;admit:Admit;ack?:GrantAck;request?:IssueRequest;response?:IssueResponse;terminal?:boolean};
type PendingVoucherAdmission={descriptor:VoucherDescriptor;voucher:string;admitVoucher:AdmitVoucher;terminal?:boolean};
type BoundOp={items:Entry[];request:BindIssueRequest;response?:BindIssueResponse;terminal?:boolean};
type RetainedVoucher={descriptor:VoucherDescriptor;voucher:string;ack:VoucherAck;boundOp?:BoundOp;used?:boolean;expiredTested?:boolean;terminal?:boolean};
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
async function requestRaw(url:string,body?:Uint8Array<ArrayBuffer>,fetchFn:typeof fetch=fetch):Promise<{status:number;gateway:string|null;bytes:Uint8Array<ArrayBuffer>}> {
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),5000);
  let response:Response,bytes:Uint8Array<ArrayBuffer>;
  try{
    response=await fetchFn(url,{method:body?'POST':'GET',body,headers:body?{'content-type':'application/json'}:undefined,
      credentials:'omit',cache:'no-store',redirect:'error',mode:'cors',referrerPolicy:'no-referrer',signal:controller.signal});
    bytes=await bounded(response);
  }catch(error){if(error instanceof TokenForgeError)throw error;throw new TokenForgeError('TRANSPORT_UNCERTAIN','same-issuance');}
  finally{clearTimeout(timer);}
  if(!response.ok){
    let error:WireError;
    try{error=c.decode<WireError>('Error',bytes);c.validateError(error,response.status);}
    catch{throw new TokenForgeError('INVALID_RESPONSE','none');}
    throw new TokenForgeError(error.code,error.retry);
  }
  return {status:response.status,gateway:response.headers.get('x-tokenforge-gateway'),bytes};
}
async function request(url:string,body?:Uint8Array<ArrayBuffer>,fetchFn:typeof fetch=fetch):Promise<Uint8Array<ArrayBuffer>> {
  return (await requestRaw(url,body,fetchFn)).bytes;
}
async function decodeResponse<T>(kind:Parameters<typeof c.decode>[0],bytes:Uint8Array<ArrayBuffer>,validate:(value:T)=>void|Promise<void>):Promise<T>{
  try{const value=c.decode<T>(kind,bytes);await validate(value);return value;}
  catch(error){if(error instanceof TokenForgeError)throw error;throw new TokenForgeError('INVALID_RESPONSE','none');}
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
  let lastSpentRedeemWire:Uint8Array<ArrayBuffer>|null=null;
  let pendingVoucher:PendingVoucherAdmission|undefined;
  const vouchers:RetainedVoucher[]=[];
  let expiredRetainedVoucher:RetainedVoucher|undefined;
  let lastVoucherState:VoucherState='NONE';
  let admissionPool:{requested:number;completed:number;expiresMs:number}|undefined;
  let issuancePool:{requested:number;completed:number}|undefined;
  const maxRetainedVouchers=policy.rolling?policy.quota*(Math.ceil(policy.rolling.voucher_ttl_ms/policy.rolling.quota_period_ms)+1):policy.quota;
  function pruneVouchers(now:number){
    for(let i=vouchers.length-1;i>=0;i--){
      const item=vouchers[i];
      if(item.used||now>=item.ack.expires_ms){
        vouchers.splice(i,1);
        if(!item.used&&now>=item.ack.expires_ms&&!item.boundOp?.terminal&&!item.terminal){
          expiredRetainedVoucher=item;
        }
      }
    }
    if(vouchers.length===0&&expiredRetainedVoucher){
      if(now>=policy.window_end_ms)expiredRetainedVoucher=undefined;
    }
  }
  function computeVoucherStatus(now:number):VoucherStatus{
    if(disposed)return {state:'NONE',authorizedCount:0,expiresMs:null,expiredTestable:false};
    if(pendingVoucher?.terminal)return {state:'TERMINAL_UNCERTAIN',authorizedCount:pendingVoucher.descriptor.authorized_count,expiresMs:null,expiredTestable:false};
    if(pendingVoucher)return {state:'PENDING_ADMISSION',authorizedCount:pendingVoucher.descriptor.authorized_count,expiresMs:null,expiredTestable:false};
    const active=vouchers.find(v=>!v.used&&now<v.ack.expires_ms);
    if(active){
      if(active.terminal||active.boundOp?.terminal)return {state:'TERMINAL_UNCERTAIN',authorizedCount:active.ack.authorized_count,expiresMs:active.ack.expires_ms,expiredTestable:false};
      if(active.boundOp)return {state:'BOUND_PENDING',authorizedCount:active.ack.authorized_count,expiresMs:active.ack.expires_ms,expiredTestable:false};
      return {state:'AVAILABLE',authorizedCount:active.ack.authorized_count,expiresMs:active.ack.expires_ms,expiredTestable:false};
    }
    if(expiredRetainedVoucher){
      return {state:'EXPIRED',authorizedCount:expiredRetainedVoucher.ack.authorized_count,expiresMs:expiredRetainedVoucher.ack.expires_ms,expiredTestable:!expiredRetainedVoucher.expiredTested};
    }
    return {state:lastVoucherState==='USED'?'USED':'NONE',authorizedCount:0,expiresMs:null,expiredTestable:false};
  }
  const snapshot=():Readonly<ClientStatus>=>{
    const now=Date.now(),active=wallet.filter(e=>now<(e.context?.expires_ms??policy.window_end_ms));
    const v={...computeVoucherStatus(now),availableCount:vouchers.filter(x=>!x.used&&!x.terminal&&!x.boundOp?.terminal&&now<x.ack.expires_ms).length,pendingTokens:issuancePool?issuancePool.requested:0};
    return Object.freeze({state:!disposed&&now>=policy.window_end_ms?'expired':state,available:now<policy.window_end_ms?active.length:0,pending:!!pending||!!pendingVoucher||vouchers.some(x=>!!x.boundOp),expiresMs:active.length?Math.min(...active.map(e=>e.context?.expires_ms??policy.window_end_ms)):policy.window_end_ms,quotaEndMs:c.quotaBounds(policy,now)[1],voucherExpiresMs:v.expiresMs??pending?.ack?.expires_ms??null,tokenExpiriesMs:Object.freeze(active.map(e=>e.context?.expires_ms??policy.window_end_ms)),voucher:Object.freeze(v)});
  };
  function publish(next:ClientState){if(disposed&&next!=='disposed')return;state=next;try{config.onState?.(snapshot());}catch{/* UI observers cannot alter wallet authority. */}}
  function live(){if(disposed)throw new TokenForgeError('DISPOSED');const now=Date.now();wallet=wallet.filter(e=>now<(e.context?.expires_ms??policy.window_end_ms));pruneVouchers(now);if(now<policy.window_start_ms||now>=policy.window_end_ms){wallet=[];pending=undefined;pendingVoucher=undefined;vouchers.length=0;expiredRetainedVoucher=undefined;publish('expired');throw new TokenForgeError('EXPIRED');}}
  async function prepareBatchItems(count:number):Promise<Entry[]>{
    const items:Entry[]=[];
    for(let i=0;i<count;i++){
      live();const key=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
      event('holder_key_prepared');
      const holder=c.b64(new Uint8Array(await crypto.subtle.exportKey('spki',key.publicKey)));
      const input={profile:PROFILE,policy_digest:digest,holder_key_spki_b64url:holder};
      const raw=await request(policy.gateway_origin+c.spec.routes.prepare,c.encode('PrepareRequest',input));
      const response=await decodeResponse<PrepareResponse>('PrepareResponse',raw,async r=>{await c.validatePrepareResponse(r,input,policy);c.validateTokenContext(policy,r.token_context,r.token_context?nonceValidationTime(r.token_context.not_before_ms,Date.now()):Date.now());});
      live();
      event('challenge_received');
      const size=2+2+(policy.issuer_origin.length-8)+1+32+2+policy.gateway_origin.length;
      const challenge=c.unb64(response.challenge_b64url,size),client=new publicVerif.Client(publicVerif.BlindRSAMode.PSS);
      const blinded=c.b64((await client.createTokenRequest(TokenChallenge.deserialize(challenge),c.unb64(policy.issuer_key_spki_b64url,342))).serialize());
      event('request_blinded');
      items.push({key,holder,challenge,client,blinded,...(response.token_context?{context:response.token_context}:{})});
    }
    return items;
  }
  async function getVoucherInternal(options:{admitVoucher:AdmitVoucher;count?:number}):Promise<{authorizedCount:number;expiresMs:number}>{
    live();
    const count=options.count??policy.quota;
    if(!Number.isInteger(count)||count<1||count>policy.quota)throw new TokenForgeError('INVALID_COUNT');
    try{
      if(pendingVoucher?.terminal&&policy.rolling&&pendingVoucher.descriptor.quota_epoch_id!==await c.quotaEpoch(policy,Date.now()))pendingVoucher=undefined;
      if(pendingVoucher?.terminal)throw new TokenForgeError('PENDING_OPERATION_REFUSED');
      if(pendingVoucher&&pendingVoucher.descriptor.authorized_count!==count)throw new TokenForgeError('PENDING_COUNT_CHANGED');
      if(!pendingVoucher&&vouchers.length>=maxRetainedVouchers)throw new TokenForgeError('VOUCHER_CAPACITY_REACHED');
      publish('acquiring');
      if(!pendingVoucher){
        const voucher=c.b64(crypto.getRandomValues(new Uint8Array(32)));
        const descriptor:VoucherDescriptor={profile:PROFILE,version:1,registration_id:randomId(),service_id:policy.service_id,
          generation_id:policy.generation_id,quota_epoch_id:await c.quotaEpoch(policy,Date.now()),policy_digest:digest,
          issuer_key_id:policy.issuer_key_id,suite:c.spec.suite as VoucherDescriptor['suite'],authorized_count:count,
          voucher_commitment:await c.hash(c.unb64(voucher,32))};
        pendingVoucher={descriptor,voucher,admitVoucher:options.admitVoucher};
        event('voucher_prepared');
      }
      const attempt=pendingVoucher;
      const ack=await attempt.admitVoucher(Object.freeze(structuredClone(attempt.descriptor)));
      live();
      try{await c.validateVoucherAck(ack,attempt.descriptor,policy);}
      catch(error){if(error instanceof TokenForgeError)throw error;throw new TokenForgeError('INVALID_RESPONSE','none');}
      pendingVoucher=undefined;
      vouchers.push({descriptor:attempt.descriptor,voucher:attempt.voucher,ack:structuredClone(ack)});
      expiredRetainedVoucher=undefined;lastVoucherState='AVAILABLE';
      event('voucher_admitted');
      publish(wallet.length?'usable':'ready');
      return {authorizedCount:ack.authorized_count,expiresMs:ack.expires_ms};
    }catch(error){
      if(!disposed){
        const err=error instanceof TokenForgeError?error:new TokenForgeError('ACQUISITION_UNCERTAIN','same-issuance');
        if(pendingVoucher){
          if(err.retry==='none'){
            if(err.code==='DEPENDENCY_UNCERTAIN'||err.code==='INVALID_RESPONSE'){pendingVoucher.terminal=true;}
            else{pendingVoucher=undefined;}
          }
        }
        publish(pendingVoucher&&!pendingVoucher.terminal?'issuance-retry-available':wallet.length?'usable':state==='expired'?'expired':'refused');
        throw err;
      }
      throw error;
    }
  }
  async function getVoucher(options:{admitVoucher:AdmitVoucher;count?:number}){
    if(busy)throw new TokenForgeError('CLIENT_BUSY');busy=true;
    try{return await getVoucherInternal(options);}finally{busy=false;}
  }
  /** Admission pool: each independent voucher authorizes exactly one token. */
  async function getVouchers(options:{admitVoucher:AdmitVoucher;count?:number}){
    if(busy)throw new TokenForgeError('CLIENT_BUSY');live();
    const count=options.count??policy.quota;
    if(!Number.isInteger(count)||count<1||count>policy.quota)throw new TokenForgeError('INVALID_COUNT');
    if(admissionPool&&admissionPool.requested!==count)throw new TokenForgeError('PENDING_COUNT_CHANGED');
    admissionPool??={requested:count,completed:0,expiresMs:policy.window_end_ms};
    busy=true;
    try{
      while(admissionPool.completed<count){
        const ack=await getVoucherInternal({admitVoucher:options.admitVoucher,count:1});
        admissionPool.completed++;admissionPool.expiresMs=Math.min(admissionPool.expiresMs,ack.expiresMs);
      }
      const result={authorizedCount:admissionPool.completed,expiresMs:admissionPool.expiresMs};
      admissionPool=undefined;return result;
    }catch(error){
      if(error instanceof TokenForgeError&&error.retry==='none')admissionPool=undefined;
      throw error;
    }finally{busy=false;}
  }
  /** Exchange N single-token vouchers; completed exchanges survive a later failure. */
  async function getIndividualTokens(options:{count?:number;allowExpiredTest?:boolean}={}){
    if(busy)throw new TokenForgeError('CLIENT_BUSY');live();
    const count=options.count??1;
    if(!Number.isInteger(count)||count<1||count>policy.quota)throw new TokenForgeError('INVALID_COUNT');
    if(issuancePool&&issuancePool.requested!==count)throw new TokenForgeError('PENDING_COUNT_CHANGED');
    const eligible=vouchers.filter(v=>!v.used&&!v.terminal&&!v.boundOp?.terminal&&Date.now()<v.ack.expires_ms);
    if(eligible.some(v=>v.ack.authorized_count!==1))throw new TokenForgeError('VOUCHER_MODE_CONFLICT');
    if(!issuancePool&&eligible.length<count&&!(count===1&&!eligible.length&&expiredRetainedVoucher&&options.allowExpiredTest!==false))throw new TokenForgeError('INSUFFICIENT_VOUCHERS');
    issuancePool??={requested:count,completed:0};busy=true;
    try{
      while(issuancePool.completed<count){
        const issued=await getTokensInternal(options);
        if(issued!==1)throw new TokenForgeError('VOUCHER_MODE_CONFLICT');
        issuancePool.completed++;
      }
      const issued=issuancePool.completed;issuancePool=undefined;publish(wallet.length?'usable':'ready');return issued;
    }catch(error){
      if(error instanceof TokenForgeError&&error.retry==='none')issuancePool=undefined;
      throw error;
    }finally{busy=false;}
  }
  async function getTokensInternal(options:{allowExpiredTest?:boolean}={}):Promise<number>{
    live();
    let target=vouchers.find(v=>!v.used&&Date.now()<v.ack.expires_ms);
    let isExpiredTest=false;
    if(!target){
      if(expiredRetainedVoucher&&options.allowExpiredTest!==false){target=expiredRetainedVoucher;isExpiredTest=true;}
      else if(expiredRetainedVoucher){throw new TokenForgeError('VOUCHER_EXPIRED');}
      else{throw new TokenForgeError('NO_VOUCHER');}
    }
    if(target.terminal||target.boundOp?.terminal)throw new TokenForgeError('PENDING_OPERATION_REFUSED');
    publish('acquiring');
    try{
      if(isExpiredTest)event('voucher_expired_detected');
      if(!target.boundOp){
        const items=await prepareBatchItems(target.ack.authorized_count);live();
        const batch=items.map(item=>item.blinded);
        const req:BindIssueRequest={profile:PROFILE,grant_id:target.ack.grant_id,operation_id:randomId(),
          descriptor:target.descriptor,voucher_b64url:target.voucher,
          batch_digest:await c.batchDigest(policy,batch),blinded_requests_b64url:batch};
        target.boundOp={items,request:req};
      }
      const op=target.boundOp;
      if(!op.response){
        event('voucher_bind_sent');
        const raw=await request(policy.issuer_origin+c.spec.routes_voucher_extension.bind_issue,c.encode('BindIssueRequest',op.request));
        const response=await decodeResponse<BindIssueResponse>('BindIssueResponse',raw,r=>c.validateBindIssueResponse(r,op.request,policy));
        live();op.response=response;
        event('issuance_response_received');
      }
      for(let i=0;i<op.items.length;i++){
        const item=op.items[i];live();
        try{
          if(!item.token)item.token=Uint8Array.from((await item.client.finalize(publicVerif.TokenResponse.deserialize(c.unb64(op.response.responses_b64url[i],256)))).serialize());
          if(item.token.length!==354||c.hex(item.token.slice(34,66))!==await c.hash(item.challenge)
            ||!await new publicVerif.Origin(publicVerif.BlindRSAMode.PSS).verify(Token.deserialize(TOKEN_TYPES.BLIND_RSA,item.token),issuerKey))throw new Error('invalid token');
        }catch{op.terminal=true;target.terminal=true;throw new TokenForgeError('FINALIZATION_FAILED');}
      }
      live();for(const item of op.items)c.validateTokenContext(policy,item.context,item.context?nonceValidationTime(item.context.not_before_ms,Date.now()):Date.now());
      wallet.push(...op.items);
      wallet.sort((a,b)=>(a.context?.expires_ms??policy.window_end_ms)-(b.context?.expires_ms??policy.window_end_ms));
      target.used=true;lastVoucherState='USED';pruneVouchers(Date.now());
      event('tokens_finalized');publish('usable');return op.items.length;
    }catch(error){
      if(!disposed){
        const err=error instanceof TokenForgeError?error:new TokenForgeError('ACQUISITION_UNCERTAIN','same-issuance');
        if(err.code==='EXPIRED'){target.expiredTested=true;target.boundOp=undefined;if(!isExpiredTest){target.used=false;expiredRetainedVoucher=target;}}
        else if(err.retry==='none'){
          if(target.boundOp)target.boundOp.terminal=true;
          target.terminal=true;
        }
        publish(target.boundOp&&!target.boundOp.terminal?'issuance-retry-available':wallet.length?'usable':state==='expired'?'expired':'refused');
        throw err;
      }
      throw error;
    }
  }
  async function getTokens(options:{allowExpiredTest?:boolean}={}):Promise<number>{
    if(busy)throw new TokenForgeError('CLIENT_BUSY');busy=true;
    try{return await getTokensInternal(options);}finally{busy=false;}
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
      if(!pending){
        const items=await prepareBatchItems(count);
        const voucher=c.b64(crypto.getRandomValues(new Uint8Array(32))),batch=items.map(item=>item.blinded);
        const descriptor:GrantDescriptor={profile:PROFILE,registration_id:randomId(),operation_id:randomId(),service_id:policy.service_id,
          generation_id:policy.generation_id,quota_epoch_id:await c.quotaEpoch(policy,Date.now()),policy_digest:digest,issuer_key_id:policy.issuer_key_id,suite:c.spec.suite as GrantDescriptor['suite'],
          batch_count:count,batch_digest:await c.batchDigest(policy,batch),voucher_commitment:await c.hash(c.unb64(voucher,32))};
        pending={items,descriptor,voucher,admit:options.admit};
      }
      live();const operation=pending;
      // Once admission may have run, every retry retains these exact values.
      if(!operation.ack){
        const ack=await operation.admit(Object.freeze(structuredClone(operation.descriptor)));live();
        try{await c.validateAck(ack,operation.descriptor,policy);}
        catch(error){if(error instanceof TokenForgeError)throw error;throw new TokenForgeError('INVALID_RESPONSE','none');}
        operation.ack=structuredClone(ack);
        event('allowance_registered');
      }
      if(Date.now()>=operation.ack.expires_ms)throw new TokenForgeError('EXPIRED');
      if(!operation.request)operation.request={profile:PROFILE,grant_id:operation.ack.grant_id,descriptor:operation.descriptor,
        voucher_b64url:operation.voucher,blinded_requests_b64url:operation.items.map(item=>item.blinded)};
      if(!operation.response){
        const raw=await request(policy.issuer_origin+c.spec.routes.issue,c.encode('IssueRequest',operation.request));
        const response=await decodeResponse<IssueResponse>('IssueResponse',raw,r=>c.validateIssueResponse(r,operation.request!,policy));
        live();operation.response=response;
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
      live();for(const item of operation.items)c.validateTokenContext(policy,item.context,item.context?nonceValidationTime(item.context.not_before_ms,Date.now()):Date.now());wallet.push(...operation.items);wallet.sort((a,b)=>(a.context?.expires_ms??policy.window_end_ms)-(b.context?.expires_ms??policy.window_end_ms));pending=undefined;event('tokens_finalized');publish('usable');return operation.items.length;
    }catch(error){
      if(!disposed){
        const terminal=error instanceof TokenForgeError&&error.retry==='none';
        if(pending&&terminal)pending.terminal=true;
        publish(pending&&!terminal?'issuance-retry-available':state==='expired'?'expired':'refused');
      }
      throw error instanceof TokenForgeError?error:new TokenForgeError('ACQUISITION_UNCERTAIN','same-issuance');
    }finally{busy=false;}
  }
  async function prepareSignedRedeem(entry:Pick<Entry,'holder'|'context'>&{key?:CryptoKeyPair},token:Uint8Array<ArrayBuffer>,probe:boolean,fetchFn:typeof fetch=fetch,slot?:'a'|'b'){
    const input={profile:PROFILE,policy_digest:digest,token_hash:await c.hash(token),holder_key_spki_b64url:entry.holder,...(entry.context?{token_context:entry.context}:{})};
    const nonceBytes=await request(policy.gateway_origin+c.spec.routes.nonce,c.encode('NonceRequest',input),fetchFn);
    let nonce:Nonce;try{nonce=c.decode<Nonce>('Nonce',nonceBytes);}catch{throw new TokenForgeError('INVALID_RESPONSE','none');}
    event(slot?'race_nonce_'+slot:'nonce_received');
    let nonceNow:number;try{nonceNow=nonceValidationTime(nonce.body.issued_ms,Date.now());}catch{throw new TokenForgeError('CLIENT_CLOCK_SKEW');}
    try{await c.validateNonce(nonce,policy,input.token_hash,await c.holderKeyHash(entry.holder),nonceNow);}
    catch{throw new TokenForgeError('INVALID_NONCE');}live();
    if(c.hex(c.canonical(nonce.body.token_context??null))!==c.hex(c.canonical(entry.context??null)))throw new TokenForgeError('INVALID_NONCE');
    const context:ProofContext={profile:PROFILE,policy_digest:digest,token_b64url:c.b64(token),holder_key_spki_b64url:entry.holder,nonce};
    let proof:Uint8Array<ArrayBuffer>;try{proof=await c.proofInput(context,policy,nonceValidationTime(nonce.body.issued_ms,Date.now()));}catch{throw new TokenForgeError('INVALID_PROOF_CONTEXT');}
    let signature:string;try{const signingKey=probe?(await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify'])).privateKey:entry.key!.privateKey;
      signature=c.b64(new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},signingKey,proof)));}
    catch{throw new TokenForgeError('HOLDER_SIGNING_FAILED');}
    event(slot?'race_proof_'+slot:probe?'unrelated_proof_created':'holder_proof_created');
    return {nonceDigest:c.hex(c.canonical(nonce.body)),wire:c.encode('RedeemRequest',{...context,signature_b64url:signature})};
  }
  function prepareControlledTokenCopy():ControlledTokenCopy{
    if(busy)throw new TokenForgeError('CLIENT_BUSY');live();
    if(holderProbeEntry)throw new TokenForgeError('PROBE_PENDING');
    const entry=wallet[0];if(!entry?.token)throw new TokenForgeError('WALLET_EMPTY');
    holderProbeEntry=entry;
    return {token_b64url:c.b64(entry.token),holder_key_spki_b64url:entry.holder,...(entry.context?{token_context:structuredClone(entry.context)}:{})};
  }
  function settleControlledTokenCopy(refused:boolean){
    if(busy)throw new TokenForgeError('CLIENT_BUSY');
    if(!holderProbeEntry)throw new TokenForgeError('NO_PENDING_PROBE');
    if(!refused){wallet=wallet.filter(e=>e!==holderProbeEntry);holderProbeEntry=undefined;publish('resource-outcome-uncertain');}
    else publish(wallet.length?'usable':'ready');
  }
  async function tryControlledTokenCopy(copy:ControlledTokenCopy){
    if(busy)throw new TokenForgeError('CLIENT_BUSY');live();busy=true;
    try{
      const keys=Object.keys(copy).sort().join(',');
      if(keys!=='holder_key_spki_b64url,token_b64url'&&keys!=='holder_key_spki_b64url,token_b64url,token_context')throw new TokenForgeError('INVALID_REQUEST');
      const token=c.unb64(copy.token_b64url,354);
      const {wire}=await prepareSignedRedeem({holder:copy.holder_key_spki_b64url,context:copy.token_context},token,true);
      try{await request(policy.gateway_origin+c.spec.routes.redeem,wire);return {refused:false,reason:'PROOF_CHECK_UNEXPECTED_ACCEPTANCE'};}
      catch(error){if(error instanceof TokenForgeError&&error.code==='ACCESS_DENIED'){event('unrelated_proof_refused');return {refused:true,reason:'ACCESS_DENIED'};}throw error;}
    }finally{busy=false;}
  }
  async function resourceAttempt(probe=false):Promise<string>{
    if(busy)throw new TokenForgeError('CLIENT_BUSY');live();
    // Positive control must use the exact credential that survived the probe.
    // Expiry cannot silently substitute the next token in the wallet.
    if(!probe&&holderProbeEntry){const same=wallet[0]===holderProbeEntry;holderProbeEntry=undefined;if(!same)throw new TokenForgeError('EXPIRED');}
    busy=true;
    let attempted=false,testedEntry:Entry|undefined;
    try{
      if(!wallet.length){
        if(!probe&&vouchers.some(v=>!v.used&&Date.now()<v.ack.expires_ms)){await getTokensInternal({allowExpiredTest:false});}
        else if(!probe&&expiredRetainedVoucher){throw new TokenForgeError('VOUCHER_EXPIRED');}
        else{throw new TokenForgeError('WALLET_EMPTY');}
      }
      if(!wallet.length)throw new TokenForgeError('WALLET_EMPTY');
      const entry=wallet[0],token=entry.token!;
      testedEntry=entry;
      const {wire}=await prepareSignedRedeem(entry,token,probe);
      live();if(wallet[0]!==entry)throw new TokenForgeError('EXPIRED');if(!probe){wallet.shift();lastSpentRedeemWire=wire;}attempted=true; // No automatic redemption retry.
      const bytes=await request(policy.gateway_origin+c.spec.routes.redeem,wire);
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
  async function raceSameToken(options:{fetchA?:typeof fetch;fetchB?:typeof fetch}={}):Promise<RaceResult>{
    if(busy)throw new TokenForgeError('CLIENT_BUSY');live();
    if(holderProbeEntry){const same=wallet[0]===holderProbeEntry;holderProbeEntry=undefined;if(!same)throw new TokenForgeError('EXPIRED');}
    if(!wallet.length){
      if(expiredRetainedVoucher)throw new TokenForgeError('VOUCHER_EXPIRED');
      throw new TokenForgeError('WALLET_EMPTY');
    }
    busy=true;
    const fetchA=options.fetchA??fetch,fetchB=options.fetchB??fetch;
    // Reserve and remove exactly one valid FIFO token before dispatch; never restore it.
    const entry=wallet[0],token=entry.token!;
    wallet.shift();
    try{
      const [prepA,prepB]=await Promise.all([
        prepareSignedRedeem(entry,token,false,fetchA,'a'),
        prepareSignedRedeem(entry,token,false,fetchB,'b'),
      ]);
      if(prepA.nonceDigest===prepB.nonceDigest)throw new TokenForgeError('INVALID_NONCE');
      const dispatchSlot=async(fetchFn:typeof fetch,wire:Uint8Array<ArrayBuffer>):Promise<RaceSlotOutcome>=>{
        const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),5000);
        let response:Response,bytes:Uint8Array<ArrayBuffer>;
        try{
          response=await fetchFn(policy.gateway_origin+c.spec.routes.redeem,{method:'POST',body:wire,headers:{'content-type':'application/json'},
            credentials:'omit',cache:'no-store',redirect:'error',mode:'cors',referrerPolicy:'no-referrer',signal:controller.signal});
          bytes=await bounded(response);
        }catch{
          return {status:null,gateway:null,delivered:false,code:'TRANSPORT_UNCERTAIN',uncertain:true,resource:null};
        }finally{clearTimeout(timer);}
        const gw=response.headers.get('x-tokenforge-gateway');
        if(response.status===200){
          try{
            const bodyText=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
            return {status:response.status,gateway:gw,delivered:true,code:'RESOURCE_DELIVERED',uncertain:false,resource:bodyText};
          }catch{
            return {status:response.status,gateway:gw,delivered:false,code:'INVALID_RESPONSE',uncertain:true,resource:null};
          }
        }
        if(response.ok){
          return {status:response.status,gateway:gw,delivered:false,code:'INVALID_RESPONSE',uncertain:true,resource:null};
        }
        let code='INVALID_RESPONSE';
        try{const err=c.decode<WireError>('Error',bytes);c.validateError(err,response.status);code=err.code;}catch{code='INVALID_RESPONSE';}
        const refused=['ACCESS_DENIED','ALREADY_SPENT','EXPIRED','GENERATION_RETIRED','INVALID_REQUEST','BUSY','DEPENDENCY_UNCERTAIN'].includes(code);
        return {status:response.status,gateway:gw,delivered:false,code,uncertain:!refused,resource:null};
      };
      event('race_dispatched');
      const [a,b]=await Promise.all([dispatchSlot(fetchA,prepA.wire),dispatchSlot(fetchB,prepB.wire)]);
      if(a.delivered||b.delivered)event('resource_response_received');
      const anyUncertain=a.uncertain||b.uncertain;
      publish(wallet.length?'usable':anyUncertain?'resource-outcome-uncertain':'ready');
      return {a,b,remaining:snapshot().available};
    }catch(error){
      publish(wallet.length?'usable':'refused');
      throw error;
    }finally{busy=false;}
  }
  function captureRetiredProbe(){
    const savedSpentWire=lastSpentRedeemWire;
    const savedEntry=wallet[0]??null;
    const savedVoucher=vouchers.find(v=>!v.used)??expiredRetainedVoucher??null;
    const probeFetch=async(url:string,wire:Uint8Array<ArrayBuffer>)=>{
      const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),5000);
      let response:Response,bytes:Uint8Array<ArrayBuffer>;
      try{
        response=await fetch(url,{method:'POST',body:wire,headers:{'content-type':'application/json'},
          credentials:'omit',cache:'no-store',redirect:'error',mode:'cors',referrerPolicy:'no-referrer',signal:controller.signal});
        bytes=await bounded(response);
      }catch{
        return {status:null as number|null,code:'TRANSPORT_UNCERTAIN',delivered:false,refused:false,transport_error:true};
      }finally{clearTimeout(timer);}
      if(response.ok){
        return {status:response.status,code:'UNEXPECTED_OK',delivered:true,refused:false,transport_error:false};
      }
      try{
        const err=c.decode<WireError>('Error',bytes);
        c.validateError(err,response.status);
        const refused=['ACCESS_DENIED','ALREADY_SPENT','EXPIRED','GENERATION_RETIRED','INVALID_REQUEST'].includes(err.code);
        return {status:response.status,code:err.code,delivered:false,refused,transport_error:false};
      }catch{
        return {status:response.status,code:'INVALID_RESPONSE',delivered:false,refused:false,transport_error:false};
      }
    };
    return Object.freeze({
      retiredUnspentCount:wallet.filter(e=>Date.now()<(e.context?.expires_ms??policy.window_end_ms)).length,
      hasSpentToken:!!savedSpentWire,
      hasUnspentToken:!!savedEntry,
      hasVoucher:!!savedVoucher,
      async testOldSpentToken(targetPolicy:Policy){
        if(!savedSpentWire)return null;
        return {stage:'redeem' as const,...await probeFetch(targetPolicy.gateway_origin+c.spec.routes.redeem,savedSpentWire)};
      },
      async testOldUnspentToken(targetPolicy:Policy){
        if(!savedEntry?.token)return null;
        const input={profile:PROFILE,policy_digest:digest,token_hash:await c.hash(savedEntry.token),holder_key_spki_b64url:savedEntry.holder,...(savedEntry.context?{token_context:savedEntry.context}:{})};
        const r=await probeFetch(targetPolicy.gateway_origin+c.spec.routes.nonce,c.encode('NonceRequest',input));
        return {stage:'nonce' as const,...r};
      },
      async testOldVoucherBind(targetPolicy:Policy){
        if(!savedVoucher)return null;
        const count=savedVoucher.ack.authorized_count;
        const spki=c.unb64(policy.issuer_key_spki_b64url,342);
        const batch:string[]=[];
        for(let i=0;i<count;i++){
          const ch=await c.challengeWithContext(policy,crypto.getRandomValues(new Uint8Array(32)));
          const cl=new publicVerif.Client(publicVerif.BlindRSAMode.PSS);
          batch.push(c.b64((await cl.createTokenRequest(TokenChallenge.deserialize(ch),spki)).serialize()));
        }
        const req:BindIssueRequest={profile:PROFILE,grant_id:savedVoucher.ack.grant_id,operation_id:randomId(),
          descriptor:savedVoucher.descriptor,voucher_b64url:savedVoucher.voucher,
          batch_digest:await c.batchDigest(policy,batch),blinded_requests_b64url:batch};
        return {stage:'bind_issue' as const,...await probeFetch(targetPolicy.issuer_origin+c.spec.routes_voucher_extension.bind_issue,c.encode('BindIssueRequest',req))};
      },
    });
  }
  const readResource=()=>resourceAttempt(false);
  // Controlled negative check of this wallet's own credential. Nothing exports
  // token bytes or holder keys; the unrelated signer is fresh and nonextractable.
  const checkHolderProof=()=>resourceAttempt(true);
  publish('ready');
  return Object.freeze({get status(){return snapshot();},acquire,getVoucher,getVouchers,getTokens,getIndividualTokens,readResource,checkHolderProof,raceSameToken,captureRetiredProbe,prepareControlledTokenCopy,settleControlledTokenCopy,tryControlledTokenCopy,
    dispose(){disposed=true;admissionPool=undefined;issuancePool=undefined;wallet=[];pending=undefined;pendingVoucher=undefined;vouchers.length=0;expiredRetainedVoucher=undefined;holderProbeEntry=undefined;lastSpentRedeemWire=null;publish('disposed');}});
}
export type TokenForgeClient=Awaited<ReturnType<typeof createClient>>;
