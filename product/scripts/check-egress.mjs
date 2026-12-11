import assert from 'node:assert/strict';
import {readFile,writeFile,mkdtemp,rm} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {createServer as createHttpServer} from 'node:http';
import {createServer as createHttpsServer} from 'node:https';
import {createServer as createTcpServer,connect as tcpConnect} from 'node:net';
import {generateKeyPairSync,sign as cryptoSign} from 'node:crypto';
import {validateEgress,writeEgress} from './egress-report.mjs';
import {assessPreflight} from './preflight.mjs';
import {attachJsonLineRpc} from './shared-egress.mjs';

const require=createRequire(new URL('../web/package.json',import.meta.url));
const dir=await mkdtemp(join(tmpdir(),'tokenforge-egress-'));
try{
const clientBundle=join(dir,'egress-client.bundle.mjs');
await require('esbuild').build({entryPoints:[fileURLToPath(new URL('./egress-client.mjs',import.meta.url))],outfile:clientBundle,bundle:true,platform:'browser',external:['node:*'],format:'esm',target:'es2022',legalComments:'eof'});
const {ProxyAgent,createProxyFetch}=await import(pathToFileURL(clientBundle).href);

const exec=promisify(execFile);
const storage={database:4096,wal:8192,shm:32768,other:128,total:45184,filesystem_free:100000000};
const controls={proxy_outage_blocks_both:true,resume_restores_both:true,unexpected_target_refused:true,wrong_ca_refused:true,wrong_sni_refused:true,anonymous_credentials_absent:true,a_reallocation_refused:true,fresh_alias_refused:true};
const sample={schema:'tf-shared-egress-1',run:'a'.repeat(12),at:'2026-12-11T10:00:00.000Z',state:'PASS',controller:{commit:'a'.repeat(40),source_hash:'b'.repeat(64),dirty:false},
  deployment:{commit:'c'.repeat(40),generation:'d'.repeat(32),images:['tokenforge-product:finals','tokenforge-product-tls:finals','tokenforge-product-redis:finals'].map(reference=>({reference,id:'sha256:'+'e'.repeat(64)}))},sdk_bundle_hash:'f'.repeat(64),
  topology:{isolated_clients:true,one_expected_proxy_peer:true,direct_tcp_blocked:true},controls,
  events:['topology','route-controls','shared-access','client-a-exhaustion','alias-refusal','client-b-independent'].map((name,i)=>({name,spends:[0,0,0,5,5,6][i],deliveries:[0,0,0,5,5,6][i],witness_connections:i*10,proxy_upstreams:i*10,authority:'a'.repeat(64)})),
  preflight:{state:'CHECKS_PASS_WITH_LIMITS',remaining_ms:360000,storage,grant_usage:'UNKNOWN',generation_usage:'UNKNOWN'},cleanup:{fence_acknowledged:true,resources_removed:true}};
let count=0;const check=(name,v)=>{assert.ok(v,name);count++;};
check('valid current fixture receipt',validateEgress(sample,{requirePass:true})===sample);
function refuses(name,mutate){const copy=structuredClone(sample);mutate(copy);assert.throws(()=>validateEgress(copy,{requirePass:true}),undefined,name);count++;}
refuses('missing independent observation',r=>r.events[3].deliveries=null);
refuses('client A cannot cause more than its admitted count',r=>r.events[3].spends=6);
refuses('refused alias cannot generate a delivery',r=>r.events[4].deliveries=6);
refuses('B must actually receive a resource',r=>r.events[5].deliveries=5);
refuses('no raw peer addresses in receipt',r=>r.topology.peers=['172.1.1.1']);
refuses('unverified topology cannot pass',r=>r.topology.isolated_clients=false);
refuses('wrong route peer cannot pass',r=>r.topology.one_expected_proxy_peer=false);
refuses('direct TCP must be blocked',r=>r.topology.direct_tcp_blocked=false);
for(const key of Object.keys(controls))refuses('required control '+key,r=>r.controls[key]=false);
refuses('authority restart',r=>r.events[3].authority='0'.repeat(64));
refuses('positive SDK traffic requires witness increment',r=>r.events[2].witness_connections=r.events[1].witness_connections);
refuses('unknown preflight cannot pass',r=>r.preflight.state='UNAVAILABLE');
refuses('preflight label cannot hide expired epoch',r=>r.preflight.remaining_ms=0);
refuses('preflight label cannot hide missing database',r=>{r.preflight.storage.database=0;r.preflight.storage.total-=4096;});
refuses('preflight label cannot hide zero disk',r=>r.preflight.storage.filesystem_free=0);
refuses('proxy positive traffic also requires increments',r=>r.events[3].proxy_upstreams=r.events[2].proxy_upstreams);
refuses('storage totals must include WAL and SHM',r=>r.preflight.storage.total=4096);
refuses('capacity utilization cannot be invented',r=>r.preflight.grant_usage=0);
refuses('cleanup must be confirmed',r=>r.cleanup.fence_acknowledged=false);
refuses('unremoved resources cannot pass',r=>r.cleanup.resources_removed=false);
refuses('raw credentials prohibited by exact schema',r=>r.cookie='synthetic');
refuses('HTML content injection refused',r=>r.events[0].name='<script>');
refuses('failed run cannot pass',r=>{r.state='FAILED';r.events=r.events.slice(0,2);});
check('preflight limited pass',assessPreflight({active:true,remaining_ms:360000,storage})==='CHECKS_PASS_WITH_LIMITS');
check('no missing storage default',assessPreflight({active:true,remaining_ms:360000,storage:null})==='UNAVAILABLE');
check('inactive authority refuses',assessPreflight({active:false,remaining_ms:360000,storage})==='NOT_READY');
check('insufficient epoch refuses',assessPreflight({active:true,remaining_ms:1000,storage})==='NOT_READY');
check('low disk refuses',assessPreflight({active:true,remaining_ms:360000,storage:{...storage,filesystem_free:0}})==='NOT_READY');
check('WAL excluded total refused',assessPreflight({active:true,remaining_ms:360000,storage:{...storage,total:4096}})==='UNAVAILABLE');
check('unsafe filesystem count refused',assessPreflight({active:true,remaining_ms:360000,storage:{...storage,filesystem_free:Infinity}})==='UNAVAILABLE');

// RPC controller regressions: malformed replies, wrong request ID, and child failure settle promptly.
function fakeChild(){
  const child=new EventEmitter();
  child.stdin=new PassThrough();
  child.stdout=new PassThrough();
  child.killed=false;
  child.kill=()=>{child.killed=true;child.stdin.destroy();child.stdout.destroy();};
  return child;
}
async function checkRpcFailure(name,sendReply){
  const child=fakeChild();
  const rpcPromise=attachJsonLineRpc(child,{startupMs:500,callMs:500});
  child.stdout.write('{"ready":true}\n');
  const rpc=await rpcPromise;
  const call=rpc('stats');
  await new Promise(r=>setTimeout(r,10));
  sendReply(child);
  await assert.rejects(()=>call);
  assert.ok(child.killed,name+' kills child');
  count++;
}
await checkRpcFailure('malformed JSON reply',c=>c.stdout.write('{bad-json\n'));
await checkRpcFailure('unexpected extra RPC key',c=>c.stdout.write('{"id":1,"ok":true,"data":{},"extra":1}\n'));
await checkRpcFailure('wrong RPC request id',c=>c.stdout.write('{"id":999,"ok":true,"data":{}}\n'));
await checkRpcFailure('explicit child failure ok=false',c=>c.stdout.write('{"id":1,"ok":false,"error":"client-operation-failed"}\n'));
await checkRpcFailure('duplicate ready line during RPC',c=>c.stdout.write('{"ready":true}\n'));
{
  const child=fakeChild();
  const rpcPromise=attachJsonLineRpc(child,{startupMs:500,callMs:500});
  child.stdout.write('{"ready":true}\n');
  const rpc=await rpcPromise;
  const call=rpc('stats');
  child.emit('exit',1);
  await assert.rejects(()=>call);
  count++;
}

// Pure-Node X.509 v3 ECDSA P-256 self-signed cert for local TLS 1.3 fixture tests.
function derLen(n){return n<128?Buffer.from([n]):n<256?Buffer.from([0x81,n]):Buffer.from([0x82,n>>8,n&255]);}
function der(tag,content){const b=Buffer.isBuffer(content)?content:Buffer.concat(content);return Buffer.concat([Buffer.from([tag]),derLen(b.length),b]);}
function selfSignedCert(hosts){
  const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const spki=publicKey.export({type:'spki',format:'der'});
  const keyPem=privateKey.export({type:'pkcs8',format:'pem'});
  const oidEcdsaSha256=Buffer.from('06082a8648ce3d040302','hex');
  const cn=der(0x30,[der(0x31,[der(0x30,[Buffer.from('0603550403','hex'),der(0x0c,Buffer.from('tokenforge-test-ca'))])])]);
  const validity=der(0x30,[der(0x17,Buffer.from('250101000000Z')),der(0x17,Buffer.from('350101000000Z'))]);
  const san=der(0x30,[Buffer.from('0603551d11','hex'),der(0x04,[der(0x30,hosts.map(h=>der(0x82,Buffer.from(h))))])]);
  const bc=der(0x30,[Buffer.from('0603551d13','hex'),Buffer.from('0101ff','hex'),der(0x04,[der(0x30,[Buffer.from('0101ff','hex')])])]);
  const tbs=der(0x30,[der(0xa0,[der(0x02,Buffer.from([2]))]),der(0x02,Buffer.from([1])),der(0x30,[oidEcdsaSha256]),cn,validity,cn,spki,der(0xa3,[der(0x30,[bc,san])])]);
  const sig=cryptoSign('sha256',tbs,privateKey);
  const certDer=der(0x30,[tbs,der(0x30,[oidEcdsaSha256]),der(0x03,Buffer.concat([Buffer.from([0]),sig]))]);
  const certPem=`-----BEGIN CERTIFICATE-----\n${certDer.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
  return {keyPem,certPem};
}

// Adapter cancellation and HTTP/TLS contract checks against ephemeral 127.0.0.1 servers.
const {keyPem,certPem}=selfSignedCert(['app.localhost','issuer.localhost','gateway.localhost']);
let activeCa=certPem,activeSni,anonCount=0,tlsCount=0,redirectMode=false,lastObserved;
const tlsServer=createHttpsServer({key:keyPem,cert:certPem,minVersion:'TLSv1.3',maxVersion:'TLSv1.3'},(req,res)=>{
  const chunks=[];req.on('data',b=>chunks.push(b));
  req.on('end',()=>{
    lastObserved={method:req.method,url:req.url,headers:req.headers,body:Buffer.concat(chunks).toString('utf8')};
    if(redirectMode){res.writeHead(302,{location:'https://app.localhost:8443/other'});res.end();return;}
    res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true}));
  });
});
await new Promise(r=>tlsServer.listen(0,'127.0.0.1',r));
const tlsPort=tlsServer.address().port;

const goodProxy=createHttpServer((_q,r)=>{r.writeHead(403);r.end();});
goodProxy.on('connect',(_req,clientSocket)=>{
  const out=tcpConnect({host:'127.0.0.1',port:tlsPort},()=>{
    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    clientSocket.pipe(out);out.pipe(clientSocket);
  });
  const end=()=>{clientSocket.destroy();out.destroy();};
  clientSocket.on('error',end);out.on('error',end);
});
await new Promise(r=>goodProxy.listen(0,'127.0.0.1',r));
const goodProxyPort=goodProxy.address().port;

const proxyFetch=createProxyFetch({
  proxyHost:'127.0.0.1',proxyPort:goodProxyPort,targetPort:tlsPort,
  getCa:()=>activeCa,getTestSni:()=>activeSni,
  onAnonymousCredential:()=>{anonCount++;},onTlsVerified:()=>{tlsCount++;}
});

try{
  // 1. Pre-aborted signal opens zero connections and cleans up immediately.
  let stalledConnectAccepts=0,stalledConnectClosed=0;
  const stalledConnectProxy=createTcpServer(s=>{stalledConnectAccepts++;s.resume();s.on('close',()=>{stalledConnectClosed++;});});
  await new Promise(r=>stalledConnectProxy.listen(0,'127.0.0.1',r));
  const stalledConnectPort=stalledConnectProxy.address().port;
  const stalledFetch=createProxyFetch({proxyHost:'127.0.0.1',proxyPort:stalledConnectPort,targetPort:tlsPort,getCa:()=>certPem});
  try{
    const preAborted=new AbortController();preAborted.abort();
    await assert.rejects(()=>stalledFetch('https://issuer.localhost:8443/v2/holder/config',{signal:preAborted.signal}));
    await new Promise(r=>setTimeout(r,30));
    check('cancellation before connection makes zero proxy requests',stalledConnectAccepts===0);

    // 2. Cancellation during CONNECT closes unfinished socket cleanly.
    const duringConnect=new AbortController();
    const pendingConnect=stalledFetch('https://issuer.localhost:8443/v2/holder/config',{signal:duringConnect.signal});
    await new Promise(r=>setTimeout(r,40));
    duringConnect.abort();
    await assert.rejects(()=>pendingConnect);
    await new Promise(r=>setTimeout(r,40));
    check('cancellation during CONNECT closes unfinished setup socket',stalledConnectAccepts===1&&stalledConnectClosed===1);
  }finally{stalledConnectProxy.close();}

  // 3. Cancellation during TLS setup cleans up both proxy and upstream sockets.
  let upstreamAccepts=0,upstreamClosed=0,tlsVerifyDuringCancel=0;
  const stalledTlsUpstream=createTcpServer(s=>{upstreamAccepts++;s.resume();s.on('close',()=>{upstreamClosed++;});});
  await new Promise(r=>stalledTlsUpstream.listen(0,'127.0.0.1',r));
  const stalledTlsPort=stalledTlsUpstream.address().port;
  const connectOnlyProxy=createHttpServer((_q,r)=>{r.writeHead(403);r.end();});
  connectOnlyProxy.on('connect',(_req,clientSocket)=>{
    const out=tcpConnect({host:'127.0.0.1',port:stalledTlsPort},()=>{
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      clientSocket.pipe(out);out.pipe(clientSocket);
    });
    const end=()=>{clientSocket.destroy();out.destroy();};
    clientSocket.on('error',end);out.on('error',end);
  });
  await new Promise(r=>connectOnlyProxy.listen(0,'127.0.0.1',r));
  const agent=new ProxyAgent({keepAlive:false,maxSockets:1,proxyHost:'127.0.0.1',proxyPort:connectOnlyProxy.address().port,targetPort:stalledTlsPort,getCa:()=>certPem,onTlsVerified:()=>{tlsVerifyDuringCancel++;}});
  try{
    const cancelTlsFetch=createProxyFetch({proxyHost:'127.0.0.1',proxyPort:connectOnlyProxy.address().port,targetPort:stalledTlsPort,getCa:()=>certPem,onTlsVerified:()=>{tlsVerifyDuringCancel++;}});
    const ac=new AbortController();
    const p=cancelTlsFetch('https://gateway.localhost:8443/v2/holder/prepare',{signal:ac.signal});
    await new Promise(r=>setTimeout(r,40));
    ac.abort();
    await assert.rejects(()=>p);
    await new Promise(r=>setTimeout(r,50));
    check('cancellation during TLS closes unfinished upstream and increments zero verifications',upstreamAccepts===1&&upstreamClosed===1&&tlsVerifyDuringCancel===0&&agent.pendingConnections.size===0);
  }finally{agent.destroy();connectOnlyProxy.close();stalledTlsUpstream.close();}

  // 4. Exact body bytes, method, approved headers, and CA/SNI checks through CONNECT + TLS 1.3.
  const payload=JSON.stringify({hello:'world',n:42});
  const okResp=await proxyFetch('https://app.localhost:8443/app/login',{method:'POST',headers:{'content-type':'application/json',cookie:'__Host-tokenforge-session=test'},body:payload,redirect:'error'});
  check('adapter preserves POST body, method, approved headers, and app cookie',okResp.status===200&&lastObserved.method==='POST'&&lastObserved.body===payload&&lastObserved.headers.host==='app.localhost:8443'&&lastObserved.headers.origin==='https://app.localhost:8443'&&lastObserved.headers['content-length']===String(Buffer.byteLength(payload))&&lastObserved.headers.cookie==='__Host-tokenforge-session=test'&&tlsCount===1);

  // 5. Redirect policy refusal (option and 302 response).
  await assert.rejects(()=>proxyFetch('https://issuer.localhost:8443/v2/holder/config',{redirect:'follow'}));count++;
  redirectMode=true;
  await assert.rejects(()=>proxyFetch('https://issuer.localhost:8443/v2/holder/config',{redirect:'error'}));count++;
  redirectMode=false;

  // 6. Anonymous credential forwarding refused on issuer/gateway routes.
  await assert.rejects(()=>proxyFetch('https://issuer.localhost:8443/v2/holder/config',{headers:{cookie:'forbidden=1'}}));
  await assert.rejects(()=>proxyFetch('https://gateway.localhost:8443/v2/holder/nonce',{headers:{authorization:'Bearer secret'}}));
  check('adapter blocks cookies/authorization on anonymous routes',anonCount===2);

  // 7. Wrong CA, wrong SNI, unapproved target, and no direct fallback.
  activeCa=undefined;
  await assert.rejects(()=>proxyFetch('https://issuer.localhost:8443/v2/holder/config'),e=>e.code==='UNTRUSTED_CA');count++;
  activeCa=certPem;activeSni='wrong.localhost';
  await assert.rejects(()=>proxyFetch('https://issuer.localhost:8443/v2/holder/config'));count++;
  activeSni=undefined;
  await assert.rejects(()=>proxyFetch('https://evil.localhost:8443/v2/holder/config'));count++;
  const closedProxyFetch=createProxyFetch({proxyHost:'127.0.0.1',proxyPort:1,targetPort:tlsPort,getCa:()=>certPem});
  await assert.rejects(()=>closedProxyFetch('https://issuer.localhost:8443/v2/holder/config'),e=>e.code==='TRANSPORT_UNAVAILABLE');count++;
}finally{goodProxy.closeAllConnections?.();goodProxy.close();tlsServer.closeAllConnections?.();tlsServer.close();}

// Receipt export, redaction, and CLI verifier checks.
const reportScript=fileURLToPath(new URL('./egress-report.mjs',import.meta.url));
const realPass=fileURLToPath(new URL('../evidence/egress-3eed17585ab3/report.json',import.meta.url));
const realFail=fileURLToPath(new URL('../evidence/egress-d8ab31fd6292/report.json',import.meta.url));
check('egress-report CLI accepts real PASS receipt',JSON.parse((await exec(process.execPath,[reportScript,realPass])).stdout).state==='PASS');
await assert.rejects(()=>exec(process.execPath,[reportScript,realFail]));count++;

await writeEgress(dir,sample);const json=await readFile(dir+'/report.json','utf8'),html=await readFile(dir+'/index.html','utf8');
  const sensitive=/(?:token_b64url|signature_b64url|voucher_b64url|private_key|cookie|access_code|principal|172\.|10\.|192\.168\.)/i;
  check('exported JSON/HTML contain no sensitive credential or peer IP fields',!sensitive.test(json)&&!sensitive.test(html));
  check('viewer has no executable scripts or remote resources',!/<script|<iframe|<img|<link/i.test(html));
  check('viewer labels actual SDK Node scope',html.includes('not native-browser proxy/CORS acceptance'));
  const bad=structuredClone(sample);bad.controls.resume_restores_both=false;await assert.rejects(()=>writeEgress(dir,bad));count++;
  check('rejected write preserves prior snapshot',await readFile(dir+'/report.json','utf8')===json);
  await writeFile(dir+'/report.json',json.replace('"dirty": false','"dirty": true'));
  await assert.rejects(()=>exec(process.execPath,[reportScript,dir+'/report.json']));count++;
  console.log(JSON.stringify({suite:'shared-egress-receipts-and-preflight',checks:count,passed:true,scope:'synthetic invariant, RPC failure, cancellation, and adapter contract checks; real network fixture verified separately'}));
}finally{await rm(dir,{recursive:true,force:true});}
