// Synthetic SDK concurrency regression: no network, signing service or resource.
import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';import {mkdir,unlink} from 'node:fs/promises';import * as c from '../web/src/protocol.ts';
const require=createRequire(new URL('../web/package.json',import.meta.url)),{build}=require('esbuild');
const bundle=new URL('../.runtime/rolling-sdk-check.mjs',import.meta.url);await mkdir(new URL('../.runtime/',import.meta.url),{recursive:true});
await build({entryPoints:[new URL('../web/src/sdk.ts',import.meta.url).pathname.replace(/^\/(\w:)/,'$1')],outfile:bundle.pathname.replace(/^\/(\w:)/,'$1'),bundle:true,platform:'browser',format:'esm',target:'es2022'});
const {createClient,TokenForgeError}=await import(bundle.href);
const f=JSON.parse(readFileSync(new URL('../fixtures/holder-v2-golden.json',import.meta.url),'utf8'));
const start=f.messages.Policy.window_start_ms,p={...f.messages.Policy,rolling:{version:1,quota_anchor_ms:start,quota_period_ms:10000,voucher_ttl_ms:5000,token_ttl_ms:30000}};
p.quota_epoch_id=await c.epochId(p.service_id,start,start+10000);let now=start+1000,admissions=0,preparations=0,client;
const originalFetch=globalThis.fetch,originalNow=Date.now;Date.now=()=>now;
const key=Uint8Array.from(Buffer.from(f.test_context_key_hex,'hex'));
globalThis.fetch=async(url,options)=>{
 if(String(url)===p.issuer_origin+c.spec.routes.config)return new Response(c.encode('Policy',p));
 assert.equal(String(url),p.gateway_origin+c.spec.routes.prepare);preparations++;
 const input=c.decode('PrepareRequest',new Uint8Array(options.body));const context={version:1,not_before_ms:now,expires_ms:now+30000};
 return new Response(c.encode('PrepareResponse',{profile:c.spec.profile,policy_digest:await c.policyDigest(p),holder_key_hash:await c.holderKeyHash(input.holder_key_spki_b64url),challenge_b64url:c.b64(await c.challenge(p,input.holder_key_spki_b64url,key,context)),token_context:context}));
};
const admit=async()=>{admissions++;throw new TokenForgeError('ADMISSION_DENIED');};
try{
 client=await createClient({policy:p});await assert.rejects(client.acquire({count:1,admit}),e=>e.code==='ADMISSION_DENIED');
 now=start+10000;
 const results=await Promise.allSettled([client.acquire({count:1,admit}),client.acquire({count:1,admit})]);
 assert.ok(results.every(r=>r.status==='rejected'));
 assert.deepEqual(results.map(r=>r.reason.code).sort(),['ADMISSION_DENIED','CLIENT_BUSY']);
 assert.equal(admissions,2);assert.equal(preparations,2);
 console.log(JSON.stringify({suite:'rolling-sdk-lock',checks:5,passed:true,scope:'synthetic prepare/admission and real local SDK key/blinding operations; no HTTP issuer acceptance claim'}));
}finally{client?.dispose();globalThis.fetch=originalFetch;Date.now=originalNow;await unlink(bundle);}
