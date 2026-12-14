"""Generate the structural JSON schema. Semantic checks live in both consumers."""
import json
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[1]
if sys.argv[1:] not in ([], ['--check']):
    raise SystemExit('Usage: generate-contract-schema.py [--check]')
def emit(path, content):
    if '--check' in sys.argv:
        if not path.exists() or path.read_text() != content:
            raise SystemExit('Generated contract differs: ' + str(path.relative_to(root)))
    else:
        path.write_text(content)
spec = json.loads((root / 'contracts/holder-v2.json').read_text())
defs = {}
ref = lambda name: {'$ref': '#/$defs/' + name}
text = lambda pattern: {'type': 'string', 'pattern': pattern}
identifier = text(r'^[a-z0-9][a-z0-9-]{0,63}$')
hex16 = text(r'^[0-9a-f]{32}$')
hex32 = text(r'^[0-9a-f]{64}$')
b64 = {'type': 'string', 'pattern': r'^[A-Za-z0-9_-]+$', 'maxLength': 1024}
integer = {'type': 'integer', 'minimum': 0, 'maximum': spec['limits']['max_safe_integer']}
profile = {'const': spec['profile']}
suite = {'const': spec['suite']}
origin = {'type': 'string', 'minLength': 9, 'maxLength': 270}
batch = {'type': 'array', 'minItems': 1, 'maxItems': 64, 'uniqueItems': True, 'items': b64}

def record(name, fields):
    defs[name] = {'type': 'object', 'additionalProperties': False,
                  'properties': fields, 'required': list(fields)}

record('Policy', dict(profile=profile, service_id=identifier, generation_id=hex16,
    quota_epoch_id=hex32, window_start_ms=integer, window_end_ms=integer,
    quota={'type': 'integer', 'minimum': 1, 'maximum': 64},
    issuer_origin=origin, gateway_origin=origin, issuer_key_spki_b64url=b64,
    issuer_key_id=hex32, resource_id=identifier))
record('GrantDescriptor', dict(profile=profile, registration_id=hex16, operation_id=hex16,
    service_id=identifier, generation_id=hex16, quota_epoch_id=hex32,
    policy_digest=hex32, issuer_key_id=hex32, suite=suite,
    batch_count={'type': 'integer', 'minimum': 1, 'maximum': 64},
    batch_digest=hex32, voucher_commitment=hex32))
record('RegisterGrant', dict(profile=profile, admission_principal=hex16, descriptor=ref('GrantDescriptor')))
record('GrantAck', dict(profile=profile, registration_id=hex16, grant_id=hex16,
    policy_digest=hex32, descriptor_digest=hex32,
    authorized_count={'type': 'integer', 'minimum': 1, 'maximum': 64}, expires_ms=integer))
record('IssueRequest', dict(profile=profile, grant_id=hex16, descriptor=ref('GrantDescriptor'),
    voucher_b64url=b64, blinded_requests_b64url=batch))
record('IssueResponse', dict(profile=profile, grant_id=hex16, operation_id=hex16,
    policy_digest=hex32, descriptor_digest=hex32,
    responses_b64url={'type': 'array', 'minItems': 1, 'maxItems': 64, 'items': b64}))
record('PrepareRequest', dict(profile=profile, policy_digest=hex32, holder_key_spki_b64url=b64))
record('PrepareResponse', dict(profile=profile, policy_digest=hex32, holder_key_hash=hex32, challenge_b64url=b64))
record('NonceRequest', dict(profile=profile, policy_digest=hex32, token_hash=hex32, holder_key_spki_b64url=b64))
record('NonceBody', dict(profile=profile, service_id=identifier, generation_id=hex16,
    policy_digest=hex32, token_hash=hex32, holder_key_hash=hex32,
    issued_ms=integer, expires_ms=integer, random_b64url=b64))
record('Nonce', dict(body=ref('NonceBody'), mac=hex32))
record('ProofContext', dict(profile=profile, policy_digest=hex32, token_b64url=b64,
    holder_key_spki_b64url=b64, nonce=ref('Nonce')))
record('RedeemRequest', dict(profile=profile, policy_digest=hex32, token_b64url=b64,
    holder_key_spki_b64url=b64, nonce=ref('Nonce'), signature_b64url=b64))
record('Error', dict(profile=profile, code={'enum': list(spec['errors'])}, retry={'enum':['none','same-issuance']}))
nullable16 = {'anyOf': [hex16, {'type':'null'}]}
nullable32 = {'anyOf': [hex32, {'type':'null'}]}
record('AdminCommand', dict(profile=profile, operation_id=hex16,
    action={'enum':['status','stage','activate','fence','retire']},
    expected_generation_id=nullable16, expected_policy_digest=nullable32))
record('AdminResult', dict(profile=profile, operation_id=hex16,
    generation_id=nullable16, policy_digest=nullable32,
    state={'enum':['ABSENT','STAGED','ACTIVE','REVOKING','RETIRED','FAULTED']}, fence_complete={'type':'boolean'}))
# Additive extension version 1. Absent fields retain the original v2 wire bytes.
record('RollingPolicy', dict(version={'const':1}, quota_anchor_ms=integer,
    quota_period_ms=integer, voucher_ttl_ms=integer, token_ttl_ms=integer))
record('TokenContext', dict(version={'const':1}, not_before_ms=integer, expires_ms=integer))
for name, field_name, target in [('Policy','rolling','RollingPolicy'),
        ('PrepareResponse','token_context','TokenContext'),
        ('NonceRequest','token_context','TokenContext'),
        ('NonceBody','token_context','TokenContext')]:
    defs[name]['properties'][field_name] = ref(target)
# Additive voucher-first extension v1. Existing TF-HOLDER-2.0.0 messages remain intact.
record('VoucherDescriptor', dict(profile=profile, version={'const':1}, registration_id=hex16,
    service_id=identifier, generation_id=hex16, quota_epoch_id=hex32,
    policy_digest=hex32, issuer_key_id=hex32, suite=suite,
    authorized_count={'type': 'integer', 'minimum': 1, 'maximum': 64},
    voucher_commitment=hex32))
record('RegisterVoucher', dict(profile=profile, admission_principal=hex16, descriptor=ref('VoucherDescriptor')))
record('VoucherAck', dict(profile=profile, registration_id=hex16, grant_id=hex16,
    policy_digest=hex32, descriptor_digest=hex32,
    authorized_count={'type': 'integer', 'minimum': 1, 'maximum': 64}, expires_ms=integer))
record('BindIssueRequest', dict(profile=profile, grant_id=hex16, operation_id=hex16,
    descriptor=ref('VoucherDescriptor'), voucher_b64url=b64, batch_digest=hex32,
    blinded_requests_b64url=batch))
record('BindIssueResponse', dict(profile=profile, grant_id=hex16, operation_id=hex16,
    policy_digest=hex32, descriptor_digest=hex32, batch_digest=hex32,
    responses_b64url={'type': 'array', 'minItems': 1, 'maxItems': 64, 'items': b64}))
schema = {'$schema':'https://json-schema.org/draft/2020-12/schema',
          '$id':'urn:tokenforge:holder:2.0.0', '$defs':defs}
emit(root / 'contracts/holder-v2.schema.json', json.dumps(schema, indent=2) + '\n')

def rust_type(field):
    if '$ref' in field: return field['$ref'].split('/')[-1]
    if 'anyOf' in field: return 'Option<String>'
    if isinstance(field.get('const'), int): return 'u64'
    return {'integer':'u64', 'boolean':'bool', 'array':'Vec<String>'}.get(field.get('type'), 'String')

def ts_type(field):
    if '$ref' in field: return field['$ref'].split('/')[-1]
    if 'anyOf' in field: return 'string | null'
    if 'const' in field: return json.dumps(field['const'])
    if 'enum' in field: return ' | '.join(json.dumps(v) for v in field['enum'])
    return {'integer':'number', 'boolean':'boolean', 'array':'readonly string[]'}.get(field.get('type'), 'string')

rust = ['// Generated by product/scripts/generate-contract-schema.py. Do not edit.',
        'use serde::{Deserialize, Serialize};', '']
ts = ['// Generated by product/scripts/generate-contract-schema.py. Do not edit.', '']
for name, definition in defs.items():
    rust += ['#[derive(Clone, Serialize, Deserialize)]', '#[serde(deny_unknown_fields)]',
             'pub struct ' + name + ' {']
    ts += ['export type ' + name + ' = {']
    for field_name, field in definition['properties'].items():
        optional = field_name not in definition['required']
        if optional: rust += ['    #[serde(default, skip_serializing_if = "Option::is_none")]']
        rust += ['    pub ' + field_name + ': ' + ('Option<' + rust_type(field) + '>' if optional else rust_type(field)) + ',']
        ts += ['  readonly ' + field_name + ('?' if optional else '') + ': ' + ts_type(field) + ';']
    rust += ['}', 'impl crate::ContractMessage for ' + name + ' {',
             '    const NAME: &\'static str = "' + name + '";', '}', '']
    ts += ['};', '']
emit(root / 'rust/protocol/src/models.rs', '\n'.join(rust))
(root / 'web/src').mkdir(exist_ok=True)
emit(root / 'web/src/models.ts', '\n'.join(ts))
