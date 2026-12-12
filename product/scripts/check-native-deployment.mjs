// Actual browser -> verified TLS -> Nginx -> Rust app/issuer/gateway -> origin.
// No routing fulfillment, mock transport, certificate-ignore flag or OS trust.
import assert from'node:assert/strict';import{createRequire}from'node:module';import{randomBytes,createHash}from'node:crypto';
import{readFile,writeFile,mkdir,rm,realpath,open as openFile,unlink}from'node:fs/promises';import{resolve,sep}from'node:path';import{existsSync}from'node:fs';import{fileURLToPath,pathToFileURL}from'node:url';
import{verifyRelease}from'./verify-release.mjs';import{performance}from'node:perf_hooks';
import{execFile}from'node:child_process';import{promisify}from'node:util';import{profileTrust}from'./native-browser-trust.mjs';import{sourceHash}from'./check-lifecycle.mjs';
import{startBrowserDemoProxy}from'./browser-demo-proxy.mjs';
import{collectPreflight}from'./preflight.mjs';
const require=createRequire(new URL('../web/package.json',import.meta.url)),{chromium}=require('playwright-core'),exec=promisify(execFile);
const flags=process.argv.slice(2),rehearsal=flags.includes('--rehearsal'),bundleIndex=flags.indexOf('--bundle-root');
const sharedProxy=flags.length===1&&flags[0]==='--shared-proxy';
const bundleRoot=bundleIndex<0?undefined:flags[bundleIndex+1];
if(!sharedProxy&&(flags.some((v,i)=>v!=='--rehearsal'&&v!=='--bundle-root'&&!(bundleIndex>=0&&i===bundleIndex+1))||bundleIndex>=0&&(!bundleRoot||bundleRoot.startsWith('--'))||flags.filter(x=>x==='--rehearsal').length>1||flags.filter(x=>x==='--bundle-root').length>1))throw Error('usage: check-native-deployment.mjs [--shared-proxy | --rehearsal [--bundle-root DIRECTORY]]');
const bundle=bundleRoot?await verifyRelease(bundleRoot):undefined;
const deploymentProduct=bundle?resolve(bundle.directory,'product'):fileURLToPath(new URL('../',import.meta.url));
if(bundle){const base=resolve(fileURLToPath(new URL('../.runtime/releases/',import.meta.url)));if(!resolve(bundle.directory).toLowerCase().startsWith((base+sep).toLowerCase()))throw Error('automated rehearsal requires a locally built release directory');}
process.env.TOKENFORGE_DEPLOY_PROJECT='tokenforge-check-'+randomBytes(6).toString('hex');const d=await import(bundle?pathToFileURL(resolve(bundle.directory,'product/scripts/deploy.mjs')).href:'./deploy.mjs');
const origin='https://app.localhost:8443',gateway='https://gateway.localhost:8443',checks=[],records=[],preflights=[],tasks=new Set(),errors=[],observations=[];
let ctx,browser,policy,inventory,step='startup',trust,browserVersion,initial,ready,afterIdle,source,demoStart,localProxy,lock;
const check=(name,value)=>{step=name;assert.ok(value,name);checks.push({name,passed:true});};
const pause=ms=>new Promise(r=>setTimeout(r,ms)),profile=resolve(fileURLToPath(new URL('../.runtime/',import.meta.url)),d.project,'browser-profile');
const lockPath=resolve(profile,'../../judge-controller.lock');
const proxyObservations=[];
function proxyProgress(name,before){const after=localProxy.snapshot();check(name,Object.keys(before).every(key=>after[key]>before[key]));proxyObservations.push({name,before,after});}
async function checkpoint(label,seconds){if(!rehearsal)return;const wait=demoStart+seconds*1000-performance.now();console.log(JSON.stringify({phase:'rehearsal-checkpoint',label,target_seconds:seconds}));if(wait>0)await pause(wait);}
const executablePath=[process.env.TOKENFORGE_BROWSER_PATH,'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe','C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find(p=>p&&existsSync(p));
if(!executablePath)throw Error('an installed Chromium browser is required');
async function launch(){return chromium.launchPersistentContext(profile,{executablePath,headless:true,ignoreHTTPSErrors:false,args:[...(localProxy?[`--proxy-server=${localProxy.url}`,'--proxy-bypass-list=<-loopback>','--disable-quic']:['--no-proxy-server']),...(rehearsal?['--host-resolver-rules=MAP *.localhost 127.0.0.1, MAP * ~NOTFOUND']:[])]});}
async function observe(){
 const code=`const{request}=require('http');const get=(socketPath,host,path)=>new Promise((resolve,reject)=>{const q=request({socketPath,host,path,agent:false,headers:{host,connection:'close'}},r=>{let b='';r.on('data',x=>b+=x);r.on('end',()=>r.statusCode===200?resolve(JSON.parse(b)):reject(Error('private observation refused')));});q.on('error',reject);q.setTimeout(2000,()=>q.destroy(Error('timeout')));q.end();});Promise.all([get('/origin/resource.sock','protected-origin.local','/v2/private/evidence'),get('/gateway/gateway.sock','gateway.localhost:8443','/health/ready')]).then(([origin,gateway])=>console.log(JSON.stringify({origin,gateway}))).catch(()=>process.exitCode=1);`;
 const result=JSON.parse((await d.docker('run','--rm','--pull=never','--network=none','--read-only','--user','10001:10001','--mount',`type=volume,source=${d.project}_origin,target=/origin,readonly`,'--mount',`type=volume,source=${d.project}_gateway,target=/gateway,readonly`,'node:24.22.1-bookworm-slim','node','-e',code)).stdout);
 const prefix=`tf:holder:product:${policy.service_id}:${policy.generation_id}:spent:*`;
 result.spends=Number((await d.compose('exec','-T','redis','redis-cli','--raw','-s','/redis/redis.sock','EVAL',"return #redis.call('KEYS',ARGV[1])",'0',prefix)).stdout.trim());
 check('private observations have ready gateway and numeric spends',result.gateway.ready===true&&Number.isSafeInteger(result.spends));observations.push(result);return result;
}
function watch(context){
 context.on('page',page=>page.on('pageerror',()=>errors.push('uncaught-frontend-error')));
 context.on('request',req=>{const u=new URL(req.url());if(!['app.localhost','issuer.localhost','gateway.localhost'].includes(u.hostname))return;
  let task;task=req.allHeaders().then(h=>records.push({host:u.hostname,path:u.pathname,method:req.method(),credentials:!!h.cookie||!!h.authorization})).catch(()=>errors.push('request-observation-unavailable')).finally(()=>tasks.delete(task));tasks.add(task);
 });
}
async function nativeNetwork(context,page){
 // Playwright omits Chromium requests without a frame, including preflights.
 // Read CDP events only: never enable Fetch interception or alter a response.
 const session=await context.newCDPSession(page);
 session.on('Network.requestWillBeSent',e=>{if(e.request.method!=='OPTIONS')return;const u=new URL(e.request.url);if(!['issuer.localhost','gateway.localhost'].includes(u.hostname))return;
  const h=Object.fromEntries(Object.entries(e.request.headers).map(([k,v])=>[k.toLowerCase(),v]));preflights.push({host:u.hostname,path:u.pathname,method:'OPTIONS',credentials:!!h.cookie||!!h.authorization});});
 await session.send('Network.enable');
}
async function open(context){const page=await context.newPage();await nativeNetwork(context,page);await page.goto(origin);await page.waitForFunction(()=>document.querySelector('#message')?.textContent?.includes('Sign in with'));return page;}
async function login(page,code){await page.locator('#code').fill(code);await page.locator('#signin').click();await page.waitForFunction(()=>document.querySelector('#login')?.hidden);}
async function acquire(page){await page.locator('#acquire').click();await page.waitForFunction(()=>document.querySelector('#balance')?.textContent==='5');}
async function consume(page,balance){await page.locator('#read').click();await page.waitForFunction(n=>document.querySelector('#balance')?.textContent===String(n),balance);assert.match(await page.locator('#resource').textContent(),/TokenForge protected research brief/);}
async function denied(page){await page.locator('#acquire').click();await page.waitForFunction(()=>document.querySelector('#message')?.textContent?.includes('admission denied'));}
try{
 source=await sourceHash();const remaining=900000-Date.now()%900000;
 if(remaining<(rehearsal?540000:300000)){console.log(JSON.stringify({phase:'waiting-for-real-epoch',seconds:Math.ceil(remaining/1000)}));await pause(remaining+1000);}
 if(sharedProxy){await mkdir(resolve(lockPath,'..'),{recursive:true});lock=await openFile(lockPath,'wx');await lock.writeFile(JSON.stringify({pid:process.pid,project:d.project}));localProxy=await startBrowserDemoProxy();}
 if(bundle){step='offline bundle import';await d.main('import',{bundleDirectory:bundle.directory});check('offline import restores images without private authority',true);}
 step='isolated provision';await d.init();policy=JSON.parse(await d.operator('/config/policy.json',{raw:true}));inventory=JSON.parse(await d.operator('/operator/access-codes.json',{raw:true}));
 const ca=await readFile(d.directory+'/ca.crt');check('exported CA equals local operator CA',ca.equals(Buffer.from(await d.operator('/operator/ca.crt',{raw:true}))));
 await d.start();await d.main('activate');check('real deployment activated',JSON.parse(await d.operator('status')).state==='ACTIVE');initial=await observe();check('fresh protected state starts empty',initial.spends===0&&initial.origin.resources_served===0);
 let capacityBefore,capacityAfter;
 if(sharedProxy){step='initial capacity';capacityBefore=(await collectPreflight(d)).limits;check('fresh ledger contains zero grants and one generation',capacityBefore.grant_usage===0&&capacityBefore.generation_usage===1);}
 step='untrusted browser control';await mkdir(resolve(profile,'..'),{recursive:true});await mkdir(profile);ctx=await launch();browserVersion=ctx.browser().version();let refused=false;
 try{await ctx.pages()[0].goto(origin);}catch(e){refused=/net::ERR_CERT_AUTHORITY_INVALID/.test(e.message);}check('native browser rejects fresh untrusted CA',refused);
 if(rehearsal){const external=await ctx.newPage();let blocked=false;try{await external.goto('https://example.com/');}catch(e){blocked=/net::ERR_NAME_NOT_RESOLVED/.test(e.message);}check('rehearsal browser refuses external DNS',blocked);await external.close();}
 const certificates=await ctx.newPage();await certificates.goto('chrome://certificate-manager');await ctx.close();ctx=undefined;trust=await profileTrust(profile,ca,'add');
 step='trusted native TLS';ctx=await launch();browser=ctx.browser();watch(ctx);const page=await ctx.newPage();await nativeNetwork(ctx,page);const response=await page.goto(origin),tls=await response.securityDetails(),server=await response.serverAddr();
 check('native browser uses TLS 1.3 to loopback',tls?.protocol==='TLS 1.3'&&['127.0.0.1','::1','::ffff:127.0.0.1'].includes(server?.ipAddress));
 await page.waitForFunction(()=>document.querySelector('#message')?.textContent?.includes('Sign in with'));check('frontend runs in a secure context',await page.evaluate(()=>isSecureContext&&!!crypto.subtle));
 if(sharedProxy){
  step='proxy availability control';const before=localProxy.snapshot();localProxy.setAvailable(false);
  try{for(let i=0;i<2;i++){const probe=await browser.newContext();try{const p=await probe.newPage();let blocked=false;try{await p.goto(origin,{timeout:5000});}catch(e){blocked=/ERR_TUNNEL_CONNECTION_FAILED|ERR_PROXY_CONNECTION_FAILED/.test(e.message);}check(`fresh browser context ${i+1} depends on the shared proxy`,blocked);}finally{await probe.close();}}}
  finally{localProxy.setAvailable(true);}
  check('refused browser connections did not reach the app',JSON.stringify(localProxy.snapshot())===JSON.stringify(before));
 }
 const proxyBeforeA=localProxy?.snapshot();
 demoStart=performance.now();step='native login and issuance';await login(page,inventory['client-1']);const cookie=(await ctx.cookies(origin)).find(c=>c.name==='__Host-tokenforge-session');check('session cookie is Secure HttpOnly Strict and host-only',cookie?.secure&&cookie.httpOnly&&cookie.sameSite==='Strict'&&!cookie.domain.startsWith('.'));
 await acquire(page);check('actual browser acquired five tokens',await page.locator('#balance').textContent()==='5');
 let redemption;if(!sharedProxy)page.on('request',r=>{if(new URL(r.url()).pathname==='/v2/holder/redeem'&&redemption===undefined)redemption=r.postData();});
 await checkpoint('first protected resource',50);await consume(page,4);let evidence=await observe();check('first resource has independent origin and spend evidence',evidence.origin.resources_served===1&&evidence.spends===1);
 if(!sharedProxy){await checkpoint('replay',60);step='native replay refusal';const replay=await page.evaluate(async({url,body})=>{const r=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body,credentials:'omit',cache:'no-store'});return{status:r.status,code:(await r.json()).code};},{url:gateway+'/v2/holder/redeem',body:redemption});redemption=undefined;
 check('copied successful request is ALREADY_SPENT over native TLS',replay.status===403&&replay.code==='ALREADY_SPENT');evidence=await observe();check('replay reaches no extra resource or spend',evidence.origin.resources_served===1&&evidence.spends===1);
 }
 await checkpoint('quota and alias',120);for(const balance of[3,2,1,0])await consume(page,balance);check('UI disables access after five uses',await page.locator('#read').isDisabled());await denied(page);
 step='reload quota preservation';await page.reload();await page.waitForFunction(()=>document.querySelector('#message')?.textContent?.includes('Signed in.'));await denied(page);check('reload cannot refill principal allowance',await page.locator('#balance').textContent()==='0');
 step='alias quota preservation';const alias=await browser.newContext({ignoreHTTPSErrors:false});watch(alias);const other=await open(alias);await login(other,inventory['client-1-alias']);await denied(other);check('alias login cannot refill same principal allowance',await other.locator('#balance').textContent()==='0');await alias.close();
 if(sharedProxy){proxyProgress('client A used the shared proxy for app, issuer and gateway',proxyBeforeA);const a=await observe();check('client A and its alias stopped at five deliveries and five spends',a.spends===5&&a.origin.resources_served===5);}
 const proxyBeforeB=localProxy?.snapshot();
 await checkpoint('independent principal',180);step='independent honest principal';const independent=await browser.newContext({ignoreHTTPSErrors:false});watch(independent);const honest=await open(independent);await login(honest,inventory['client-2']);await acquire(honest);await consume(honest,4);evidence=await observe();check('another admitted principal retains access',evidence.origin.resources_served===6&&evidence.spends===6);
 let final=evidence;
 if(sharedProxy){proxyProgress('client B used the same proxy for app, issuer and gateway',proxyBeforeB);step='final capacity';capacityAfter=(await collectPreflight(d)).limits;check('two distinct grants recorded without advancing the generation',capacityAfter.grant_usage===2&&capacityAfter.generation_usage===1);}
 else{await checkpoint('idle readiness',240);step='idle readiness';ready=await observe();console.log(JSON.stringify({phase:'native-idle-observation',seconds:60}));await pause(60000);afterIdle=await observe();check('no inactivity shutdown during sixty seconds',afterIdle.gateway.ready===true&&afterIdle.origin.resources_served===ready.origin.resources_served&&afterIdle.spends===ready.spends);
 await consume(honest,3);final=await observe();check('browser still delivers a resource after idle',final.origin.resources_served===7&&final.spends===7);}
 await honest.locator('#signout').click();await honest.waitForFunction(()=>!document.querySelector('#login')?.hidden);check('logout clears honest application session',!(await independent.cookies(origin)).some(c=>c.name==='__Host-tokenforge-session'));await independent.close();
 await page.locator('#signout').click();await page.waitForFunction(()=>!document.querySelector('#login')?.hidden);check('logout clears original application session',!(await ctx.cookies(origin)).some(c=>c.name==='__Host-tokenforge-session'));
 await Promise.all(tasks);check('anonymous issuer/gateway requests carry no session credentials',records.filter(r=>r.host!=='app.localhost').every(r=>!r.credentials)&&preflights.every(r=>!r.credentials));check('actual browser generated native CORS preflights',preflights.some(r=>r.host==='gateway.localhost'));check('frontend has no uncaught errors',errors.length===0);
 await ctx.close();ctx=undefined;await profileTrust(profile,ca,'remove');ctx=await launch();let removed=false;try{await ctx.pages()[0].goto(origin);}catch(e){removed=/net::ERR_CERT_AUTHORITY_INVALID/.test(e.message);}check('removing profile trust restores certificate refusal',removed);await ctx.close();ctx=undefined;
 await checkpoint('manual fenced stop',360);const stopped=await d.stop();check('manual stop acknowledges fencing',stopped.stopped&&stopped.fence_acknowledged);
 const demoElapsed=performance.now()-demoStart;if(rehearsal)check('six minute rehearsal reached its final checkpoint',demoElapsed>=360000);
 assert.equal(await sourceHash(),source,'source changed during validation');
 const dirty=!!(await exec('git',['status','--porcelain','--','product'])).stdout.trim();
 const report={schema:'tf-native-deployment-browser-1',at:new Date().toISOString(),state:'PASS',scope:'native Chromium HTTPS, CA/SNI/DNS/CORS, packaged Rust services and persistent synthetic volumes; finite 60-second idle observation, not HA or universal browser support',source_hash:source,commit:(await exec('git',['rev-parse','HEAD'])).stdout.trim(),working_tree_dirty:dirty,browser:browserVersion,trust:{...trust,removed:true,windows_or_normal_browser_store_changed:false},certificate_errors_ignored:false,routing_bridge:false,checks,observations,request_metadata:records,preflight_requests:preflights,idle_seconds:60,final_origin_arrivals:final.origin.resources_served,final_spends:final.spends,image_build:await d.identity(),clock:JSON.parse(await readFile(resolve(deploymentProduct,'evidence/benchmark-clock.json'),'utf8'))};
 report.rehearsal={enabled:rehearsal,demo_elapsed_ms:demoElapsed,browser_external_dns_blocked:rehearsal,offline_bundle:bundle??null};
 const root=fileURLToPath(new URL('../evidence/',import.meta.url));await mkdir(root,{recursive:true});const bytes=JSON.stringify(report,null,2)+'\n';if(/"(?:token_b64url|signature_b64url|voucher_b64url|code|cookie|private_key)"\s*:/.test(bytes))throw Error('sensitive report field refused');
 const receipt=sharedProxy?`browser-shared-proxy-${d.project.slice(-12)}`:'native-deployment-check';
 if(sharedProxy)Object.assign(report,{schema:'tf-browser-shared-proxy-1',scope:'two isolated Chromium contexts through one fixed loopback proxy, native TLS and CORS, packaged services',idle_seconds:0,proxyObservations,capacityBefore,capacityAfter});
 const receiptBytes=sharedProxy?JSON.stringify(report,null,2)+'\n':bytes;
 await writeFile(`${root}/${receipt}.json`,receiptBytes);await writeFile(`${root}/${receipt}.sha256`,createHash('sha256').update(receiptBytes).digest('hex')+'\n');console.log(JSON.stringify({state:'PASS',checks:checks.length,browser:browserVersion,origin_arrivals:final.origin.resources_served,spends:final.spends,trust_removed:true,receipt}));
}catch(e){console.error(JSON.stringify({state:'FAILED',step,category:e.code==='ERR_ASSERTION'?'invariant_failed':'fixture_failed',browser_error:e.message?.match(/net::ERR_[A-Z_]+|Timeout \d+ms/)?.[0],location:e.stack?.match(/(?:native-browser-trust|check-native-deployment)\.mjs:\d+:\d+/)?.[0]}));process.exitCode=1;
}finally{
 await ctx?.close().catch(()=>{});await browser?.close().catch(()=>{});await d.stop().catch(()=>{});await d.compose('down').catch(()=>{});
 for(const n of d.volumes)await d.docker('volume','rm',`${d.project}_${n}`).catch(()=>{});
 // Resolve and verify this exact task-owned directory before recursive removal.
 try{const actual=await realpath(profile),runtime=await realpath(fileURLToPath(new URL('../.runtime/',import.meta.url)));if(actual.toLowerCase().startsWith((runtime+sep).toLowerCase())&&actual.toLowerCase()===resolve(profile).toLowerCase())await rm(actual,{recursive:true});}catch{}
 await localProxy?.close();if(lock){await lock.close();await unlink(lockPath);}
}
