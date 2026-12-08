use p256::{
    ecdsa::{Signature, VerifyingKey, signature::Verifier},
    pkcs8::DecodePublicKey,
};
use serde_json::Value;
use tokenforge_protocol as p;
fn unhex(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).unwrap())
        .collect()
}
#[test]
fn pinned_p256_sha256_p1363_corpus() {
    let raw = include_bytes!("../../../fixtures/wycheproof/ecdsa_secp256r1_sha256_p1363_test.json");
    let provenance: Value =
        serde_json::from_str(include_str!("../../../fixtures/wycheproof/provenance.json")).unwrap();
    assert_eq!(p::hash(raw), provenance["sha256"].as_str().unwrap());
    let corpus: Value = serde_json::from_slice(raw).unwrap();
    let mut count = 0;
    let mut valid = 0;
    let mut invalid = 0;
    for group in corpus["testGroups"].as_array().unwrap() {
        assert_eq!(group["sha"], "SHA-256");
        assert_eq!(group["publicKey"]["curve"], "secp256r1");
        let key =
            VerifyingKey::from_public_key_der(&unhex(group["publicKeyDer"].as_str().unwrap()))
                .unwrap();
        for test in group["tests"].as_array().unwrap() {
            let signature = unhex(test["sig"].as_str().unwrap());
            let message = unhex(test["msg"].as_str().unwrap());
            let accepted =
                Signature::from_slice(&signature).is_ok_and(|s| key.verify(&message, &s).is_ok());
            let expected = match test["result"].as_str().unwrap() {
                "valid" => {
                    valid += 1;
                    true
                }
                "invalid" => {
                    invalid += 1;
                    false
                }
                _ => panic!("undeclared corpus expectation"),
            };
            assert_eq!(accepted, expected, "public corpus case {}", test["tcId"]);
            count += 1;
        }
    }
    assert_eq!(count, 262);
    assert_eq!((valid, invalid), (173, 89));
}
