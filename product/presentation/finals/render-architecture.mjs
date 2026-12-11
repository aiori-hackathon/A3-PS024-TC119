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
  *{box-sizing:border-box;margin:0;padding:0;font-family:'Segoe UI',Arial,sans-serif}
  body{width:1360px;height:760px;background:#071423;color:#eef6ff;padding:18px 22px;display:flex;flex-direction:column;gap:14px}
  .row{display:flex;align-items:stretch;gap:12px;width:100%}
  .box{border-radius:12px;padding:13px 15px;background:#10243b;border:2px solid #2c4f73;position:relative}
  .tag{display:inline-block;font-size:11.5px;font-weight:700;letter-spacing:0.05em;text-transform:uppercase;padding:3px 8px;border-radius:6px;margin-bottom:6px}
  .cyan{background:#123846;color:#5cddd6;border:1px solid #359792}
  .amber{background:#3c2c13;color:#ffc76b;border:1px solid #b58432}
  .emerald{background:#11392c;color:#72e6b1;border:1px solid #30996c}
  .slate{background:#1a2d45;color:#b8cde3;border:1px solid #496787}
  h3{font-size:18.5px;margin-bottom:5px;color:#ffffff}
  p{font-size:13.5px;line-height:1.38;color:#c7dbf0}
  .muted{font-size:12.5px;color:#93b0ce;margin-top:5px}
  code{font-family:Consolas,monospace;font-size:12px;color:#9ee8e4;background:#0d2238;padding:1px 4px;border-radius:4px}
  .col{display:flex;flex-direction:column;gap:12px}
  .arrow{display:flex;align-items:center;justify-content:center;color:#5cddd6;font-weight:700;font-size:13px;text-align:center;min-width:74px;flex-direction:column;gap:4px}
  .arrow .line{height:3px;width:54px;background:#5cddd6;position:relative;border-radius:2px}
  .arrow .line::after{content:'';position:absolute;right:-2px;top:-5px;border-left:10px solid #5cddd6;border-top:6px solid transparent;border-bottom:6px solid transparent}
  .managed{border-color:#ffc76b;background:#0d1f34;flex:1.45}
  .inner-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:8px}
  .inner{background:#152c47;border:1.5px solid #3c6088;border-radius:9px;padding:10px 12px}
  .bottom-grid{display:grid;grid-template-columns:1fr 1fr 1fr;gap:14px}
  .warn-note{font-size:13px;color:#ffd89b;background:#261d12;border:1px solid #7d5b28;border-radius:8px;padding:8px 14px;display:flex;justify-content:space-between;align-items:center}
</style></head><body>
  <div class="row" style="flex:1">
    <div class="box" style="width:235px;display:flex;flex-direction:column;justify-content:space-between">
      <div>
        <span class="tag cyan">Client Tab (Untrusted Host)</span>
        <h3>Chromium / TS SDK</h3>
        <p><strong>Tab RAM only:</strong> nonextractable P-256 keys, blinded requests, finalized 354B RSA-2048 tokens.</p>
        <p class="muted">Zero localStorage / IndexedDB. Reload clears wallet without quota reset.</p>
      </div>
      <div style="border-top:1px solid #2b4b6d;padding-top:10px">
        <p style="font-size:13px;color:#9edcf0"><strong>F03 Proxy Fixture (Node SDK):</strong><br>Fixed CONNECT proxy + TCP witness relay encrypted TLS only (no TLS decryption).</p>
      </div>
    </div>

    <div class="arrow">
      <span>HTTPS TLS 1.3</span>
      <div class="line"></div>
      <span style="font-size:12px;color:#93b0ce">127.0.0.1:8443<br>No keepalive</span>
    </div>

    <div class="box" style="width:215px;display:flex;flex-direction:column;justify-content:space-between">
      <div>
        <span class="tag amber">Public Edge Container</span>
        <h3>tls · Nginx 1.30.8</h3>
        <p>Terminates TLS 1.3; validates SNI &amp; Host (<code>app</code>, <code>issuer</code>, <code>gateway</code>).</p>
        <p class="muted"><strong>Sees decrypted HTTP</strong> in RAM (<code>access_log off</code>). Mounts <code>tls:ro</code> only, never issuer/holder keys.</p>
      </div>
      <div style="border-top:1px solid #2b4b6d;padding-top:8px">
        <p style="font-size:13px;color:#72e6b1">Only container with host port &amp; bridge network.</p>
      </div>
    </div>

    <div class="arrow">
      <span>Unix Socket</span>
      <div class="line"></div>
      <span style="font-size:12px;color:#93b0ce">/edge/app.sock<br>network: none</span>
    </div>

    <div class="box" style="width:240px;display:flex;flex-direction:column;justify-content:space-between">
      <div>
        <span class="tag amber">App + Protected Origin</span>
        <h3>app · example-app</h3>
        <p>Sessions (<code>__Host-</code> Strict cookie), CSRF, <code>/app/admit</code>, &amp; proxies anonymous <code>/v2/holder/*</code> RPCs.</p>
        <p class="muted"><strong>Origin role:</strong> isolated <code>/origin/resource.sock</code> (<code>GET /v2/private/resource</code>), refused on public TLS (<code>403</code>).</p>
      </div>
      <div style="border-top:1px solid #2b4b6d;padding-top:8px">
        <p style="font-size:13px;color:#ffd89b">Knows authenticated principal &amp; sees transient envelopes.</p>
      </div>
    </div>

    <div class="arrow">
      <span>Private Sockets</span>
      <div class="line"></div>
      <span style="font-size:12px;color:#93b0ce">admission.sock<br>issuer / gateway</span>
    </div>

    <div class="box managed" style="display:flex;flex-direction:column;justify-content:space-between">
      <div>
        <span class="tag amber">Single Managed Supervisor Process (tokenforge-admin)</span>
        <h3>Cohosted Logical Roles (Same Trust Boundary)</h3>
        <p style="font-size:13.5px;color:#ffd89b">Issuer &amp; Gateway share one OS process (<code>network_mode: none</code>, non-root <code>10001</code>). Supervisor fault retires generation.</p>
        <div class="inner-grid">
          <div class="inner">
            <h3 style="font-size:16px;color:#5cddd6">tokenforge-issuer</h3>
            <p style="font-size:13px">Admits principal + 15-min UTC epoch (<code>quota=5</code>). RSA-2048 blind signs &amp; caches exact responses.</p>
          </div>
          <div class="inner">
            <h3 style="font-size:16px;color:#72e6b1">tokenforge-gateway</h3>
            <p style="font-size:13px">Verifies RSA + context/nonce HMAC + P-256 holder proof <strong>before</strong> atomic spend.</p>
          </div>
        </div>
      </div>
      <div style="border-top:1px solid #3c5472;padding-top:8px;margin-top:8px">
        <p style="font-size:13px;color:#93b0ce">Fenced by 1.5s leases + manual <code>admin.sock</code> stop/rotate (<code>metrics.sock</code> aggregate only).</p>
      </div>
    </div>
  </div>

  <div class="bottom-grid">
    <div class="box" style="padding:12px 16px">
      <span class="tag emerald">Persistent Authority Volume</span>
      <h3 style="font-size:17px">ledger · SQLite WAL / FULL</h3>
      <p style="font-size:13.5px">Durable epochs, grants, blinded ops (<code>0700</code>/<code>0600</code>). Never stores plaintext vouchers or finalized tokens. No auto-pruning (<code>10k</code> grants cap).</p>
    </div>
    <div class="box" style="padding:12px 16px">
      <span class="tag cyan">Ephemeral Replay Cache</span>
      <h3 style="font-size:17px">redis · Memory-Only (claim.lua)</h3>
      <p style="font-size:13.5px"><code>save ""</code>, <code>noeviction</code> (32 MiB), <code>/redis/redis.sock</code>. Atomic <code>SET NX PXAT</code> per <code>spend_id</code>. Restart retires active generation safely.</p>
    </div>
    <div class="box" style="padding:12px 16px;border-color:#7d5b28">
      <span class="tag slate">Key Trust Distinction</span>
      <h3 style="font-size:17px">What is Separate vs. Shared</h3>
      <p style="font-size:13.5px">Cryptographic keys &amp; origin sockets are isolated from <code>tls</code> &amp; browser. Single-host deployment remains trusted across <code>tls</code>, <code>app</code>, and <code>managed</code>.</p>
    </div>
  </div>

  <div class="warn-note">
    <span><strong>Trust Summary:</strong> Proof-of-possession + single-spend enforcement are verified cryptographically &amp; atomically; privacy relies on single-host edge/operator trust.</span>
    <span style="color:#9ec5eb">F06 Public Architecture Diagram · Packaged Rust Services</span>
  </div>
</body></html>`;

await mkdir(outDir, {recursive: true});
const browser = await chromium.launch({executablePath, headless: true});
try {
  const page = await browser.newPage({viewport: {width: 1360, height: 760}, deviceScaleFactor: 2});
  await page.setContent(html, {waitUntil: 'load'});
  await page.screenshot({path: outPng, type: 'png'});
  console.log('WROTE', outPng);
} finally {
  await browser.close();
}
