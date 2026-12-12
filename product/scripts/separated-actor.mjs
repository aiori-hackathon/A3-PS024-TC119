// T02 test-only SDK actor. UDS adapter: no TLS/browser/proxy evidence claimed.
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { createClient } from '../web/dist/sdk.js';
import * as c from '../web/src/protocol.ts';

const appOrigin = 'https://app.example';
let policy, code, alias, client, session, dropIssue = false, firstIssue, firstResult, lastRedeem;
let matchingRequest = false, matchingResult = false;
let lastAdmissionStatus;
async function exchange(url, options = {}) {
  const target = new URL(url);
  assert.ok(policy && [appOrigin, policy.issuer_origin, policy.gateway_origin].includes(target.origin));
  const data = options.body === undefined ? undefined : Buffer.from(options.body);
  return new Promise((resolve, reject) => {
    const req = http.request({socketPath: '/app/app.sock', path: target.pathname, method: options.method ?? 'GET',
      headers: {host: target.host, origin: appOrigin, connection: 'close', ...options.headers,
        ...(data === undefined ? {} : {'content-type': 'application/json', 'content-length': data.length})}}, res => {
      let size = 0; const chunks = [];
      res.on('data', chunk => {size += chunk.length; if (size > 65536) req.destroy(Error('bound')); else chunks.push(chunk);});
      res.on('error', () => reject(Error('response unavailable')));
      res.on('end', () => resolve({status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks)}));
      res.on('close', () => {if (!res.complete) reject(Error('incomplete response'));});
    });
    const abort = () => req.destroy(Error('aborted'));
    options.signal?.addEventListener('abort', abort, {once: true});
    req.on('close', () => options.signal?.removeEventListener('abort', abort));
    req.setTimeout(4000, () => req.destroy(Error('deadline')));
    req.on('error', () => reject(Error('transport unavailable')));
    req.end(data);
  });
}
globalThis.fetch = async (url, options = {}) => {
  assert.equal(options.credentials, 'omit');
  assert.equal(new Headers(options.headers).has('cookie'), false);
  const result = await exchange(url, options);
  const path = new URL(url).pathname;
  if (path === c.spec.routes.issue) {
    const bytes = Buffer.from(options.body);
    if (!firstIssue) {firstIssue = bytes; firstResult = result.body;}
    else {matchingRequest = firstIssue.equals(bytes); matchingResult = firstResult.equals(result.body);}
    if (dropIssue) {dropIssue = false; throw Error('test-only discarded complete response');}
  }
  if (path === c.spec.routes.redeem) lastRedeem = Buffer.from(options.body);
  return new Response(result.body, {status: result.status, headers: result.headers});
};
async function login(value) {
  const r = await exchange(appOrigin + '/app/login', {method: 'POST', body: c.canonical({code: value})});
  assert.equal(r.status, 200);
  const cookie = r.headers['set-cookie']?.[0]?.split(';')[0];
  assert.ok(cookie);
  return {cookie, csrf: JSON.parse(r.body).csrf};
}
function admit(auth) {
  return async descriptor => {
    const result = await exchange(appOrigin + '/app/admit', {method: 'POST', body: c.encode('GrantDescriptor', descriptor),
      headers: {cookie: auth.cookie, 'x-tokenforge-csrf': auth.csrf}});
    lastAdmissionStatus = result.status;
    if (result.status !== 200) throw Error('admission refused');
    return c.decode('GrantAck', result.body);
  };
}
async function command(input) {
  switch (input.op) {
    case 'setup':
      assert.equal(client, undefined); ({policy, code, alias} = input);
      await c.validatePolicy(policy); session = await login(code);
      client = await createClient({policy});
      return {ready: true, private_mounts_absent: ['/state', '/issuer-key', '/holder', '/redis', '/origin', '/admission']
        .every(path => !existsSync(path))};
    case 'acquire-drop':
      dropIssue = true;
      await assert.rejects(() => client.acquire({admit: admit(session)}));
      return {pending: client.status.pending, state: client.status.state};
    case 'retry':
      return {acquired: await client.acquire({admit: admit(session)}), matchingRequest, matchingResult};
    case 'read':
      return {resource: await client.readResource() === 'TokenForge protected research brief', remaining: client.status.available};
    case 'replay': {
      assert.ok(lastRedeem);
      const result = await exchange(policy.gateway_origin + c.spec.routes.redeem, {method: 'POST', body: lastRedeem});
      return {status: result.status, code: JSON.parse(result.body).code};
    }
    case 'refill': {
      const auth = await login(alias), other = await createClient({policy});
      lastAdmissionStatus = undefined;
      await assert.rejects(() => other.acquire({admit: admit(auth)}));
      other.dispose(); return {refused: lastAdmissionStatus === 403};
    }
    case 'private-routes': {
      const results = [];
      for (const [origin, path] of [[appOrigin, '/v2/private/resource'], [policy.issuer_origin, '/v2/private/register-grant'],
        [policy.gateway_origin, '/v2/private/evidence'], [appOrigin, '/admin']]) {
        results.push((await exchange(origin + path)).status);
      }
      return {all_refused: results.every(status => status === 403)};
    }
    case 'origin-unavailable':
      await assert.rejects(() => client.readResource());
      return {state: client.status.state, remaining: client.status.available};
    default: throw Error('unknown fixed fixture action');
  }
}
for await (const line of createInterface({input: process.stdin})) {
  try {
    assert.ok(line.length <= 65536);
    const output = await command(JSON.parse(line));
    process.stdout.write(JSON.stringify(output) + '\n');
  } catch {
    // Never serialize exceptions or raw request/session/credential state.
    process.stdout.write('{"error":"fixture-action-failed"}\n'); process.exitCode = 1; break;
  }
}
