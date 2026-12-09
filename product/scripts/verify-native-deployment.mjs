// Local evidence integrity/invariant check, not an independent attestation.
import assert from'node:assert/strict';import{readFile}from'node:fs/promises';import{createHash}from'node:crypto';
const root=new URL('../evidence/',import.meta.url),bytes=await readFile(new URL('native-deployment-check.json',root)),hash=(await readFile(new URL('native-deployment-check.sha256',root),'utf8')).trim();
assert.equal(createHash('sha256').update(bytes).digest('hex'),hash,'report checksum');const r=JSON.parse(bytes);
assert.equal(r.schema,'tf-native-deployment-browser-1');assert.equal(r.state,'PASS');assert.equal(r.certificate_errors_ignored,false);assert.equal(r.routing_bridge,false);
assert.equal(r.trust.scope,'disposable Chromium profile only');assert.equal(r.trust.schema_version,1);assert.equal(r.trust.removed,true);assert.equal(r.trust.windows_or_normal_browser_store_changed,false);assert.match(r.trust.ca_sha256,/^[a-f0-9]{64}$/);
assert.match(r.source_hash,/^[a-f0-9]{64}$/);assert.match(r.commit,/^[a-f0-9]{40}$/);assert.equal(typeof r.working_tree_dirty,'boolean');assert.ok(r.checks.length>=31&&r.checks.every(x=>x.passed===true));
for(const name of['native browser rejects fresh untrusted CA','native browser uses TLS 1.3 to loopback','copied successful request is ALREADY_SPENT over native TLS','alias login cannot refill same principal allowance','no inactivity shutdown during sixty seconds','removing profile trust restores certificate refusal','manual stop acknowledges fencing'])assert.ok(r.checks.some(c=>c.name===name));
assert.equal(r.idle_seconds,60);assert.equal(r.final_origin_arrivals,7);assert.equal(r.final_spends,7);assert.equal(r.observations[0].origin.resources_served,0);assert.equal(r.observations[0].spends,0);
for(const o of r.observations){assert.equal(o.gateway.ready,true);assert.equal(o.origin.resources_served,o.spends);}
assert.equal(r.observations.at(-1).spends,r.final_spends);assert.equal(r.observations.at(-2).spends,r.observations.at(-3).spends,'idle interval must have no resource traffic');
assert.ok(r.request_metadata.filter(x=>x.host!=='app.localhost').every(x=>!x.credentials));assert.ok(r.preflight_requests.some(x=>x.host==='gateway.localhost'&&x.method==='OPTIONS'));assert.ok(r.preflight_requests.every(x=>!x.credentials));
assert.equal(r.clock.state,'PASS');assert.equal(r.clock.rollbacks.length,0);assert.equal(r.image_build.images.length,3);
assert.ok(!/"(?:token_b64url|signature_b64url|voucher_b64url|code|cookie|private_key)"\s*:/.test(bytes.toString()),'credential field refused');
console.log(JSON.stringify({verified:true,state:r.state,checks:r.checks.length,browser:r.browser,origin_arrivals:r.final_origin_arrivals,preflights:r.preflight_requests.length,scope:'checksum and invariant reconciliation, not independent workload execution'}));
