// Focused Step 2 SDK regression suite with controlled crypto/HTTP transport fixtures.
import assert from 'node:assert/strict';
import { createHash, randomBytes, webcrypto } from 'node:crypto';
import { publicVerif, TokenChallenge, TOKEN_TYPES } from '../web/node_modules/@cloudflare/privacypass-ts/lib/src/index.js';
import { createClient, TokenForgeError } from '../web/src/sdk.ts';
import { adoptSuccessorTransition } from './egress-client.mjs';
import * as c from '../web/src/protocol.ts';

if (!globalThis.crypto) globalThis.crypto = webcrypto;

const sha256Hex = buf => createHash('sha256').update(buf).digest('hex');
const randomHex16 = () => randomBytes(16).toString('hex');

const { publicKey: issuerPub, privateKey: issuerPriv } = await webcrypto.subtle.generateKey(
  { name: 'RSA-PSS', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-384' },
  true,
  ['sign', 'verify'],
);
const spkiPss = Uint8Array.from(publicVerif.convertEncToRSASSAPSS(new Uint8Array(await webcrypto.subtle.exportKey('spki', issuerPub))));
const issuerSpkiB64 = c.b64(spkiPss);
const issuerKeyId = sha256Hex(spkiPss);

const now = Date.now();
const quotaPeriod = 60000;
const anchor = Math.floor(now / quotaPeriod) * quotaPeriod;
// Ensure plenty of time in current epoch for all assertions
const policy = {
  profile: c.spec.profile,
  service_id: randomHex16(),
  generation_id: randomHex16(),
  window_start_ms: anchor,
  window_end_ms: anchor + 3600000,
  quota: 3,
  quota_epoch_id: '',
  rolling: {
    version: 1,
    quota_anchor_ms: anchor,
    quota_period_ms: quotaPeriod,
    voucher_ttl_ms: 30000,
    token_ttl_ms: 600000,
  },
  issuer_origin: 'https://issuer.localhost:8443',
  gateway_origin: 'https://gateway.localhost:8443',
  resource_id: 'research-brief',
  issuer_key_id: issuerKeyId,
  issuer_key_spki_b64url: issuerSpkiB64,
};
policy.quota_epoch_id = await c.quotaEpoch(policy, now);
const policyDig = await c.policyDigest(policy);
const issuerOrigin = new publicVerif.Origin(publicVerif.BlindRSAMode.PSS);
const issuerSigner = new publicVerif.Issuer(publicVerif.BlindRSAMode.PSS, 'issuer.localhost:8443', issuerPriv, issuerPub);
const ppIssuerName = 'issuer.localhost:8443';
const ppOriginName = 'gateway.localhost:8443';

async function makeChallengeBytes() {
  return c.challengeWithContext(policy, Uint8Array.from(randomBytes(32)));
}

let checks = 0;
const check = (name, ok) => { assert.ok(ok, name); checks++; };

async function withFixture(handler, fn) {
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url));
    if (u.pathname === c.spec.routes.config) {
      return new Response(c.encode('Policy', policy), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    try {
      return await handler(u, init);
    } catch (e) {
      if (!String(e?.message).includes('network reset')) console.error('FIXTURE_ERR:', u.pathname, e);
      throw e;
    }
  };
  try {
    return await fn();
  } finally {
    globalThis.fetch = prevFetch;
  }
}

function makeStandardHandlers(state) {
  return async (u, init) => {
    const body = init?.body ? Buffer.from(init.body) : Buffer.alloc(0);
    if (u.pathname === c.spec.routes.prepare) {
      const req = c.decode('PrepareRequest', body);
      const challenge = await makeChallengeBytes();
      const t = Date.now();
      const resp = {
        profile: c.spec.profile,
        policy_digest: policyDig,
        holder_key_hash: await c.holderKeyHash(req.holder_key_spki_b64url),
        challenge_b64url: c.b64(challenge),
        token_context: {
          version: 1,
          not_before_ms: t,
          expires_ms: t + policy.rolling.token_ttl_ms,
        },
      };
      try { return new Response(c.encode('PrepareResponse', resp), { status: 200 }); }
      catch (err) { console.error('PREP_ENC_ERR', Object.entries(resp).map(([k,v])=>[k, JSON.stringify(v).length])); throw err; }
    }
    if (u.pathname === c.spec.routes_voucher_extension.bind_issue) {
      state.bindCalls++;
      if (state.bindOverride) {
        const res = await state.bindOverride(body);
        if (res) return res;
      }
      const req = c.decode('BindIssueRequest', body);
      if (state.seenOps.has(req.operation_id)) {
        return new Response(state.seenOps.get(req.operation_id), { status: 200 });
      }
      state.signCalls++;
      const responses = [];
      for (const b64 of req.blinded_requests_b64url) {
        const rawReq = Uint8Array.from(Buffer.from(b64, 'base64url'));
        const tokReq = publicVerif.TokenRequest.deserialize(TOKEN_TYPES.BLIND_RSA, rawReq);
        const signed = await issuerSigner.issue(tokReq);
        responses.push(c.b64(signed.serialize()));
      }
      const respBytes = c.encode('BindIssueResponse', {
        profile: c.spec.profile,
        grant_id: req.grant_id,
        operation_id: req.operation_id,
        policy_digest: policyDig,
        descriptor_digest: await c.voucherDescriptorDigest(req.descriptor),
        batch_digest: req.batch_digest,
        responses_b64url: responses,
      });
      state.seenOps.set(req.operation_id, respBytes);
      return new Response(respBytes, { status: 200 });
    }
    if (u.pathname === c.spec.routes.nonce) {
      const req = c.decode('NonceRequest', body);
      const t = Date.now();
      const nonce = {
        body: {profile:c.spec.profile,service_id:policy.service_id,generation_id:policy.generation_id,
          policy_digest:policyDig,token_hash:req.token_hash,holder_key_hash:await c.holderKeyHash(req.holder_key_spki_b64url),
          issued_ms:t,expires_ms:Math.min(t+c.spec.limits.nonce_ms,policy.window_end_ms,req.token_context?.expires_ms??policy.window_end_ms),
          random_b64url:c.b64(randomBytes(32)),...(req.token_context?{token_context:req.token_context}:{})},
        mac:randomBytes(32).toString('hex'),
      };
      return new Response(c.encode('Nonce', nonce), { status: 200 });
    }
    throw Error(`unexpected route ${u.pathname}`);
  };
}

const makeAck = async (desc, overrides = {}) => ({
  profile: c.spec.profile,
  grant_id: randomHex16(),
  registration_id: desc.registration_id,
  policy_digest: policyDig,
  descriptor_digest: await c.voucherDescriptorDigest(desc),
  authorized_count: desc.authorized_count,
  expires_ms: Date.now() + 25000,
  ...overrides,
});

// ---------------------------------------------------------------------------
// 1. Partial voucher retention: 3 count-1 admissions all retained & usable,
//    plus pre-admission capacity refusal (no extra charge), exact retry & no
//    quota refund on expiry.
// ---------------------------------------------------------------------------
{
  const state = { bindCalls: 0, signCalls: 0, seenOps: new Map(), admitCalls: 0, alloc: 0 };
  const seenRegs = new Map();
  await withFixture(makeStandardHandlers(state), async () => {
    const client = await createClient({ policy });
    const admitVoucher = async desc => {
      state.admitCalls++;
      if (seenRegs.has(desc.registration_id)) return seenRegs.get(desc.registration_id);
      if (state.alloc + desc.authorized_count > policy.quota) {
        throw new TokenForgeError('ADMISSION_DENIED', 'none');
      }
      state.alloc += desc.authorized_count;
      const ack = await makeAck(desc);
      seenRegs.set(desc.registration_id, ack);
      return ack;
    };

    // Three legitimate count-1 admissions in the same epoch
    await client.getVoucher({ admitVoucher, count: 1 });
    await client.getVoucher({ admitVoucher, count: 1 });
    await client.getVoucher({ admitVoucher, count: 1 });
    check('3 count-1 admissions charged quota=3', state.alloc === 3 && state.admitCalls === 3);

    // Quota is now full (3/3): 4th admission in same epoch is refused without refund
    await assert.rejects(() => client.getVoucher({ admitVoucher, count: 1 }), e => e instanceof TokenForgeError && e.code === 'ADMISSION_DENIED' && e.retry === 'none');
    check('quota exhausted after 3 count-1 admissions', state.alloc === 3);

    // All 3 count-1 vouchers MUST still be retained and usable FIFO!
    const n1 = await client.getTokens();
    const n2 = await client.getTokens();
    const n3 = await client.getTokens();
    check('all 3 count-1 vouchers produced 1 token each (total 3)', n1 === 1 && n2 === 1 && n3 === 1 && client.status.available === 3);

    // Pre-admission capacity refusal test (allow quota=10 in mock server, client maxRetainedVouchers = 3*2 = 6)
    const stateCap = { admitCalls: 0 };
    const clientCap = await createClient({ policy });
    const unlimitedAdmit = async desc => {
      stateCap.admitCalls++;
      return makeAck(desc);
    };
    for (let i = 0; i < 6; i++) {
      await clientCap.getVoucher({ admitVoucher: unlimitedAdmit, count: 1 });
    }
    check('6 overlapping-bound vouchers admitted', stateCap.admitCalls === 6);
    await assert.rejects(
      () => clientCap.getVoucher({ admitVoucher: unlimitedAdmit, count: 1 }),
      e => e instanceof TokenForgeError && e.code === 'VOUCHER_CAPACITY_REACHED' && e.retry === 'none',
    );
    check('7th blocked pre-admission with zero extra admit call', stateCap.admitCalls === 6);
  });
}

// ---------------------------------------------------------------------------
// 2. Exact retry after interrupted admitVoucher (no extra admission) &
//    expiry does not refund quota.
// ---------------------------------------------------------------------------
{
  const state = { bindCalls: 0, signCalls: 0, seenOps: new Map(), admitCalls: 0, alloc: 0 };
  const seenRegs = new Map();
  let dropFirstAdmit = true;
  await withFixture(makeStandardHandlers(state), async () => {
    const client = await createClient({ policy });
    const seenIds = [];
    const admitVoucher = async desc => {
      state.admitCalls++;
      seenIds.push(desc.registration_id);
      if (seenRegs.has(desc.registration_id)) {
        const ack = seenRegs.get(desc.registration_id);
        return ack;
      }
      state.alloc += desc.authorized_count;
      const ack = await makeAck(desc);
      seenRegs.set(desc.registration_id, ack);
      if (dropFirstAdmit) {
        dropFirstAdmit = false;
        throw new Error('simulated TCP drop after admit commit');
      }
      return ack;
    };

    await assert.rejects(() => client.getVoucher({ admitVoucher, count: 2 }), e => e instanceof TokenForgeError && e.retry === 'same-issuance');
    check('pending voucher preserved on interrupted transport', client.status.voucher.state === 'PENDING_ADMISSION');
    const ack = await client.getVoucher({ admitVoucher, count: 2 });
    check('retry used exact registration_id with no extra charge', ack.authorizedCount === 2 && seenIds[0] === seenIds[1] && state.alloc === 2);
  });
}

// ---------------------------------------------------------------------------
// 3. Invalid completed responses -> INVALID_RESPONSE / none (terminal),
//    subsequent click does NOT create a replacement operation.
// ---------------------------------------------------------------------------
// 3a. Invalid admission acknowledgement
{
  const state = { bindCalls: 0, signCalls: 0, seenOps: new Map(), admitCalls: 0 };
  await withFixture(makeStandardHandlers(state), async () => {
    const client = await createClient({ policy });
    const badAckAdmit = async desc => {
      state.admitCalls++;
      return makeAck(desc, { registration_id: randomHex16() });
    };
    await assert.rejects(
      () => client.getVoucher({ admitVoucher: badAckAdmit, count: 1 }),
      e => e instanceof TokenForgeError && e.code === 'INVALID_RESPONSE' && e.retry === 'none',
    );
    check('bad VoucherAck sets TERMINAL_UNCERTAIN', client.status.voucher.state === 'TERMINAL_UNCERTAIN');
    await assert.rejects(
      () => client.getVoucher({ admitVoucher: badAckAdmit, count: 1 }),
      e => e instanceof TokenForgeError && e.code === 'PENDING_OPERATION_REFUSED' && e.retry === 'none',
    );
    check('subsequent getVoucher does not replace terminal operation', state.admitCalls === 1);
  });
}

// 3b. Malformed/noncanonical completed error body & mismatched BindIssueResponse
{
  const state = { bindCalls: 0, signCalls: 0, seenOps: new Map() };
  state.bindOverride = async () => new Response(Buffer.from('{"code":"BUSY"'), { status: 503 }); // malformed JSON error body!
  await withFixture(makeStandardHandlers(state), async () => {
    const client = await createClient({ policy });
    await client.getVoucher({
      admitVoucher: desc => makeAck(desc),
      count: 1,
    });
    await assert.rejects(
      () => client.getTokens(),
      e => e instanceof TokenForgeError && e.code === 'INVALID_RESPONSE' && e.retry === 'none',
    );
    check('malformed 503 error body -> INVALID_RESPONSE/none (not TRANSPORT_UNCERTAIN)', client.status.voucher.state === 'TERMINAL_UNCERTAIN');
    await assert.rejects(
      () => client.getTokens(),
      e => e instanceof TokenForgeError && e.code === 'PENDING_OPERATION_REFUSED' && e.retry === 'none',
    );
    check('subsequent getTokens does not retry after INVALID_RESPONSE', state.bindCalls === 1);
  });
}

// 3c. Mismatched BindIssueResponse (200 OK with wrong operation_id)
{
  const state = { bindCalls: 0, signCalls: 0, seenOps: new Map() };
  state.bindOverride = async body => {
    const req = c.decode('BindIssueRequest', body);
    return new Response(c.encode('BindIssueResponse', {
      profile: c.spec.profile,
      grant_id: req.grant_id,
      operation_id: randomHex16(), // wrong operation_id!
      policy_digest: policyDig,
      descriptor_digest: await c.voucherDescriptorDigest(req.descriptor),
      batch_digest: req.batch_digest,
      responses_b64url: [c.b64(randomBytes(256))],
    }), { status: 200 });
  };
  await withFixture(makeStandardHandlers(state), async () => {
    const client = await createClient({ policy });
    await client.getVoucher({
      admitVoucher: desc => makeAck(desc),
      count: 1,
    });
    await assert.rejects(
      () => client.getTokens(),
      e => e instanceof TokenForgeError && e.code === 'INVALID_RESPONSE' && e.retry === 'none',
    );
    await assert.rejects(
      () => client.getTokens(),
      e => e instanceof TokenForgeError && e.code === 'PENDING_OPERATION_REFUSED' && e.retry === 'none',
    );
    check('mismatched BindIssueResponse is terminal without retry', state.bindCalls === 1);
  });
}

// 3d. Interrupted bind-issue transport -> exact envelope retry (same operation_id, batch_digest, no second signing)
{
  const state = { bindCalls: 0, signCalls: 0, seenOps: new Map() };
  const seenBindOps = [];
  let dropFirstBind = true;
  state.bindOverride = async body => {
    const req = c.decode('BindIssueRequest', body);
    seenBindOps.push({ op: req.operation_id, bd: req.batch_digest });
    if (dropFirstBind) {
      dropFirstBind = false;
      throw new TypeError('network reset during bind-issue');
    }
    return null; // fall through to standard handler
  };
  await withFixture(makeStandardHandlers(state), async () => {
    const client = await createClient({ policy });
    await client.getVoucher({
      admitVoucher: desc => makeAck(desc),
      count: 2,
    });
    await assert.rejects(
      () => client.getTokens(),
      e => e instanceof TokenForgeError && e.code === 'TRANSPORT_UNCERTAIN' && e.retry === 'same-issuance',
    );
    check('interrupted bind-issue keeps BOUND_PENDING', client.status.voucher.state === 'BOUND_PENDING');
    const count = await client.getTokens();
    check('retry bind-issue uses identical operation_id & batch_digest', count === 2 && seenBindOps.length === 2 && seenBindOps[0].op === seenBindOps[1].op && seenBindOps[0].bd === seenBindOps[1].bd && state.signCalls === 1);
  });
}

// 3e. Valid terminal wire error (503 DEPENDENCY_UNCERTAIN retry:none) remains terminal
{
  const state = { bindCalls: 0, signCalls: 0, seenOps: new Map() };
  state.bindOverride = async () => new Response(c.encode('Error', { profile: c.spec.profile, code: 'DEPENDENCY_UNCERTAIN', retry: 'none' }), { status: 503 });
  await withFixture(makeStandardHandlers(state), async () => {
    const client = await createClient({ policy });
    await client.getVoucher({
      admitVoucher: desc => makeAck(desc),
      count: 1,
    });
    await assert.rejects(
      () => client.getTokens(),
      e => e instanceof TokenForgeError && e.code === 'DEPENDENCY_UNCERTAIN' && e.retry === 'none',
    );
    await assert.rejects(
      () => client.getTokens(),
      e => e instanceof TokenForgeError && e.code === 'PENDING_OPERATION_REFUSED' && e.retry === 'none',
    );
    check('DEPENDENCY_UNCERTAIN retry:none stays terminal', state.bindCalls === 1);
  });
}

// 4. Step 4 captureRetiredProbe: unreachable, malformed error body, actual 410/403 refusal, unexpected OK, no auto-retry
{
  const state = { bindCalls: 0, signCalls: 0, seenOps: new Map() };
  await withFixture(makeStandardHandlers(state), async () => {
    const client = await createClient({ policy });
    await client.getVoucher({ admitVoucher: desc => makeAck(desc), count: 1 });
    await client.getTokens();
    await client.getVoucher({ admitVoucher: desc => makeAck(desc), count: 1 });
    const probe = client.captureRetiredProbe();
    check('captureRetiredProbe captures unspent token and unbound voucher', !probe.hasSpentToken && probe.hasUnspentToken && probe.hasVoucher);
    client.dispose();

    const target = { ...policy, generation_id: '2'.repeat(32) };
    const origFetch = globalThis.fetch;
    try {
      // Unreachable gateway/issuer -> status: null, TRANSPORT_UNCERTAIN, refused: false, transport_error: true (no auto-retry)
      let calls = 0;
      globalThis.fetch = async () => { calls++; throw Error('ECONNREFUSED'); };
      const netUnspent = await probe.testOldUnspentToken(target);
      const netVoucher = await probe.testOldVoucherBind(target);
      check('unreachable gateway returns status:null TRANSPORT_UNCERTAIN without retry', netUnspent.stage === 'nonce' && netUnspent.status === null && netUnspent.code === 'TRANSPORT_UNCERTAIN' && netUnspent.refused === false && netUnspent.transport_error === true && netUnspent.delivered === false);
      check('unreachable issuer returns status:null TRANSPORT_UNCERTAIN without retry', netVoucher.stage === 'bind_issue' && netVoucher.status === null && netVoucher.code === 'TRANSPORT_UNCERTAIN' && netVoucher.refused === false && netVoucher.transport_error === true && calls === 2);

      // Malformed error body -> preserves HTTP status, INVALID_RESPONSE, refused: false
      globalThis.fetch = async () => new Response('{bad-error', { status: 403 });
      const malUnspent = await probe.testOldUnspentToken(target);
      check('malformed error body returns INVALID_RESPONSE and refused:false', malUnspent.status === 403 && malUnspent.code === 'INVALID_RESPONSE' && malUnspent.refused === false && malUnspent.transport_error === false);

      // Actual 403 ACCESS_DENIED and 410 GENERATION_RETIRED -> refused: true with real HTTP status
      globalThis.fetch = async url => {
        const isBind = String(url).includes('/bind-issue');
        const code = isBind ? 'GENERATION_RETIRED' : 'ACCESS_DENIED';
        const status = isBind ? 410 : 403;
        return new Response(c.encode('Error', { profile: c.spec.profile, code, retry: 'none' }), { status });
      };
      const okUnspent = await probe.testOldUnspentToken(target);
      const okVoucher = await probe.testOldVoucherBind(target);
      check('actual 403 ACCESS_DENIED and 410 GENERATION_RETIRED preserve status and refused:true', okUnspent.stage === 'nonce' && okUnspent.status === 403 && okUnspent.code === 'ACCESS_DENIED' && okUnspent.refused === true && okVoucher.status === 410 && okVoucher.code === 'GENERATION_RETIRED' && okVoucher.refused === true);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
}

// 5. Step 4 final follow-up: real adoptSuccessorTransition commit-after-success & retry safety
{
  const g1 = { ...policy, generation_id: '1'.repeat(32) };
  const g2 = { ...policy, generation_id: '2'.repeat(32) };
  const mkClient = (tag, available = 0) => ({
    tag,
    disposed: false,
    status: { available },
    dispose() { this.disposed = true; },
    captureRetiredProbe() { return { tag, hasSpentToken: false, hasUnspentToken: available > 0, hasVoucher: false }; },
  });
  const digestOf = async p => c.policyDigest(p);

  // 5a. Fail login once inside adoption -> retry initializes successor cleanly, old client disposed, single retired probe
  const oldC = mkClient('old-g1', 2);
  const stA = { ca: 'ca1', policy: g1, client: oldC, configured: true, adopted: true, adoptedPolicyDigest: await digestOf(g1), adoptionPending: null, lastCapturedGenerationId: null, retiredProbes: [] };
  let loginCalls = 0, createCalls = 0;
  const succA = mkClient('new-g2-a', 0);
  await assert.rejects(() => adoptSuccessorTransition(stA, { ca: 'ca2', code: 'code-a', policy: g2 }, {
    loginFn: async () => { loginCalls++; if (loginCalls === 1) throw Error('login network drop'); },
    createClientFn: async () => { createCalls++; return succA; },
    policyDigestFn: digestOf,
  }), /login network drop/);
  check('failed login leaves old client disposed and adopted=false', oldC.disposed && stA.client === null && !stA.configured && !stA.adopted && stA.retiredProbes.length === 1);
  const rA2 = await adoptSuccessorTransition(stA, { ca: 'ca2', code: 'code-a', policy: g2 }, {
    loginFn: async () => { loginCalls++; },
    createClientFn: async () => { createCalls++; return succA; },
    policyDigestFn: digestOf,
  });
  check('retry after failed login succeeds with new client and no duplicate probe', rA2.adopted && !rA2.already_adopted && rA2.ready && stA.client === succA && stA.adopted && stA.retiredProbes.length === 1 && loginCalls === 2 && createCalls === 1);

  // 5b. Fail createClient once after login -> retry skips/completes without losing state or duplicating retired probe
  const oldB = mkClient('old-g1-b', 1);
  const stB = { ca: 'ca1', policy: g1, client: oldB, configured: true, adopted: true, adoptedPolicyDigest: await digestOf(g1), adoptionPending: null, lastCapturedGenerationId: null, retiredProbes: [] };
  let lB = 0, cB = 0;
  const succB = mkClient('new-g2-b', 5);
  await assert.rejects(() => adoptSuccessorTransition(stB, { ca: 'ca2', code: 'code-b', policy: g2 }, {
    loginFn: async () => { lB++; },
    createClientFn: async () => { cB++; if (cB === 1) throw Error('config fetch failed'); return succB; },
    policyDigestFn: digestOf,
  }), /config fetch failed/);
  check('failed createClient keeps adopted=false and pending logged_in=true', !stB.adopted && !stB.configured && stB.client === null && stB.adoptionPending?.logged_in === true && stB.retiredProbes.length === 1);
  const rB2 = await adoptSuccessorTransition(stB, { ca: 'ca2', code: 'code-b', policy: g2 }, {
    loginFn: async () => { lB++; },
    createClientFn: async () => { cB++; return succB; },
    policyDigestFn: digestOf,
  });
  check('retry after failed createClient initializes usable client cleanly', rB2.adopted && !rB2.already_adopted && rB2.ready && stB.client === succB && stB.adopted && lB === 1 && cB === 2 && stB.retiredProbes.length === 1);

  // 5c. Repeated identical adoption preserves wallet & performs no extra login/createClient
  const rB3 = await adoptSuccessorTransition(stB, { ca: 'ca2', code: 'code-b', policy: g2 }, {
    loginFn: async () => { lB++; },
    createClientFn: async () => { cB++; return mkClient('should-not-replace', 0); },
    policyDigestFn: digestOf,
  });
  check('repeated identical adoption returns already_adopted=true and preserves wallet', rB3.already_adopted === true && rB3.ready === true && stB.client === succB && stB.client.status.available === 5 && lB === 1 && cB === 2 && stB.retiredProbes.length === 1);

  // 5d. Same generation with conflicting policy refuses both when adopted and when pending
  const g2Conflict = { ...g2, quota: 9 };
  await assert.rejects(() => adoptSuccessorTransition(stB, { ca: 'ca2', code: 'code-b', policy: g2Conflict }, {
    loginFn: async () => {},
    createClientFn: async () => mkClient('x'),
    policyDigestFn: digestOf,
  }), /conflicting policy/);
  const stPend = { ca: 'ca1', policy: g1, client: null, configured: false, adopted: false, adoptedPolicyDigest: null, adoptionPending: { generation_id: g2.generation_id, policy_digest: await digestOf(g2), logged_in: true }, lastCapturedGenerationId: null, retiredProbes: [] };
  await assert.rejects(() => adoptSuccessorTransition(stPend, { ca: 'ca2', code: 'code-b', policy: g2Conflict }, {
    loginFn: async () => {},
    createClientFn: async () => mkClient('x'),
    policyDigestFn: digestOf,
  }), /conflicting policy/);
  check('conflicting policy for same generation refuses in both adopted and pending states', stB.client === succB && !stPend.adopted);
}


// Individual voucher pool: unit authorization, selective issuance and exact retries.
{
  const state = { bindCalls: 0, signCalls: 0, seenOps: new Map() };
  const standard = makeStandardHandlers(state);
  const admitted = new Map();
  let allocated = 0, admissionCalls = 0, dropAdmission = true, dropBind = true;
  const admitVoucher = async desc => {
    admissionCalls++;
    assert.equal(desc.authorized_count, 1);
    if (!admitted.has(desc.registration_id)) {
      if (allocated >= policy.quota) throw new TokenForgeError('ADMISSION_DENIED');
      admitted.set(desc.registration_id, await makeAck(desc)); allocated++;
    }
    if (allocated === 2 && dropAdmission) { dropAdmission = false; throw new TypeError('network reset'); }
    return admitted.get(desc.registration_id);
  };
  await withFixture(async (url, init) => {
    if (url.pathname === c.spec.routes_voucher_extension.bind_issue) {
      assert.equal(c.decode('BindIssueRequest', Buffer.from(init.body)).blinded_requests_b64url.length, 1);
    }
    const response = await standard(url, init);
    if (state.signCalls === 2 && url.pathname === c.spec.routes_voucher_extension.bind_issue && dropBind) {
      dropBind = false; throw new TypeError('network reset');
    }
    return response;
  }, async () => {
    const client = await createClient({ policy });
    await assert.rejects(() => client.getVouchers({ admitVoucher }), e => e.retry === 'same-issuance');
    assert.equal(client.status.available, 0);
    await client.getVouchers({ admitVoucher });
    check('individual admission retry creates three unique unit vouchers, no tokens', allocated === 3 && admissionCalls === 4 && client.status.voucher.availableCount === 3 && client.status.available === 0);
    await assert.rejects(() => client.getIndividualTokens({ count: 2 }), e => e.retry === 'same-issuance');
    check('partial issuance retains first completed token and pending requested count', client.status.available === 1 && client.status.voucher.pendingTokens === 2);
    await assert.rejects(() => client.getIndividualTokens({ count: 1 }), e => e.code === 'PENDING_COUNT_CHANGED');
    await client.getIndividualTokens({ count: 2 });
    check('unit issuance response-loss retry avoids duplicate signing and wallet entries', client.status.available === 2 && client.status.voucher.availableCount === 1 && state.signCalls === 2 && state.bindCalls === 3);
    const before = state.bindCalls;
    await assert.rejects(() => client.getIndividualTokens({ count: 2 }), e => e.code === 'INSUFFICIENT_VOUCHERS');
    check('insufficient unit vouchers refuse before any exchange', before === state.bindCalls && client.status.available === 2);
    await client.getIndividualTokens({ count: 1 });
    check('one remaining voucher exchanges for exactly one token', client.status.available === 3 && client.status.voucher.availableCount === 0 && allocated === 3);
    check('ten-minute token contexts retained independently of voucher expiry', client.status.tokenExpiriesMs.every(t => t > Date.now() + 590000 && t <= Date.now() + 600000));
    await assert.rejects(() => client.getVouchers({ admitVoucher }), e => e.code === 'ADMISSION_DENIED');
    check('repeat allowance refusal preserves the token wallet', client.status.available === 3 && allocated === 3);
    client.dispose();
  });
}


// Controlled copy between distinct SDK wallets; real signatures and same-token race.
{
  const state={bindCalls:0,signCalls:0,seenOps:new Map()};
  const standard=makeStandardHandlers(state),spent=new Set(),redeems=[];
  const handler=async(u,init)=>{
    if(u.pathname!==c.spec.routes.redeem)return standard(u,init);
    const req=c.decode('RedeemRequest',Buffer.from(init.body));
    redeems.push(req);
    const key=await crypto.subtle.importKey('spki',c.unb64(req.holder_key_spki_b64url,91),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
    const valid=await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,c.unb64(req.signature_b64url,64),await c.proofInput(c.redeemContext(req),policy,Date.now()));
    const id=await c.spendId(c.redeemContext(req),policy);
    if(!valid)return new Response(c.encode('Error',{profile:c.spec.profile,code:'ACCESS_DENIED',retry:'none'}),{status:403});
    if(spent.has(id))return new Response(c.encode('Error',{profile:c.spec.profile,code:'ALREADY_SPENT',retry:'none'}),{status:403});
    spent.add(id);return new Response('TokenForge protected research brief',{status:200});
  };
  await withFixture(handler,async()=>{
    const owner=await createClient({policy}),attacker=await createClient({policy});
    await owner.getVouchers({admitVoucher:d=>makeAck(d),count:1});await owner.getIndividualTokens();
    const copy=owner.prepareControlledTokenCopy();
    check('controlled token copy excludes every private holder key',Object.keys(copy).sort().join(',')==='holder_key_spki_b64url,token_b64url,token_context');
    const probe=await attacker.tryControlledTokenCopy(copy);
    check('distinct attacker wallet wrong-key proof is refused before spend',probe.refused&&probe.reason==='ACCESS_DENIED'&&spent.size===0&&attacker.status.available===0);
    owner.settleControlledTokenCopy(true);
    await owner.readResource();
    check('owner redeems the exact copied token after refusal',spent.size===1&&redeems.length===2&&redeems[0].token_b64url===redeems[1].token_b64url&&owner.status.available===0);
    await owner.getVouchers({admitVoucher:d=>makeAck(d),count:1});await owner.getIndividualTokens();
    redeems.length=0;
    const slot=gw=>async(url,init)=>{const res=await handler(new URL(url),init);return new Response(await res.arrayBuffer(),{status:res.status,headers:{'x-tokenforge-gateway':gw}});};
    const race=await owner.raceSameToken({fetchA:slot('a'),fetchB:slot('b')});
    check('race submits identical token bytes with distinct nonces',redeems.length===2&&redeems[0].token_b64url===redeems[1].token_b64url&&redeems[0].nonce.body.random_b64url!==redeems[1].nonce.body.random_b64url);
    check('two valid proofs for one token yield exactly one winner',spent.size===2&&[race.a,race.b].filter(r=>r.status===200).length===1&&[race.a,race.b].filter(r=>r.code==='ALREADY_SPENT').length===1);
    owner.dispose();attacker.dispose();
  });
}

console.log(JSON.stringify({ suite: 'demo-flow-step2-sdk', checks, passed: true }));
