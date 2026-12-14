// Browser-safe holder-v2 contracts. These helpers do not authorize or claim spends.
import spec from '../../contracts/holder-v2.json' with {type:'json'};
import schema from '../../contracts/holder-v2.schema.json' with {type:'json'};
import { publicVerif } from '@cloudflare/privacypass-ts';
import type * as M from './models.ts';
export type * from './models.ts';
export {spec};
type Json = null | boolean | number | string | Json[] | {[key:string]:Json};
type Schema = Record<string,unknown>;
export function ensure(ok: unknown): asserts ok { if(!ok) throw new Error('invalid-holder-contract'); }
const encoder = new TextEncoder();
// Preserve a BOM so JSON.parse rejects it; silently stripping it would accept
// noncanonical bytes that the Rust decoder correctly refuses.
const decoder = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
export const hex = (bytes: Uint8Array) => Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
export async function hash(bytes: Uint8Array): Promise<string> { return hex(new Uint8Array(await crypto.subtle.digest('SHA-256',Uint8Array.from(bytes)))); }
export function b64(bytes: Uint8Array): string { return btoa(Array.from(bytes,b=>String.fromCharCode(b)).join('')).replaceAll('+','-').replaceAll('/','_').replaceAll('=',''); }
export function unb64(text: string,size: number): Uint8Array<ArrayBuffer> {
  ensure(text.length<=1024 && /^[A-Za-z0-9_-]+$/.test(text));
  const bytes=Uint8Array.from(atob(text.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0));
  ensure(bytes.length===size && b64(bytes)===text); return bytes;
}
function canonicalText(v: unknown,depth=0): string {
  ensure(depth<=spec.limits.max_depth);
  if(v===null || typeof v==='boolean') return JSON.stringify(v);
  if(typeof v==='number') { ensure(Number.isSafeInteger(v) && v>=0 && !Object.is(v,-0)); return String(v); }
  if(typeof v==='string') { ensure(/^[\x20-\x7e]*$/.test(v)); return JSON.stringify(v); }
  if(Array.isArray(v)) return '['+v.map(x=>canonicalText(x,depth+1)).join(',')+']';
  ensure(typeof v==='object' && v!==null && (Object.getPrototypeOf(v)===Object.prototype || Object.getPrototypeOf(v)===null));
  const o=v as Record<string,unknown>;
  return '{'+Object.keys(o).sort().map(k=>canonicalText(k,depth+1)+':'+canonicalText(o[k],depth+1)).join(',')+'}';
}
export function canonical(v: unknown): Uint8Array<ArrayBuffer> { const bytes=encoder.encode(canonicalText(v)); ensure(bytes.length<=spec.limits.json_bytes); return bytes; }
export function frame(domain: keyof typeof spec.domains,fields: readonly unknown[]): Uint8Array<ArrayBuffer> { return canonical([spec.domains[domain],...fields]); }
function shape(s: Schema,v: unknown): void {
  if(typeof s.$ref==='string') { ensure(s.$ref.startsWith('#/$defs/')); return shape((schema.$defs as unknown as Record<string,Schema>)[s.$ref.slice(8)],v); }
  if(Array.isArray(s.anyOf)) { ensure(s.anyOf.some(x=>{try{shape(x,v);return true;}catch{return false;}})); return; }
  if(Object.hasOwn(s,'const')) ensure(v===s.const);
  if(Array.isArray(s.enum)) ensure(s.enum.includes(v));
  switch(s.type) {
    case 'null': ensure(v===null); break;
    case 'boolean': ensure(typeof v==='boolean'); break;
    case 'integer': ensure(typeof v==='number' && Number.isSafeInteger(v) && !Object.is(v,-0) && v>=Number(s.minimum??0) && v<=Number(s.maximum??Number.MAX_SAFE_INTEGER)); break;
    case 'string':
      ensure(typeof v==='string' && v.length>=Number(s.minLength??0) && v.length<=Number(s.maxLength??Number.MAX_SAFE_INTEGER));
      if(typeof s.pattern==='string') ensure(new RegExp(s.pattern).test(v)); break;
    case 'array':
      ensure(Array.isArray(v) && v.length>=Number(s.minItems??0) && v.length<=Number(s.maxItems??Number.MAX_SAFE_INTEGER));
      if(s.uniqueItems===true) ensure(new Set(v.map(x=>canonicalText(x))).size===v.length);
      for(const item of v) shape(s.items as Schema,item); break;
    case 'object': {
      ensure(v!==null && typeof v==='object' && !Array.isArray(v));
      const o=v as Record<string,unknown>, props=s.properties as Record<string,Schema>;
      for(const k of s.required as string[])ensure(Object.hasOwn(o,k));
      for(const [k,item] of Object.entries(o)){ensure(Object.hasOwn(props,k));shape(props[k],item);} break;
    }
    case undefined: break;
    default: ensure(false);
  }
}
export function validateShape(name: keyof typeof schema.$defs,v: unknown): void { canonical(v); shape(schema.$defs[name] as unknown as Schema,v); }
export function encode(name: keyof typeof schema.$defs,v: unknown): Uint8Array<ArrayBuffer> { validateShape(name,v); return canonical(v); }
export function decode<T>(name: keyof typeof schema.$defs,wire: Uint8Array): T {
  ensure(wire.length<=spec.limits.json_bytes); const text=decoder.decode(wire), value:unknown=JSON.parse(text);
  ensure(canonicalText(value)===text); validateShape(name,value); return value as T;
}
function validOrigin(origin: string): boolean {
  if(!origin.startsWith('https://')) return false;
  const parts=origin.slice(8).split(':'), host=parts[0];
  if(parts.length>2 || !host || host.length>253 || !host.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return false;
  const labels=host.split('.');
  if(/^[0-9.]+$/.test(host)) {
    if(labels.length!==4 || !labels.every(label=>Number(label)<=255 && String(Number(label))===label)) return false;
  } else if(!/^[a-z]/.test(labels[labels.length-1])) return false;
  return parts.length===1 || (/^[1-9][0-9]*$/.test(parts[1]) && Number(parts[1])<=65535 && Number(parts[1])!==443);
}
// Only frozen, flat plain data is immutable enough to memoize. Frozen getters
// can still change values; mutable policies must be revalidated on every call.
const immutablePolicies=new WeakSet<M.Policy>();
const policyChecks=new WeakMap<M.Policy,Promise<void>>();
const policyDigests=new WeakMap<M.Policy,Promise<string>>();
const issuerModuli=new WeakMap<M.Policy,Promise<Uint8Array<ArrayBuffer>>>();
function immutablePolicy(p: M.Policy): boolean {
  if(immutablePolicies.has(p)) return true;
  if(p===null || typeof p!=='object' || !Object.isFrozen(p)
    || ![Object.prototype,null].includes(Object.getPrototypeOf(p))) return false;
  for(const name of Reflect.ownKeys(p)) {
    const d=Object.getOwnPropertyDescriptor(p,name)!;
    if(typeof name!=='string' || !Object.hasOwn(d,'value') || !['string','number'].includes(typeof d.value)) return false;
  }
  immutablePolicies.add(p); return true;
}
function memoPolicy<T>(p: M.Policy,cache: WeakMap<M.Policy,Promise<T>>,work:()=>Promise<T>): Promise<T> {
  if(!immutablePolicy(p)) return work();
  let pending=cache.get(p);
  if(!pending) {
    pending=work(); cache.set(p,pending);
    const current=pending;
    void pending.catch(()=>{if(cache.get(p)===current) cache.delete(p);});
  }
  return pending;
}
async function issuerKey(p: M.Policy): Promise<Uint8Array<ArrayBuffer>> {
  return memoPolicy(p,issuerModuli,()=>readIssuerKey(p));
}
async function readIssuerKey(p: M.Policy): Promise<Uint8Array<ArrayBuffer>> {
  const spki=unb64(p.issuer_key_spki_b64url,342);
  const key=await crypto.subtle.importKey('spki',Uint8Array.from(publicVerif.convertRSASSAPSSToEnc(spki)),{name:'RSA-PSS',hash:'SHA-384'},true,['verify']);
  const algorithm=key.algorithm as RsaHashedKeyAlgorithm;
  ensure(algorithm.modulusLength===2048 && hex(algorithm.publicExponent)==='010001');
  ensure(hex(await publicVerif.getPublicKeyBytes(key))===hex(spki) && await hash(spki)===p.issuer_key_id);
  const jwk=await crypto.subtle.exportKey('jwk',key); ensure(jwk.n); return unb64(jwk.n,256);
}
export async function epochId(service: string,start: number,end: number): Promise<string> { return hash(frame('epoch',[service,start,end])); }
export async function validatePolicy(p: M.Policy): Promise<void> {
  return memoPolicy(p,policyChecks,()=>validatePolicyData(p));
}
async function validatePolicyData(p: M.Policy): Promise<void> {
  validateShape('Policy',p); ensure(validOrigin(p.issuer_origin) && validOrigin(p.gateway_origin) && p.issuer_origin!==p.gateway_origin);
  const duration=p.window_end_ms-p.window_start_ms;
  ensure(duration>=spec.limits.min_window_ms && duration<=(p.rolling?spec.limits.max_generation_ms:spec.limits.max_window_ms) && p.window_end_ms<=spec.limits.max_safe_integer-spec.limits.guard_ms);
  const [start,end]=anchorBounds(p);ensure(p.quota_epoch_id===await epochId(p.service_id,start,end)); await issuerKey(p);
}
export function anchorBounds(p:M.Policy):[number,number]{
  const r=p.rolling;if(!r)return [p.window_start_ms,p.window_end_ms];validateShape('RollingPolicy',r);
  ensure(r.quota_anchor_ms<=p.window_start_ms&&r.quota_period_ms>=spec.limits.min_window_ms&&r.quota_period_ms<=spec.limits.max_window_ms
    &&r.voucher_ttl_ms>=1000&&r.voucher_ttl_ms<=spec.limits.max_window_ms&&r.token_ttl_ms>=1000&&r.token_ttl_ms<=spec.limits.max_window_ms
    &&Number.isSafeInteger(r.quota_anchor_ms+r.quota_period_ms));return [r.quota_anchor_ms,r.quota_anchor_ms+r.quota_period_ms];
}
export function quotaBounds(p:M.Policy,now:number):[number,number]{
  const r=p.rolling;if(!r)return [p.window_start_ms,p.window_end_ms];anchorBounds(p);ensure(Number.isSafeInteger(now)&&now>=r.quota_anchor_ms);
  const start=r.quota_anchor_ms+Math.floor((now-r.quota_anchor_ms)/r.quota_period_ms)*r.quota_period_ms;
  ensure(Number.isSafeInteger(start+r.quota_period_ms));return [start,start+r.quota_period_ms];
}
export async function quotaEpoch(p:M.Policy,now:number):Promise<string>{const [s,e]=quotaBounds(p,now);return epochId(p.service_id,s,e);}
export function validateTokenContext(p:M.Policy,context:M.TokenContext|undefined,now?:number):void{
  if(!p.rolling){ensure(context===undefined);return;}ensure(context);validateShape('TokenContext',context);
  ensure(context.not_before_ms>=p.window_start_ms&&context.expires_ms<=p.window_end_ms&&context.expires_ms>context.not_before_ms
    &&context.expires_ms-context.not_before_ms<=p.rolling.token_ttl_ms);
  if(now!==undefined)ensure(now>=context.not_before_ms&&now<context.expires_ms);
}
export async function requireWindow(p: M.Policy,now: number): Promise<void> { await validatePolicy(p); ensure(Number.isSafeInteger(now) && now>=p.window_start_ms && now<p.window_end_ms); }
export async function policyDigest(p: M.Policy): Promise<string> {
  return memoPolicy(p,policyDigests,async()=>{await validatePolicy(p); return hash(frame('policy',[p]));});
}
export async function batchDigest(p: M.Policy,batch: readonly string[]): Promise<string> {
  const digest=await policyDigest(p); ensure(batch.length>0 && batch.length<=p.quota && new Set(batch).size===batch.length);
  const n=hex(await issuerKey(p));
  for(const item of batch) {
    const bytes=unb64(item,259), representative=hex(bytes.slice(3));
    ensure(bytes[0]===0 && bytes[1]===2 && bytes[2]===parseInt(p.issuer_key_id.slice(-2),16) && /[1-9a-f]/.test(representative) && representative<n);
  }
  return hash(frame('batch',[digest,p.issuer_key_id,spec.suite,batch]));
}
export async function descriptorDigest(d: M.GrantDescriptor): Promise<string> { validateShape('GrantDescriptor',d); return hash(frame('descriptor',[d])); }
export async function validateDescriptor(d: M.GrantDescriptor,p: M.Policy): Promise<void> {
  validateShape('GrantDescriptor',d);
  ensure(d.service_id===p.service_id && d.generation_id===p.generation_id && (p.rolling!==undefined||d.quota_epoch_id===p.quota_epoch_id) && d.policy_digest===await policyDigest(p) && d.issuer_key_id===p.issuer_key_id && d.batch_count<=p.quota);
}
export async function validateRegistration(r: M.RegisterGrant,p: M.Policy): Promise<void> { validateShape('RegisterGrant',r); await validateDescriptor(r.descriptor,p); }
export async function validateAck(a: M.GrantAck,d: M.GrantDescriptor,p: M.Policy): Promise<void> {
  validateShape('GrantAck',a); await validateDescriptor(d,p);
  ensure(a.registration_id===d.registration_id && a.policy_digest===d.policy_digest && a.descriptor_digest===await descriptorDigest(d) && a.authorized_count===d.batch_count && (p.rolling?a.expires_ms>p.window_start_ms&&a.expires_ms<=p.window_end_ms:a.expires_ms===p.window_end_ms));
}
export async function validateIssue(r: M.IssueRequest,p: M.Policy): Promise<void> {
  validateShape('IssueRequest',r); await validateDescriptor(r.descriptor,p);
  ensure(r.descriptor.voucher_commitment===await hash(unb64(r.voucher_b64url,32)) && r.descriptor.batch_count===r.blinded_requests_b64url.length && r.descriptor.batch_digest===await batchDigest(p,r.blinded_requests_b64url));
}
export async function operationDigest(r: M.IssueRequest,p: M.Policy): Promise<string> { await validateIssue(r,p); return hash(frame('operation',[r.grant_id,r.descriptor,r.blinded_requests_b64url])); }
export async function validateIssueResponse(r: M.IssueResponse,request: M.IssueRequest,p: M.Policy): Promise<void> {
  validateShape('IssueResponse',r); await validateIssue(request,p);
  ensure(r.grant_id===request.grant_id && r.operation_id===request.descriptor.operation_id && r.policy_digest===await policyDigest(p) && r.descriptor_digest===await descriptorDigest(request.descriptor) && r.responses_b64url.length===request.descriptor.batch_count);
  for(const response of r.responses_b64url) unb64(response,256);
}
export async function holderKeyHash(spki: string): Promise<string> {
  const bytes=unb64(spki,91), key=await crypto.subtle.importKey('spki',bytes,{name:'ECDSA',namedCurve:'P-256'},true,['verify']);
  ensure(hex(new Uint8Array(await crypto.subtle.exportKey('spki',key)))===hex(bytes)); return hash(bytes);
}
export async function mac(key: Uint8Array,input: Uint8Array): Promise<string> {
  ensure(key.length===32); const k=await crypto.subtle.importKey('raw',Uint8Array.from(key),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return hex(new Uint8Array(await crypto.subtle.sign('HMAC',k,Uint8Array.from(input))));
}
export async function checkMac(key: Uint8Array,input: Uint8Array,expected: string): Promise<void> {
  ensure(key.length===32 && /^[0-9a-f]{64}$/.test(expected));
  const k=await crypto.subtle.importKey('raw',Uint8Array.from(key),{name:'HMAC',hash:'SHA-256'},false,['verify']);
  const signature=Uint8Array.from(expected.match(/../g)!,h=>parseInt(h,16));
  ensure(await crypto.subtle.verify('HMAC',k,signature,Uint8Array.from(input)));
}
export async function contextInput(p: M.Policy,spki: string): Promise<Uint8Array<ArrayBuffer>> { return frame('context',[await policyDigest(p),await holderKeyHash(spki)]); }
export async function challengeWithContext(p: M.Policy,context: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  await validatePolicy(p); ensure(context.length===32);
  const issuer=encoder.encode(p.issuer_origin.slice(8)), origin=encoder.encode(p.gateway_origin);
  return Uint8Array.from([0,2,issuer.length>>8,issuer.length&255,...issuer,32,...context,origin.length>>8,origin.length&255,...origin]);
}
export async function challenge(p: M.Policy,spki: string,key: Uint8Array,context?:M.TokenContext): Promise<Uint8Array<ArrayBuffer>> {
  validateTokenContext(p,context);
  const input=context?frame('context',['rolling-1',await policyDigest(p),await holderKeyHash(spki),context]):await contextInput(p,spki);
  const text=await mac(key,input); return challengeWithContext(p,Uint8Array.from(text.match(/../g)!,x=>parseInt(x,16)));
}
export async function validatePrepareRequest(r: M.PrepareRequest,p: M.Policy): Promise<void> { validateShape('PrepareRequest',r); ensure(r.policy_digest===await policyDigest(p)); await holderKeyHash(r.holder_key_spki_b64url); }
export async function validatePrepareResponse(r: M.PrepareResponse,request: M.PrepareRequest,p: M.Policy): Promise<void> {
  validateShape('PrepareResponse',r); await validatePrepareRequest(request,p);
  validateTokenContext(p,r.token_context);
  const size=2+2+(p.issuer_origin.length-8)+1+32+2+p.gateway_origin.length, offset=4+(p.issuer_origin.length-8)+1;
  const bytes=unb64(r.challenge_b64url,size);
  ensure(r.policy_digest===request.policy_digest && r.holder_key_hash===await holderKeyHash(request.holder_key_spki_b64url) && hex(bytes)===hex(await challengeWithContext(p,bytes.slice(offset,offset+32))));
}
export async function validateNonceRequest(r: M.NonceRequest,p: M.Policy): Promise<void> { validateShape('NonceRequest',r); ensure(r.policy_digest===await policyDigest(p)); await holderKeyHash(r.holder_key_spki_b64url);validateTokenContext(p,r.token_context); }
export function nonceInput(n: M.NonceBody): Uint8Array<ArrayBuffer> { validateShape('NonceBody',n); return frame('nonce',[n]); }
function token(p: M.Policy,text: string): Uint8Array<ArrayBuffer> { const bytes=unb64(text,354); ensure(bytes[0]===0 && bytes[1]===2 && hex(bytes.slice(66,98))===p.issuer_key_id); return bytes; }
export async function validateNonce(n: M.Nonce,p: M.Policy,tokenHash: string,keyHash: string,now: number): Promise<void> {
  validateShape('Nonce',n); await requireWindow(p,now); const b=n.body;
  validateTokenContext(p,b.token_context,now);
  ensure(b.service_id===p.service_id && b.generation_id===p.generation_id && b.policy_digest===await policyDigest(p) && b.token_hash===tokenHash && b.holder_key_hash===keyHash
    && b.issued_ms>=p.window_start_ms && b.issued_ms<=now && b.expires_ms===Math.min(b.issued_ms+spec.limits.nonce_ms,p.window_end_ms,b.token_context?.expires_ms??p.window_end_ms) && b.expires_ms>b.issued_ms && now<b.expires_ms);
  unb64(b.random_b64url,32);
}
export async function proofInput(r: M.ProofContext,p: M.Policy,now: number): Promise<Uint8Array<ArrayBuffer>> {
  validateShape('ProofContext',r); ensure(r.policy_digest===await policyDigest(p));
  const bytes=token(p,r.token_b64url), holder=await holderKeyHash(r.holder_key_spki_b64url);
  await validateNonce(r.nonce,p,await hash(bytes),holder,now);
  return frame('proof',[r.policy_digest,await hash(bytes),holder,'POST',p.gateway_origin,spec.routes.redeem,'GET',p.resource_id,await hash(new Uint8Array()),r.nonce]);
}
export function redeemContext(r: M.RedeemRequest): M.ProofContext { return {profile:r.profile,policy_digest:r.policy_digest,token_b64url:r.token_b64url,holder_key_spki_b64url:r.holder_key_spki_b64url,nonce:r.nonce}; }
export async function validateRedeem(r: M.RedeemRequest,p: M.Policy,now: number): Promise<void> {
  validateShape('RedeemRequest',r); await proofInput(redeemContext(r),p,now); const bytes=unb64(r.signature_b64url,64);
  const order=BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
  for(const scalar of [bytes.slice(0,32),bytes.slice(32)]) { const n=BigInt('0x'+hex(scalar)); ensure(n>0n && n<order); }
}
export async function spendId(r: M.ProofContext,p: M.Policy): Promise<string> { validateShape('ProofContext',r); ensure(r.policy_digest===await policyDigest(p)); return hash(frame('spend',[r.policy_digest,b64(token(p,r.token_b64url).slice(0,98))])); }
export async function checkHolderContext(r: M.ProofContext,p: M.Policy,key: Uint8Array): Promise<void> { validateShape('ProofContext',r); ensure(r.policy_digest===await policyDigest(p)); ensure(hex(token(p,r.token_b64url).slice(34,66))===await hash(await challenge(p,r.holder_key_spki_b64url,key,r.nonce.body.token_context))); }
export function error(code: keyof typeof spec.errors): {status:number;body:M.Error} { const entry=spec.errors[code]; ensure(entry); return {status:entry.status,body:{profile:spec.profile as M.Error['profile'],code,retry:entry.retry as M.Error['retry']}}; }
export function validateError(e: M.Error,status: number): void { validateShape('Error',e); const expected=error(e.code); ensure(expected.status===status && expected.body.retry===e.retry); }
export function validateAdmin(c: M.AdminCommand): void { validateShape('AdminCommand',c); ensure((c.expected_generation_id!==null)===(c.expected_policy_digest!==null) && (c.action==='status' || c.expected_generation_id!==null)); }
export function validateAdminResult(r: M.AdminResult): void { validateShape('AdminResult',r); ensure((r.generation_id!==null)===(r.policy_digest!==null) && ((r.state==='ABSENT')===(r.generation_id===null)) && (r.fence_complete===(r.state==='RETIRED'))); }
export function validateAdminReply(r: M.AdminResult,c: M.AdminCommand): void { validateAdmin(c); validateAdminResult(r); ensure(r.operation_id===c.operation_id); if(c.expected_generation_id!==null) ensure(r.generation_id===c.expected_generation_id && r.policy_digest===c.expected_policy_digest); }
export async function voucherDescriptorDigest(d: M.VoucherDescriptor): Promise<string> { validateShape('VoucherDescriptor',d); return hash(frame('voucher_descriptor',[d])); }
export async function validateVoucherDescriptor(d: M.VoucherDescriptor,p: M.Policy): Promise<void> {
  validateShape('VoucherDescriptor',d);
  ensure(d.service_id===p.service_id && d.generation_id===p.generation_id && (p.rolling!==undefined||d.quota_epoch_id===p.quota_epoch_id) && d.policy_digest===await policyDigest(p) && d.issuer_key_id===p.issuer_key_id && d.authorized_count<=p.quota);
}
export async function validateVoucherRegistration(r: M.RegisterVoucher,p: M.Policy): Promise<void> { validateShape('RegisterVoucher',r); await validateVoucherDescriptor(r.descriptor,p); }
export async function validateVoucherAck(a: M.VoucherAck,d: M.VoucherDescriptor,p: M.Policy): Promise<void> {
  validateShape('VoucherAck',a); await validateVoucherDescriptor(d,p);
  ensure(a.registration_id===d.registration_id && a.policy_digest===d.policy_digest && a.descriptor_digest===await voucherDescriptorDigest(d) && a.authorized_count===d.authorized_count && (p.rolling?a.expires_ms>p.window_start_ms&&a.expires_ms<=p.window_end_ms:a.expires_ms===p.window_end_ms));
}
export async function validateBindIssue(r: M.BindIssueRequest,p: M.Policy): Promise<void> {
  validateShape('BindIssueRequest',r); await validateVoucherDescriptor(r.descriptor,p);
  ensure(r.descriptor.voucher_commitment===await hash(unb64(r.voucher_b64url,32)) && r.descriptor.authorized_count===r.blinded_requests_b64url.length && r.batch_digest===await batchDigest(p,r.blinded_requests_b64url));
}
export async function bindOperationDigest(r: M.BindIssueRequest,p: M.Policy): Promise<string> { await validateBindIssue(r,p); return hash(frame('bind_operation',[r.grant_id,r.operation_id,r.descriptor,r.batch_digest,r.blinded_requests_b64url])); }
export async function validateBindIssueResponse(r: M.BindIssueResponse,request: M.BindIssueRequest,p: M.Policy): Promise<void> {
  validateShape('BindIssueResponse',r); await validateBindIssue(request,p);
  ensure(r.grant_id===request.grant_id && r.operation_id===request.operation_id && r.policy_digest===await policyDigest(p) && r.descriptor_digest===await voucherDescriptorDigest(request.descriptor) && r.batch_digest===request.batch_digest && r.responses_b64url.length===request.descriptor.authorized_count);
  for(const response of r.responses_b64url) unb64(response,256);
}
