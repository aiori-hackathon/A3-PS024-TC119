CREATE TABLE epochs (
    service_id TEXT NOT NULL,
    epoch_id TEXT NOT NULL,
    start_ms INTEGER NOT NULL CHECK(start_ms >= 0),
    end_ms INTEGER NOT NULL CHECK(end_ms > start_ms),
    quota INTEGER NOT NULL CHECK(quota BETWEEN 1 AND 64),
    PRIMARY KEY(service_id, epoch_id),
    UNIQUE(service_id, epoch_id, quota),
    UNIQUE(service_id, start_ms, end_ms)
) STRICT;
CREATE TABLE generations (
    generation_id TEXT PRIMARY KEY CHECK(length(generation_id) = 32),
    service_id TEXT NOT NULL,
    epoch_id TEXT NOT NULL,
    policy_digest TEXT NOT NULL UNIQUE CHECK(length(policy_digest) = 64),
    policy_json BLOB NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('CURRENT', 'STAGED', 'ACTIVE', 'REVOKING', 'RETIRED')),
    FOREIGN KEY(service_id, epoch_id) REFERENCES epochs(service_id, epoch_id)
) STRICT;
CREATE UNIQUE INDEX one_current_generation ON generations((1)) WHERE state = 'CURRENT';
CREATE UNIQUE INDEX one_live_generation ON generations((1)) WHERE state IN ('STAGED','ACTIVE','REVOKING');
CREATE TABLE authority (
    generation_id TEXT PRIMARY KEY REFERENCES generations(generation_id),
    issuer_key_id TEXT NOT NULL UNIQUE,
    context_hash TEXT NOT NULL UNIQUE,
    nonce_hash TEXT NOT NULL UNIQUE,
    consumed INTEGER NOT NULL DEFAULT 0 CHECK(consumed IN (0,1)),
    fenced INTEGER NOT NULL DEFAULT 0 CHECK(fenced IN (0,1))
) STRICT;
CREATE TABLE metadata (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    schema_version INTEGER NOT NULL CHECK(schema_version = 3),
    deployment_id TEXT NOT NULL CHECK(length(deployment_id) = 32),
    current_generation TEXT NOT NULL REFERENCES generations(generation_id),
    schema_fingerprint TEXT NOT NULL CHECK(length(schema_fingerprint) = 64),
    last_now_ms INTEGER NOT NULL CHECK(last_now_ms BETWEEN 0 AND 9007199254740991),
    faulted INTEGER NOT NULL CHECK(faulted IN (0,1))
) STRICT;
CREATE TABLE allocations (
    service_id TEXT NOT NULL,
    epoch_id TEXT NOT NULL,
    principal TEXT NOT NULL CHECK(length(principal) = 32),
    quota INTEGER NOT NULL,
    allocated INTEGER NOT NULL CHECK(allocated BETWEEN 0 AND quota),
    PRIMARY KEY(service_id, epoch_id, principal),
    FOREIGN KEY(service_id, epoch_id, quota) REFERENCES epochs(service_id, epoch_id, quota)
) STRICT;
CREATE TABLE grants (
    registration_id TEXT PRIMARY KEY CHECK(length(registration_id) = 32),
    operation_id TEXT UNIQUE CHECK(operation_id IS NULL OR length(operation_id) = 32),
    grant_id TEXT NOT NULL UNIQUE CHECK(length(grant_id) = 32),
    voucher_commitment TEXT NOT NULL UNIQUE CHECK(length(voucher_commitment) = 64),
    grant_mode TEXT NOT NULL CHECK(grant_mode IN ('batch_bound','voucher_unbound')),
    service_id TEXT NOT NULL,
    epoch_id TEXT NOT NULL,
    principal TEXT NOT NULL,
    generation_id TEXT NOT NULL REFERENCES generations(generation_id),
    descriptor_digest TEXT NOT NULL CHECK(length(descriptor_digest) = 64),
    descriptor_json BLOB NOT NULL,
    ack_json BLOB NOT NULL,
    count INTEGER NOT NULL CHECK(count BETWEEN 1 AND 64),
    state TEXT NOT NULL CHECK(state IN ('REGISTERED','RESERVED')),
    CHECK((grant_mode='batch_bound' AND operation_id IS NOT NULL) OR (grant_mode='voucher_unbound' AND ((state='REGISTERED' AND operation_id IS NULL) OR (state='RESERVED' AND operation_id IS NOT NULL)))),
    FOREIGN KEY(service_id, epoch_id, principal) REFERENCES allocations(service_id, epoch_id, principal)
) STRICT;
CREATE TABLE issuance_operations (
    operation_id TEXT PRIMARY KEY REFERENCES grants(operation_id),
    grant_id TEXT NOT NULL UNIQUE REFERENCES grants(grant_id),
    operation_digest TEXT NOT NULL CHECK(length(operation_digest) = 64),
    requests_json BLOB NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('RESERVED','COMPLETED')),
    response_json BLOB,
    CHECK((state = 'RESERVED' AND response_json IS NULL) OR (state = 'COMPLETED' AND response_json IS NOT NULL))
) STRICT;
