# Holder product contract: TF-HOLDER-2.0.0

This version freezes the standalone product's messages, encodings and binding
rules. Earlier regional contracts and implementations are preserved on the development branch.
The RFC 9578 Type 2 token stays 354 bytes, using RSA-2048, exponent 65537,
SHA-384/MGF1-SHA384 and a 48-byte PSS salt. There is no extra token field or new
signature primitive. Application messages and proofs are a separately versioned
holder profile; this is not an RFC 9449 DPoP implementation.

## Authority and generated files

- `holder-v2.json`: version, suite, bounds, domains, routes and error mapping.
- `holder-v2.schema.json`: exact structural messages, no additional properties.
- `../rust/protocol/src/models.rs` and `../web/src/models.ts`: generated mirrors.
- Rust `protocol` and browser-safe `web/src/protocol.ts`: matching semantic rules.
- `../fixtures/holder-v2-golden.json`: independent Python-derived byte fixtures.

Run `product/scripts/generate-contract-schema.py` to regenerate the schema and
models; format Rust afterward. The schema dialect uses only the types, required
properties, references, enums/constants, arrays, bounds, patterns and nullable
alternatives emitted by that generator. The in-project shape validator is not a
general-purpose JSON Schema implementation. Changing a domain, field, binding,
wire rule or accepted meaning requires an explicit version/migration decision,
updated consumers, fixtures and tests; do not silently broaden this version.

## Canonical bytes

All custom JSON messages are UTF-8 with **exact canonical bytes**: no BOM,
whitespace, newline, duplicate fields, unknown fields or alternate escapes.
Objects sort keys lexicographically, including numeric-looking keys; arrays keep
their order. Allowed values are null, booleans, safe nonnegative integers
`0..9007199254740991`, printable ASCII strings and their arrays/objects. Negative
zero, floats, exponents on the wire, controls and non-ASCII strings are refused.
The maximum wire body is 65536 bytes and nesting depth is 16. Enforce the body
cap before parsing. Consumers must use the contract encoder, not ordinary
framework JSON serialization with unspecified key order.

Binary fields use canonical **unpadded base64url**, with exact decoded sizes.
Padding, nonzero unused pad bits and alternate spellings are refused. IDs are
lowercase hex: generation/registration/operation/grant/principal IDs are 16
bytes; digests/MACs/epoch IDs are 32 bytes. Scalar integer and string checks do
not authenticate the sender or make a principal user-supplied.

`frame(domain, ...fields)` is the canonical JSON array beginning with the exact
domain string in `holder-v2.json`. `H` is SHA-256; `MAC` is HMAC-SHA256. All hashes
in messages are lowercase hex. MAC comparisons use library verification, not
ordinary string equality. Context and nonce keys are separate server-only
32-byte keys, validated independently at configuration/activation; no browser
receives them. Test fixture counter keys are public synthetic values only.

## Policy, epoch and key identity

`Policy` is the bare response from `GET /v2/holder/config`. Its exact fields are
in the schema. It binds service/resource, issuer/gateway origins, issuer public
key, quota, real validity window and deployment generation.

```text
quota_epoch_id = H(frame(epoch, service_id, window_start_ms, window_end_ms))
policy_digest  = H(frame(policy, Policy))
issuer_key_id  = H(canonical RSASSA-PSS SPKI bytes)
```

Windows are half-open `[start,end)`, between 10 seconds and one hour; quota is
1..64. Defaults and scheduling are deployment policy, not selected by a public
client. A real quota epoch and its cap are immutable ledger authority: changing
generation/key, restarting, or revoking never allocates the same principal a
new allowance. A descriptor or hash alone cannot prove that accounting.

The public RSA key has the exact canonical 342-byte PSS SPKI representation,
2048-bit modulus, exponent 65537 and selected SHA/PSS parameters. Canonical
round-trip and full key-ID checks are mandatory. A generic RSA-encryption SPKI
for the same modulus/exponent is not the same key identifier.

Origins are distinct canonical HTTPS origins with lowercase ASCII DNS names or
canonical four-octet decimal IPv4, and optionally a non-default port 1..65535.
DNS labels have at most 63 characters; final DNS labels begin with a letter.
No userinfo, path, query, fragment, trailing dot, explicit `:443`, leading-zero
port, alternative numeric IP spelling or IPv6 is accepted by this release.
The resource ID resolves to one immutable, administrator-configured empty-body
GET route. A client never supplies an upstream URL or forwarding headers.

## Admission and issuance

1. The tab creates fresh per-token P-256 keys and Type 2 blinded requests, a
   CSPRNG 32-byte voucher secret, registration ID and issuance operation ID.
2. It validates its prepared batch and sends `GrantDescriptor` to authenticated
   application admission. Only `H(voucher)` goes to admission, not its secret.
3. The application derives `admission_principal` from its server session and
   sends private `RegisterGrant`; no public caller can assert this principal.
4. The issuer atomically allocates the real service/principal/window budget and
   saves the immutable descriptor, then returns the stable `GrantAck`.
5. The SDK presents `IssueRequest`: grant ID, original descriptor, raw voucher
   and exact ordered blinded batch. The issuer validates the actual batch and
   commitment **before consuming/reserving the grant**, and compares them to its
   registered descriptor. A stolen voucher cannot authorize a substitute batch.
6. Reservation and whole-result recovery follow the durable ledger contract.
   `IssueResponse` contains the complete ordered 256-byte response list, never
   a successful prefix. Browser finalization independently verifies signatures.

```text
batch_digest      = H(frame(batch, policy_digest, issuer_key_id, suite, requests))
descriptor_digest = H(frame(descriptor, GrantDescriptor))
operation_digest  = H(frame(operation, grant_id, GrantDescriptor, requests))
```

The batch has 1..quota distinct 259-byte requests, matching type and truncated
key ID. Representatives must be nonzero and less than the configured modulus.
Order and count are part of the commitment. Registration intentionally carries
the commitment, not the full batch: the SDK checks duplicates before admission,
and the issuer checks the actual batch at issuance. Registration alone does not
prove that a committed batch is valid or grant permission to sign anything else.

The descriptor includes both registration and operation IDs **before** admission.
A fresh operation ID, different batch or changed generation creates a different
descriptor/digest, not an identical retry. Schema-valid changes must still fail
the issuer's durable binding comparison. Grant ID alone is not a credential.
Global voucher-commitment uniqueness and principal/epoch allocation constraints
are database obligations. Registration allocates once; issuance consumes that
existing grant without a second allocation or debit.

`GrantAck` binds registration ID, descriptor/policy digests, grant ID, authorized
count and exact window-end expiry. An identical registration retry returns the
same ACK, so a lost reply does not require recreating a voucher. Issuance retries
keep the original request bytes, operation and library finalization state. A
surviving tab can finalize an exact recovered result; reload recovery is not
provided and never authorizes another batch/refund.

## Challenges, nonces and holder proof

| Public route | Request | Response |
| --- | --- | --- |
| `/v2/holder/prepare` | `PrepareRequest` | `PrepareResponse` |
| `/v2/holder/issue` | `IssueRequest` | `IssueResponse`, or defined error/pending envelope |
| `/v2/holder/nonce` | `NonceRequest` | `Nonce` |
| `/v2/holder/redeem` | `RedeemRequest` | Bounded protected bytes after claim, or defined error |

Every POST carries this profile's canonical JSON and uses the exact configured
origin/path with no query, redirect or caller-selected resource. Set no-store on
credential/challenge/nonce/protected responses. SDK holder and issuer fetches use
`credentials: 'omit'` and no stable application Authorization/header identifier.
Only the application admission callback uses its authenticated app session.
Keep session cookies scoped to application admission and out of holder routes;
the deployed gateway must not log, forward or use them as an identity. The
HTTP integration must reject unexpected application credential headers on the
holder API. CORS allowlists the actual frontend origin; TLS validates the server.
Privacy Pass does not hide source IPs or all transport/timing correlation.

Holder public keys are canonical 91-byte P-256 SPKI; reject other curves,
invalid/off-curve/identity points, alternate DER and trailing data. Public keys
are fresh per token; actual private keys remain nonextractable browser keys where
supported. Raw signatures are 64-byte P1363, with each scalar `1 <= r,s < n`.
Both equivalent high-S/low-S forms are accepted. Nonextractable is not XSS-proof.

```text
context_input = frame(context, policy_digest, H(holder_spki))
redemption_context = HMAC(context_key, context_input)              # 32 raw bytes
challenge = RFC TokenChallenge(type 2, issuer authority,
                              redemption_context, [gateway_origin])
nonce_input = frame(nonce, NonceBody)
Nonce.mac = HMAC(nonce_key, nonce_input)                          # lowercase hex
```

`PrepareResponse` contains the challenge, policy digest and holder-key hash.
The browser checks public structure, issuer/origin and binding fields; it cannot
verify the hidden HMAC. The gateway reconstructs the expected context itself.
The token's normal challenge digest is `H(serialized TokenChallenge)`.

`NonceBody` binds profile/service/generation/policy, full token hash, holder-key
hash, issued/expiry times and 32 random bytes. Expiry is exactly
`min(issued_ms + 30000, window_end_ms)`. The nonce must be within its current
window, issued no later than authoritative now, and unexpired at final claim.
Nonce issuance is not authorization and must have its own resource bounds.

`ProofContext` is the unsigned input; `RedeemRequest` adds the holder signature.
The SDK does not need a placeholder signature to construct bytes for signing.

```text
proof_input = frame(proof, policy_digest, H(full_token), H(holder_spki),
                    "POST", gateway_origin, "/v2/holder/redeem",
                    "GET", resource_id, H(empty_body), Nonce)
spend_id = H(frame(spend, policy_digest, base64url(token_authenticator_input)))
```

The spend input uses the token's first **98 bytes**, not the proof signature or
nonce. New nonces or equivalent ECDSA forms cannot create another spend identity.
The remaining RSA authenticator still must verify; computing a spend ID is not
permission to claim or access anything. Token-only theft fails, while copying a
complete valid proof can still win first use. Shared atomic claims permit at
most one winner under the declared state-continuity assumptions.

## What live services must still prove

Contract shape/binding helpers do not verify a received proof's ECDSA signature,
token's RSA signature, nonce MAC, database authorization, revocation state or
replay claim by themselves. `validate_redeem` validates syntax/binding/scalars;
`proof_input` deliberately accepts unsigned context. Runtime gateway ordering is:

1. Bound/decode input; admit bounded work and validate configured policy/window.
2. Verify nonce MAC, holder signature and Type 2 signature/full key ID.
3. Reconstruct holder context and compare the token challenge digest.
4. Recheck liveness and obtain authoritative time/state.
5. Atomically check active generation/window/nonce/deadline and claim spend ID.
6. Only on confirmed claim, attempt the configured GET once. Recheck permit
   before sending and releasing protected content; no automatic retry/refund.

The issuer must authenticate private admission, enforce unique allocations and
registered descriptor equality, commit reservation before signing and complete
result before releasing success. A process/Redis reset cannot reset accounting.
No test-only HMAC key or synthetic signature belongs in a runtime configuration.

## Errors and private lifecycle

Exact status/retry mappings are in `holder-v2.json`. Error body fields are only
`profile`, `code`, `retry`; no raw request, principal, voucher or stack trace.
`same-issuance` means retry the same immutable operation with bounded backoff;
it never permits new blinding, another voucher or a resource retry. HTTP 202
`ISSUANCE_PENDING` is not a completed batch.

Malformed canonical/structural input maps to `INVALID_REQUEST`; unknown/unusable
admission maps to `ADMISSION_DENIED`; authenticated immutable-operation mismatch
maps to `ISSUANCE_CONFLICT`. Invalid proof/MAC/context/signature maps to
`ACCESS_DENIED`. Look up/reveal spent state only after cryptographic validity.
`DEPENDENCY_UNCERTAIN` is terminal for that generation. A failure after claim
maps to `RESOURCE_OUTCOME_UNCERTAIN` if a response can still be sent; it must not
recycle the token. Expired and retired policies do not resume cached issuance.

Private `AdminCommand` has operation ID, action and expected generation/policy
CAS identity. Both expected fields are required except a global `status` query,
which may set both to null. Stage uses independently trusted local configuration;
no message carries a key or arbitrary file path. `AdminResult` has the same
correlation ID, identity and state. Only `RETIRED` has `fence_complete=true`.
The response correlation ID and, for a targeted operation, both identity fields
must match the request; a syntactically valid stale ACK is not confirmation.
`ABSENT` has null identity. Status is not a mutation or lease renewal.
These response fields do not prove OS fencing: the admin implementation must
actually stop/quiesce all claim-capable work before acknowledging retirement.
Secrets and principal state stay out of the gateway. Local socket permissions
and peer authorization are required; decoding an admin message grants no power.

## Checks and fixture provenance

The independent Python script uses hashlib, hmac, struct and base64 without
importing production encoders. It uses only an existing public RFC reference
key/request plus public counter HMAC keys. Its token and ECDSA signatures are
**deliberately invalid**: this is a wire/binding fixture, not a successful-access
fixture. Existing Part 2 interop separately checks real signatures.

Run Rust contract tests via `node product/scripts/check-workspace.mjs`, and
`npm.cmd --prefix product/web run test:contracts` plus `run typecheck`.
The interop browser bundle also computes the policy/batch/operation digests,
proof bytes and spend ID against the same independent expected data. New
dependencies must still pass the documented Rust/npm audits.
