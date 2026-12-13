// HISTORICAL COMPACT recorder. Current T06 walkthrough uses check-five-control-browser.mjs.
// F06: Captures an offline-playable 60-90s MP4 fallback recording against the
// active replacement build (live Chromium TLS 1.3 flow + F01 confirmed logout +
// verified F02/F03 static HTML evidence), with zero exposed secrets/access codes.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname, join, resolve, sep} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {profileTrust} from '../../scripts/native-browser-trust.mjs';

const exec = promisify(execFile);
const require = createRequire(new URL('../../web/package.json', import.meta.url));
const {chromium} = require('playwright-core');

const here = dirname(fileURLToPath(import.meta.url));
const productDir = resolve(here, '../..');
const repoRoot = resolve(productDir, '..');
const outMp4 = resolve(here, 'TokenForge-Compact-Fallback.mp4');
const ffmpegExe = 'C:\\Program Files (x86)\\Labcenter Electronics\\Proteus 8 Professional\\BIN\\ffmpeg.exe';

const executablePath = [
  process.env.TOKENFORGE_BROWSER_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
].find(p => p && existsSync(p));
if (!executablePath) throw Error('installed Chromium required');
if (!existsSync(ffmpegExe)) throw Error('cached ffmpeg.exe required');

const pause = ms => new Promise(r => setTimeout(r, ms));
const run = randomBytes(6).toString('hex');
process.env.TOKENFORGE_DEPLOY_PROJECT = 'tokenforge-check-' + run;
const d = await import('../../scripts/deploy.mjs');
const profile = resolve(d.directory, 'browser-profile');
const videoTmp = await mkdtemp(join(tmpdir(), 'tf-f06-vid-'));

const judgeHtml = resolve(productDir, 'evidence/judge-99234b0f25d2/index.html');
const egressHtml = resolve(productDir, 'evidence/egress-747e2afd4ba5/index.html');
assert.ok(existsSync(judgeHtml), 'expected F02 static receipt HTML');
assert.ok(existsSync(egressHtml), 'expected F03 static receipt HTML');

let ctx, browser, started = false, owned = false;
const timeline = [];
let frameCounter = 0;

async function snap(page, holdSeconds, label) {
  const file = join(videoTmp, `frame-${String(frameCounter++).padStart(4, '0')}.png`);
  await page.screenshot({path: file, type: 'png'});
  timeline.push({file, duration: holdSeconds, label});
}

try {
  // Require >= 5 minutes remaining in current 15-min UTC epoch.
  const remaining = 900000 - (Date.now() % 900000);
  if (remaining < 300000) {
    console.log(JSON.stringify({phase: 'waiting-for-real-epoch', seconds: Math.ceil(remaining / 1000)}));
    await pause(remaining + 1000);
  }

  owned = true;
  const buildId = await d.identity();
  await d.init();
  const inventory = JSON.parse(await d.operator('/operator/access-codes.json', {raw: true}));
  const ca = await readFile(d.directory + '/ca.crt');
  await d.start();
  started = true;
  await d.main('activate');

  await mkdir(profile, {recursive: true});
  ctx = await chromium.launchPersistentContext(profile, {executablePath, headless: true, ignoreHTTPSErrors: false, args: ['--no-proxy-server']});
  const certPage = await ctx.newPage();
  await certPage.goto('chrome://certificate-manager');
  await ctx.close();
  ctx = undefined;

  await profileTrust(profile, ca, 'add');
  ctx = await chromium.launchPersistentContext(profile, {executablePath, headless: true, ignoreHTTPSErrors: false, args: ['--no-proxy-server']});
  browser = ctx.browser();

  // Build intro slate frame first (4.5s).
  const bSlate = await chromium.launch({executablePath, headless: true});
  try {
    const p = await bSlate.newPage({viewport: {width: 1280, height: 720}});
    const slate = (badge, title, sub) => `<!doctype html><html><body style="margin:0;width:1280px;height:720px;background:#071423;color:#f4f8ff;font-family:Arial,sans-serif;display:flex;flex-direction:column;justify-content:center;padding:80px;box-sizing:border-box"><div style="color:#5cddd6;font-size:20px;font-weight:bold;letter-spacing:2px;margin-bottom:20px">${badge}</div><h1 style="font-size:52px;margin:0 0 24px 0;line-height:1.15">${title}</h1><p style="font-size:26px;color:#b4cae0;line-height:1.45;margin:0">${sub}</p></body></html>`;
    await p.setContent(slate('RECORDED FALLBACK EXECUTION · NO SECRETS SHOWN', 'TokenForge Finals Fallback Recording', `Live Chromium TLS 1.3 flow on replacement freeze ${buildId.commit.slice(0, 7)} (incl. F01 logout)<br>followed by verified F02 (judge-99234b0f25d2) & F03 (egress-747e2afd4ba5) receipts.`));
    await snap(p, 4.5, 'intro');
  } finally {
    await bSlate.close();
  }

  // Clip 1: Client 1 live acquisition, protected reads, exhaustion, reload persistence, F01 confirmed logout.
  {
    const c = await browser.newContext({ignoreHTTPSErrors: false, viewport: {width: 1280, height: 720}});
    try {
      const page = await c.newPage();
      await page.goto('https://app.localhost:8443');
      await page.waitForFunction(() => document.querySelector('#message')?.textContent?.includes('Sign in with'));
      await snap(page, 2.5, 'client-1 login screen');

      // Sign in via masked password input (never prints code in DOM or video).
      await page.locator('#code').fill(inventory['client-1']);
      await page.locator('#signin').click();
      await page.waitForFunction(() => document.querySelector('#login')?.hidden);
      await snap(page, 3.0, 'client-1 signed in');

      await page.locator('#acquire').click();
      await page.waitForFunction(() => document.querySelector('#balance')?.textContent === '5');
      await snap(page, 4.0, 'client-1 acquired 5 tokens');

      for (const left of [4, 3, 2, 1, 0]) {
        await page.locator('#read').click();
        await page.waitForFunction(n => document.querySelector('#balance')?.textContent === String(n), left);
        assert.match(await page.locator('#resource').textContent(), /TokenForge protected research brief/);
        await snap(page, left === 4 ? 4.0 : (left === 0 ? 3.5 : 1.5), `client-1 read (balance ${left})`);
      }

      await page.locator('#acquire').click();
      await page.waitForFunction(() => document.querySelector('#message')?.textContent?.includes('admission denied'));
      await snap(page, 4.0, 'client-1 quota exhausted denied');

      await page.reload();
      await page.waitForFunction(() => document.querySelector('#message')?.textContent?.includes('Signed in.'));
      await snap(page, 4.0, 'client-1 reload loses wallet, keeps quota 0');

      // Verifies F01 confirmed logout UI live against replacement freeze.
      await page.locator('#signout').click();
      await page.waitForFunction(() => document.querySelector('#message')?.textContent?.includes('Signed out.'));
      assert.equal((await c.cookies('https://app.localhost:8443')).some(x => x.name === '__Host-tokenforge-session'), false);
      await snap(page, 4.0, 'client-1 confirmed logout');
    } finally {
      await c.close();
    }
  }

  // Clip 2: Client 2 independent acquisition & delivery over TLS 1.3.
  {
    const c = await browser.newContext({ignoreHTTPSErrors: false, viewport: {width: 1280, height: 720}});
    try {
      const page = await c.newPage();
      await page.goto('https://app.localhost:8443');
      await page.waitForFunction(() => document.querySelector('#message')?.textContent?.includes('Sign in with'));
      await page.locator('#code').fill(inventory['client-2']);
      await page.locator('#signin').click();
      await page.waitForFunction(() => document.querySelector('#login')?.hidden);
      await snap(page, 2.5, 'client-2 signed in');

      await page.locator('#acquire').click();
      await page.waitForFunction(() => document.querySelector('#balance')?.textContent === '5');
      await snap(page, 3.5, 'client-2 acquired 5 tokens');

      await page.locator('#read').click();
      await page.waitForFunction(() => document.querySelector('#balance')?.textContent === '4');
      assert.match(await page.locator('#resource').textContent(), /TokenForge protected research brief/);
      await snap(page, 4.5, 'client-2 independent delivery');
    } finally {
      await c.close();
    }
  }

  // Clip 3 & 4: Recorded F02 & F03 verified static receipts (no secrets).
  for (const [idx, htmlFile] of [judgeHtml, egressHtml].entries()) {
    const c = await browser.newContext({viewport: {width: 1280, height: 720}});
    try {
      const page = await c.newPage();
      await page.goto(pathToFileURL(htmlFile).href);
      await snap(page, 5.5, `receipt-${idx}-top`);
      await page.evaluate(() => window.scrollTo(0, 220));
      await snap(page, 4.5, `receipt-${idx}-scroll`);
    } finally {
      await c.close();
    }
  }

  // Verify independent origin/spend counters == 6/6 before stopping.
  const prefix = `tf:holder:product:tokenforge-local:${JSON.parse(await d.operator('/config/policy.json', {raw: true})).generation_id}:spent:*`;
  const spends = Number((await d.compose('exec', '-T', 'redis', 'redis-cli', '--raw', '-s', '/redis/redis.sock', 'EVAL', "return #redis.call('KEYS',ARGV[1])", '0', prefix)).stdout.trim());
  assert.equal(spends, 6);

  // Stop & remove owned resources before rendering final outro slate.
  await ctx.close();
  ctx = undefined;
  await d.stop();
  started = false;
  await d.compose('down');
  for (const n of d.volumes) await d.docker('volume', 'rm', `${d.project}_${n}`);
  owned = false;

  const shortCommit = buildId.commit.slice(0, 7);
  const bOutro = await chromium.launch({executablePath, headless: true});
  try {
    const p = await bOutro.newPage({viewport: {width: 1280, height: 720}});
    const slate = (badge, title, sub) => `<!doctype html><html><body style="margin:0;width:1280px;height:720px;background:#071423;color:#f4f8ff;font-family:Arial,sans-serif;display:flex;flex-direction:column;justify-content:center;padding:80px;box-sizing:border-box"><div style="color:#5cddd6;font-size:20px;font-weight:bold;letter-spacing:2px;margin-bottom:20px">${badge}</div><h1 style="font-size:52px;margin:0 0 24px 0;line-height:1.15">${title}</h1><p style="font-size:26px;color:#b4cae0;line-height:1.45;margin:0">${sub}</p></body></html>`;
    await p.setContent(slate('RECORDED EXECUTION COMPLETE', '6 / 6 Origin Deliveries & Redis Spends Verified', `Replacement build ${shortCommit} · Client 1 exhausted & logged out · Client 2 delivered.<br>F02 theft/replay & F03 proxy proofs verified separately. Human narration delivered live.`));
    await snap(p, 5.0, 'outro');
  } finally {
    await bOutro.close();
  }

  // Encode timeline with ffmpeg concat demuxer (exact duration per real screenshot, repeated last frame per FFmpeg concat spec).
  const lines = [];
  for (const item of timeline) {
    lines.push(`file '${item.file.replace(/'/g, "'\\''")}'`);
    lines.push(`duration ${item.duration.toFixed(2)}`);
  }
  lines.push(`file '${timeline[timeline.length - 1].file.replace(/'/g, "'\\''")}'`);
  await writeFile(join(videoTmp, 'frames.txt'), lines.join('\n') + '\n');
  await exec(ffmpegExe, [
    '-y', '-f', 'concat', '-safe', '0', '-i', join(videoTmp, 'frames.txt'),
    '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-crf', '22', '-movflags', '+faststart',
    outMp4
  ], {timeout: 120000});

  const probe = await exec(ffmpegExe, ['-i', outMp4]).catch(e => e);
  const durMatch = (probe.stderr ?? '').match(/Duration:\s*(\d+:\d+:\d+\.\d+)/);
  const sizeBytes = (await stat(outMp4)).size;
  console.log(JSON.stringify({recorded: true, file: outMp4, size_bytes: sizeBytes, duration: durMatch?.[1] ?? 'unknown', build_commit: buildId.commit, spends}));
} finally {
  await ctx?.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (started) await d.stop().catch(() => {});
  if (owned) {
    await d.compose('down').catch(() => {});
    for (const n of d.volumes) await d.docker('volume', 'rm', `${d.project}_${n}`).catch(() => {});
  }
  try {
    if (existsSync(d.directory)) await rm(d.directory, {recursive: true, force: true});
  } catch {}
  await rm(videoTmp, {recursive: true, force: true}).catch(() => {});
}
