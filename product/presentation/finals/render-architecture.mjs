// Renders the clean public TokenForge single-host architecture & trust boundary PNG
// using Playwright Chromium at 2x scale for crisp slide embedding.
import {createRequire} from 'node:module';
import {existsSync} from 'node:fs';
import {mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {dirname, resolve} from 'node:path';

const require = createRequire(new URL('../../web/package.json', import.meta.url));
const {chromium} = require('playwright-core');
const outDir = dirname(fileURLToPath(import.meta.url));
const outPng = resolve(outDir, 'architecture-trust-boundary.png');

const executablePath = [
  process.env.TOKENFORGE_BROWSER_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
].find(p => p && existsSync(p));
if (!executablePath) throw Error('installed Chromium required');

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}body{margin:0;width:1360px;height:640px;background:#071423;color:#edf6ff;font:17px "Segoe UI",Arial;padding:16px 20px}h1{font-size:28px;margin:0 0 8px}p{margin:6px 0;color:#b4cae0;line-height:1.3}.top{padding:12px;border:1px solid #436981;border-radius:10px;text-align:center;margin:12px 0 20px;background:#10243b}.flow{display:grid;grid-template-columns:1fr 32px .9fr 32px .9fr 32px 1.05fr 32px 1.35fr;align-items:stretch}.box{border:2px solid #365b7d;border-radius:12px;padding:14px;background:#10243b;min-height:150px}.box b{display:block;font-size:20px;color:#67e4ce;margin-bottom:10px}.arrow{display:flex;align-items:center;justify-content:center;text-align:center;color:#67e4ce;font-size:28px}.gate{border:1px solid #67e4ce;border-radius:6px;padding:8px;margin:6px 0}.deps{display:grid;grid-template-columns:360px 1fr 300px;gap:28px;margin-top:18px}.deps .box{min-height:150px}.private{border:1px solid #c9a66a;margin:16px 0 10px;padding:10px;background:#26251f;border-radius:10px;text-align:center;color:#f6d092}.note{font-size:15px;color:#aac5df}
</style></head><body><h1>Five clients. One shared exit. Separate Rust services.</h1><p>Every named role below is a separate container. One host, private sockets for backend routes.</p>
<div class="top"><strong>Single loopback control window</strong> &rarr; fixed commands to existing client wallets &rarr; no Docker access inside clients</div>
<div class="flow"><div class="box"><b>Clients A-E</b>Five containers<br>TypeScript SDK<br>One private network each</div><div class="arrow">&rarr;</div><div class="box"><b>Shared proxy</b>CONNECT relay<br>One common exit<br>No TLS decryption</div><div class="arrow">&rarr;</div><div class="box"><b>TLS ingress</b>Nginx router<br>Verified TLS 1.3<br>Sees inner HTTP</div><div class="arrow">&rarr;</div><div class="box"><b>Rust gateways</b><div class="gate">Gateway A</div><div class="gate">Gateway B</div></div><div class="arrow">&rarr;</div><div class="box"><b>Protected resource</b>Separate Rust service<br>No public network route<br>Independent arrival counts</div></div>
<div class="deps"><div class="box"><b>Rust app / admission</b>Ingress routes login here.<br>Stable principal + CSRF.<br>Private grant registration &rarr; issuer.</div><div class="box"><b>Rust issuer &rarr; separate issuer Redis</b>Separate signer and issuer-store containers.<br>Blinded issuance, window quota, exact retained-response retry.<br>No issuer key or ledger mount in either gateway.</div><div class="box"><b>Shared replay Redis</b>A and B use one replay namespace.<br>Atomic spend + member leases.<br>Resource content never passes through Redis.</div></div>
<div class="private"><strong>Private lifecycle coordinator</strong> &rarr; fixed A/B membership &rarr; bounded leases &rarr; explicit activation and fencing &rarr; issuer continuity</div>
<p class="note">Browser controls five Node SDK actors. Gateway A/B containers are not an HA claim. Issuer, admission, resource and coordinator are also distinct containers; some reuse one image.</p></body></html>`;

await mkdir(outDir, {recursive: true});
const browser = await chromium.launch({executablePath, headless: true});
try {
  const page = await browser.newPage({viewport: {width: 1360, height: 640}, deviceScaleFactor: 2});
  await page.setContent(html, {waitUntil: 'load'});
  await page.screenshot({path: outPng, type: 'png'});
  console.log('WROTE', outPng);
} finally {
  await browser.close();
}
