// Controlled browser routing -> actual Rust edge/app, issuer, gateway and Redis.
// HTTPS URLs are fulfilled through this private bridge: deployed TLS is NOT tested.
import assert from 'node:assert/strict';import {spawn,execFile} from 'node:child_process';import{promisify}from'node:util';
import{randomBytes,createHash}from'node:crypto';import{createRequire}from'node:module';import{createInterface}from'node:readline';
import{existsSync}from'node:fs';import{fileURLToPath}from'node:url';
const require=createRequire(new URL('../web/package.json',import.meta.url)),{chromium}=require('playwright-core');
const context=process.platform==='win32'?['--context','desktop-linux']:[],exec=promisify(execFile);
const prefix=`tokenforge-part7-${randomBytes(8).toString('hex')}`,volume=prefix+'-state',names=[];
const docker=(...args)=>exec('docker',[...context,...args],{timeout:30000,maxBuffer:65536});
const image='redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe';
let browser,bridge,redisProcess,pending,failed,activePage,chain=Promise.resolve(),checks=0,step='startup';
const check=(name,condition)=>{step=name;assert.ok(condition,name);checks++;};
const hash=text=>createHash('sha256').update(text).digest('hex');
async function start(){
  await docker('volume','create',volume);names.push(prefix+'-redis');
  redisProcess=spawn('docker',[...context,'run','--rm','--name',names[0],'--pull=never','--network=none','--read-only','--user','0',
    '--tmpfs','/tmp:rw,size=32m','--mount',`type=volume,source=${volume},target=/redis`,'--entrypoint','sh',image,'-euc',
    'chmod 700 /redis; exec redis-server --port 0 --unixsocket /redis/redis.sock --unixsocketperm 600 --save "" --appendonly no --maxmemory 33554432 --maxmemory-policy noeviction --loglevel notice'],{stdio:['ignore','pipe','pipe']});
  redisProcess.stderr.resume();await new Promise((resolve,reject)=>{let log='';const timer=setTimeout(()=>reject(new Error('Redis readiness timeout')),30000);
    redisProcess.on('error',reject);redisProcess.once('exit',()=>{clearTimeout(timer);reject(new Error('Redis exited'));});
    redisProcess.stdout.on('data',chunk=>{log=(log+chunk).slice(-8192);if(log.includes('Ready to accept connections')){clearTimeout(timer);resolve();}});});
  names.push(prefix+'-browser');bridge=spawn('docker',[...context,'run','--rm','-i','--name',names[1],'--pull=never','--network=none','--read-only',
    '--tmpfs','/tmp:rw,size=256m','--mount',`type=bind,source=${fileURLToPath(new URL('../rust',import.meta.url))},target=/workspace,readonly`,
    '--mount',`type=bind,source=${fileURLToPath(new URL('../web/dist',import.meta.url))},target=/assets,readonly`,
    '--mount',`type=volume,source=${volume},target=/redis`,'--env','TOKENFORGE_TEST_REDIS_SOCKET=/redis/redis.sock',
    'tokenforge-product-toolchain:rust-1.89.0','/workspace/target/debug/examples/browser-harness'],{stdio:['pipe','pipe','pipe']});
  const fail=()=>{failed=true;if(pending){clearTimeout(pending.timer);pending.reject(new Error('private browser bridge failed'));pending=undefined;}};
  bridge.stderr.resume();bridge.on('error',fail);bridge.stdin.on('error',fail);bridge.on('exit',fail);
  createInterface({input:bridge.stdout}).on('line',line=>{if(!pending)return;const active=pending;pending=undefined;clearTimeout(active.timer);
    try{active.resolve(JSON.parse(line));}catch{active.reject(new Error('invalid private bridge reply'));}});
}
function call(input){const next=chain.then(()=>{if(failed)throw new Error('private bridge closed');return new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(new Error('private bridge timeout')),60000);pending={resolve,reject,timer};bridge.stdin.write(JSON.stringify(input)+'\n');});});chain=next.catch(()=>{});return next;}
function responseHeaders(raw){return Object.fromEntries(raw.split('\r\n').slice(1).filter(Boolean).map(line=>{const i=line.indexOf(':');return[line.slice(0,i).toLowerCase(),line.slice(i+1).trim()];}));}
const records=[],publicKeys=new Set(),errors=[];let dropAdmission=true,dropIssuance=true,dropResource=false,lastDescriptor,logoutFault;
try{
  await start();const seed=await call({op:'bootstrap'}),appOrigin=seed.app_origin,allowed=new Set([appOrigin,seed.policy.issuer_origin,seed.policy.gateway_origin]);
  const executablePath=[process.env.TOKENFORGE_BROWSER_PATH,'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe','C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find(p=>p&&existsSync(p));
  browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{})});
  async function newContext(){const ctx=await browser.newContext();
    await ctx.addInitScript(()=>{globalThis.__tfKeyModes=[];const original=crypto.subtle.generateKey.bind(crypto.subtle);
      crypto.subtle.generateKey=async(...args)=>{const result=await original(...args);if(args[0]?.name==='ECDSA')globalThis.__tfKeyModes.push(result.privateKey.extractable);return result;};});
    await ctx.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());if(!allowed.has(url.origin))return route.abort();
      // Test-only HTTP refusals before revocation; production routes are unchanged.
      if(url.pathname==='/app/logout'&&(logoutFault===403||logoutFault===500))
        return route.fulfill({status:logoutFault,contentType:'application/json',body:'{}'});
      const headers=await req.allHeaders(),body=req.postData()??'';
      const forwarded=Object.entries(headers).filter(([k])=>['origin','cookie','authorization','x-tokenforge-csrf','access-control-request-method','access-control-request-headers'].includes(k))
        .map(([k,v])=>`${k}: ${v}\r\n`).join('');
      const result=await call({op:'edge',host:url.host,path:url.pathname+url.search,method:req.method(),headers:forwarded,body});
      records.push({origin:url.origin,path:url.pathname,method:req.method(),bodyHash:hash(body),credential:!!headers.cookie||!!headers.authorization,status:result.status});
      // Lose a real Rust logout response after the session was actually revoked.
      if(url.pathname==='/app/logout'&&logoutFault==='after'&&result.status===200){logoutFault=undefined;return route.abort('failed');}
      if(url.pathname==='/app/admit'&&req.method()==='POST')lastDescriptor=JSON.parse(body);
      if(url.pathname==='/v2/holder/prepare'&&req.method()==='POST')publicKeys.add(hash(JSON.parse(body).holder_key_spki_b64url));
      if(result.status===200&&((dropAdmission&&url.pathname==='/app/admit')||(dropIssuance&&url.pathname==='/v2/holder/issue')||(dropResource&&url.pathname==='/v2/holder/redeem'))){
        if(url.pathname==='/app/admit')dropAdmission=false;if(url.pathname==='/v2/holder/issue')dropIssuance=false;if(url.pathname==='/v2/holder/redeem')dropResource=false;
        return route.abort('failed');
      }
      await route.fulfill({status:result.status,headers:responseHeaders(result.headers),body:result.body});
    });return ctx;
  }
  const ctx=await newContext(),page=await ctx.newPage();activePage=page;page.on('pageerror',error=>errors.push(error.message));
  step='initial page';await page.goto(appOrigin);await page.waitForFunction(()=>document.querySelector('#message')?.textContent?.includes('Sign in with'));
  check('real frontend initializes in a secure browser context',await page.evaluate(()=>isSecureContext));
  await page.locator('#code').fill(seed.code);await page.locator('#signin').click();await page.waitForFunction(()=>document.querySelector('#login')?.hidden);
  const cookies=await ctx.cookies(appOrigin),session=cookies.find(c=>c.name==='__Host-tokenforge-session');
  check('session cookie is host-only Secure HttpOnly Strict',!!session&&session.secure&&session.httpOnly&&session.sameSite==='Strict'&&!session.domain.startsWith('.'));
  step='lost admission ACK';await page.locator('#acquire').click();await page.waitForFunction(()=>document.querySelector('#state')?.textContent==='issuance retry available');
  check('lost registration ACK retains retryable acquisition',!dropAdmission);
  step='lost issuer response';await page.locator('#retry').click();await page.waitForFunction(()=>document.querySelector('#state')?.textContent==='issuance retry available');
  check('lost signed batch retains retryable acquisition',!dropIssuance);
  step='same-envelope recovery';await page.locator('#retry').click();await page.waitForFunction(()=>document.querySelector('#balance')?.textContent==='5');
  const admissions=records.filter(r=>r.path==='/app/admit'&&r.method==='POST'),issues=records.filter(r=>r.path==='/v2/holder/issue'&&r.method==='POST');
  check('admission retry keeps exact descriptor',admissions.length===2&&admissions[0].bodyHash===admissions[1].bodyHash);
  check('issuance retry keeps exact voucher/batch/envelope',issues.length===2&&issues[0].bodyHash===issues[1].bodyHash);
  check('retries did not generate replacement holder keys',publicKeys.size===5);
  const keyModes=await page.evaluate(()=>globalThis.__tfKeyModes);
  check('browser private keys are nonextractable',keyModes.length===5&&keyModes.every(v=>v===false));
  check('anonymous routes receive no session credentials',records.filter(r=>r.origin!==appOrigin).every(r=>!r.credential));
  // Browser request fulfillment bypasses native preflight traffic. Test the
  // actual Rust policy directly; do not infer deployed CORS from this bridge.
  const preflight=await call({op:'edge',host:new URL(seed.policy.gateway_origin).host,path:'/v2/holder/redeem',method:'OPTIONS',
    headers:`Origin: ${appOrigin}\r\nAccess-Control-Request-Method: POST\r\nAccess-Control-Request-Headers: content-type\r\n`});
  const cors=responseHeaders(preflight.headers);
  check('Rust preflight policy is exact and credential-free',preflight.status===204&&cors['access-control-allow-origin']===appOrigin&&!cors['access-control-allow-credentials']);
  const foreign=await call({op:'edge',host:new URL(seed.policy.gateway_origin).host,path:'/v2/holder/redeem',method:'OPTIONS',
    headers:'Origin: https://evil.example\r\nAccess-Control-Request-Method: POST\r\nAccess-Control-Request-Headers: content-type\r\n'});
  check('foreign preflight is refused',foreign.status===403&&!responseHeaders(foreign.headers)['access-control-allow-origin']);
  step='first resource';await page.locator('#read').click();await page.waitForFunction(()=>document.querySelector('#balance')?.textContent==='4'||document.querySelector('#state')?.textContent==='refused');
  check('first resource operation completed',(await page.locator('#balance').textContent())==='4');
  check('real Rust protected resource is rendered',(await page.locator('#resource').textContent())==='TokenForge protected research brief');
  await page.screenshot({path:fileURLToPath(new URL('../../../part7-browser.png',import.meta.url)),fullPage:true});
  const before=records.filter(r=>r.path==='/v2/holder/redeem'&&r.method==='POST').length;
  dropResource=true;step='resource response loss';await page.locator('#read').click();await page.waitForFunction(()=>document.querySelector('#state')?.textContent==='resource outcome uncertain');
  check('uncertain resource attempt discards that wallet entry',(await page.locator('#balance').textContent())==='3');
  check('redemption is never automatically retried',records.filter(r=>r.path==='/v2/holder/redeem'&&r.method==='POST').length===before+1);
  step='next wallet token';await page.locator('#read').click();await page.waitForFunction(()=>document.querySelector('#balance')?.textContent==='2');
  let evidence=JSON.parse((await call({op:'observations'})).body);
  check('independent origin counts all three actual requests',evidence.resources_served===3&&evidence.admission_requests===2);
  check('protected origin is not a public route',(await call({op:'edge',host:'app.example',path:'/v2/private/resource'})).status===403);
  check('cross-origin login is refused',(await call({op:'edge',host:'app.example',path:'/app/login',method:'POST',headers:'Origin: https://evil.example\r\n',body:JSON.stringify({code:'00'.repeat(32)})})).status===403);
  const badCsrf=await page.evaluate(async()=>{const r=await fetch('/app/logout',{method:'POST',headers:{'content-type':'application/json','x-tokenforge-csrf':'00'.repeat(32)},body:'{}'});return r.status;});
  check('authenticated CSRF failure is refused',badCsrf===403);
  const injected=await page.evaluate(async descriptor=>{const session=await(await fetch('/app/session')).json();
    const value={...descriptor,admission_principal:'ff'.repeat(16)};
    const response=await fetch('/app/admit',{method:'POST',headers:{'content-type':'application/json','x-tokenforge-csrf':session.csrf},body:JSON.stringify(value,Object.keys(value).sort())});return response.status;},lastDescriptor);
  check('browser cannot assert its own admission principal',injected===400);
  step='reload wallet loss';await page.reload();await page.waitForFunction(()=>document.querySelector('#login')?.hidden);
  check('reload loses wallet without losing app authentication',(await page.locator('#balance').textContent())==='0');
  await page.locator('#acquire').click();await page.waitForFunction(()=>document.querySelector('#state')?.textContent==='refused');
  check('reload does not refill the principal quota',(await page.locator('#balance').textContent())==='0');
  const second=await newContext(),other=await second.newPage();step='alias account';await other.goto(appOrigin);await other.waitForFunction(()=>document.querySelector('#message')?.textContent?.includes('Sign in with'));
  await other.locator('#code').fill(seed.alias);await other.locator('#signin').click();await other.waitForFunction(()=>document.querySelector('#login')?.hidden);
  await other.locator('#acquire').click();await other.waitForFunction(()=>document.querySelector('#state')?.textContent==='refused');
  check('another profile and alias code cannot refill quota',(await other.locator('#balance').textContent())==='0');
  evidence=JSON.parse((await call({op:'observations'})).body);check('refused new allowances never reach protected resource',evidence.resources_served===3);
  const third=await newContext(),honest=await third.newPage();step='independent admitted principal';await honest.goto(appOrigin);await honest.waitForFunction(()=>document.querySelector('#message')?.textContent?.includes('Sign in with'));
  await honest.locator('#code').fill(seed.other_code);await honest.locator('#signin').click();await honest.waitForFunction(()=>document.querySelector('#login')?.hidden);
  await honest.locator('#acquire').click();await honest.waitForFunction(()=>document.querySelector('#balance')?.textContent==='5');
  check('another admitted principal keeps its own allowance',(await honest.locator('#balance').textContent())==='5');
  await honest.locator('#read').click();await honest.waitForFunction(()=>document.querySelector('#balance')?.textContent==='4');
  evidence=JSON.parse((await call({op:'observations'})).body);check('honest principal receives its protected resource',evidence.resources_served===4);
  for(const status of [403,500]){
    logoutFault=status;step=`logout HTTP ${status}`;
    await honest.locator('#signout').click();await honest.waitForFunction(()=>document.querySelector('#message')?.textContent?.startsWith('Sign out was not confirmed'));
    check(`logout ${status} preserves the wallet and sign-in state`,(await honest.locator('#balance').textContent())==='4'&&await honest.locator('#login').evaluate(el=>el.hidden));
    check(`logout ${status} leaves actual Rust session usable`,await honest.evaluate(async()=>(await fetch('/app/session',{credentials:'same-origin'})).ok));
  }
  logoutFault='after';step='lost logout response after real revocation';
  await honest.locator('#signout').click();await honest.waitForFunction(()=>document.querySelector('#message')?.textContent?.startsWith('Sign out unconfirmed'));
  check('lost logout response preserves wallet without claiming success',(await honest.locator('#balance').textContent())==='4'&&await honest.locator('#login').evaluate(el=>el.hidden));
  check('lost logout response follows real Rust session revocation',await honest.evaluate(async()=>(await fetch('/app/session',{credentials:'same-origin'})).status===401));
  await honest.reload();await honest.waitForFunction(()=>document.querySelector('#message')?.textContent?.includes('Sign in with'));
  check('reload resolves lost logout response to actual signed-out session',(await honest.locator('#balance').textContent())==='0');
  // Use the alias profile for ordinary acknowledged logout, then sign in again.
  step='acknowledged logout';await other.locator('#signout').click();await other.waitForFunction(()=>!document.querySelector('#login')?.hidden);
  check('sign out clears the application session cookie',!(await second.cookies(appOrigin)).some(c=>c.name==='__Host-tokenforge-session'));
  check('acknowledged logout shows signed-out state',(await other.locator('#state').textContent())==='Signed out');
  await other.locator('#code').fill(seed.alias);await other.locator('#signin').click();await other.waitForFunction(()=>document.querySelector('#login')?.hidden);
  await other.locator('#acquire').click();await other.waitForFunction(()=>document.querySelector('#state')?.textContent==='refused');
  check('sign-in after acknowledged logout does not refill quota',(await other.locator('#balance').textContent())==='0');
  evidence=JSON.parse((await call({op:'observations'})).body);check('logout failure checks never deliver another resource',evidence.resources_served===4);
  check('frontend has no uncaught JavaScript errors',errors.length===0);
  console.log(JSON.stringify({suite:'actual-browser-sdk-rust-application',checks,passed:true,browser:browser.version(),originArrivals:evidence.resources_served,
    scope:'browser routing bridge to actual Rust app/issuer/gateway and Redis; deployed TLS/certificate/DNS behavior not tested'}));
}catch(error){console.error(`Browser journey failed at ${step}; ${String(error.message).replace(/[0-9a-f]{64}/g,'[redacted]').slice(0,350)}`);
  if(activePage)console.error(JSON.stringify(await activePage.evaluate(()=>({state:document.querySelector('#state')?.textContent,balance:document.querySelector('#balance')?.textContent,message:document.querySelector('#message')?.textContent})).catch(()=>({}))));
  console.error(JSON.stringify({recent:records.slice(-6).map(({path,method,status})=>({path,method,status})),errors}));process.exitCode=1;}
finally{await browser?.close();if(bridge){bridge.stdin.end();if(bridge.exitCode===null)await Promise.race([new Promise(resolve=>bridge.once('exit',resolve)),new Promise(resolve=>setTimeout(resolve,5000))]);}
  for(const name of names.reverse())await docker('rm','-f',name).catch(()=>{});await docker('volume','rm',volume).catch(()=>{});
  redisProcess?.stdout.destroy();redisProcess?.stderr.destroy();}
