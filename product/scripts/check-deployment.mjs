// Isolated persistent-volume deployment test; native TLS with an explicit CA.
// Does not install a host root certificate or bypass TLS verification.
import assert from'node:assert/strict';import{randomBytes,createHash}from'node:crypto';import{readFile,writeFile,mkdir}from'node:fs/promises';import{request}from'node:https';import{connect}from'node:tls';
process.env.TOKENFORGE_DEPLOY_PROJECT='tokenforge-check-'+randomBytes(6).toString('hex');
const d=await import('./deploy.mjs');let ca,checks=0;const check=(name,ok)=>{assert.ok(ok,name);checks++;};
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function https(host,path,{method='GET',body='',headers={},trust=true,servername=host}={}){
 return new Promise((resolve,reject)=>{const req=request({hostname:'127.0.0.1',port:8443,servername,ca:trust?ca:undefined,minVersion:'TLSv1.3',maxVersion:'TLSv1.3',agent:false,path,method,headers:{host:host+':8443',...(body?{'content-type':'application/json','content-length':Buffer.byteLength(body)}:{}),...headers}},res=>{
  const chunks=[];res.on('data',b=>chunks.push(b));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks).toString()}));res.on('error',reject);});req.setTimeout(6000,()=>req.destroy(Error('TLS request timeout')));req.on('error',reject);req.end(body);});
}
async function raw(wire){return new Promise(resolve=>{let data='',done=false;const s=connect({host:'127.0.0.1',port:8443,servername:'gateway.localhost',ca,minVersion:'TLSv1.3'});const end=()=>{if(done)return;done=true;s.destroy();resolve(Number(data.match(/^HTTP\/1\.[01] (\d{3})/)?.[1]??0));};s.on('secureConnect',()=>s.write(wire));s.on('data',b=>{data+=b;});s.on('end',end);s.on('error',end);s.setTimeout(6000,end);});}
let activated=false;
try{
 await d.init();ca=await readFile(d.directory+'/ca.crt');
 let refused=false;try{await d.init();}catch{refused=true;}check('repeat provisioning refuses existing private state',refused);
 await d.start();
 let live;for(let i=0;i<30;i++){try{live=await https('app.localhost','/');if(live.status===200)break;}catch{}await pause(100);}
 check('trusted native TLS serves static Rust application',live?.status===200&&live.body.includes('TokenForge'));
 check('strict app CSP is present',!!live.headers['content-security-policy']&&!live.headers['content-security-policy'].includes("'unsafe-inline'"));
 check('managed runtime remains STAGED after container startup',JSON.parse(await d.operator('status')).state==='STAGED');
 let badCa=false;try{await https('app.localhost','/',{trust:false});}catch(e){badCa=['UNABLE_TO_VERIFY_LEAF_SIGNATURE','SELF_SIGNED_CERT_IN_CHAIN','UNABLE_TO_GET_ISSUER_CERT_LOCALLY','DEPTH_ZERO_SELF_SIGNED_CERT'].includes(e.code);}check('untrusted certificate is refused for a certificate-chain reason',badCa);
 let badSni=false,badSniCode='no-error';try{await https('app.localhost','/',{servername:'wrong.localhost'});}catch(e){badSniCode=e.code??'unclassified';badSni=(badSniCode==='EPROTO'||/^ERR_SSL_/.test(badSniCode))&&/unrecognized[_ ]name/i.test(badSniCode+' '+e.message);}check('unknown SNI receives the server unrecognized-name TLS alert; observed='+badSniCode,badSni);
 check('SNI and Host mismatch is refused',(await https('app.localhost','/',{headers:{host:'issuer.localhost:8443'}})).status===421);
 for(const host of['app.localhost','issuer.localhost','gateway.localhost'])check('protected origin is not public '+host,(await https(host,'/v2/private/resource')).status===403);
 check('private admin is not public',(await https('app.localhost','/admin/admin.sock')).status===403);
 const options={method:'OPTIONS',headers:{origin:'https://app.localhost:8443','access-control-request-method':'POST','access-control-request-headers':'content-type'}};
 const cors=await https('gateway.localhost','/v2/holder/prepare',options);check('real TLS CORS preflight permits exact app origin',cors.status===204&&cors.headers['access-control-allow-origin']==='https://app.localhost:8443'&&!cors.headers['access-control-allow-credentials']);
 const foreign=await https('gateway.localhost','/v2/holder/prepare',{...options,headers:{...options.headers,origin:'https://evil.localhost:8443'}});check('foreign CORS origin is refused',foreign.status===403&&!foreign.headers['access-control-allow-origin']);
 check('application credentials cannot cross into issuer',(await https('issuer.localhost','/v2/holder/config',{headers:{cookie:'session=forbidden'}})).status===403);
 for(const extra of['Host: gateway.localhost:8443\r\n','Content-Length: 2\r\n','Transfer-Encoding: chunked\r\n']){
  const status=await raw(`POST /v2/holder/prepare HTTP/1.1\r\nHost: gateway.localhost:8443\r\nContent-Type: application/json\r\nContent-Length: 2\r\n${extra}\r\n{}`);check('ambiguous HTTP framing is rejected before the STAGED upstream',status===0||status===400);
 }
 const inventory=JSON.parse(await d.operator('/operator/access-codes.json',{raw:true}));
 const login=await https('app.localhost','/app/login',{method:'POST',headers:{origin:'https://app.localhost:8443'},body:JSON.stringify({code:inventory['client-1']})});
 check('private inventory code authenticates over real TLS',login.status===200);
 const cookie=login.headers['set-cookie']?.[0]??'';check('secure host-only cookie attributes survive proxy',cookie.includes('Secure')&&cookie.includes('HttpOnly')&&cookie.includes('SameSite=Strict')&&!cookie.includes('Domain='));
 const ids=(await d.compose('ps','-q')).stdout.trim().split(/\s+/),containers=JSON.parse((await d.docker('inspect',...ids)).stdout);
 check('all services are non-root and read-only',containers.every(c=>c.Config.User==='10001:10001'&&c.HostConfig.ReadonlyRootfs));
 const role=c=>c.Config.Labels['com.docker.compose.service'];
 check('only TLS publishes a host port',containers.every(c=>role(c)==='tls'||Object.keys(c.HostConfig.PortBindings??{}).length===0));
 check('only TLS has a network',containers.filter(c=>role(c)!=='tls').every(c=>c.HostConfig.NetworkMode==='none'));
 const proxy=containers.find(c=>role(c)==='tls');check('TLS image mounts no issuer keys, ledger, inventory or private sockets',proxy.Mounts.every(m=>['/tls','/edge'].includes(m.Destination)||(m.Type==='tmpfs'&&m.Destination==='/tmp')));
 const app=containers.find(c=>role(c)==='app');check('application cannot mount issuer or holder private keys',!app.Mounts.some(m=>['/issuer-secrets','/holder-secrets','/ledger','/operator'].includes(m.Destination)));
 const stripped=await d.docker('run','--rm','--pull=never','--network=none','--read-only','--entrypoint','sh','tokenforge-product:finals','-euc','! command -v node; ! command -v cargo; test ! -d /workspace; test ! -d /opt/tokenforge/target');check('runtime image excludes Node, Cargo and harness tree',stripped.stdout==='');
 try{await d.main('activate');activated=true;}catch{}
 const status=JSON.parse(await d.operator('status'));check('activation gate cannot silently claim readiness',activated?status.state==='ACTIVE':status.state==='STAGED');
 const clock=JSON.parse(await readFile(new URL('../evidence/benchmark-clock.json',import.meta.url),'utf8'));
 let rotateWhileRunning=false;try{await d.main('rotate');}catch{rotateWhileRunning=true;}check('offline rotation refuses running containers',rotateWhileRunning);
 const beforePolicy=JSON.parse(await d.operator('/config/policy.json',{raw:true}));
 await d.stop();await d.compose('down');await d.main('rotate');
 const nextPolicy=JSON.parse(await d.operator('/config/policy.json',{raw:true}));
 check('offline successor has fresh generation and signing key',beforePolicy.generation_id!==nextPolicy.generation_id&&beforePolicy.issuer_key_id!==nextPolicy.issuer_key_id);
 check('rotation preserves current real epoch or advances after its boundary',beforePolicy.quota_epoch_id===nextPolicy.quota_epoch_id||nextPolicy.window_start_ms>=beforePolicy.window_end_ms);
 check('rotation preserves authentication inventory',JSON.stringify(JSON.parse(await d.operator('/operator/access-codes.json',{raw:true})))===JSON.stringify(inventory));
 await d.start();check('successor restarts as STAGED rather than automatically activating',JSON.parse(await d.operator('status')).state==='STAGED');
 const restarted=JSON.parse((await https('app.localhost','/app/config')).body);check('restarted app publishes the new approved key',restarted.issuer_key_id===nextPolicy.issuer_key_id);
 check('trusted TLS remains available after stopped-service rotation',(await https('app.localhost','/')).status===200);
 await d.stop();await d.compose('down');
 const exported=await d.main('export');check('offline export declares no private volumes',exported.includes_private_volumes===false);
 const bundle=JSON.parse(await readFile(d.directory+'/offline/manifest.json','utf8'));check('offline manifest binds three exact images',bundle.build.images.length===3&&/^[a-f0-9]{64}$/.test(bundle.tar_sha256));
 try{await writeFile(d.directory+'/offline/manifest.json',JSON.stringify({...bundle,tar_sha256:'0'.repeat(64)}));let refused=false;try{await d.main('import');}catch{refused=true;}check('offline import refuses a mismatched archive checksum',refused);}finally{await writeFile(d.directory+'/offline/manifest.json',JSON.stringify(bundle,null,2)+'\n');}
 check('offline import verifies image identity without restoring authority',(await d.main('import')).private_state_restored===false);
 await mkdir(new URL('../evidence/',import.meta.url),{recursive:true});
 await writeFile(new URL('../evidence/deployment-check.json',import.meta.url),JSON.stringify({schema:'tf-deployment-check-1',at:new Date().toISOString(),checks,state:activated?'TLS_BOUNDARIES_PASS':'INCONCLUSIVE',scope:'real non-root containers, persistent synthetic volumes, trusted Node TLS/SNI/HTTP/CORS; not native browser or full release acceptance',clock,activated,live_browser_journey:'NOT_RUN',image_build:await d.identity(),app_asset_sha256:createHash('sha256').update(live.body).digest('hex')},null,2)+'\n');
 console.log(JSON.stringify({checks,activated,clock:clock.state,state:'TLS_BOUNDARIES_PASS',release_acceptance:'INCONCLUSIVE'}));
}finally{
 await d.stop().catch(()=>{});await d.compose('down').catch(()=>{});
 // Exact synthetic project only; never remove ordinary demo/user volumes.
 for(const n of d.volumes)await d.docker('volume','rm',`${d.project}_${n}`).catch(()=>{});
}
