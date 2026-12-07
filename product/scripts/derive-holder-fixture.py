"""Independent public/synthetic fixture derivation: no product encoder imports.

The token and holder signatures are deliberately not valid. This fixture proves
encoding/binding, not authorization. All HMAC keys are public test-only counters.
"""
import base64
import copy
import hashlib
import hmac
import json
import struct
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[1]
known = json.loads((root.parent / 'src/contracts/fixtures/rfc9578-public.json').read_text())
profile = 'TF-HOLDER-2.0.0'
suite = 'RSABSSA-SHA384-PSS-Deterministic'
canon = lambda v: json.dumps(v, sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode()
frame = lambda domain, *v: canon([profile + '/' + domain, *v])
sha = lambda v: hashlib.sha256(v).hexdigest()
b64 = lambda v: base64.urlsafe_b64encode(v).rstrip(b'=').decode()
spki = bytes.fromhex(known['pkS'])
key_id = sha(spki)
start, end = 1800000000000, 1800000300000
policy = dict(profile=profile, service_id='research-service', generation_id=bytes(range(16)).hex(),
    quota_epoch_id=sha(frame('quota-epoch','research-service',start,end)),
    window_start_ms=start, window_end_ms=end, quota=5,
    issuer_origin='https://issuer.example', gateway_origin='https://gateway.example',
    issuer_key_spki_b64url=b64(spki), issuer_key_id=key_id, resource_id='research-brief')
pd = sha(frame('policy',policy))
# P-256's published generator point, as a canonical uncompressed SPKI public key.
holder = bytes.fromhex('3059301306072a8648ce3d020106082a8648ce3d03010703420004'
    '6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296'
    '4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5')
holder_hash = sha(holder)
context_key, nonce_key = bytes(range(32)), bytes(range(32,64))
context_input = frame('holder-context',pd,holder_hash)
context = hmac.digest(context_key,context_input,'sha256')
issuer, origin = b'issuer.example', b'https://gateway.example'
challenge = struct.pack('!HH',2,len(issuer)) + issuer + bytes([32]) + context + struct.pack('!H',len(origin)) + origin
auth = bytes([0,2]) + bytes(range(128,160)) + hashlib.sha256(challenge).digest() + bytes.fromhex(key_id)
token = auth + bytes([3])*256  # Not a valid RSA signature.
body = dict(profile=profile, service_id=policy['service_id'], generation_id=policy['generation_id'],
    policy_digest=pd, token_hash=sha(token), holder_key_hash=holder_hash,
    issued_ms=start+10000, expires_ms=start+40000, random_b64url=b64(bytes(range(64,96))))
nonce = dict(body=body, mac=hmac.digest(nonce_key,frame('nonce',body),'sha256').hex())
request1 = bytes.fromhex(known['token_request'])
request2 = request1[:-1] + bytes([request1[-1] ^ 1])
batch = [b64(request1),b64(request2)]
bd = sha(frame('batch',pd,key_id,suite,batch))
voucher = bytes(range(96,128))
descriptor = dict(profile=profile,registration_id=bytes(range(16,32)).hex(),operation_id=bytes(range(48,64)).hex(),
    service_id=policy['service_id'],generation_id=policy['generation_id'],quota_epoch_id=policy['quota_epoch_id'],
    policy_digest=pd,issuer_key_id=key_id,suite=suite,batch_count=2,batch_digest=bd,voucher_commitment=sha(voucher))
dd = sha(frame('descriptor',descriptor))
grant_id = bytes(range(32,48)).hex()
issue = dict(profile=profile,grant_id=grant_id,descriptor=descriptor,voucher_b64url=b64(voucher),blinded_requests_b64url=batch)
proof_context = dict(profile=profile,policy_digest=pd,token_b64url=b64(token),holder_key_spki_b64url=b64(holder),nonce=nonce)
proof = frame('proof',pd,sha(token),holder_hash,'POST',policy['gateway_origin'],'/v2/holder/redeem','GET',policy['resource_id'],sha(b''),nonce)
redeem = dict(**proof_context,signature_b64url=b64((1).to_bytes(32,'big')*2))  # Not a valid ECDSA signature.
messages = dict(Policy=policy,GrantDescriptor=descriptor,
    RegisterGrant=dict(profile=profile,admission_principal=bytes(range(200,216)).hex(),descriptor=descriptor),
    GrantAck=dict(profile=profile,registration_id=descriptor['registration_id'],grant_id=grant_id,policy_digest=pd,
        descriptor_digest=dd,authorized_count=2,expires_ms=end),
    IssueRequest=issue,
    IssueResponse=dict(profile=profile,grant_id=grant_id,operation_id=descriptor['operation_id'],policy_digest=pd,
        descriptor_digest=dd,responses_b64url=[b64(bytes.fromhex(known['token_response']))]*2),
    PrepareRequest=dict(profile=profile,policy_digest=pd,holder_key_spki_b64url=b64(holder)),
    PrepareResponse=dict(profile=profile,policy_digest=pd,holder_key_hash=holder_hash,challenge_b64url=b64(challenge)),
    NonceRequest=dict(profile=profile,policy_digest=pd,token_hash=sha(token),holder_key_spki_b64url=b64(holder)),
    NonceBody=body,Nonce=nonce,ProofContext=proof_context,RedeemRequest=redeem,
    Error=dict(profile=profile,code='ISSUANCE_PENDING',retry='same-issuance'),
    AdminCommand=dict(profile=profile,operation_id=bytes(range(64,80)).hex(),action='fence',
        expected_generation_id=policy['generation_id'],expected_policy_digest=pd),
    AdminResult=dict(profile=profile,operation_id=bytes(range(64,80)).hex(),generation_id=policy['generation_id'],
        policy_digest=pd,state='RETIRED',fence_complete=True))
invalid = []
for kind, message in messages.items():
    invalid.append(dict(name=kind+' unknown field',kind=kind,wire_hex=canon(dict(**message, unexpected=0)).hex()))
    missing=copy.deepcopy(message); del missing[next(iter(missing))]
    invalid.append(dict(name=kind+' missing field',kind=kind,wire_hex=canon(missing).hex()))
for name, wire in [('leading whitespace',b' '+canon(policy)),('trailing newline',canon(policy)+b'\n'),
    ('duplicate key',canon(policy)[:-1]+b',"profile":"TF-HOLDER-2.0.0"}'),
    ('escaped alias',canon(policy).replace(b'TF-HOLDER',b'\\u0054F-HOLDER')),
    ('exponent number',canon(policy).replace(b'"quota":5',b'"quota":5e0')),
    ('invalid UTF8',b'\xff'),('truncated',canon(policy)[:-1])]:
    invalid.append(dict(name=name,kind='Policy',wire_hex=wire.hex()))
fixture=dict(test_only=True,valid_signatures=False,
    provenance='Independent Python hashlib/hmac/struct/base64 derivation; source reference RFC9578 public fixture; synthetic token/signature',
    now_ms=start+10001,test_context_key_hex=context_key.hex(),test_nonce_key_hex=nonce_key.hex(),messages=messages,
    expected=dict(policy_digest=pd,epoch_id=policy['quota_epoch_id'],batch_digest=bd,descriptor_digest=dd,
        operation_digest=sha(frame('issuance-operation',grant_id,descriptor,batch)),holder_key_hash=holder_hash,
        context_input_hex=context_input.hex(),challenge_hex=challenge.hex(),nonce_input_hex=frame('nonce',body).hex(),
        proof_input_hex=proof.hex(),spend_id=sha(frame('spend',pd,b64(auth)))),
    canonical_messages={k:canon(v).hex() for k,v in messages.items()},invalid_wires=invalid)
(root / 'fixtures').mkdir(exist_ok=True)
output=root / 'fixtures/holder-v2-golden.json'
content=json.dumps(fixture,indent=2)+'\n'
if sys.argv[1:] == ['--check']:
    if output.read_text() != content: raise SystemExit('Golden fixture differs')
elif not sys.argv[1:]:
    output.write_text(content)
else:
    raise SystemExit('Usage: derive-holder-fixture.py [--check]')
