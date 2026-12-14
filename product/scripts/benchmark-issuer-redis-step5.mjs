// Step 5 benchmark campaign controller:
//   --baseline-s : measures matched release SQLite Lane A (c=1 + cached_retry) BEFORE threshold freeze
//   default      : full paired S-vs-R Lane A (5 alternating pairs) + Lane B (3-period E2E slice for S & R)
// Zero fault-injection/storage-measurement features; strict prefix-owned cleanup and raw-sample accounting.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { cpus, release, totalmem } from 'node:os';
import { performance } from 'node:perf_hooks';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import * as c from '../web/src/protocol.ts';
import { summary } from './benchmark-stats.mjs';
import { FiveClientRuntime } from './five-client-runtime.mjs';
import { SeparatedRuntime, bind, common, context, docker, node, redis, root } from './separated-runtime.mjs';
import { chunkedSleep, computeStep3SourceHashes, policyEpochRemainingMs, sha256 } from './verify-issuer-redis-step3.mjs';
import {
  STEP5_BASELINE_SCHEMA,
  STEP5_BIN_DIR,
  STEP5_IMAGES,
  STEP5_REPORT_SCHEMA,
  evaluateAdoptionCriteria,
  readStep5BinaryHashes,
  recomputePairedSummary,
  recomputeWorkloadStats,
  validateStep5BuildReceipt,
  validateStep5Report,
  validateStep5BaselineReport,
} from './verify-issuer-redis-step5.mjs';

const exec = promisify(execFile);
const require = createRequire(new URL('../web/package.json', import.meta.url));
const { build } = require('esbuild');

const BUILD_RECEIPT_REL = 'product/.runtime/issuer-redis-step5-build.json';
const MANIFEST_REL = 'product/contracts/issuer-redis-benchmark-1.json';
const PUBLIC_RECEIPT_REL = 'product/docs/step5-issuer-redis-benchmark-receipt.json';
const PUBLIC_SHA_REL = 'product/docs/step5-issuer-redis-benchmark-receipt.sha256';

const baselineSOnly = process.argv.includes('--baseline-s');
const allowDirty = process.argv.includes('--allow-dirty');
assert.ok(
  process.argv.slice(2).every(a => a === '--baseline-s' || a === '--allow-dirty'),
  'Usage: node product/scripts/benchmark-issuer-redis-step5.mjs [--baseline-s] [--allow-dirty]',
);

const runStart = performance.now();
const manifestRaw = await readFile(root + MANIFEST_REL, 'utf8');
const manifestSha256 = sha256(Buffer.from(manifestRaw, 'utf8'));
const manifest = JSON.parse(manifestRaw);

if (!baselineSOnly) {
  assert.equal(manifest.adoption_target.frozen_before_r, true, 'freeze adoption threshold in manifest before scoring R');
  assert.equal(manifest.adoption_target.status, 'frozen-pre-r', 'manifest adoption_target.status must be frozen-pre-r');
  for (const w of manifest.lane_a.workloads) {
    if (w.mode === 'scheduled') {
      assert.ok(typeof w.target_rps === 'number' && w.target_rps > 0, `scheduled workload ${w.id} missing frozen target_rps`);
    }
  }
}

const sourceCommit = (await exec('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim();
const dirty = !!(await exec('git', ['status', '--porcelain', '--', 'product'], { cwd: root })).stdout.trim();
if (!allowDirty) {
  assert.equal(dirty, false, 'commit clean product changes before running Step 5 benchmark');
}

const sourceHashes = await computeStep3SourceHashes(root);
const buildReceipt = JSON.parse(await readFile(root + BUILD_RECEIPT_REL, 'utf8'));
validateStep5BuildReceipt(buildReceipt, { requireClean: !allowDirty });
if (!allowDirty) {
  assert.equal(buildReceipt.source.commit, sourceCommit, 'build receipt commit mismatch with HEAD');
  assert.deepEqual(
    {
      rust_contracts_fixtures_sha256: buildReceipt.source.rust_contracts_fixtures_sha256,
      runtime_scripts_web_control_sha256: buildReceipt.source.runtime_scripts_web_control_sha256,
      product_source_sha256: buildReceipt.source.product_source_sha256,
    },
    sourceHashes,
    'build receipt source hash mismatch with current tree',
  );
}

const { step5Bins, untouchedDebug } = await readStep5BinaryHashes(root);
assert.deepEqual(step5Bins, buildReceipt.step5_binaries, 'isolated Step 5 release binaries mismatch');
assert.deepEqual(untouchedDebug, buildReceipt.untouched_debug_binaries, 'default debug binaries changed');

const imageIds = {};
for (const ref of STEP5_IMAGES) {
  imageIds[ref] = JSON.parse((await docker('image', 'inspect', ref)).stdout)[0].Id;
}
assert.equal(imageIds['tokenforge-product-toolchain:rust-1.89.0'], buildReceipt.toolchain_image, 'toolchain image mismatch');

const info = JSON.parse((await docker('info', '--format', '{{json .}}')).stdout);
const machine = {
  docker_version: info.ServerVersion,
  docker_os: info.OSType,
  docker_arch: info.Architecture,
  docker_cpus: info.NCPU,
  docker_memory_bytes: info.MemTotal,
  docker_kernel: info.KernelVersion,
  driver_node: process.version,
  driver_cpu_model: cpus()[0]?.model ?? 'unknown',
  driver_logical_cpus: cpus().length,
  driver_total_memory_bytes: totalmem(),
  driver_os_release: release(),
  power_and_thermal_state: 'not-collected',
};

const runTag = Date.now().toString(16);
const evidenceDir = root + `product/evidence/issuer-redis-step5-${baselineSOnly ? 'baseline-s-' : ''}${runTag}`;
await mkdir(root + 'product/.runtime', { recursive: true });
await mkdir(evidenceDir, { recursive: true });

const laneABundleRel = `product/.runtime/step5-lane-a-driver-${runTag}.mjs`;
await build({
  entryPoints: [root + 'product/scripts/step5-lane-a-driver.mjs'],
  outfile: root + laneABundleRel,
  bundle: true,
  platform: 'node',
  external: ['node:*'],
  format: 'esm',
  target: 'node24',
  legalComments: 'eof',
});
const driverBundleSha256 = sha256(await readFile(root + laneABundleRel));

let laneBBundleRel = null;
let laneBBundleSha256 = null;
if (!baselineSOnly) {
  laneBBundleRel = `product/.runtime/step5-lane-b-client-${runTag}.mjs`;
  await build({
    entryPoints: [root + 'product/scripts/issuer-storage-client.mjs'],
    outfile: root + laneBBundleRel,
    bundle: true,
    platform: 'browser',
    external: ['node:*'],
    format: 'esm',
    target: 'es2022',
    legalComments: 'eof',
    plugins: [{
      name: 'suppress-egress-entrypoint',
      setup(b) {
        b.onLoad({ filter: /[\\/]egress-client\.mjs$/ }, async args => {
          const text = await readFile(args.path, 'utf8');
          const marker = "if(process.argv[1]&&resolve(process.argv[1]).toLowerCase()===fileURLToPath(import.meta.url).toLowerCase()){";
          assert.equal(text.split(marker).length, 2, 'only imported egress-client standalone entrypoint suppressed');
          return { contents: text.replace(marker, 'if(false){'), loader: 'js' };
        });
      },
    }],
  });
  laneBBundleSha256 = sha256(await readFile(root + laneBBundleRel));
}

const ownedPrefixes = [];
const cleanups = [];

async function inspectOwnedLeftovers(prefixes) {
  const out = {};
  for (const pfx of prefixes) {
    const uniq = async (...args) => {
      const s = (await docker(...args)).stdout.trim();
      return s ? s.split(/\r?\n/) : [];
    };
    const cs = new Set([
      ...(await uniq('ps', '-a', '--filter', `label=tokenforge.owner=${pfx}`, '--format', '{{.Names}}')),
      ...(await uniq('ps', '-a', '--filter', `name=${pfx}`, '--format', '{{.Names}}')),
    ]);
    const vs = new Set([
      ...(await uniq('volume', 'ls', '--filter', `label=tokenforge.owner=${pfx}`, '--format', '{{.Name}}')),
      ...(await uniq('volume', 'ls', '--filter', `name=${pfx}`, '--format', '{{.Name}}')),
    ]);
    const ns = new Set([
      ...(await uniq('network', 'ls', '--filter', `label=tokenforge.owner=${pfx}`, '--format', '{{.Name}}')),
      ...(await uniq('network', 'ls', '--filter', `name=${pfx}`, '--format', '{{.Name}}')),
    ]);
    out[pfx] = { containers: cs.size, volumes: vs.size, networks: ns.size };
  }
  return out;
}

async function readContainerCgroup(containerName) {
  const rawCpu = (await docker('exec', containerName, 'cat', '/sys/fs/cgroup/cpu.stat')).stdout;
  const cpu = {};
  for (const line of rawCpu.trim().split('\n')) {
    const [k, v] = line.trim().split(/\s+/);
    if (['usage_usec', 'user_usec', 'system_usec', 'nr_periods', 'nr_throttled', 'throttled_usec'].includes(k)) {
      const n = Number(v);
      assert.ok(Number.isSafeInteger(n) && n >= 0);
      cpu[k] = n;
    }
  }
  const peak = Number((await docker('exec', containerName, 'cat', '/sys/fs/cgroup/memory.peak')).stdout.trim());
  assert.ok(Number.isSafeInteger(peak) && peak >= 0);
  return { cpu, lifetime_peak_memory_bytes: peak };
}

async function readContainerLimits(containerName) {
  const info = JSON.parse((await docker('container', 'inspect', containerName)).stdout)[0];
  return {
    memory_bytes: info.HostConfig.Memory ?? 0,
    pids_limit: info.HostConfig.PidsLimit ?? 0,
    nano_cpus: info.HostConfig.NanoCpus ?? 0,
    cpu_quota: info.HostConfig.CpuQuota ?? 0,
    cpu_period: info.HostConfig.CpuPeriod ?? 0,
    cgroup_namespace: info.HostConfig.CgroupnsMode ?? 'host',
  };
}

async function readRedisStats(containerName) {
  const memRaw = (await docker('exec', containerName, 'redis-cli', '-s', '/issuer-redis/redis.sock', 'INFO', 'memory')).stdout;
  const statsRaw = (await docker('exec', containerName, 'redis-cli', '-s', '/issuer-redis/redis.sock', 'INFO', 'stats')).stdout;
  const dbsize = Number((await docker('exec', containerName, 'redis-cli', '-s', '/issuer-redis/redis.sock', '--raw', 'DBSIZE')).stdout.trim());
  const parseField = (raw, key) => {
    const m = raw.match(new RegExp(`^${key}:([^\\r\\n]+)`, 'm'));
    return m ? m[1].trim() : null;
  };
  return {
    info: {
      used_memory_bytes: Number(parseField(memRaw, 'used_memory')),
      used_memory_peak_bytes: Number(parseField(memRaw, 'used_memory_peak')),
      used_memory_rss_bytes: Number(parseField(memRaw, 'used_memory_rss')),
      maxmemory_bytes: Number(parseField(memRaw, 'maxmemory')),
      maxmemory_policy: parseField(memRaw, 'maxmemory_policy'),
      evicted_keys: Number(parseField(statsRaw, 'evicted_keys')),
    },
    dbsize,
  };
}

async function inspectRedisSettlement(containerName, serviceId) {
  const lua = `
    local s = ARGV[1]
    local gkeys = redis.call('KEYS', 'tf:issuer:v1:' .. s .. ':grant:*')
    local okeys = redis.call('KEYS', 'tf:issuer:v1:' .. s .. ':op:*')
    local akeys = redis.call('KEYS', 'tf:issuer:v1:' .. s .. ':alloc:*')
    local completed = 0
    local reserved = 0
    local alloc_sum = 0
    for _, k in ipairs(okeys) do
      local st = redis.call('HGET', k, 'state')
      if st == 'COMPLETED' then completed = completed + 1
      elseif st == 'RESERVED' then reserved = reserved + 1 end
    end
    for _, k in ipairs(akeys) do
      local v = tonumber(redis.call('HGET', k, 'allocated') or '0')
      alloc_sum = alloc_sum + v
    end
    return cjson.encode({ grants = #gkeys, completed_operations = completed, reserved_operations = reserved, allocated_tokens = alloc_sum })
  `;
  const raw = (await docker('exec', containerName, 'redis-cli', '-s', '/issuer-redis/redis.sock', '--raw', 'EVAL', lua, '0', serviceId)).stdout.trim();
  return { backend: 'redis', ...JSON.parse(raw) };
}

function attachDriverRpc(child) {
  let pending = null;
  let closed = false;
  let readyPromise;
  const lines = createInterface({ input: child.stdout });
  readyPromise = new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('driver startup timeout')), 20000);
    pending = { resolve, reject, t, ready: true };
  });
  lines.on('line', line => {
    if (!pending) return;
    const p = pending;
    pending = null;
    clearTimeout(p.t);
    try {
      const msg = JSON.parse(line);
      if (p.ready) {
        if (msg.ready === true) p.resolve(true);
        else p.reject(new Error('unexpected driver ready message'));
      } else {
        if (msg.ok) p.resolve(msg.data);
        else p.reject(new Error(msg.error ?? 'driver rpc error'));
      }
    } catch {
      p.reject(new Error('invalid driver json reply'));
    }
  });
  const onFail = () => {
    closed = true;
    if (pending) {
      const p = pending;
      pending = null;
      clearTimeout(p.t);
      p.reject(new Error('driver closed'));
    }
  };
  child.on('error', onFail);
  child.on('exit', onFail);
  child.stdin.on('error', onFail);

  let reqId = 1;
  return {
    ready: readyPromise,
    call(op, input = {}, timeoutMs = 120000) {
      if (closed) return Promise.reject(new Error('driver already closed'));
      assert.equal(pending, null, 'concurrent driver rpc call unsupported');
      const id = reqId++;
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => {
          pending = null;
          reject(new Error(`driver rpc timeout (${op})`));
        }, timeoutMs);
        pending = { resolve, reject, t, ready: false };
        child.stdin.write(JSON.stringify({ id, op, input }) + '\n');
      });
    },
  };
}

async function runLaneAHalf(backend, { subsetOnly = false } = {}) {
  const r = new SeparatedRuntime('step5-lane-a-' + backend, {
    issuerStorage: backend,
    binariesDir: STEP5_BIN_DIR,
    onCheck: () => {},
  });
  ownedPrefixes.push(r.prefix);
  let finished = false;
  const finishOnce = async () => {
    if (!finished) {
      finished = true;
      await r.finish();
    }
  };
  cleanups.push(finishOnce);

  let driverName = null;
  let driverChild = null;
  let fenced = false;
  try {
    stage = `lane-a-${backend}-provision`;
    await r.provisionState();
    stage = `lane-a-${backend}-start`;
    await r.startGeneration();
    const idBefore = JSON.stringify([
      (await docker('container', 'inspect', r.issuer.name)).stdout,
      backend === 'redis' ? (await docker('container', 'inspect', r.issuerRedis.name)).stdout : '',
      (await docker('container', 'inspect', r.coordinator.name)).stdout,
    ].map(s => (s ? JSON.parse(s)[0].State.StartedAt + ':' + JSON.parse(s)[0].State.Pid : '')));

    driverName = `${r.prefix}-driver`;
    r.names.push(driverName);
    const driverArgs = [
      ...context,
      'run', '-i', '--name', driverName,
      '--label', `tokenforge.owner=${r.prefix}`,
      '--stop-signal=SIGINT',
      '--pull=never', '--network=none', '--read-only',
      '--log-driver=none', '--user', '10001:10001',
      '--cap-drop=ALL', '--security-opt=no-new-privileges:true',
      '--cpus=2', '--memory=1g', '--pids-limit=128',
      '--tmpfs', '/tmp:rw,nosuid,size=32m,uid=10001,gid=10001,mode=0700',
      ...r.sub('config', '/config', true),
      ...r.sub('admission', '/admission'),
      ...r.sub('issuer-public', '/issuer-public'),
      ...bind(laneABundleRel, '/driver.mjs'),
      node, 'node', '/driver.mjs',
    ];
    driverChild = spawn('docker', driverArgs, { stdio: ['pipe', 'pipe', 'pipe'] });
    driverChild.stderr.on('data', b => {
      const s = b.toString().trim();
      if (s) console.error(`[driver-stderr ${backend}] ${s.slice(0, 120)}`);
    });
    r.children.push(driverChild);
    stage = `lane-a-${backend}-driver-ready`;
    const driver = attachDriverRpc(driverChild);
    await driver.ready;

    const driverHostLimits = await readContainerLimits(driverName);
    const issuerLimits = await readContainerLimits(r.issuer.name);
    const issuerRedisLimits = backend === 'redis' ? await readContainerLimits(r.issuerRedis.name) : null;

    const specs = subsetOnly
      ? manifest.lane_a.workloads.filter(w => w.concurrency === 1)
      : manifest.lane_a.workloads;

    const prepInput = {
      warmup: manifest.lane_a.warmup,
      workloads: specs,
      http_timeout_ms: manifest.lane_a.http_timeout_ms,
    };
    stage = `lane-a-${backend}-prepare`;
    const prepRes = await driver.call('prepare', prepInput, 180000);
    console.log(`  [${backend}] prepared ${prepRes.pre_registered_grants} grants in ${prepRes.prep_ms.toFixed(0)}ms`);
    stage = `lane-a-${backend}-warmup`;
    const warmupRes = await driver.call('warmup', prepInput, 60000);
    const driverCpuBefore = await driver.call('driver-stats');

    const issuerCgroupBefore = await readContainerCgroup(r.issuer.name);
    const redisCgroupBefore = backend === 'redis' ? await readContainerCgroup(r.issuerRedis.name) : null;
    const redisStatsBefore = backend === 'redis' ? await readRedisStats(r.issuerRedis.name) : null;

    const workloadResults = [];
    let totalRegAcceptedInWorkloads = 0;
    for (const spec of specs) {
      stage = `lane-a-${backend}-workload-${spec.id}`;
      const rawRes = await driver.call('run-workload', {
        spec,
        opts: {
          http_timeout_ms: manifest.lane_a.http_timeout_ms,
          scheduler_max_lag_ms: manifest.lane_a.scheduler_max_lag_ms,
        },
      }, 60000);
      const stats = recomputeWorkloadStats(rawRes.raw_records, spec, rawRes.wall_ms);
      if (spec.kind === 'new_register') totalRegAcceptedInWorkloads += stats.accepted_new_batches;
      workloadResults.push({
        id: spec.id,
        kind: spec.kind,
        method: spec.method,
        route: spec.route,
        batch_size: spec.batch_size,
        concurrency: spec.concurrency,
        mode: spec.mode,
        target_rps: spec.target_rps,
        offer_elapsed_ms: rawRes.offer_elapsed_ms,
        drain_elapsed_ms: rawRes.drain_elapsed_ms,
        wall_ms: rawRes.wall_ms,
        raw_records: rawRes.raw_records,
        stats,
      });
    }

    const issuerCgroupAfter = await readContainerCgroup(r.issuer.name);
    const redisCgroupAfter = backend === 'redis' ? await readContainerCgroup(r.issuerRedis.name) : null;
    const redisStatsAfter = backend === 'redis' ? await readRedisStats(r.issuerRedis.name) : null;
    const driverCpuAfter = await driver.call('driver-stats');

    stage = `lane-a-${backend}-settle`;
    const coordStatus = (await r.control({ action: 'status' })).state;
    assert.equal(coordStatus, 'ACTIVE', 'coordinator status changed during Lane A half');

    const idAfter = JSON.stringify([
      (await docker('container', 'inspect', r.issuer.name)).stdout,
      backend === 'redis' ? (await docker('container', 'inspect', r.issuerRedis.name)).stdout : '',
      (await docker('container', 'inspect', r.coordinator.name)).stdout,
    ].map(s => (s ? JSON.parse(s)[0].State.StartedAt + ':' + JSON.parse(s)[0].State.Pid : '')));
    const identitiesUnchanged = idBefore === idAfter;

    const storeSettlementBeforeFence = backend === 'redis'
      ? await inspectRedisSettlement(r.issuerRedis.name, r.seed.policy.service_id)
      : null;

    const fenceReply = await r.control({ action: 'fence' });
    fenced = fenceReply.fence?.fence_complete === true;
    await r.stop(r.issuer);

    let storeSettlement;
    if (backend === 'sqlite') {
      const sqlInsp = JSON.parse((await docker(
        'run', '--rm', ...common(), ...r.sub('state', '/state', true),
        ...bind('product/scripts/inspect-issuer-storage-pilot.mjs', '/inspect.mjs'),
        node, 'node', '/inspect.mjs',
      )).stdout);
      storeSettlement = {
        grants: sqlInsp.grants,
        completed_operations: sqlInsp.completed_operations,
        reserved_operations: sqlInsp.reserved_operations,
        allocated_tokens: sqlInsp.allocated_tokens,
      };
    } else {
      storeSettlement = {
        grants: storeSettlementBeforeFence.grants,
        completed_operations: storeSettlementBeforeFence.completed_operations,
        reserved_operations: storeSettlementBeforeFence.reserved_operations,
        allocated_tokens: storeSettlementBeforeFence.allocated_tokens,
      };
    }

    const expectedTotalGrants = prepRes.pre_registered_grants + manifest.lane_a.warmup.register + totalRegAcceptedInWorkloads;
    assert.equal(storeSettlement.reserved_operations, 0);
    assert.equal(storeSettlement.grants, expectedTotalGrants, 'settled grant count mismatch with offered/accepted registrations');

    await finishOnce();

    return {
      backend,
      profile_label: backend === 'sqlite' ? 'S' : 'R',
      prefix: r.prefix,
      runtime_state: 'PASS',
      prep_ms: prepRes.prep_ms,
      total_grants_provisioned: expectedTotalGrants,
      warmup: warmupRes,
      workloads: workloadResults,
      telemetry: {
        issuer: {
          host_limits: issuerLimits,
          cgroup_before: issuerCgroupBefore,
          cgroup_after: issuerCgroupAfter,
          cpu_delta_usec: issuerCgroupAfter.cpu.usage_usec - issuerCgroupBefore.cpu.usage_usec,
          lifetime_peak_memory_bytes: issuerCgroupAfter.lifetime_peak_memory_bytes,
        },
        issuer_redis: backend === 'redis'
          ? {
            host_limits: issuerRedisLimits,
            cgroup_before: redisCgroupBefore,
            cgroup_after: redisCgroupAfter,
            cpu_delta_usec: redisCgroupAfter.cpu.usage_usec - redisCgroupBefore.cpu.usage_usec,
            lifetime_peak_memory_bytes: redisCgroupAfter.lifetime_peak_memory_bytes,
            info_before: redisStatsBefore.info,
            info_after: redisStatsAfter.info,
            dbsize_before: redisStatsBefore.dbsize,
            dbsize_after: redisStatsAfter.dbsize,
          }
          : null,
        driver: {
          host_limits: driverHostLimits,
          cpu_user_us: driverCpuAfter.cpu_user_us - driverCpuBefore.cpu_user_us,
          cpu_system_us: driverCpuAfter.cpu_system_us - driverCpuBefore.cpu_system_us,
          rss_after_bytes: driverCpuAfter.rss_after_bytes,
        },
      },
      store_settlement: storeSettlement,
      identities_unchanged: identitiesUnchanged,
      coordinator_status_after: coordStatus,
      cleanup: { fence: fenced, removed: r.cleanup === true },
    };
  } finally {
    if (driverChild && driverChild.exitCode === null) {
      driverChild.stdin?.end();
    }
    await finishOnce().catch(() => {});
  }
}

async function runLaneBSlice(backend) {
  class Step5LaneBRuntime extends FiveClientRuntime {
    constructor() {
      super({
        rolling: true,
        issuerStorage: backend,
        binariesDir: STEP5_BIN_DIR,
        compose: false,
      });
    }
    async actor(label, network, script, args = [], sidecar = false) {
      return super.actor(label, network, !sidecar && /^client-[a-e]$/.test(label) ? laneBBundleRel : script, args, sidecar);
    }
  }

  const r = new Step5LaneBRuntime();
  ownedPrefixes.push(r.prefix);
  let finished = false;
  const finishOnce = async () => {
    if (!finished) {
      finished = true;
      await r.finish();
    }
  };
  cleanups.push(finishOnce);
  const start = performance.now();
  const samples = [];
  const rounds = [];
  let fenced = false;

  try {
    await r.startNetwork();
    const p = r.seed.policy;
    const q = p.rolling;
    const clocks = {
      quota_period_ms: q.quota_period_ms,
      voucher_ttl_ms: q.voucher_ttl_ms,
      token_ttl_ms: q.token_ttl_ms,
      generation_ms: p.window_end_ms - p.window_start_ms,
    };
    assert.deepEqual(clocks, { quota_period_ms: 60000, voucher_ttl_ms: 30000, token_ttl_ms: 120000, generation_ms: 3600000 });

    const issuerLimits = await readContainerLimits(r.issuer.name);
    const issuerRedisLimits = backend === 'redis' ? await readContainerLimits(r.issuerRedis.name) : null;

    for (let i = 0; i < 5; i += 1) {
      await r.clients[i].call('setup', { ca: r.ca, policy: p, code: r.seed.codes[i] });
      assert.equal((await r.clients[i].call('enable-exact-retry')).enabled, true);
    }

    const identity = await r.serviceIdentity();
    const issuerCgroupBefore = await readContainerCgroup(r.issuer.name);
    const redisCgroupBefore = backend === 'redis' ? await readContainerCgroup(r.issuerRedis.name) : null;
    const redisStatsBefore = backend === 'redis' ? await readRedisStats(r.issuerRedis.name) : null;

    const bounds = now => {
      const s = q.quota_anchor_ms + Math.floor((now - q.quota_anchor_ms) / q.quota_period_ms) * q.quota_period_ms;
      return { start_ms: s, end_ms: s + q.quota_period_ms };
    };
    let period = bounds(Date.now());
    if (period.end_ms - Date.now() < manifest.lane_b.minimum_first_period_remaining_ms) {
      await chunkedSleep(period.end_ms - Date.now() + manifest.lane_b.boundary_guard_ms, {
        maxChunkMs: 15000,
        maxTotalMs: 65000,
      });
      period = bounds(Date.now());
    }

    for (let round = 1; round <= 3; round += 1) {
      if (round > 1) {
        const target = rounds.at(-1).end_ms;
        await chunkedSleep(Math.max(0, target - Date.now() + manifest.lane_b.boundary_guard_ms), {
          maxChunkMs: 15000,
          maxTotalMs: 65000,
        });
        period = bounds(Date.now());
        assert.equal(period.start_ms, target, 'unexpected quota period boundary drift');
      }
      console.log(`[Lane B / ${backend}] round ${round}/3`);
      const before = await r.observeNetwork();
      const row = { round, ...period, before, after: null, authority: null };
      rounds.push(row);

      for (let i = 0; i < 5; i += 1) {
        const acq = await r.clients[i].call('measure-acquire');
        assert.equal(acq.accepted, true, `Lane B ${backend} R${round} C${i} acquire failed`);
        assert.equal(acq.count, 5);
        const retry = await r.clients[i].call('measure-cached-retry');
        assert.equal(retry.accepted, true, `Lane B ${backend} R${round} C${i} cached retry failed`);
        assert.equal(retry.identical_response, true);
        const readRes = await r.clients[i].call('read');
        assert.equal(readRes.delivered, true, `Lane B ${backend} R${round} C${i} control read failed`);

        samples.push({
          round,
          client: manifest.lane_b.principals[i],
          acquisition: { accepted: acq.accepted, count: acq.count, duration_ms: acq.duration_ms },
          cached_retry: {
            accepted: retry.accepted,
            status: retry.status,
            identical_response: retry.identical_response,
            duration_ms: retry.duration_ms,
          },
          control_delivered: readRes.delivered,
        });
      }

      row.after = await r.observeNetwork();
      row.authority = (await r.control({ action: 'status' })).state;
      assert.equal(row.authority, 'ACTIVE');
    }

    const issuerCgroupAfter = await readContainerCgroup(r.issuer.name);
    const redisCgroupAfter = backend === 'redis' ? await readContainerCgroup(r.issuerRedis.name) : null;
    const redisStatsAfter = backend === 'redis' ? await readRedisStats(r.issuerRedis.name) : null;

    const identitiesUnchanged = (await r.serviceIdentity()) === identity;
    let commonEgress = true;
    for (const actor of r.clients) {
      const stats = await actor.call('path-stats');
      if (stats.egress_peers.length !== 1 || stats.egress_peers[0] !== r.proxyIp) commonEgress = false;
    }

    const redisSettlementBeforeFence = backend === 'redis'
      ? await inspectRedisSettlement(r.issuerRedis.name, p.service_id)
      : null;

    const fence = await r.fence();
    fenced = fence.fence_complete === true;
    assert.equal(fenced, true);
    await r.stop(r.issuer);

    let settledStore;
    if (backend === 'sqlite') {
      const sqlInsp = JSON.parse((await docker(
        'run', '--rm', ...common(), ...r.sub('state', '/state', true),
        ...bind('product/scripts/inspect-issuer-storage-pilot.mjs', '/inspect.mjs'),
        node, 'node', '/inspect.mjs',
      )).stdout);
      settledStore = { backend: 'sqlite', ...sqlInsp };
    } else {
      settledStore = redisSettlementBeforeFence;
    }

    await finishOnce();

    return {
      backend,
      profile_label: backend === 'sqlite' ? 'S' : 'R',
      state: 'PASS',
      prefix: r.prefix,
      clocks,
      samples,
      rounds,
      issuer_telemetry: {
        host_limits: issuerLimits,
        cgroup_before: issuerCgroupBefore,
        cgroup_after: issuerCgroupAfter,
        cpu_delta_usec: issuerCgroupAfter.cpu.usage_usec - issuerCgroupBefore.cpu.usage_usec,
        lifetime_peak_memory_bytes: issuerCgroupAfter.lifetime_peak_memory_bytes,
      },
      issuer_redis_telemetry: backend === 'redis'
        ? {
          host_limits: issuerRedisLimits,
          cgroup_before: redisCgroupBefore,
          cgroup_after: redisCgroupAfter,
          cpu_delta_usec: redisCgroupAfter.cpu.usage_usec - redisCgroupBefore.cpu.usage_usec,
          lifetime_peak_memory_bytes: redisCgroupAfter.lifetime_peak_memory_bytes,
          info_before: redisStatsBefore.info,
          info_after: redisStatsAfter.info,
          dbsize_before: redisStatsBefore.dbsize,
          dbsize_after: redisStatsAfter.dbsize,
        }
        : null,
      settled_store: settledStore,
      identities_unchanged: identitiesUnchanged,
      common_egress: commonEgress,
      summary: {
        sdk_acquisition: summary(samples.map(s => s.acquisition.duration_ms)),
        cached_retry_http: summary(samples.map(s => s.cached_retry.duration_ms)),
      },
      cleanup: { fence: fenced, removed: r.cleanup === true },
      elapsed_ms: performance.now() - start,
    };
  } finally {
    await finishOnce().catch(() => {});
  }
}

let stage = 'init';
if (baselineSOnly) {
  const report = {
    schema: STEP5_BASELINE_SCHEMA,
    at: new Date().toISOString(),
    mode: 'baseline-s-only',
    state: 'INCONCLUSIVE',
    source: {
      commit: sourceCommit,
      dirty,
      ...sourceHashes,
      unchanged_at_finish: false,
      normal_binaries_unchanged: false,
    },
    build: buildReceipt,
    images: imageIds,
    driver_bundle_sha256: driverBundleSha256,
    machine,
    manifest_sha256: manifestSha256,
    half: null,
    failure: null,
    cleanup: { all_removed: false, owned_leftovers: {} },
    elapsed_ms: 0,
  };
  try {
    stage = 'baseline-s-lane-a';
    console.log('[Step 5 Baseline S] Running SQLite release baseline (c=1 + cached_retry)...');
    report.half = await runLaneAHalf('sqlite', { subsetOnly: true });
    report.source.unchanged_at_finish = JSON.stringify(await computeStep3SourceHashes(root)) === JSON.stringify(sourceHashes);
    const afterBins = await readStep5BinaryHashes(root);
    report.source.normal_binaries_unchanged = JSON.stringify(afterBins.untouchedDebug) === JSON.stringify(untouchedDebug);
    const leftovers = await inspectOwnedLeftovers(ownedPrefixes);
    report.cleanup = {
      all_removed: Object.values(leftovers).every(c => c.containers === 0 && c.volumes === 0 && c.networks === 0),
      owned_leftovers: leftovers,
    };
    report.elapsed_ms = performance.now() - runStart;
    report.state = 'PASS';
    stage = 'validate-baseline';
    validateStep5BaselineReport(report, manifest);
  } catch (err) {
    console.error(`[Step 5 Baseline S failure] stage=${stage} msg=${String(err?.message ?? '').slice(0, 120)}`);
    report.state = err.code === 'ERR_ASSERTION' ? 'FAIL' : 'INCONCLUSIVE';
    report.failure = { stage, reason: err.code ?? err.name ?? 'error' };
  } finally {
    for (const fn of cleanups) await fn().catch(() => {});
    await unlink(root + laneABundleRel).catch(() => {});
    const leftovers = await inspectOwnedLeftovers(ownedPrefixes).catch(() => ({}));
    report.cleanup = {
      all_removed: Object.values(leftovers).every(c => c.containers === 0 && c.volumes === 0 && c.networks === 0),
      owned_leftovers: leftovers,
    };
    report.elapsed_ms = performance.now() - runStart;
    const raw = JSON.stringify(report, null, 2) + '\n';
    await writeFile(evidenceDir + '/report.json.tmp', raw, { mode: 0o600 });
    await rename(evidenceDir + '/report.json.tmp', evidenceDir + '/report.json');
    await writeFile(evidenceDir + '/report.sha256', sha256(Buffer.from(raw, 'utf8')) + '\n');
    console.log(JSON.stringify({
      mode: 'baseline-s-only',
      state: report.state,
      report: evidenceDir + '/report.json',
      summary: report.half?.workloads?.map(w => ({
        id: w.id,
        accepted: w.kind === 'cached_retry' ? w.stats.accepted_cached_retries : w.stats.accepted_new_batches,
        p50_ms: w.stats.accepted_latency_ms.p50_ms,
        p95_ms: w.stats.accepted_latency_ms.p95_ms,
        rps: w.kind === 'cached_retry' ? w.stats.cached_retries_per_sec : w.stats.new_batches_per_sec,
      })) ?? null,
    }));
    if (report.state !== 'PASS') process.exitCode = 1;
  }
} else {
  const report = {
    schema: STEP5_REPORT_SCHEMA,
    at: new Date().toISOString(),
    state: 'INCONCLUSIVE',
    source: {
      commit: sourceCommit,
      dirty,
      ...sourceHashes,
      unchanged_at_finish: false,
      normal_binaries_unchanged: false,
    },
    build: buildReceipt,
    images: imageIds,
    driver_bundle_sha256: driverBundleSha256,
    lane_b_bundle_sha256: laneBBundleSha256,
    machine,
    manifest,
    manifest_sha256: manifestSha256,
    frozen_before_r: manifest.adoption_target.frozen_before_r === true,
    durability_comparison: {
      S: manifest.profiles.S.durability_contract,
      R: manifest.profiles.R.durability_contract,
      unclaimed: 'Laptop container runs do not prove host power-loss durability, cross-host HA, or multi-issuer scaling; worker=Semaphore(1) and Mutex<Issuer> held equal across S and R.',
    },
    lane_a: {
      pairs: [],
      paired_summary: {},
      scheduled_admission_max_lag_ms: manifest.lane_a.scheduler_max_lag_ms,
    },
    lane_b: {
      pooled_with_lane_a: false,
      slices: [],
    },
    adoption_evaluation: null,
    cleanup: { all_removed: false, owned_leftovers: {} },
    elapsed_ms: 0,
    failure: null,
  };

  try {
    for (let i = 0; i < manifest.lane_a.repetitions; i += 1) {
      assert.ok(performance.now() - runStart < manifest.campaign_bounds.max_scored_duration_ms, 'campaign deadline exceeded');
      const order = manifest.lane_a.alternating_orders[i];
      stage = `lane-a-rep-${i + 1}`;
      console.log(`[Step 5 / Lane A] Pair ${i + 1}/${manifest.lane_a.repetitions} order=${order.join(' -> ')}`);
      const halves = [];
      for (const backend of order) {
        const half = await runLaneAHalf(backend, { subsetOnly: false });
        halves.push(half);
        console.log(`  [${backend}] prep=${half.prep_ms.toFixed(0)}ms b5_c1_p50=${half.workloads.find(w => w.id === 'issue_b5_c1').stats.accepted_latency_ms.p50_ms?.toFixed(2)}ms`);
      }
      report.lane_a.pairs.push({ repetition: i + 1, order, halves });
    }
    report.lane_a.paired_summary = recomputePairedSummary(report.lane_a.pairs, manifest);

    stage = 'lane-b-slices';
    for (const backend of manifest.lane_b.profiles) {
      assert.ok(performance.now() - runStart < manifest.campaign_bounds.max_scored_duration_ms, 'campaign deadline exceeded before Lane B');
      console.log(`[Step 5 / Lane B] 3-period end-to-end slice for ${backend}...`);
      const slice = await runLaneBSlice(backend);
      report.lane_b.slices.push(slice);
      console.log(`  [Lane B / ${backend}] sdk_p50=${slice.summary.sdk_acquisition.p50_ms.toFixed(2)}ms elapsed=${(slice.elapsed_ms / 1000).toFixed(1)}s`);
    }

    report.adoption_evaluation = evaluateAdoptionCriteria(report.lane_a.paired_summary, report.lane_b.slices, manifest);
    report.source.unchanged_at_finish = JSON.stringify(await computeStep3SourceHashes(root)) === JSON.stringify(sourceHashes);
    const afterBins = await readStep5BinaryHashes(root);
    report.source.normal_binaries_unchanged = JSON.stringify(afterBins.untouchedDebug) === JSON.stringify(untouchedDebug);
    const leftovers = await inspectOwnedLeftovers(ownedPrefixes);
    report.cleanup = {
      all_removed: Object.values(leftovers).every(c => c.containers === 0 && c.volumes === 0 && c.networks === 0),
      owned_leftovers: leftovers,
    };
    report.elapsed_ms = performance.now() - runStart;
    report.state = 'PASS';
    stage = 'validate-report';
    validateStep5Report(report, manifest, { manifestSha256, requirePass: true });
  } catch (err) {
    console.error(`[Step 5 failure] stage=${stage} msg=${String(err?.message ?? '').slice(0, 120)}`);
    report.state = err.code === 'ERR_ASSERTION' ? 'FAIL' : 'INCONCLUSIVE';
    report.failure = { stage, reason: err.code ?? err.name ?? 'error' };
  } finally {
    for (const fn of cleanups) await fn().catch(() => {});
    await unlink(root + laneABundleRel).catch(() => {});
    if (laneBBundleRel) await unlink(root + laneBBundleRel).catch(() => {});
    const leftovers = await inspectOwnedLeftovers(ownedPrefixes).catch(() => ({}));
    report.cleanup = {
      all_removed: Object.values(leftovers).every(c => c.containers === 0 && c.volumes === 0 && c.networks === 0),
      owned_leftovers: leftovers,
    };
    report.elapsed_ms = performance.now() - runStart;
    const raw = JSON.stringify(report, null, 2) + '\n';
    const rawSha = sha256(Buffer.from(raw, 'utf8'));
    await writeFile(evidenceDir + '/report.json.tmp', raw, { mode: 0o600 });
    await rename(evidenceDir + '/report.json.tmp', evidenceDir + '/report.json');
    await writeFile(evidenceDir + '/report.sha256', rawSha + '\n');
    if (report.state === 'PASS') {
      await writeFile(root + PUBLIC_RECEIPT_REL + '.tmp', raw, { mode: 0o600 });
      await rename(root + PUBLIC_RECEIPT_REL + '.tmp', root + PUBLIC_RECEIPT_REL);
      await writeFile(root + PUBLIC_SHA_REL, rawSha + '\n');
    }
    console.log(JSON.stringify({
      mode: 'full-paired-s-vs-r',
      state: report.state,
      target_met: report.adoption_evaluation?.target_met ?? null,
      elapsed_ms: report.elapsed_ms,
      report: evidenceDir + '/report.json',
      public_receipt: report.state === 'PASS' ? PUBLIC_RECEIPT_REL : null,
      failure: report.failure,
    }));
    if (report.state !== 'PASS') process.exitCode = 1;
  }
}
