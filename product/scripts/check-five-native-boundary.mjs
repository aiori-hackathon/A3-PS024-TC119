// Extra native browser boundary check, through the SAME allowlisted proxy.
// The five main SDK actors remain separate; this is an explicitly additional probe.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {root} from './separated-runtime.mjs';
import {profileTrust} from './native-browser-trust.mjs';
export class NativeBoundaryProbe {
  constructor(chromium,executablePath){this.chromium=chromium;this.executablePath=executablePath;this.checks=[];this.trusted=false;this.context=null;}
  check(name,value){assert.ok(value,name);this.checks.push(name);}
  async launch(){return this.chromium.launchPersistentContext(this.profile,{executablePath:this.executablePath,headless:true,ignoreHTTPSErrors:false,
    proxy:{server:'http://127.0.0.1:'+this.port,bypass:'<-loopback>'},args:['--disable-background-networking','--disable-component-update','--no-first-run','--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1']});}
  async prepare(runtime){
    this.step='untrusted-browser-control';
    this.port=runtime.nativeProxyPort;this.ca=runtime.ca;
    this.profile=join(root,'product/.runtime','tokenforge-check-'+randomBytes(6).toString('hex'),'browser-profile');await mkdir(this.profile,{recursive:true});
    this.context=await this.launch();const page=await this.context.newPage();let refused=false;
    try{await page.goto('https://app.localhost:8443');}catch(error){this.navigation_error=/ERR_[A-Z_]+/.exec(error.message)?.[0]??'navigation-unavailable';refused=/ERR_CERT_AUTHORITY_INVALID/.test(error.message);}
    this.check('native Chrome refuses untrusted local CA',refused);
    this.step='certificate-profile-initialization';await page.close();
    const certificates=await this.context.newPage();await certificates.goto('chrome://certificate-manager');await this.context.close();this.context=null;
    this.step='certificate-profile-trust';
    await profileTrust(this.profile,this.ca,'add');this.trusted=true;
    this.step='trusted-browser-prelaunch';this.context=await this.launch();
  }
  async run(runtime){
    this.step='trusted-browser-boundary';
    assert.ok(this.context);const page=await this.context.newPage(),r=await page.goto('https://app.localhost:8443');
    this.check('native browser negotiates verified TLS 1.3',(await r.securityDetails()).protocol==='TLS 1.3');
    this.check('native secure WebCrypto context',await page.evaluate(()=>isSecureContext&&!!crypto.subtle));
    await page.waitForFunction(()=>document.getElementById('message')?.textContent.includes('Sign in with'));
    await page.locator('#code').fill(runtime.seed.codes[0]);await page.locator('#signin').click();await page.waitForFunction(()=>document.getElementById('login').hidden);
    const cookie=(await this.context.cookies()).find(c=>c.name==='__Host-tokenforge-session');
    this.check('native session cookie host-only Secure HttpOnly Strict',cookie?.secure&&cookie.httpOnly&&cookie.sameSite==='Strict'&&!cookie.domain.startsWith('.'));
    const good=await page.evaluate(async()=>{try{return (await fetch('https://gateway.localhost:8443/v2/holder/nonce',{method:'POST',headers:{'content-type':'application/json'},body:'{}',credentials:'omit'})).status;}catch{return 0;}});
    this.check('approved native CORS can read protocol refusal',good===400||good===422);
    const credentialed=await page.evaluate(async()=>{try{await fetch('https://gateway.localhost:8443/v2/holder/nonce',{method:'POST',headers:{'content-type':'application/json'},body:'{}',credentials:'include'});return false;}catch{return true;}});
    this.check('native credentialed cross-origin read blocked',credentialed);
    const resource=await page.evaluate(async()=> (await fetch('https://gateway.localhost:8443/v2/private/resource',{credentials:'omit',mode:'no-cors'})).type);
    this.check('private resource not readable through public gateway',resource==='opaque');
    await page.locator('#signout').click();await page.waitForFunction(()=>!document.getElementById('login').hidden&&document.getElementById('message').textContent.includes('Signed out'));
    this.check('native confirmed logout removes session',(await this.context.cookies()).every(c=>c.name!=='__Host-tokenforge-session'));
    await page.goto('about:blank');const wrong=await page.evaluate(async()=>{try{await fetch('https://gateway.localhost:8443/v2/holder/nonce',{method:'POST',headers:{'content-type':'application/json'},body:'{}',credentials:'omit'});return false;}catch{return true;}});
    this.check('unapproved native origin cannot read gateway',wrong);
    let external=false;try{await page.goto('https://example.invalid',{timeout:5000});}catch{external=true;}
    this.check('native external destination refused by fixed proxy',external);
    const observed=await runtime.observeNetwork();this.check('native boundary probes allocate and deliver nothing',observed.origin_arrivals===0&&observed.origin_served===0&&observed.spends===0);
    return {state:'PASS',checks:this.checks,trust_removed:false,certificate_errors_ignored:false,routing_bridge:false,
      scope:'extra native Chromium HTTPS/auth/CORS probe through same proxy using a temporary localhost-only port and proxy-ingress bridge; main five clients retain isolated internal networks; no native allowance issued'};
  }
  async close(){if(this.context){await this.context.close();this.context=null;}if(this.trusted){await profileTrust(this.profile,this.ca,'remove');this.trusted=false;}}
}
