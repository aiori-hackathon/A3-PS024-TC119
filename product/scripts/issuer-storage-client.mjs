// TEST ONLY: measured SDK actor; never copied into the presentation/offline kit.
import {createInterface} from 'node:readline';
import {performance} from 'node:perf_hooks';
import {createHash} from 'node:crypto';
import {createClient,TokenForgeError} from '../web/src/sdk.ts';
import {createProxyFetch} from './egress-client.mjs';
import * as c from '../web/src/protocol.ts';
let ca,policy,client,cookie,csrf,active=null,busy=false,retryEnabled=false,retryEnvelope=null;
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const peers=new Set(),gateways=new Set();
const round=n=>Math.round(n*1000)/1000;
const routes=new Set(['/v2/holder/prepare','/app/admit','/v2/holder/issue']);
const base=createProxyFetch({getCa:()=>ca,onResponse:({egress,gateway})=>{if(typeof egress==='string'&&peers.size<4)peers.add(egress);if(['a','b'].includes(gateway))gateways.add(gateway);}});
globalThis.fetch=async(url,options)=>{
  const measured=active,start=performance.now(),path=new URL(url).pathname;
  const row=measured?{route:routes.has(path)?path:'other',status:null,duration_ms:null,outcome:'offered'}:null;
  if(row){if(measured.http.length>=12)measured.overflow=true;else measured.http.push(row);}
  try{const response=await base(url,options);if(row){row.status=response.status;row.outcome=response.ok?'response-ok':'response-refused';}
    if(retryEnabled&&active&&path==='/v2/holder/issue'&&response.ok){if(!(options.body instanceof Uint8Array)||options.body.length>20000)throw Error('bounded fixture envelope');retryEnvelope={body:options.body.slice(),responseDigest:digest(new Uint8Array(await response.clone().arrayBuffer()))};}
    return response;}
  catch{if(row)row.outcome='transport-uncertain';throw new TokenForgeError('TRANSPORT_UNCERTAIN','same-issuance');}
  finally{if(row)row.duration_ms=round(performance.now()-start);}
};
const onEvent=stage=>{if(active){if(active.milestones.length>=32)active.overflow=true;else active.milestones.push({stage,elapsed_ms:round(performance.now()-active.start)});}};
async function admit(descriptor){
  if(active)active.quota_epoch_id=descriptor.quota_epoch_id;
  const response=await fetch('https://app.localhost:8443/app/admit',{method:'POST',headers:{cookie,'content-type':'application/json','x-tokenforge-csrf':csrf},body:c.encode('GrantDescriptor',descriptor),redirect:'error'});
  if(!response.ok)throw new TokenForgeError(response.status===403?'ADMISSION_DENIED':'ADMISSION_UNAVAILABLE');return response.json();
}
async function command(op,input){
  if(op==='transport-init'){if(ca)throw Error('already initialized');ca=input.ca;policy=input.policy;return {configured:true};}
  if(op==='setup'){
    if(client||input.ca!==ca||c.hex(c.encode('Policy',input.policy))!==c.hex(c.encode('Policy',policy)))throw Error('setup mismatch');
    const response=await fetch('https://app.localhost:8443/app/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code:input.code}),redirect:'error'});
    if(!response.ok)throw Error('login refused');cookie=response.headers.get('set-cookie')?.split(';')[0];if(!cookie)throw Error('session missing');
    const session=await fetch('https://app.localhost:8443/app/session',{headers:{cookie},redirect:'error'});if(!session.ok)throw Error('session refused');csrf=(await session.json()).csrf;
    client=await createClient({policy,onEvent});return {configured:true};
  }
  if(!client)throw Error('not configured');
  if(op==='enable-exact-retry'){if(Object.keys(input).length||retryEnabled)throw Error('fixed opt-in only');retryEnabled=true;return {enabled:true};}
  if(op==='measure-cached-retry'){
    if(Object.keys(input).length||!retryEnabled||!retryEnvelope)throw Error('exact envelope unavailable');
    const start=performance.now();let status=null,identical_response=false,reason=null;
    try{const response=await base('https://issuer.localhost:8443/v2/holder/issue',{method:'POST',headers:{'content-type':'application/json'},body:retryEnvelope.body,redirect:'error',signal:AbortSignal.timeout(20000)});status=response.status;identical_response=response.ok&&digest(new Uint8Array(await response.arrayBuffer()))===retryEnvelope.responseDigest;if(!identical_response)reason='RETRY_UNCONFIRMED';}
    catch{reason='RETRY_UNCERTAIN';}
    return {accepted:status===200&&identical_response,status,identical_response,reason,duration_ms:round(performance.now()-start)};
  }
  if(op==='path-stats')return {egress_peers:[...peers],gateway_peers:[...gateways]};
  if(op==='status')return {...client.status};
  if(op==='measure-acquire'){
    if(Object.keys(input).length||policy.quota!==5)throw Error('fixed pilot only');
    // Dispose unused old tokens, never the issuer's allocation. This new wallet
    // is created before timing; the next control read then uses this batch.
    retryEnvelope=null;client.dispose();client=await createClient({policy,onEvent});
    const cpu=process.cpuUsage(),start=performance.now();active={start,http:[],milestones:[],quota_epoch_id:null,overflow:false};
    let accepted=false,count=0,reason=null;
    try{count=await client.acquire({admit,count:5});accepted=count===5;}
    catch(error){reason=error instanceof TokenForgeError&&['ADMISSION_DENIED','EXPIRED','TRANSPORT_UNCERTAIN','ACQUISITION_UNCERTAIN'].includes(error.code)?error.code:'ACQUISITION_UNCONFIRMED';}
    const duration_ms=round(performance.now()-start),usage=process.cpuUsage(cpu),data=active;active=null;
    return {accepted,count,reason,duration_ms,http:data.http,milestones:data.milestones,quota_epoch_id:data.quota_epoch_id,overflow:data.overflow,cpu_user_us:usage.user,cpu_system_us:usage.system,rss_after_bytes:process.memoryUsage().rss};
  }
  if(op==='read'){try{return {delivered:await client.readResource()==='TokenForge protected research brief'};}catch{return {delivered:false};}}
  throw Error('unknown pilot operation');
}
createInterface({input:process.stdin}).on('line',async line=>{
  let id=0;try{if(busy||line.length>20000)throw Error('bounded input');busy=true;const message=JSON.parse(line);
    if(Object.keys(message).sort().join(',')!=='id,input,op'||!Number.isSafeInteger(message.id))throw Error('invalid');id=message.id;
    console.log(JSON.stringify({id,ok:true,data:await command(message.op,message.input)}));
  }catch{console.log(JSON.stringify({id,ok:false,data:{error:'pilot-operation-unavailable'}}));}finally{busy=false;}
});
process.stdin.on('end',()=>process.exit(0));console.log('{"ready":true}');
