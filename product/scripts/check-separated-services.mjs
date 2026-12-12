// T02 transitional component fixture. Not the T03 managed two-gateway release.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes, createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const execute = promisify(execFile);
const context = process.platform === 'win32' ? ['--context', 'desktop-linux'] : [];
const docker = (...args) => execute('docker', [...context, ...args], {timeout: 45000, maxBuffer: 131072});
const root = fileURLToPath(new URL('../../', import.meta.url));
const toolchain = 'tokenforge-product-toolchain:rust-1.89.0';
const redisImage = 'redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe';
const nodeImage = 'node:24.22.1-bookworm-slim';
const sourceFiles = ['product/scripts/check-separated-services.mjs', 'product/scripts/separated-actor.mjs',
  'product/rust/example-app/src/resource.rs', 'product/rust/example-app/src/main.rs',
  'product/rust/example-app/src/server.rs', 'product/rust/example-app/examples/separated-fixture.rs',
  'product/rust/Cargo.lock', 'product/web/dist/sdk.js'];
async function fingerprint() {
  const hash = createHash('sha256');
  for (const path of sourceFiles) {
    const bytes = await readFile(root + path);
    hash.update(path + '\0' + bytes.length + '\0'); hash.update(bytes);
  }
  return hash.digest('hex');
}
const sourceBefore = await fingerprint();
const gitHead = (await execute('git', ['rev-parse', 'HEAD'], {cwd: root})).stdout.trim();
const prefix = 'tokenforge-t02-' + randomBytes(6).toString('hex'), volume = prefix + '-state';
const names = [], children = [], checks = [];
let actor, pending, actorFailure, volumeCreated = false, cleanup = false, failure;
const check = (name, condition) => {assert.ok(condition, name); checks.push(name);};
const sub = (name, target, readonly = false) => ['--mount', `type=volume,source=${volume},target=${target},volume-subpath=${name}${readonly ? ',readonly' : ''}`];
const bind = (source, target) => ['--mount', `type=bind,source=${source},target=${target},readonly`];
const binaries = () => bind(root + 'product/rust/target/debug', '/binaries');
const common = () => ['--pull=never', '--network=none', '--read-only', '--user', '10001:10001',
  '--cap-drop=ALL', '--security-opt=no-new-privileges:true', '--pids-limit=128', '--memory=512m',
  '--tmpfs', '/tmp:rw,nosuid,noexec,size=32m,uid=10001,gid=10001,mode=0700'];
const fixture = (action, mounts) => docker('run', '--rm', ...common(), ...binaries(), ...mounts,
  toolchain, '/binaries/examples/separated-fixture', action);

async function service(role, image, mounts, command, marker) {
  const name = prefix + '-' + role; names.push(name);
  const child = spawn('docker', [...context, 'run', '--name', name, '--stop-signal=SIGINT', ...common(),
    ...mounts, image, ...command], {stdio: ['ignore', 'pipe', 'pipe']});
  children.push(child);
  await new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(Error(role + ' startup deadline')), 30000);
    const receive = bytes => {
      buffer = (buffer + bytes.toString()).slice(-8192);
      if (buffer.includes(marker)) {clearTimeout(timer); resolve();}
    };
    child.stdout.on('data', receive); child.stderr.on('data', receive);
    child.once('error', () => {clearTimeout(timer); reject(Error(role + ' spawn failed'));});
    child.once('exit', code => {clearTimeout(timer); reject(Error(role + ' exited ' + code));});
  });
  return name;
}
const issuerArgs = ['serve-local', '--state-dir', '/state', '--policy', '/config/policy.json', '--key', '/issuer-key/issuer-key.der',
  '--public-socket-dir', '/issuer-public', '--admission-socket-dir', '/admission'];
const issuerMounts = () => [...binaries(), ...sub('config', '/config', true), ...sub('state', '/state'),
  ...sub('issuer-key', '/issuer-key', true), ...sub('issuer-public', '/issuer-public'), ...sub('admission', '/admission')];
async function stop(name) {
  await docker('stop', '--time', '3', name);
  const {stdout} = await docker('inspect', '--format', '{{.State.Running}}', name);
  check('confirmed stopped ' + name.slice(prefix.length + 1), stdout.trim() === 'false');
}
function call(input) {
  assert.ok(!pending && !actorFailure, 'serialized live actor');
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {pending = undefined; reject(Error('actor action deadline'));}, 30000);
    pending = {resolve, reject, timer}; actor.stdin.write(JSON.stringify(input) + '\n');
  });
}
async function observe() {
  return JSON.parse((await fixture('observe', sub('origin', '/origin', true))).stdout);
}
async function inspectRole(name, expected) {
  const item = JSON.parse((await docker('inspect', name)).stdout)[0];
  check(name.slice(prefix.length + 1) + ' separate nonroot private process',
    item.State.Running && item.Config.User === '10001:10001' && item.HostConfig.NetworkMode === 'none'
    && item.HostConfig.ReadonlyRootfs && !Object.keys(item.NetworkSettings.Ports ?? {}).length);
  const destinations = item.Mounts.filter(m => m.Type === 'volume').map(m => m.Destination).sort();
  check(name.slice(prefix.length + 1) + ' exact private mounts', JSON.stringify(destinations) === JSON.stringify([...expected].sort()));
}

try {
  for (const image of [toolchain, redisImage, nodeImage]) await docker('image', 'inspect', image);
  const sdk = await readFile(new URL('../web/dist/sdk.js', import.meta.url));
  check('built SDK present', sdk.length > 0);
  await docker('volume', 'create', volume); volumeCreated = true;
  // One-time disposable fixture ownership setup, not runtime service root access.
  await docker('run', '--rm', '--pull=never', '--network=none', '--user', '0', '--mount',
    `type=volume,source=${volume},target=/fixture`, '--entrypoint', 'sh', redisImage, '-euc',
    'chmod 700 /fixture; chown 10001:10001 /fixture');
  const seed = JSON.parse((await fixture('provision', ['--mount', `type=volume,source=${volume},target=/fixture`])).stdout);
  const redis = await service('redis', redisImage, [...sub('redis', '/redis'),
    '--tmpfs', '/data:rw,nosuid,noexec,size=1m,uid=10001,gid=10001,mode=0700'],
    ['redis-server', '--port', '0', '--unixsocket', '/redis/redis.sock', '--unixsocketperm', '600', '--save', '',
      '--appendonly', 'no', '--maxmemory', '33554432', '--maxmemory-policy', 'noeviction', '--loglevel', 'notice'],
    'Ready to accept connections');
  await fixture('stage', [...sub('config', '/config', true), ...sub('redis', '/redis')]);
  const origin = await service('origin', toolchain, [...binaries(), ...sub('origin', '/origin')],
    ['/binaries/tokenforge-example-app', 'serve-origin', '--origin-dir', '/origin'], 'resource-local-started');
  const issuer = await service('issuer', toolchain, issuerMounts(), ['/binaries/tokenforge-issuer', ...issuerArgs], 'issuer-local-started');
  const gateway = await service('gateway', toolchain, [...binaries(), ...sub('config', '/config', true),
    ...sub('holder', '/holder', true), ...sub('redis', '/redis'), ...sub('origin', '/origin', true), ...sub('gateway', '/gateway')],
    ['/binaries/tokenforge-gateway', 'serve-local', '--policy', '/config/policy.json', '--context-key', '/holder/context.key',
      '--nonce-key', '/holder/nonce.key', '--redis-socket', '/redis/redis.sock', '--origin-socket', '/origin/resource.sock',
      '--socket-dir', '/gateway'], 'gateway-local-started');
  const app = await service('app', toolchain, [...binaries(), ...sub('config', '/config', true), ...sub('inventory', '/inventory', true),
    ...sub('admission', '/admission', true), ...sub('issuer-public', '/issuer-public', true), ...sub('gateway', '/gateway', true),
    ...sub('app', '/app'), ...bind(root + 'product/web/dist', '/assets')],
    ['/binaries/tokenforge-example-app', 'serve-app', '--policy', '/config/policy.json', '--app-origin', 'https://app.example',
      '--inventory', '/inventory/accounts.json', '--assets', '/assets', '--admission-socket', '/admission/admission.sock',
      '--issuer-socket', '/issuer-public/issuer.sock', '--gateway-socket', '/gateway/gateway.sock', '--public-dir', '/app'],
    'example-app-started');
  await inspectRole(issuer, ['/config', '/state', '/issuer-key', '/issuer-public', '/admission']);
  await inspectRole(gateway, ['/config', '/holder', '/redis', '/origin', '/gateway']);
  await inspectRole(app, ['/config', '/inventory', '/admission', '/issuer-public', '/gateway', '/app']);
  await inspectRole(origin, ['/origin']);
  await inspectRole(redis, ['/redis']);

  const actorName = prefix + '-actor'; names.push(actorName);
  actor = spawn('docker', [...context, 'run', '-i', '--name', actorName, ...common(), ...sub('app', '/app', true),
    ...bind(root + 'product/web', '/client/web'), ...bind(root + 'product/contracts', '/client/contracts'),
    ...bind(root + 'product/scripts/separated-actor.mjs', '/client/scripts/separated-actor.mjs'),
    nodeImage, 'node', '/client/scripts/separated-actor.mjs'], {stdio: ['pipe', 'pipe', 'pipe']});
  children.push(actor); actor.stderr.resume();
  const failActor = () => {
    actorFailure = true;
    if (pending) {clearTimeout(pending.timer); pending.reject(Error('actor closed')); pending = undefined;}
  };
  actor.on('error', failActor); actor.on('exit', failActor); actor.stdin.on('error', failActor);
  createInterface({input: actor.stdout}).on('line', line => {
    if (!pending) return;
    const active = pending; pending = undefined; clearTimeout(active.timer);
    try {const value = JSON.parse(line); if (value.error) throw Error(); active.resolve(value);}
    catch {active.reject(Error('actor action refused'));}
  });
  const setup = await call({op: 'setup', ...seed});
  check('real SDK initialized without private service mounts', setup.ready && setup.private_mounts_absent);
  await inspectRole(actorName, ['/app']);
  check('private routes unavailable to actor', (await call({op: 'private-routes'})).all_refused);
  let evidence = await observe();
  check('origin initially empty', evidence.protected_requests_received === 0 && evidence.resources_served === 0);
  const dropped = await call({op: 'acquire-drop'});
  check('lost issuance response retains exact retry', dropped.pending && dropped.state === 'issuance-retry-available');
  const before = JSON.parse((await docker('inspect', gateway, redis)).stdout).map(x => [x.Id, x.State.StartedAt]);
  await stop(issuer);
  // Remove only the two known stale socket paths after confirmed issuer exit.
  await docker('run', '--rm', ...common(), ...sub('issuer-public', '/issuer-public'), ...sub('admission', '/admission'),
    '--entrypoint', 'sh', toolchain, '-euc', 'rm -- /issuer-public/issuer.sock /admission/admission.sock');
  const restarted = await service('issuer-retry', toolchain, issuerMounts(), ['/binaries/tokenforge-issuer', ...issuerArgs], 'issuer-local-started');
  const after = JSON.parse((await docker('inspect', gateway, redis)).stdout).map(x => [x.Id, x.State.StartedAt]);
  check('gateway and Redis processes continuously retained around issuer restart', JSON.stringify(before) === JSON.stringify(after));
  const retried = await call({op: 'retry'});
  check('restarted issuer returns exact stored response for retained request', retried.acquired === 5 && retried.matchingRequest && retried.matchingResult);
  const read = await call({op: 'read'});
  check('SDK delivers separately hosted resource', read.resource && read.remaining === 4);
  evidence = await observe();
  check('independent resource observes one arrival and delivery', evidence.protected_requests_received === 1 && evidence.resources_served === 1);
  const replay = await call({op: 'replay'});
  check('already used request refused', replay.status === 403 && replay.code === 'ALREADY_SPENT');
  check('refusal produces no origin arrival', JSON.stringify(await observe()) === JSON.stringify(evidence));
  check('alias cannot refill same principal', (await call({op: 'refill'})).refused);
  await stop(origin);
  const unavailable = await call({op: 'origin-unavailable'});
  check('origin loss refuses usable resource without refund', unavailable.remaining === 3 &&
    ['resource-outcome-uncertain', 'refused'].includes(unavailable.state));
  await stop(gateway); await stop(restarted); await stop(app); await stop(redis);
} catch (error) {
  failure = String(error.message).replace(/[a-f0-9]{32,}/g, '[redacted]').slice(0, 180);
} finally {
  if (pending) {clearTimeout(pending.timer); pending = undefined;}
  actor?.stdin.end();
  const results = await Promise.allSettled(names.map(async name => {
    await docker('rm', '-f', '-v', name);
    await assert.rejects(() => docker('inspect', name));
  }));
  cleanup = results.every(result => result.status === 'fulfilled');
  if (volumeCreated) {
    try {await docker('volume', 'rm', volume);} catch {cleanup = false;}
  }
  for (const child of children) {child.stdout?.destroy(); child.stderr?.destroy();}
}
if (await fingerprint() !== sourceBefore) failure ??= 'source changed during campaign';
const report = {schema: 'tf-topology-t02-1', status: failure ? 'FAIL' : cleanup ? 'PASS' : 'INCONCLUSIVE',
  scope: 'single-gateway component separation; UDS adapter; no managed lifecycle, TLS or five-client evidence',
  at: new Date().toISOString(), checks, cleanup, ...(failure ? {failure} : {}),
  git_head: gitHead, source_state: 'development snapshot; uncommitted changes permitted',
  source_sha256: sourceBefore};
const out = new URL('../evidence/topology-t02.json', import.meta.url);
await mkdir(new URL('../evidence/', import.meta.url), {recursive: true});
await writeFile(fileURLToPath(out) + '.tmp', JSON.stringify(report, null, 2) + '\n');
await rename(fileURLToPath(out) + '.tmp', out);
console.log(JSON.stringify({status: report.status, checks: checks.length, cleanup, ...(failure ? {failure} : {})}));
if (report.status !== 'PASS') process.exitCode = 1;
