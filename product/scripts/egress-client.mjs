// Isolated client container: actual compiled SDK with a fixed CONNECT transport.
import {request as httpsRequest,Agent} from 'node:https';
import {request as httpRequest} from 'node:http';
import {connect as tlsConnect} from 'node:tls';
import {connect as tcpConnect} from 'node:net';
import {createInterface} from 'node:readline';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createClient,TokenForgeError} from '../web/src/sdk.ts';
import * as c from '../web/src/protocol.ts';

const allowed=new Set(['app.localhost:8443','issuer.localhost:8443','gateway.localhost:8443']);
let ca,policy,client,cookie='',csrf='',configured=false,busy=false,anonymousCredentials=0,tlsVerified=0,testSni,lastAdmissionStatus=null;
let adopted=false,adoptedPolicyDigest=null,adoptionPending=null,lastCapturedGenerationId=null;
const retiredProbes=[];

export async function adoptSuccessorTransition(state,input,{loginFn,createClientFn,policyDigestFn,onEventFn}){
  if(!input||Object.keys(input).sort().join(',')!=='ca,code,policy')throw Error('invalid adopt-successor');
  const nextDigest=await policyDigestFn(input.policy);
  const nextGen=input.policy.generation_id;
  if(state.policy?.generation_id===nextGen&&state.adoptedPolicyDigest&&state.adoptedPolicyDigest!==nextDigest){
    throw Error('conflicting policy for adopted generation');
  }
  if(state.adoptionPending&&state.adoptionPending.generation_id===nextGen&&state.adoptionPending.policy_digest!==nextDigest){
    throw Error('conflicting policy for pending generation');
  }
  if(state.client&&state.configured&&state.adopted&&state.adoptedPolicyDigest===nextDigest&&state.policy?.generation_id===nextGen){
    state.ca=input.ca;
    return {adopted:true,already_adopted:true,ready:true,generation_id:nextGen,policy_digest:nextDigest};
  }
  if(state.client){
    const prevGen=state.policy?.generation_id;
    if(prevGen&&prevGen!==nextGen&&state.lastCapturedGenerationId!==prevGen){
      state.retiredProbes.push(state.client.captureRetiredProbe());
      if(state.retiredProbes.length>4)state.retiredProbes.shift();
      state.lastCapturedGenerationId=prevGen;
    }
    state.client.dispose();
  }
  // Clear active client/configured/adopted BEFORE any await so a failed login/createClient never leaves a disposed client active.
  state.client=null;
  state.configured=false;
  state.adopted=false;
  state.adoptedPolicyDigest=null;
  state.ca=input.ca;
  if(!state.adoptionPending||state.adoptionPending.generation_id!==nextGen){
    state.adoptionPending={generation_id:nextGen,policy_digest:nextDigest,logged_in:false};
  }
  if(!state.adoptionPending.logged_in){
    await loginFn(input.code);
    state.adoptionPending={...state.adoptionPending,logged_in:true};
  }
  const nextClient=await createClientFn({policy:input.policy,onEvent:onEventFn});
  // Commit successor identity and readiness ONLY after login and createClient both succeed.
  state.client=nextClient;
  state.policy=input.policy;
  state.configured=true;
  state.adopted=true;
  state.adoptedPolicyDigest=nextDigest;
  state.adoptionPending=null;
  return {adopted:true,already_adopted:false,ready:true,generation_id:nextGen,policy_digest:nextDigest};
}
let progressId=0;const onEvent=stage=>{if(progressId)console.log(JSON.stringify({id:progressId,event:stage}));};
const egressPeers=new Set(),gatewayPeers=new Set();
const gatewayDeliveries={a:0,b:0};let nonceGateway,crossGatewayReads=0;

export class ProxyAgent extends Agent{
  constructor(options={}){
    super(options);
    this.proxyHost=options.proxyHost??'proxy';
    this.proxyPort=options.proxyPort??8080;
    this.targetPort=options.targetPort??8443;
    this.getCa=options.getCa??(()=>ca);
    this.getTestSni=options.getTestSni??(()=>testSni);
    this.onTlsVerified=options.onTlsVerified??(()=>{tlsVerified++;});
    this.pendingConnections=new Set();
  }
  destroy(){for(const item of [...this.pendingConnections])item.cancel();super.destroy();}
  createConnection(options,callback){
    if(options.signal?.aborted){callback(Object.assign(Error('tunnel unavailable'),{code:'TRANSPORT_UNAVAILABLE'}));return;}
    if(!allowed.has(options.servername+':8443')){callback(Error('unapproved TLS authority'));return;}
    const req=httpRequest({hostname:this.proxyHost,port:this.proxyPort,path:options.servername+':'+this.targetPort,method:'CONNECT',agent:false,headers:{host:options.servername+':'+this.targetPort}});
    let finished=false,secured;const item={cancel:()=>fail()};this.pendingConnections.add(item);
    const fail=(code='TRANSPORT_UNAVAILABLE')=>{if(finished)return;finished=true;this.pendingConnections.delete(item);req.destroy();secured?.destroy();callback(Object.assign(Error('tunnel unavailable'),{code}));};
    req.setTimeout(2500,()=>{req.destroy();fail();});req.on('error',()=>fail());
    req.on('connect',(response,socket,head)=>{
      if(finished){socket.destroy();return;}
      if(response.statusCode!==200||head.length){socket.destroy();fail();return;}
      secured=tlsConnect({socket,servername:this.getTestSni()??options.servername,ca:this.getCa(),rejectUnauthorized:true,minVersion:'TLSv1.3',maxVersion:'TLSv1.3'});
      secured.setTimeout(5000,()=>secured.destroy());
      secured.on('error',error=>fail(['UNABLE_TO_VERIFY_LEAF_SIGNATURE','SELF_SIGNED_CERT_IN_CHAIN','UNABLE_TO_GET_ISSUER_CERT_LOCALLY','DEPTH_ZERO_SELF_SIGNED_CERT'].includes(error.code)?'UNTRUSTED_CA':/unrecognized[_ ]name/i.test(error.message)?'SNI_REJECTED':'TRANSPORT_UNAVAILABLE'));
      secured.once('close',()=>{if(!finished)fail();});
      secured.once('secureConnect',()=>{if(finished){secured.destroy();return;}finished=true;this.pendingConnections.delete(item);secured.setTimeout(0);this.onTlsVerified();callback(null,secured);});
    });req.end();
  }
}

export function createProxyFetch({proxyHost='proxy',proxyPort=8080,targetPort=8443,slotPort=null,getCa=()=>ca,getTestSni=()=>testSni,onAnonymousCredential=()=>{anonymousCredentials++;},onTlsVerified=()=>{tlsVerified++;},onResponse=()=>{}}={}){
  const effectivePort=slotPort??targetPort;
  return async function throughProxy(url,options={}){
    const u=new URL(url);if(u.protocol!=='https:'||!allowed.has(u.host)||u.username||u.password||u.hash)throw Error('unapproved request');
    if(slotPort!==null&&(![8444,8445].includes(slotPort)||u.host!=='gateway.localhost:8443'))throw Error('unapproved race authority');
    if(options.redirect&&options.redirect!=='error')throw Error('redirect policy refused');
    const headers=new Headers(options.headers);headers.set('host',u.host);headers.set('origin','https://app.localhost:8443');headers.set('connection','close');
    if(u.hostname!=='app.localhost'&&(headers.has('cookie')||headers.has('authorization'))){onAnonymousCredential();throw Error('identity on anonymous route');}
    const body=options.body===undefined?undefined:typeof options.body==='string'?Buffer.from(options.body):Buffer.from(options.body);
    if(body){if(body.length>65536)throw Error('request bound');headers.set('content-length',String(body.length));}
    if(options.signal?.aborted)throw Object.assign(Error('proxy transport unavailable'),{code:'TRANSPORT_UNAVAILABLE'});
    const agent=new ProxyAgent({keepAlive:false,maxSockets:1,proxyHost,proxyPort,targetPort:effectivePort,getCa,getTestSni,onTlsVerified});
    try{return await new Promise((resolvePromise,reject)=>{
      let settled=false;const fail=error=>{if(settled)return;settled=true;reject(Object.assign(Error('proxy transport unavailable'),{code:['UNTRUSTED_CA','SNI_REJECTED'].includes(error?.code)?error.code:'TRANSPORT_UNAVAILABLE'}));};
      const req=httpsRequest({hostname:u.hostname,port:effectivePort,servername:u.hostname,path:u.pathname+u.search,method:options.method??'GET',agent,headers:Object.fromEntries(headers),signal:options.signal},r=>{
        if(r.statusCode>=300&&r.statusCode<400){req.destroy();fail();return;}
        let size=0;const chunks=[];r.on('data',b=>{size+=b.length;if(size>65536)req.destroy();else chunks.push(b);});r.on('error',fail);r.on('close',()=>{if(!settled&&!r.complete)fail();});
        r.on('end',()=>{if(settled)return;settled=true;const h=new Headers();for(const [k,v] of Object.entries(r.headers))if(v!==undefined)h.set(k,Array.isArray(v)?v.join(', '):v);
          onResponse({egress:h.get('x-tokenforge-egress'),gateway:h.get('x-tokenforge-gateway'),path:u.pathname,status:r.statusCode});
          resolvePromise(new Response([204,304].includes(r.statusCode)?null:Buffer.concat(chunks),{status:r.statusCode,headers:h}));});
      });req.setTimeout(5000,()=>{req.destroy();fail();});req.on('error',fail);req.end(body);
    });}finally{agent.destroy();}
  };
}

const recordResponse=({egress,gateway,path,status})=>{
  if(typeof egress==='string'&&/^\d{1,3}(\.\d{1,3}){3}$/.test(egress)&&egressPeers.size<4)egressPeers.add(egress);
  if(['a','b'].includes(gateway))gatewayPeers.add(gateway);
  if(status===200&&['a','b'].includes(gateway)){
    if(path==='/v2/holder/nonce')nonceGateway=gateway;
    if(path==='/v2/holder/redeem'){gatewayDeliveries[gateway]++;if(nonceGateway&&nonceGateway!==gateway)crossGatewayReads++;}
  }
};
const throughProxy=createProxyFetch({onResponse:recordResponse});
let dropNextBind=false;
const fetchWithDrop=async(url,options)=>{
  const res=await throughProxy(url,options);
  if(dropNextBind&&typeof url==='string'&&url.includes('/v2/holder/bind-issue')){dropNextBind=false;throw Error('simulated response loss');}
  return res;
};
const fetchSlotA=createProxyFetch({slotPort:8444,onResponse:recordResponse});
const fetchSlotB=createProxyFetch({slotPort:8445,onResponse:recordResponse});
const app=path=>'https://app.localhost:8443'+path;
async function login(code){
  const r=await fetch(app('/app/login'),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code}),redirect:'error'});
  if(!r.ok)throw Error('login refused');cookie=r.headers.get('set-cookie')?.split(';')[0]??'';if(!cookie)throw Error('cookie unavailable');
  const s=await fetch(app('/app/session'),{headers:{cookie},redirect:'error'});if(!s.ok)throw Error('session unavailable');csrf=(await s.json()).csrf;
}
const postAdmit=async(path,encodeKind,ackKind,descriptor)=>{
  let r,bytes;
  try{
    r=await fetch(app(path),{method:'POST',headers:{cookie,'content-type':'application/json','x-tokenforge-csrf':csrf},body:c.encode(encodeKind,descriptor),redirect:'error'});
    lastAdmissionStatus=r.status;
    bytes=new Uint8Array(await r.arrayBuffer());
  }catch(e){if(e instanceof TokenForgeError)throw e;throw new TokenForgeError('TRANSPORT_UNCERTAIN','same-issuance');}
  if(!r.ok){
    let err;
    try{err=c.decode('Error',bytes);c.validateError(err,r.status);}
    catch{
      try{
        const j=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
        if(j&&typeof j==='object'&&Object.keys(j).join(',')==='code'&&typeof j.code==='string'&&['INVALID_REQUEST','ACCESS_DENIED','SIGN_IN_REQUIRED','BUSY','EXPIRED','DEPENDENCY_UNCERTAIN'].includes(j.code)){
          throw new TokenForgeError(j.code,'none');
        }
      }catch(e2){if(e2 instanceof TokenForgeError)throw e2;}
      throw new TokenForgeError('INVALID_RESPONSE','none');
    }
    throw new TokenForgeError(err.code,err.retry);
  }
  try{return c.decode(ackKind,bytes);}
  catch{throw new TokenForgeError('INVALID_RESPONSE','none');}
};
const admit=descriptor=>postAdmit('/app/admit','GrantDescriptor','GrantAck',descriptor);
const admitVoucher=descriptor=>postAdmit(c.spec.routes_voucher_extension.admit_voucher,'VoucherDescriptor','VoucherAck',descriptor);
async function probeDirect(host,port){return new Promise(resolvePromise=>{let done=false;const socket=tcpConnect({host,port});const finish=connected=>{if(done)return;done=true;socket.destroy();resolvePromise({connected});};socket.once('connect',()=>finish(true));socket.once('error',()=>finish(false));socket.setTimeout(1500,()=>finish(false));});}
async function command(op,input){
  if(op==='setup'){
    if(configured||!input||Object.keys(input).sort().join(',')!=='ca,code,policy')throw Error('invalid setup');
    ca=input.ca;policy=input.policy;await login(input.code);client=await createClient({policy,onEvent});configured=true;return {configured:true};
  }
  if(op==='transport-init'){
    if(configured||!input||Object.keys(input).sort().join(',')!=='ca,policy')throw Error('invalid init');ca=input.ca;policy=input.policy;return {configured:true};
  }
  if(!ca)throw Error('not initialized');
  if(op==='route-probe'){
    try{const r=await fetch('https://issuer.localhost:8443/v2/holder/config',{redirect:'error'});return {available:r.ok};}catch{return {available:false};}
  }
  if(op==='direct-probe'){
    if(!input||Object.keys(input).sort().join(',')!=='host,port'||!/^172\.|^10\.|^192\.168\./.test(input.host)||![8443,9443].includes(input.port))throw Error('invalid direct probe');return probeDirect(input.host,input.port);
  }
  if(op==='unexpected-target')return new Promise(resolvePromise=>{const q=httpRequest({hostname:'proxy',port:8080,method:'CONNECT',path:'example.invalid:443',agent:false});q.on('connect',(r,s)=>{s.destroy();resolvePromise({refused:r.statusCode===403});});q.on('error',()=>resolvePromise({refused:false}));q.setTimeout(2500,()=>q.destroy());q.end();});
  if(op==='tls-negative'){
    const original=ca;let bad_ca=false,bad_sni=false;
    try{ca=undefined;try{await fetch('https://issuer.localhost:8443/v2/holder/config',{redirect:'error'});}catch(error){bad_ca=error.code==='UNTRUSTED_CA';}
      ca=original;testSni='wrong.localhost';try{await fetch('https://issuer.localhost:8443/v2/holder/config',{redirect:'error'});}catch(error){bad_sni=error.code==='SNI_REJECTED';}
    }finally{ca=original;testSni=undefined;}return {bad_ca,bad_sni};
  }
  if(op==='preflight'){
    const r=await fetch('https://gateway.localhost:8443/v2/holder/redeem',{method:'OPTIONS',redirect:'error',
      headers:{'access-control-request-method':'POST','access-control-request-headers':'content-type'}});
    return {accepted:r.status===204&&r.headers.get('access-control-allow-origin')==='https://app.localhost:8443'
      &&r.headers.get('access-control-allow-methods')==='POST'&&r.headers.get('access-control-allow-headers')==='content-type'
      &&!r.headers.has('access-control-allow-credentials')};
  }
  if(op==='status'){
    if(!configured||!client){
      if(adoptionPending)return {available:0,state:'adoption-incomplete',pending:false,voucher:null,generation_id:null,adopted:false,policy_digest:null};
      throw Error('not configured');
    }
    return {...client.status,retiredTokens:retiredProbes.reduce((n,p)=>n+(p.retiredUnspentCount??0),0),generation_id:policy?.generation_id??null,adopted:Boolean(adopted&&client),policy_digest:adoptedPolicyDigest};
  }
  if(op==='adopt-successor'){
    const st={ca,policy,client,configured,adopted,adoptedPolicyDigest,adoptionPending,lastCapturedGenerationId,retiredProbes};
    try{
      return await adoptSuccessorTransition(st,input,{loginFn:login,createClientFn:createClient,policyDigestFn:c.policyDigest,onEventFn:onEvent});
    }finally{
      ca=st.ca;policy=st.policy;client=st.client;configured=st.configured;adopted=st.adopted;
      adoptedPolicyDigest=st.adoptedPolicyDigest;adoptionPending=st.adoptionPending;lastCapturedGenerationId=st.lastCapturedGenerationId;
    }
  }
  if(!configured)throw Error('not configured');
  if(op==='alias'){
    if(!input||Object.keys(input).join(',')!=='code'||client.status.available!==0)throw Error('invalid alias');
    client.dispose();await login(input.code);client=await createClient({policy,onEvent});return {configured:true};
  }
  if(op==='try-read'){
    try {const data=await client.readResource();return {delivered:data==='TokenForge protected research brief',resource:data.length<=4096?data:null,remaining:client.status.available,reason:null};}
    catch(error){return {delivered:false,remaining:client.status.available,reason:error instanceof TokenForgeError&&['WALLET_EMPTY','VOUCHER_EXPIRED','NO_VOUCHER','EXPIRED','ACCESS_DENIED','ALREADY_SPENT','GENERATION_RETIRED','DEPENDENCY_UNCERTAIN','RESOURCE_OUTCOME_UNCERTAIN'].includes(error.code)?error.code:'UNAVAILABLE'};}
  }
  if(op==='holder-check'){
    try{return {refused:await client.checkHolderProof()==='EXPECTED_PROOF_REFUSAL',reason:null};}
    catch(error){return {refused:false,reason:error instanceof TokenForgeError?error.code:'UNAVAILABLE'};}
  }
  if(op==='prepare-token-copy')return client.prepareControlledTokenCopy();
  if(op==='settle-token-copy'){
    if(!input||Object.keys(input).join(',')!=='refused'||typeof input.refused!=='boolean')throw Error('invalid probe result');
    client.settleControlledTokenCopy(input.refused);return {settled:true};
  }
  if(op==='try-token-copy'){
    try{return await client.tryControlledTokenCopy(input);}
    catch(error){return {refused:false,reason:error instanceof TokenForgeError?error.code:'UNAVAILABLE'};}
  }
  if(op==='same-token-race'){
    try{
      const result=await client.raceSameToken({fetchA:fetchSlotA,fetchB:fetchSlotB});
      const norm=slot=>slot.delivered&&(slot.status!==200||slot.resource!=='TokenForge protected research brief')
        ?{...slot,delivered:false,code:'INVALID_RESPONSE',uncertain:true,resource:null}
        :slot;
      return {ok:true,a:norm(result.a),b:norm(result.b),remaining:result.remaining,reason:null};
    }catch(error){
      return {ok:false,a:null,b:null,remaining:client.status.available,reason:error instanceof TokenForgeError?error.code:'UNAVAILABLE'};
    }
  }
  if(op==='path-stats')return {egress_peers:[...egressPeers],gateway_peers:[...gatewayPeers].sort(),gateway_deliveries:{...gatewayDeliveries},cross_gateway_reads:crossGatewayReads};
  if(op==='get-voucher'){
    lastAdmissionStatus=null;
    try{const ack=await client.getVouchers({admitVoucher});return {accepted:true,authorized_count:ack.authorizedCount,expires_ms:ack.expiresMs,admission_status:lastAdmissionStatus,reason:null,retry:'none'};}
    catch(error){return {accepted:false,authorized_count:0,expires_ms:null,admission_status:lastAdmissionStatus,reason:error instanceof TokenForgeError?error.code:'UNAVAILABLE',retry:error instanceof TokenForgeError?error.retry:'none'};}
  }
  if(op==='get-tokens'){
    try{const count=await client.getIndividualTokens({count:input?.count??1,allowExpiredTest:input?.allowExpiredTest!==false});return {accepted:true,count,reason:null,retry:'none'};}
    catch(error){return {accepted:false,count:client.status.available,reason:error instanceof TokenForgeError?error.code:'UNAVAILABLE',retry:error instanceof TokenForgeError?error.retry:'none'};}
  }
  if(op==='acquire'){
    lastAdmissionStatus=null;
    try{const count=await client.acquire({admit});return {accepted:true,count,admission_status:lastAdmissionStatus,reason:null,retry:'none'};}
    catch(error){return {accepted:false,count:client.status.available,admission_status:lastAdmissionStatus,reason:error instanceof TokenForgeError?error.code:'UNAVAILABLE',retry:error instanceof TokenForgeError?error.retry:'none'};}
  }
  if(op==='read'){
    const data=await client.readResource();return {delivered:data==='TokenForge protected research brief',remaining:client.status.available};
  }
  if(op==='test-retired'){
    if(!retiredProbes.length)return {tested:false,reason:'NO_RETIRED_MATERIAL'};
    const rev=[...retiredProbes].reverse();
    const spentProbe=rev.find(p=>p.hasSpentToken)??null;
    const unspentProbe=rev.find(p=>p.hasUnspentToken)??null;
    const voucherProbe=rev.find(p=>p.hasVoucher)??null;
    const spent_token=spentProbe?await spentProbe.testOldSpentToken(policy):null;
    const unspent_token=unspentProbe?await unspentProbe.testOldUnspentToken(policy):null;
    const old_voucher=voucherProbe?await voucherProbe.testOldVoucherBind(policy):null;
    return {tested:true,has_spent:!!spentProbe,has_unspent:!!unspentProbe,has_voucher:!!voucherProbe,spent_token,unspent_token,old_voucher};
  }
  if(op==='drop-next-bind-response'){dropNextBind=true;return {armed:true};}
  if(op==='stats')return {anonymous_credentials:anonymousCredentials,tls_verified:tlsVerified,available:client.status.available};
  throw Error('unknown command');
}
if(process.argv[1]&&resolve(process.argv[1]).toLowerCase()===fileURLToPath(import.meta.url).toLowerCase()){
  globalThis.fetch=fetchWithDrop;
  createInterface({input:process.stdin}).on('line',async line=>{
    let id=0;try{if(busy||line.length>20000)throw Error('busy');busy=true;const message=JSON.parse(line);
      if(!message||Object.keys(message).sort().join(',')!=='id,input,op'||!Number.isSafeInteger(message.id))throw Error('invalid');id=message.id;progressId=id;
      console.log(JSON.stringify({id,ok:true,data:await command(message.op,message.input)}));
    }catch{console.log(JSON.stringify({id,ok:false,error:'client-operation-failed'}));}finally{busy=false;progressId=0;}
  });
  process.stdin.on('end',()=>process.exit(0));
  console.log(JSON.stringify({ready:true,role:'client'}));
}
