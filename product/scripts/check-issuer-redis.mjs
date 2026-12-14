// Isolated real-Redis backend component checks (Step 2). Normal demo stack and binaries stay unchanged.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const context = process.platform === 'win32' ? ['--context', 'desktop-linux'] : [];
const prefix = `tokenforge-step2-${randomBytes(6).toString('hex')}`;
const volume = `${prefix}-state`;
const redisImage = 'redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe';
const toolchainImage = 'tokenforge-product-toolchain:rust-1.89.0';
const docker = (...args) => exec('docker', [...context, ...args], { timeout: 60000, maxBuffer: 262144 });

const rustDir = fileURLToPath(new URL('../rust', import.meta.url));
const contractsDir = fileURLToPath(new URL('../contracts', import.meta.url));
const fixturesDir = fileURLToPath(new URL('../fixtures', import.meta.url));

const containers = [];
let volumeCreated = false;

async function startRedis(name, socketSubdir, extraArgs = ['--maxmemory-policy', 'noeviction'], memBytes = 33554432) {
  const args = [
    ...context, 'run', '--rm', '--name', name, '--pull=never', '--network=none', '--read-only', '--user', '0',
    '--tmpfs', '/tmp:rw,nosuid,size=32m',
    '--mount', `type=volume,source=${volume},target=/shared`,
    '--entrypoint', 'sh', redisImage, '-euc',
    `mkdir -p /shared/${socketSubdir} && chmod 700 /shared/${socketSubdir} && exec redis-server --port 0 --unixsocket /shared/${socketSubdir}/redis.sock --unixsocketperm 600 --save "" --appendonly no --maxmemory ${memBytes} ${extraArgs.join(' ')} --protected-mode yes --loglevel notice --databases 1`
  ];
  const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  containers.push(name);
  child.stderr.resume();
  await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`${name} readiness timeout`)), 30000);
    child.once('error', reject);
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`${name} exited early (${code})`)); });
    child.stdout.on('data', chunk => {
      out = (out + chunk.toString()).slice(-8192);
      if (out.includes('Ready to accept connections')) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  return child;
}

async function stopContainer(name) {
  await docker('rm', '-f', name).catch(() => {});
  const idx = containers.indexOf(name);
  if (idx >= 0) containers.splice(idx, 1);
}

async function runCargoTest(envMap, testArgs) {
  const envFlags = Object.entries(envMap).flatMap(([k, v]) => ['--env', `${k}=${v}`]);
  const res = await exec('docker', [
    ...context, 'run', '--rm', '--pull=never', '--network=none', '--read-only',
    '--tmpfs', '/tmp:rw,nosuid,size=256m',
    '--mount', 'type=volume,source=tokenforge-product-cargo,target=/cargo',
    '--mount', `type=volume,source=${volume},target=/shared`,
    '--mount', `type=bind,source=${rustDir},target=/workspace`,
    '--mount', `type=bind,source=${contractsDir},target=/contracts,readonly`,
    '--mount', `type=bind,source=${fixturesDir},target=/fixtures,readonly`,
    '--env', 'CARGO_HOME=/cargo',
    '--env', 'CARGO_TARGET_DIR=/workspace/target/step2-redis',
    ...envFlags,
    '--workdir', '/workspace',
    toolchainImage,
    'cargo', 'test', '-p', 'tokenforge-issuer', '--locked', '--offline', ...testArgs,
  ], { maxBuffer: 512 * 1024 });
  if (res.stdout) process.stdout.write(res.stdout);
}

try {
  await docker('volume', 'create', volume);
  volumeCreated = true;

  // 1. Primary valid Redis + bad-eviction Redis + bounded 2 MiB noeviction OOM Redis
  await startRedis(`${prefix}-main`, 'main');
  await startRedis(`${prefix}-bad`, 'bad', ['--maxmemory-policy', 'allkeys-lru']);
  await startRedis(`${prefix}-oom`, 'oom', ['--maxmemory-policy', 'noeviction'], 2097152);

  await runCargoTest({
    TOKENFORGE_ISSUER_REDIS_SOCKET: '/shared/main/redis.sock',
    TOKENFORGE_ISSUER_REDIS_BAD_SOCKET: '/shared/bad/redis.sock',
    TOKENFORGE_ISSUER_REDIS_OOM_SOCKET: '/shared/oom/redis.sock',
    TOKENFORGE_ISSUER_REDIS_PHASE: 'create',
    TOKENFORGE_ISSUER_REDIS_RESTART_DIR: '/shared/restart-state',
  }, ['--features', 'fault-injection', '--test', 'redis_store', '--', '--ignored', '--test-threads=1', '--nocapture']);

  // 2. Stop main Redis completely and replace it with an empty restarted Redis on the SAME socket path
  await stopContainer(`${prefix}-main`);
  await startRedis(`${prefix}-restarted`, 'main');

  await runCargoTest({
    TOKENFORGE_ISSUER_REDIS_SOCKET: '/shared/main/redis.sock',
    TOKENFORGE_ISSUER_REDIS_PHASE: 'open-after-restart',
    TOKENFORGE_ISSUER_REDIS_RESTART_DIR: '/shared/restart-state',
  }, ['--test', 'redis_store', '--', '--ignored', '--exact', 'redis_restart_replacement_and_bad_config_refused', '--nocapture']);

  console.log(JSON.stringify({
    suite: 'issuer-redis-isolated',
    passed: true,
    target_dir: 'product/rust/target/step2-redis',
    cleanup_pending: false,
  }));
} finally {
  for (const name of [...containers]) {
    await stopContainer(name);
  }
  if (volumeCreated) {
    await docker('volume', 'rm', volume).catch(() => {});
  }
}
