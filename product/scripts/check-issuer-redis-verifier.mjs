// Offline regression tests for Step 3 provenance, verifier, bounded chunked waits, and cleanup invariants.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  REQUIRED_STEP3_ASSERTIONS,
  STEP3_BIN_DIR,
  STEP3_BUILD_SCHEMA,
  STEP3_IMAGES,
  STEP3_REPORT_SCHEMA,
  chunkedSleep,
  policyEpochRemainingMs,
  sha256,
  validateStep3BuildReceipt,
  validateStep3Report,
  verifyReceiptFiles,
} from './verify-issuer-redis-step3.mjs';

let checks = 0;
const check = (name, ok) => {
  assert.ok(ok, name);
  checks++;
};

function syntheticReport() {
  const build = {
    schema: STEP3_BUILD_SCHEMA,
    built_at: '2026-12-13T19:00:00.000Z',
    source: {
      commit: 'a'.repeat(40),
      dirty: false,
      rust_contracts_fixtures_sha256: '1'.repeat(64),
      runtime_scripts_web_control_sha256: '2'.repeat(64),
      product_source_sha256: '3'.repeat(64),
    },
    cargo_command: 'cargo build --workspace --bins --example separated-fixture --locked --offline',
    target_dir: STEP3_BIN_DIR,
    toolchain_image: 'sha256:' + '4'.repeat(64),
    step3_binaries: {
      admin: 'a'.repeat(64),
      issuer: 'b'.repeat(64),
      gateway: 'c'.repeat(64),
      'example-app': 'd'.repeat(64),
      fixture: 'e'.repeat(64),
    },
    untouched_debug_binaries: {
      admin: '5'.repeat(64),
      issuer: '6'.repeat(64),
      gateway: '7'.repeat(64),
      'example-app': '8'.repeat(64),
      operator: '9'.repeat(64),
    },
    source_unchanged: true,
    normal_binaries_unchanged: true,
  };
  const images = {};
  STEP3_IMAGES.forEach((ref, i) => {
    images[ref] = i === 0 ? build.toolchain_image : 'sha256:' + String(i + 1).repeat(64);
  });
  return {
    schema: STEP3_REPORT_SCHEMA,
    at: '2026-12-13T19:05:00.000Z',
    state: 'PASS',
    source: {
      ...build.source,
      unchanged_at_finish: true,
      normal_binaries_unchanged: true,
      binaries_dir: STEP3_BIN_DIR,
      binaries: { ...build.step3_binaries },
      untouched_debug_binaries: { ...build.untouched_debug_binaries },
    },
    build,
    images,
    scenarios: {
      sqlite_default_14: {
        prefix: 'tokenforge-t04-1111111111',
        binaries_dir: STEP3_BIN_DIR,
        isolated_binary_mount_verified: true,
        compose_services: 14,
        issuer_redis_present: false,
        acquired_count: 5,
        delivered: 1,
        origin_arrivals: 1,
        origin_served: 1,
        spends: 1,
        fence_complete: true,
        cleanup_removed: true,
      },
      redis_primary_15: {
        prefix: 'tokenforge-t04-2222222222',
        binaries_dir: STEP3_BIN_DIR,
        compose_services: 15,
        issuer_redis_present: true,
        issuer_redis_hardened: true,
        issuer_redis_config_valid: true,
        mount_isolation_valid: true,
        delivered_a: 5,
        a_refused_after_exhaustion: 1,
        a_refill_refused: true,
        a_alias_refused: true,
        delivered_b: 1,
        holder_check_state: 'PASS',
        delivered_before_restart: 7,
        origin_arrivals_before_restart: 7,
        spends_before_restart: 7,
        route_a: 5,
        route_b: 3,
        fence_complete: true,
        cleanup_removed: true,
      },
      redis_issuer_restart_recovery: {
        epoch_remaining_before_outage_ms: 42000,
        issuer_available_during_outage: false,
        authority_during_outage: 'ACTIVE',
        a_running_during_outage: true,
        b_running_during_outage: true,
        c_available_during_outage: 0,
        outage_redeemed_e: true,
        e_delivered_after_outage: 2,
        spends_after_outage: 8,
        reattached: true,
        issuer_available_after_restart: true,
        resumed_c_available: 5,
      },
      redis_store_loss_isolation: {
        prefix: 'tokenforge-t04-3333333333',
        binaries_dir: STEP3_BIN_DIR,
        a_acquired: 5,
        a_delivered_before_loss: 1,
        issuer_available_after_swap: false,
        authority_after_swap: 'ACTIVE',
        b_refused: true,
        a_continued_tokens_delivered: 2,
        issuer_available_after_reads: false,
        fence_complete: false,
        a_drained: true,
        b_drained: true,
        issuer_retired: false,
        healthy_offline_retire_exit_code: 78,
        offline_retire_faulted_output: 'separated-faulted-history-lost; all-role-ownership-confirmed; local-anchor-sealed-history-lost',
        cleanup_removed: true,
      },
    },
    assertions: [...REQUIRED_STEP3_ASSERTIONS],
    cleanup: {
      owned_prefixes: {
        'tokenforge-t04-1111111111': { containers: 0, volumes: 0, networks: 0 },
        'tokenforge-t04-2222222222': { containers: 0, volumes: 0, networks: 0 },
        'tokenforge-t04-3333333333': { containers: 0, volumes: 0, networks: 0 },
      },
      all_removed: true,
    },
    elapsed_ms: 120000,
    failure: null,
  };
}

// 1. Valid synthetic report & build receipt pass
const base = syntheticReport();
validateStep3BuildReceipt(base.build, { requireClean: true });
validateStep3Report(base, { requirePass: true });
checks += 2;

// 2. Dirty tree / unverified build mismatch / old SQLite binaries rejected
{
  const r = syntheticReport();
  r.source.dirty = true;
  assert.throws(() => validateStep3Report(r, { requirePass: true }));
  checks++;
}
{
  const r = syntheticReport();
  r.source.product_source_sha256 = 'f'.repeat(64);
  assert.throws(() => validateStep3Report(r, { requirePass: true }));
  checks++;
}
{
  const r = syntheticReport();
  r.scenarios.sqlite_default_14.binaries_dir = 'product/rust/target/debug';
  assert.throws(() => validateStep3Report(r, { requirePass: true }));
  checks++;
}
{
  const r = syntheticReport();
  r.build.step3_binaries.issuer = r.build.untouched_debug_binaries.issuer;
  r.source.binaries.issuer = r.source.untouched_debug_binaries.issuer;
  assert.throws(() => validateStep3Report(r, { requirePass: true }));
  checks++;
}

// 3. Incomplete scenario, missing assertion, or leaked owned prefix rejected
{
  const r = syntheticReport();
  r.scenarios.redis_store_loss_isolation = null;
  assert.throws(() => validateStep3Report(r, { requirePass: true }));
  checks++;
}
{
  const r = syntheticReport();
  r.assertions.pop();
  assert.throws(() => validateStep3Report(r, { requirePass: true }));
  checks++;
}
{
  const r = syntheticReport();
  r.cleanup.owned_prefixes['tokenforge-t04-2222222222'].containers = 1;
  assert.throws(() => validateStep3Report(r, { requirePass: true }));
  checks++;
}
{
  const r = syntheticReport();
  r.failure = 'oops';
  assert.throws(() => validateStep3Report(r, { requirePass: true }));
  checks++;
}

// 4. Secret-bearing key rejected even inside metadata
{
  const r = syntheticReport();
  r.scenarios.sqlite_default_14.extra = { voucher_b64: 'forbidden' };
  assert.throws(() => validateStep3Report(r, { requirePass: true }));
  checks++;
}

// 5. File checksum + verification round-trip & tamper detection
const tmp = await mkdtemp(join(tmpdir(), 'tf-step3-verify-'));
try {
  const raw = JSON.stringify(base, null, 2) + '\n';
  const rPath = join(tmp, 'report.json');
  const sPath = join(tmp, 'report.sha256');
  await writeFile(rPath, raw);
  await writeFile(sPath, sha256(Buffer.from(raw, 'utf8')) + '\n');
  const verified = await verifyReceiptFiles(rPath, { requirePass: true });
  check('file checksum & schema pass', verified.state === 'PASS');

  const stemJson = join(tmp, 'acceptance-receipt.json');
  const stemSha = join(tmp, 'acceptance-receipt.sha256');
  await writeFile(stemJson, raw);
  await writeFile(stemSha, sha256(Buffer.from(raw, 'utf8')) + '\n');
  check('stem sha256 pairing pass', (await verifyReceiptFiles(stemJson, { requirePass: true })).state === 'PASS');

  await writeFile(sPath, '0'.repeat(64) + '\n');
  await assert.rejects(() => verifyReceiptFiles(rPath, { requirePass: true }), /checksum mismatch/);
  checks++;
} finally {
  await rm(tmp, { recursive: true, force: true });
}

// 6. Policy-derived epoch guard & bounded chunked sleeps
{
  const p = {
    window_start_ms: 1_000_000,
    window_end_ms: 4_600_000,
    rolling: { version: 1, quota_anchor_ms: 1_000_000, quota_period_ms: 60_000, voucher_ttl_ms: 30_000, token_ttl_ms: 120_000 },
  };
  const m = policyEpochRemainingMs(p, 1_045_000);
  check('policy epoch remaining derived from fixture anchor/period', m.epochRemainingMs === 15_000 && m.horizonRemainingMs === 3_555_000);

  const steps = [];
  await chunkedSleep(35_000, {
    maxChunkMs: 15_000,
    maxTotalMs: 60_000,
    sleepFn: async ms => { steps.push(ms); },
    onChunk: () => {},
  });
  check('chunkedSleep breaks long wait into <=15s chunks', steps.length === 3 && steps.every(x => x <= 15_000) && steps.reduce((a, b) => a + b, 0) === 35_000);

  await assert.rejects(() => chunkedSleep(65_000, { maxTotalMs: 60_000, sleepFn: async () => {} }), /bounded wait exceeded/);
  checks++;

  const ac = new AbortController();
  ac.abort(new Error('cancelled'));
  await assert.rejects(() => chunkedSleep(10_000, { signal: ac.signal, sleepFn: async () => {} }), /cancelled/);
  checks++;
}

console.log(JSON.stringify({ suite: 'issuer-redis-step3-verifier', checks, passed: true }));
