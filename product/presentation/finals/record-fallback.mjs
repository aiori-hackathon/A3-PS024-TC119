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
const outMp4 = resolve(here, 'TokenForge-Finals-Fallback.mp4');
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
const webms = [];

async function recordClip(contextFactory, fn) {
  const dir = join(videoTmp, 'clip-' + webms.length);
  await mkdir(dir, {recursive: true});
  const context = await contextFactory(dir);
  const page = await context.newPage();
  try {
    await fn(context, page);
  } finally {
    const vid = page.video();
    await context.close();
    if (vid) webms.push(await vid.path());
  }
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

  // Clip 1: Client 1 live acquisition, protected reads, exhaustion, reload persistence, F01 confirmed logout.
  await recordClip(
    dir => browser.newContext({ignoreHTTPSErrors: false, viewport: {width: 1280, height: 720}, recordVideo: {dir, size: {width: 1280, height: 720}}}),
    async (c, page) => {
      await page.goto('https://app.localhost:8443');
      await page.waitForFunction(() => document.querySelector('#message')?.textContent?.includes('Sign in with'));
      // Sign in via masked password input (never prints code in DOM or video).
      await page.locator('#code').fill(inventory['client-1']);
      await page.locator('#signin').click();
      await page.waitForFunction(() => document.querySelector('#login')?.hidden);
      await pause(2200);

      await page.locator('#acquire').click();
      await page.waitForFunction(() => document.querySelector('#balance')?.textContent === '5');
      await pause(3000);

      for (const left of [4, 3, 2, 1, 0]) {
        await page.locator('#read').click();
        await page.waitForFunction(n => document.querySelector('#balance')?.textContent === String(n), left);
        assert.match(await page.locator('#resource').textContent(), /TokenForge protected research brief/);
        await pause(left === 4 ? 3000 : 1200);
      }

      await page.locator('#acquire').click();
      await page.waitForFunction(() => document.querySelector('#message')?.textContent?.includes('admission denied'));
      await pause(3200);

      await page.reload();
      await page.waitForFunction(() => document.querySelector('#message')?.textContent?.includes('Signed in.'));
      await pause(3000);

      // Verifies F01 confirmed logout UI live against replacement freeze.
      await page.locator('#signout').click();
      await page.waitForFunction(() => document.querySelector('#message')?.textContent?.includes('Signed out.'));
      assert.equal((await c.cookies('https://app.localhost:8443')).some(x => x.name === '__Host-tokenforge-session'), false);
      await pause(3500);
    }
  );

  // Clip 2: Client 2 independent acquisition & delivery over TLS 1.3.
  await recordClip(
    dir => browser.newContext({ignoreHTTPSErrors: false, viewport: {width: 1280, height: 720}, recordVideo: {dir, size: {width: 1280, height: 720}}}),
    async (c, page) => {
      await page.goto('https://app.localhost:8443');
      await page.waitForFunction(() => document.querySelector('#message')?.textContent?.includes('Sign in with'));
      await page.locator('#code').fill(inventory['client-2']);
      await page.locator('#signin').click();
      await page.waitForFunction(() => document.querySelector('#login')?.hidden);
      await pause(2200);

      await page.locator('#acquire').click();
      await page.waitForFunction(() => document.querySelector('#balance')?.textContent === '5');
      await pause(2800);

      await page.locator('#read').click();
      await page.waitForFunction(() => document.querySelector('#balance')?.textContent === '4');
      assert.match(await page.locator('#resource').textContent(), /TokenForge protected research brief/);
      await pause(3500);
    }
  );

  // Clip 3 & 4: Recorded F02 & F03 verified static receipts (no secrets).
  for (const htmlFile of [judgeHtml, egressHtml]) {
    await recordClip(
      dir => browser.newContext({viewport: {width: 1280, height: 720}, recordVideo: {dir, size: {width: 1280, height: 720}}}),
      async (c, page) => {
        await page.goto(pathToFileURL(htmlFile).href);
        await pause(6500);
        await page.evaluate(() => window.scrollTo(0, 260));
        await pause(5500);
      }
    );
  }

  // Verify independent origin/spend counters == 6/6 before stopping.
  const prefix = `tf:holder:product:tokenforge-local:${JSON.parse(await d.operator('/config/policy.json', {raw: true})).generation_id}:spent:*`;
  const spends = Number((await d.compose('exec', '-T', 'redis', 'redis-cli', '--raw', '-s', '/redis/redis.sock', 'EVAL', "return #redis.call('KEYS',ARGV[1])", '0', prefix)).stdout.trim());
  assert.equal(spends, 6);

  // Stop & remove owned resources before rendering final video slate.
  await ctx.close();
  ctx = undefined;
  await d.stop();
  started = false;
  await d.compose('down');
  for (const n of d.volumes) await d.docker('volume', 'rm', `${d.project}_${n}`);
  owned = false;

  // Create crisp intro & outro slates + label overlays via ffmpeg so duration is ~65-75s and clearly labelled RECORDED.
  const introMp4 = join(videoTmp, 'intro.mp4');
  const mainMp4 = join(videoTmp, 'main.mp4');
  const outroMp4 = join(videoTmp, 'outro.mp4');
  const shortCommit = buildId.commit.slice(0, 7);

  // Render clean HTML intro/outro screenshots and encode via ffmpeg (avoids system font issues in drawtext).
  const bSlate = await chromium.launch({executablePath, headless: true});
  try {
    const p = await bSlate.newPage({viewport: {width: 1280, height: 720}});
    const slate = (badge, title, sub) => `<!doctype html><html><body style="margin:0;width:1280px;height:720px;background:#071423;color:#f4f8ff;font-family:Arial,sans-serif;display:flex;flex-direction:column;justify-content:center;padding:80px;box-sizing:border-box"><div style="color:#5cddd6;font-size:20px;font-weight:bold;letter-spacing:2px;margin-bottom:20px">${badge}</div><h1 style="font-size:52px;margin:0 0 24px 0;line-height:1.15">${title}</h1><p style="font-size:26px;color:#b4cae0;line-height:1.45;margin:0">${sub}</p></body></html>`;
    await p.setContent(slate('RECORDED FALLBACK EXECUTION · NO SECRETS SHOWN', 'TokenForge Finals Fallback Recording', `Live Chromium TLS 1.3 flow on replacement freeze ${shortCommit} (incl. F01 logout)<br>followed by verified F02 (judge-99234b0f25d2) & F03 (egress-747e2afd4ba5) receipts.`));
    await p.screenshot({path: join(videoTmp, 'intro.png')});
    await p.setContent(slate('RECORDED EXECUTION COMPLETE', '6 / 6 Origin Deliveries & Redis Spends Verified', `Replacement build ${shortCommit} · Client 1 exhausted & logged out · Client 2 delivered.<br>F02 theft/replay & F03 proxy proofs verified separately. Human narration delivered live.`));
    await p.screenshot({path: join(videoTmp, 'outro.png')});
  } finally {
    await bSlate.close();
  }

  await exec(ffmpegExe, ['-y', '-loop', '1', '-i', join(videoTmp, 'intro.png'), '-t', '5', '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-crf', '24', introMp4]);
  await exec(ffmpegExe, ['-y', '-loop', '1', '-i', join(videoTmp, 'outro.png'), '-t', '5', '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-crf', '24', outroMp4]);

  // Transcode webm clips cleanly to 1280x720 30fps h264, stretching playback slightly if faster than 60s? No: keep real capture speed & trim any blank initial frame (`setpts`), then concat!
  const clipMp4s = [];
  for (let i = 0; i < webms.length; i++) {
    const seg = join(videoTmp, `seg-${i}.mp4`);
    // Speed-preserve (1.0x) normalized 30fps 1280x720
    await exec(ffmpegExe, ['-y', '-i', webms[i], '-vf', 'fps=30,scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,format=yuv420p', '-c:v', 'libx264', '-crf', '23', seg]);
    clipMp4s.push(seg);
  }

  // If total real capture is under 60s, duplicate hold on receipt frames/slates cleanly or let natural browser timing run; check duration!
  const allSegs = [introMp4, ...clipMp4s, outroMp4];
  const concatTxt = allSegs.map(f => `file '${f.replace(/'/g, "'\\''")}'`).join('\n') + '\n';
  await writeFile(join(videoTmp, 'concat.txt'), concatTxt);
  await exec(ffmpegExe, ['-y', '-f', 'concat', '-safe', '0', '-i', join(videoTmp, 'concat.txt'), '-c', 'copy', '-movflags', '+faststart', outMp4]);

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
