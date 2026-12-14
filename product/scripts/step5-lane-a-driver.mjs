// Containerized Node 24 HTTP/1.1 AF_UNIX driver for Step 5 Lane A backend comparison.
// Connects directly to /admission/admission.sock and /issuer-public/issuer.sock inside Docker.
// Never emits tokens, vouchers, principals, keys, or raw protocol payloads on stdout/stderr.
import { request } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import { performance } from 'node:perf_hooks';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { publicVerif, TokenChallenge, TOKEN_TYPES } from '../web/node_modules/@cloudflare/privacypass-ts/lib/src/index.js';
import * as c from '../web/src/protocol.ts';
import { admissionDecision, waitUntil } from './benchmark-stats.mjs';

const isCliMain = Boolean(
  process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase(),
);
const hex16 = () => randomBytes(16).toString('hex');
const shaHex = bytes => createHash('sha256').update(bytes).digest('hex');

let policy = null;
let pDigest = null;
let issuerHost = null;
let spkiBytes = null;
let baseChallenge = null;

async function initConfig() {
  if (policy) return;
  const policyRaw = await readFile('/config/policy.json');
  policy = c.decode('Policy', policyRaw);
  pDigest = await c.policyDigest(policy);
  issuerHost = policy.issuer_origin.slice('https://'.length);
  spkiBytes = c.unb64(policy.issuer_key_spki_b64url, 342);
  baseChallenge = new TokenChallenge(TOKEN_TYPES.BLIND_RSA, issuerHost, randomBytes(32));
}

function httpPostUnix(role, path, bodyBuffer, timeoutMs) {
  const socketPath = role === 'admission' ? '/admission/admission.sock' : '/issuer-public/issuer.sock';
  const host = role === 'admission' ? 'issuer-admission.local' : issuerHost;
  const start = performance.now();
  return new Promise(resolve => {
    let settled = false;
    let timer;
    const done = res => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...res, ms: performance.now() - start });
    };
    const req = request(
      {
        socketPath,
        host,
        method: 'POST',
        path,
        agent: false,
        headers: {
          host,
          'content-type': 'application/json',
          'content-length': bodyBuffer.length,
          connection: 'close',
        },
      },
      res => {
        const chunks = [];
        let size = 0;
        res.on('data', chunk => {
          size += chunk.length;
          if (size > 131072) {
            req.destroy();
            done({ status: 0, outcome: 'driver_error', body: null });
          } else {
            chunks.push(chunk);
          }
        });
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          if (res.statusCode === 200) {
            done({ status: 200, outcome: 'accepted', body: buf });
            return;
          }
          let code = '';
          try {
            code = JSON.parse(buf.toString('utf8')).code ?? '';
          } catch {
            // ignore non-json error bodies
          }
          const map = {
            BUSY: 'busy',
            ISSUANCE_BUSY: 'busy',
            INVALID_REQUEST: 'refused_invalid',
            ADMISSION_DENIED: 'refused_denied',
            ISSUANCE_CONFLICT: 'refused_conflict',
            EXPIRED: 'refused_expired',
            GENERATION_RETIRED: 'refused_retired',
            DEPENDENCY_UNCERTAIN: 'refused_uncertain',
          };
          done({ status: res.statusCode ?? 0, outcome: map[code] ?? 'refused_http_other', body: buf });
        });
        res.on('error', () => done({ status: 0, outcome: 'transport_uncertain', body: null }));
      },
    );
    req.on('error', () => done({ status: 0, outcome: 'transport_uncertain', body: null }));
    timer = setTimeout(() => {
      done({ status: 0, outcome: 'timeout', body: null });
      req.destroy();
    }, timeoutMs);
    req.end(bodyBuffer);
  });
}

async function buildRegistrationItem(batchSize) {
  const blinded = [];
  for (let i = 0; i < batchSize; i += 1) {
    const client = new publicVerif.Client(publicVerif.BlindRSAMode.PSS);
    const tokReq = await client.createTokenRequest(baseChallenge, spkiBytes);
    blinded.push(c.b64(tokReq.serialize()));
  }
  const voucher = randomBytes(32);
  const descriptor = {
    profile: c.spec.profile,
    registration_id: hex16(),
    operation_id: hex16(),
    service_id: policy.service_id,
    generation_id: policy.generation_id,
    quota_epoch_id: policy.quota_epoch_id,
    policy_digest: pDigest,
    issuer_key_id: policy.issuer_key_id,
    suite: c.spec.suite,
    batch_count: batchSize,
    batch_digest: await c.batchDigest(policy, blinded),
    voucher_commitment: await c.hash(voucher),
  };
  const regObj = { profile: c.spec.profile, admission_principal: hex16(), descriptor };
  const regBytes = Buffer.from(c.encode('RegisterGrant', regObj));
  return { batchSize, blinded, voucher, descriptor, regBytes };
}

async function preRegisterIssueItem(item, timeoutMs) {
  const res = await httpPostUnix('admission', '/v2/private/register-grant', item.regBytes, timeoutMs);
  if (res.outcome !== 'accepted') {
    throw new Error(`prep registration refused: ${res.outcome} (${res.status})`);
  }
  const ack = c.decode('GrantAck', new Uint8Array(res.body));
  await c.validateAck(ack, item.descriptor, policy);
  const reqObj = {
    profile: c.spec.profile,
    grant_id: ack.grant_id,
    descriptor: item.descriptor,
    voucher_b64url: c.b64(item.voucher),
    blinded_requests_b64url: item.blinded,
  };
  const issueBytes = Buffer.from(c.encode('IssueRequest', reqObj));
  return { reqObj, issueBytes };
}

const pools = {
  warmup_register: [],
  warmup_b1: [],
  warmup_b5: [],
  workloads: new Map(),
};
const completedCachedPools = {
  1: [],
  5: [],
};
let preparedGrantsCount = 0;
let warmupDone = false;

async function prepareAll(input) {
  const start = performance.now();
  const httpTimeoutMs = input.http_timeout_ms ?? 5000;
  for (let i = 0; i < input.warmup.register; i += 1) {
    pools.warmup_register.push(await buildRegistrationItem(1));
  }
  for (let i = 0; i < input.warmup.issue_b1; i += 1) {
    const item = await buildRegistrationItem(1);
    pools.warmup_b1.push(await preRegisterIssueItem(item, httpTimeoutMs));
    preparedGrantsCount += 1;
  }
  for (let i = 0; i < input.warmup.issue_b5; i += 1) {
    const item = await buildRegistrationItem(5);
    pools.warmup_b5.push(await preRegisterIssueItem(item, httpTimeoutMs));
    preparedGrantsCount += 1;
  }

  for (const w of input.workloads) {
    const arr = [];
    if (w.kind === 'new_register') {
      for (let i = 0; i < w.max_requests; i += 1) {
        arr.push(await buildRegistrationItem(w.batch_size));
      }
    } else if (w.kind === 'new_issue') {
      for (let i = 0; i < w.max_requests; i += 1) {
        const item = await buildRegistrationItem(w.batch_size);
        arr.push(await preRegisterIssueItem(item, httpTimeoutMs));
        preparedGrantsCount += 1;
      }
    }
    pools.workloads.set(w.id, arr);
  }
  return { prepared: true, prep_ms: performance.now() - start, pre_registered_grants: preparedGrantsCount };
}

async function validateAndStoreCached(item, res, batchSize, collectPool = false) {
  if (res.outcome !== 'accepted') return res.outcome;
  try {
    const decoded = c.decode('IssueResponse', new Uint8Array(res.body));
    await c.validateIssueResponse(decoded, item.reqObj, policy);
    if (decoded.responses_b64url.length !== batchSize) return 'driver_error';
    if (collectPool) {
      completedCachedPools[batchSize].push({
        issueBytes: item.issueBytes,
        responseSha256: shaHex(res.body),
      });
    }
    return 'accepted';
  } catch {
    return 'driver_error';
  }
}

async function runWarmup(input) {
  const timeoutMs = input.http_timeout_ms ?? 5000;
  const stats = {
    register: { offered: 0, accepted: 0 },
    issue_b1: { offered: 0, accepted: 0 },
    issue_b5: { offered: 0, accepted: 0 },
    cached_retry_b1: { offered: 0, accepted: 0 },
    cached_retry_b5: { offered: 0, accepted: 0 },
    pooled_in_scored_workloads: false,
  };

  for (const item of pools.warmup_register) {
    stats.register.offered += 1;
    const res = await httpPostUnix('admission', '/v2/private/register-grant', item.regBytes, timeoutMs);
    if (res.outcome === 'accepted') stats.register.accepted += 1;
  }
  const b1Done = [];
  for (const item of pools.warmup_b1) {
    stats.issue_b1.offered += 1;
    const res = await httpPostUnix('issuer', '/v2/holder/issue', item.issueBytes, timeoutMs);
    const out = await validateAndStoreCached(item, res, 1, false);
    if (out === 'accepted') {
      stats.issue_b1.accepted += 1;
      b1Done.push({ issueBytes: item.issueBytes, responseSha256: shaHex(res.body) });
    }
  }
  const b5Done = [];
  for (const item of pools.warmup_b5) {
    stats.issue_b5.offered += 1;
    const res = await httpPostUnix('issuer', '/v2/holder/issue', item.issueBytes, timeoutMs);
    const out = await validateAndStoreCached(item, res, 5, false);
    if (out === 'accepted') {
      stats.issue_b5.accepted += 1;
      b5Done.push({ issueBytes: item.issueBytes, responseSha256: shaHex(res.body) });
    }
  }
  for (let i = 0; i < input.warmup.cached_retry_b1; i += 1) {
    stats.cached_retry_b1.offered += 1;
    const entry = b1Done[i % b1Done.length];
    const res = await httpPostUnix('issuer', '/v2/holder/issue', entry.issueBytes, timeoutMs);
    if (res.outcome === 'accepted' && shaHex(res.body) === entry.responseSha256) stats.cached_retry_b1.accepted += 1;
  }
  for (let i = 0; i < input.warmup.cached_retry_b5; i += 1) {
    stats.cached_retry_b5.offered += 1;
    const entry = b5Done[i % b5Done.length];
    const res = await httpPostUnix('issuer', '/v2/holder/issue', entry.issueBytes, timeoutMs);
    if (res.outcome === 'accepted' && shaHex(res.body) === entry.responseSha256) stats.cached_retry_b5.accepted += 1;
  }
  warmupDone = true;
  return stats;
}

export async function executeClosedLoopWorkload({ spec, items, execOne, httpTimeoutMs = 5000 }) {
  const drainMs = spec.drain_ms ?? 5000;
  const drainDeadlineWaitMs = Math.max(drainMs, httpTimeoutMs + 1000);
  const start = performance.now();
  const offerDeadline = start + spec.offer_ms;
  let cursor = 0;
  let offerClosed = false;
  let activeCount = 0;
  const indexedRecords = [];

  const worker = async () => {
    while (true) {
      if (performance.now() >= offerDeadline) break;
      const idx = cursor;
      if (idx >= items.length) break;
      cursor += 1;
      const item = items[idx];
      let entry = { idx, outcome: 'driver_error', ms: 0, late: false };
      activeCount += 1;
      try {
        const r = await execOne(item);
        entry = { idx, outcome: r.outcome, ms: r.ms, late: offerClosed || performance.now() > offerDeadline };
      } catch {
        entry = { idx, outcome: 'driver_error', ms: 0, late: offerClosed || performance.now() > offerDeadline };
      } finally {
        activeCount -= 1;
        indexedRecords.push(entry);
      }
    }
  };

  const workers = Array.from({ length: spec.concurrency }, () => worker());
  let allWorkersDone = false;
  const workersPromise = Promise.all(workers).then(() => {
    allWorkersDone = true;
  });
  const offerWaitMs = Math.max(0, offerDeadline - performance.now());
  let offerTimer;
  await Promise.race([
    workersPromise,
    new Promise(resolveTimer => {
      offerTimer = setTimeout(resolveTimer, offerWaitMs);
    }),
  ]);
  clearTimeout(offerTimer);
  offerClosed = true;
  const offerElapsedMs = performance.now() - start;

  const drainStart = performance.now();
  let drainTimer;
  let drainTimedOut = false;
  await Promise.race([
    workersPromise,
    new Promise(resolveTimer => {
      drainTimer = setTimeout(() => {
        drainTimedOut = true;
        resolveTimer();
      }, drainDeadlineWaitMs);
    }),
  ]);
  clearTimeout(drainTimer);
  const drainElapsedMs = performance.now() - drainStart;
  const wallMs = performance.now() - start;
  if (drainTimedOut || !allWorkersDone || activeCount !== 0) {
    throw new Error(`incomplete drain in closed_loop ${spec.id}: active=${activeCount}`);
  }

  indexedRecords.sort((a, b) => a.idx - b.idx);
  return {
    offer_elapsed_ms: offerElapsedMs,
    drain_elapsed_ms: drainElapsedMs,
    wall_ms: wallMs,
    raw_records: indexedRecords.map(({ outcome, ms, late }) => ({ outcome, ms, late })),
  };
}

export async function executeScheduledWorkload({ spec, items, execOne, maxLagMs = 250 }) {
  const drainMs = spec.drain_ms ?? 5000;
  const start = performance.now();
  const pending = new Set();
  const indexedRecords = [];
  let offerClosed = false;
  const maxCount = Math.min(items.length, spec.max_requests);

  for (let i = 0; i < maxCount; i += 1) {
    const planned = (i * 1000) / spec.target_rps;
    if (spec.offer_ms && planned >= spec.offer_ms) break;
    await waitUntil(start + planned);
    const lagMs = performance.now() - start - planned;
    const decision = admissionDecision(pending.size, spec.concurrency, lagMs, maxLagMs);
    if (decision !== 'start') {
      indexedRecords.push({
        idx: i,
        outcome: decision === 'capacity' ? 'not_started_capacity' : 'not_started_scheduler_late',
        ms: null,
        late: false,
      });
      continue;
    }
    let task;
    task = (async () => {
      let entry = { idx: i, outcome: 'driver_error', ms: 0, late: false };
      try {
        const r = await execOne(items[i]);
        entry = { idx: i, outcome: r.outcome, ms: r.ms, late: offerClosed };
      } catch {
        entry = { idx: i, outcome: 'driver_error', ms: 0, late: offerClosed };
      } finally {
        indexedRecords.push(entry);
      }
    })().finally(() => pending.delete(task));
    pending.add(task);
  }

  offerClosed = true;
  const offerElapsedMs = performance.now() - start;
  const drainStart = performance.now();
  let drainTimer;
  let drainTimedOut = false;
  await Promise.race([
    Promise.all(pending),
    new Promise(resolveTimer => {
      drainTimer = setTimeout(() => {
        drainTimedOut = true;
        resolveTimer();
      }, drainMs);
    }),
  ]);
  clearTimeout(drainTimer);
  const drainElapsedMs = performance.now() - drainStart;
  const wallMs = performance.now() - start;
  if (drainTimedOut || pending.size !== 0) {
    throw new Error(`incomplete drain in scheduled ${spec.id}: pending=${pending.size}`);
  }

  indexedRecords.sort((a, b) => a.idx - b.idx);
  return {
    offer_elapsed_ms: offerElapsedMs,
    drain_elapsed_ms: drainElapsedMs,
    wall_ms: wallMs,
    raw_records: indexedRecords.map(({ outcome, ms, late }) => ({ outcome, ms, late })),
  };
}

async function runWorkload(spec, opts) {
  if (!warmupDone) throw new Error('warmup must complete before running scored workloads');
  const httpTimeoutMs = opts.http_timeout_ms ?? 5000;
  const maxLagMs = opts.scheduler_max_lag_ms ?? 250;

  if (spec.mode === 'fixed_sequential') {
    const cachedList = completedCachedPools[spec.batch_size];
    if (!cachedList || cachedList.length === 0) {
      throw new Error(`no completed envelopes available for cached_retry batch_size=${spec.batch_size}`);
    }
    const raw_records = [];
    const start = performance.now();
    for (let i = 0; i < spec.fixed_count; i += 1) {
      const target = cachedList[i % cachedList.length];
      let rec = { outcome: 'driver_error', ms: 0, late: false };
      try {
        const res = await httpPostUnix('issuer', '/v2/holder/issue', target.issueBytes, httpTimeoutMs);
        const outcome = res.outcome === 'accepted'
          ? (shaHex(res.body) === target.responseSha256 ? 'accepted' : 'retry_mismatch')
          : res.outcome;
        rec = { outcome, ms: res.ms, late: false };
      } catch {
        rec = { outcome: 'driver_error', ms: 0, late: false };
      } finally {
        raw_records.push(rec);
      }
    }
    const wall_ms = performance.now() - start;
    return {
      offer_elapsed_ms: wall_ms,
      drain_elapsed_ms: 0,
      wall_ms,
      raw_records,
    };
  }

  const items = pools.workloads.get(spec.id);
  if (!items || items.length === 0) throw new Error(`missing prebuilt pool for ${spec.id}`);

  const execOne = async item => {
    if (spec.kind === 'new_register') {
      const res = await httpPostUnix('admission', '/v2/private/register-grant', item.regBytes, httpTimeoutMs);
      if (res.outcome !== 'accepted') return { outcome: res.outcome, ms: res.ms };
      try {
        const ack = c.decode('GrantAck', new Uint8Array(res.body));
        await c.validateAck(ack, item.descriptor, policy);
        return { outcome: 'accepted', ms: res.ms };
      } catch {
        return { outcome: 'driver_error', ms: res.ms };
      }
    }
    const res = await httpPostUnix('issuer', '/v2/holder/issue', item.issueBytes, httpTimeoutMs);
    const out = await validateAndStoreCached(item, res, spec.batch_size, completedCachedPools[spec.batch_size].length < 25);
    return { outcome: out, ms: res.ms };
  };

  if (spec.mode === 'closed_loop') {
    return executeClosedLoopWorkload({ spec, items, execOne, httpTimeoutMs });
  }
  if (spec.mode === 'scheduled') {
    return executeScheduledWorkload({ spec, items, execOne, maxLagMs });
  }

  throw new Error(`unsupported workload mode: ${spec.mode}`);
}

if (isCliMain) {
  await initConfig();
  createInterface({ input: process.stdin }).on('line', async line => {
    let id = 0;
    try {
      const msg = JSON.parse(line);
      id = msg.id;
      let data;
      if (msg.op === 'prepare') data = await prepareAll(msg.input);
      else if (msg.op === 'warmup') data = await runWarmup(msg.input);
      else if (msg.op === 'run-workload') data = await runWorkload(msg.input.spec, msg.input.opts);
      else if (msg.op === 'driver-stats') {
        data = {
          cpu_user_us: process.cpuUsage().user,
          cpu_system_us: process.cpuUsage().system,
          rss_after_bytes: process.memoryUsage().rss,
        };
      } else {
        throw new Error(`unknown op ${msg.op}`);
      }
      console.log(JSON.stringify({ id, ok: true, data }));
    } catch (err) {
      console.log(JSON.stringify({ id, ok: false, error: String(err?.message ?? 'driver-error').slice(0, 120) }));
    }
  });

  process.stdin.on('end', () => process.exit(0));
  console.log(JSON.stringify({ ready: true }));
}
