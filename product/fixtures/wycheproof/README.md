# Pinned third-party test vectors

Unmodified C2SP/Google Wycheproof public ECDSA P-256 / SHA-256 / IEEE P1363
verification corpus, copied for offline tests under Apache-2.0. The full upstream
license is in [LICENSE](LICENSE). These are public messages, public keys and
signatures, not runtime credentials.

- Repository: https://github.com/C2SP/wycheproof
- Commit: `c0cfeee0654850a5f407628a00381e6e685227cd`
- Source: [exact upstream JSON](https://github.com/C2SP/wycheproof/blob/c0cfeee0654850a5f407628a00381e6e685227cd/testvectors_v1/ecdsa_secp256r1_sha256_p1363_test.json)
- SHA-256: `c60de693930e386c3a5472d08081623ef8504decc54b38ac01ec6b2a2575c986`
- 262 cases: 173 valid, 89 invalid. No acceptable/ambiguous cases are present.

The Rust test and Node WebCrypto campaign verify all cases, including valid
high-S signatures. This does not establish constant-time behavior, a complete
protocol audit or browser-engine coverage beyond the separately executed tests.
Do not modify this file's JSON corpus without recording a new upstream identity
and hash in [provenance.json](provenance.json).
