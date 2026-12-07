import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

const web = new URL('../web/', import.meta.url);
const require = createRequire(new URL('package.json', web));
const { build } = require('esbuild');
const { chromium } = require('playwright-core');
const { publicVerif, TokenChallenge, Token, TOKEN_TYPES } = await import(pathToFileURL(require.resolve('@cloudflare/privacypass-ts')).href);
const workspace = fileURLToPath(new URL('../rust', import.meta.url));
const dockerContext = process.platform === 'win32' ? ['--context','desktop-linux'] : [];
const child = spawn('docker', [...dockerContext,'run','--rm','-i','--pull=never','--network=none','--read-only',
  '--mount',`type=bind,source=${workspace},target=/workspace,readonly`,
  'tokenforge-product-toolchain:rust-1.89.0','/workspace/target/debug/tokenforge-interop'], {stdio:['pipe','pipe','pipe']});
let pending;
let childFailure;
let stderrBytes = 0;
function failChild(error) {
  childFailure = error;
  if (pending) {
    clearTimeout(pending.timer);
    const active = pending; pending = undefined;
    active.reject(error);
  }
}
child.stderr.on('data', chunk => { stderrBytes += chunk.length; });
child.on('error', failChild);
child.stdin.on('error', failChild);
child.on('exit', code => failChild(new Error(`interop process exited ${code}; stderr bytes=${stderrBytes}`)));
const lines = createInterface({input:child.stdout});
lines.on('line', line => {
  if (!pending) return;
  const active = pending; pending = undefined; clearTimeout(active.timer);
  try { active.resolve(JSON.parse(line)); } catch { active.reject(new Error('invalid interop response')); }
});
async function call(input) {
  if (childFailure) throw childFailure;
  assert.equal(pending, undefined, 'calls must be serialized');
  return new Promise((resolve,reject) => {
    const timer = setTimeout(() => { failChild(new Error('interop timeout')); child.stdin.end(); child.kill(); }, 120_000);
    pending = {resolve,reject,timer};
    child.stdin.write(JSON.stringify(input)+'\n');
  });
}
async function command(input) {
  const response = await call(input);
  assert.equal(response.ok, true, response.code);
  return response.result;
}
const hex = bytes => Buffer.from(bytes).toString('hex');
// Some reference decoders assume a standalone ArrayBuffer at offset zero.
const unhex = text => Uint8Array.from(Buffer.from(text,'hex'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const checks = [];
function check(name, condition) { assert.ok(condition, name); checks.push(name); }
let browser;
let server;
try {
  const {spki,key_id} = await command({op:'generate'});
  check('Rust canonical PSS SPKI key ID', sha(Buffer.from(spki,'hex')) === key_id);
  const pk = await crypto.subtle.importKey('spki', publicVerif.convertRSASSAPSSToEnc(unhex(spki)), {name:'RSA-PSS',hash:'SHA-384'}, false,['verify']);
  const challenge = new TokenChallenge(2,'issuer.example',crypto.getRandomValues(new Uint8Array(32)),['origin.example']);
  const client = new publicVerif.Client(publicVerif.BlindRSAMode.PSS);
  const request = hex((await client.createTokenRequest(challenge,unhex(spki))).serialize());
  const {response} = await command({op:'sign',request});
  const repeated = await command({op:'sign',request});
  check('same blinded input recomputes identical response', repeated.response === response);
  const modifiedResponse = unhex(response); modifiedResponse[255] ^= 1;
  await assert.rejects(client.finalize(publicVerif.TokenResponse.deserialize(modifiedResponse)));
  checks.push('Node refuses modified blind response and retains original request state');
  const token = await client.finalize(publicVerif.TokenResponse.deserialize(unhex(response)));
  const tokenHex = hex(token.serialize());
  const digest = sha(challenge.serialize());
  const valid = await command({op:'verify',spki,token:tokenHex,challenge_digest:digest});
  check('Node TS request / Rust sign / TS finalize / Rust verify', valid.accepted);
  check('Node Cloudflare public verification', await new publicVerif.Origin(publicVerif.BlindRSAMode.PSS).verify(token,pk));
  check('RFC wire sizes', request.length === 259*2 && response.length === 256*2 && tokenHex.length === 354*2);
  for (const [name,offset] of [['token type',1],['nonce',3],['signature',353],['key ID',67]]) {
    const altered = Buffer.from(tokenHex,'hex'); altered[offset] ^= 1;
    check(`reject changed ${name}`, !(await command({op:'verify',spki,token:hex(altered),challenge_digest:digest})).accepted);
  }
  check('reject wrong context', !(await command({op:'verify',spki,token:tokenHex,challenge_digest:'00'.repeat(32)})).accepted);
  check('reject short token', !(await command({op:'verify',spki,token:tokenHex.slice(2),challenge_digest:digest})).accepted);
  for (const [name,bad] of [['short',request.slice(2)],['long',request+'00'],['wrong type','0001'+request.slice(4)],['wrong key',request.slice(0,4)+(parseInt(request.slice(4,6),16)^1).toString(16).padStart(2,'0')+request.slice(6)],['zero',request.slice(0,6)+'00'.repeat(256)],['out of range',request.slice(0,6)+'ff'.repeat(256)]]) {
    check(`refuse ${name} blinded request`, !(await call({op:'sign',request:bad})).ok);
  }
  const badSpki = Buffer.from(spki,'hex'); badSpki[66] = 0;
  check('reject PSS salt parameter mismatch', !(await call({op:'verify',spki:hex(badSpki),token:tokenHex,challenge_digest:digest})).ok);
  const known = JSON.parse(readFileSync(new URL('../../src/contracts/fixtures/rfc9578-public.json',import.meta.url),'utf8'));
  check('independent RFC9578 public vector in Rust', (await command({op:'verify',spki:known.pkS,token:known.token,challenge_digest:sha(Buffer.from(known.token_challenge,'hex'))})).accepted);
  const knownPk = await crypto.subtle.importKey('spki',publicVerif.convertRSASSAPSSToEnc(unhex(known.pkS)),{name:'RSA-PSS',hash:'SHA-384'},false,['verify']);
  check('independent RFC9578 public vector in TS', await new publicVerif.Origin(publicVerif.BlindRSAMode.PSS).verify(Token.deserialize(TOKEN_TYPES.BLIND_RSA,unhex(known.token)),knownPk));

  const bundle = await build({entryPoints:[fileURLToPath(new URL('feasibility/browser.ts',web))],bundle:true,platform:'browser',format:'iife',write:false,metafile:true,logLevel:'silent'});
  check('browser bundle has no Node crypto imports', !Object.keys(bundle.metafile.inputs).some(path => path.startsWith('node:')));
  server = createServer((req,res) => {
    if(req.url === '/bundle.js') { res.setHeader('Content-Type','text/javascript'); res.end(bundle.outputFiles[0].text); }
    else { res.setHeader('Content-Type','text/html'); res.end('<!doctype html><meta charset="utf-8"><title>TokenForge local feasibility</title><script src="/bundle.js"></script>'); }
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const candidates = [process.env.TOKENFORGE_BROWSER_PATH,'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe','C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].filter(Boolean);
  const executablePath = candidates.find(existsSync);
  browser = await chromium.launch({headless:true,...(executablePath ? {executablePath} : {})});
  const page = await browser.newPage();
  await page.exposeFunction('signForFeasibility', async req => (await command({op:'sign',request:req})).response);
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const result = await page.evaluate(spki => window.browserFeasibility(spki),spki);
  check('real browser secure context and TS finalize/verify', result.secureContext && result.tokenVerified);
  check('real browser RFC sizes', result.requestBytes === 259 && result.responseBytes === 256 && result.tokenBytes === 354);
  check('real browser repeat finalize refused', result.secondFinalizeRefused);
  check('real browser refuses modified blind response and retries exact result', result.modifiedResponseRefused);
  check('real browser fresh nonexportable holder keys', result.privateExportRefused && result.distinctKeys && result.holderVerified);
  check('real browser token verified by Rust', (await command({op:'verify',spki,token:result.token,challenge_digest:result.challengeDigest})).accepted);
  check('real browser P1363 signature verified by Rust', (await command({op:'holder-verify',spki:result.holderSpki,message:result.message,signature:result.signature})).accepted);
  const order = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
  const otherS = (order - BigInt(`0x${result.signature.slice(64)}`)).toString(16).padStart(64,'0');
  check('Rust accepts equivalent high-S/low-S P1363 forms', (await command({op:'holder-verify',spki:result.holderSpki,message:result.message,signature:result.signature.slice(0,64)+otherS})).accepted);
  const alteredMessage = Buffer.from(result.message,'hex'); alteredMessage[0] ^= 1;
  check('Rust rejects modified browser holder message', !(await command({op:'holder-verify',spki:result.holderSpki,message:hex(alteredMessage),signature:result.signature})).accepted);
  const contractFixture=JSON.parse(readFileSync(new URL('../fixtures/holder-v2-golden.json',import.meta.url),'utf8'));
  const contractResult=await page.evaluate(text=>window.contractFeasibility(text),JSON.stringify(contractFixture));
  for(const [field,expected] of [['policyDigest','policy_digest'],['batchDigest','batch_digest'],['operationDigest','operation_digest'],['proofHex','proof_input_hex'],['spendId','spend_id']]) {
    check(`real browser holder-v2 ${field}`,contractResult[field]===contractFixture.expected[expected]);
  }
  console.log(JSON.stringify({suite:'holder-crypto-feasibility-1',passed:checks.length,checks,browser:browser.version(),browserEngine:'Chromium',limitations:['loopback secure-context test, not deployed TLS','no Firefox proof','holder-v2 transcript fixtures only, not an authorization service','no reload recovery or persistent wallet']},null,2));
} finally {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
  child.stdin.end();
  lines.close();
}
