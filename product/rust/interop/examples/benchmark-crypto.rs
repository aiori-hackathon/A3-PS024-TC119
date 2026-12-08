//! Private benchmark-only primitive runner. Never ship in runtime images.
use blind_rsa_signatures::{
    PublicKeySha384PSSDeterministic, SecretKeySha384PSSDeterministic, Signature,
};
use p256::{
    ecdsa::{Signature as EcSignature, VerifyingKey, signature::Verifier},
    pkcs8::DecodePublicKey,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    hint::black_box,
    io::{self, BufRead, Read, Write},
    time::Instant,
};
fn bytes(v: &Value, name: &str, max: usize) -> Vec<u8> {
    let s = v[name].as_str().expect("hex field");
    assert!(s.len() <= max * 2 && s.len() % 2 == 0);
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).expect("hex"))
        .collect()
}
fn run(v: &Value) -> Value {
    let count = v["count"].as_u64().unwrap() as usize;
    assert!((1..=1000).contains(&count));
    let warmup = 10;
    let mut samples = Vec::with_capacity(count);
    if v["op"] == "verify" {
        let key = PublicKeySha384PSSDeterministic::from_spki(&bytes(v, "spki", 342)).unwrap();
        let token = bytes(v, "token", 354);
        assert_eq!(token.len(), 354);
        let holder = VerifyingKey::from_public_key_der(&bytes(v, "holder", 91)).unwrap();
        let proof = EcSignature::from_slice(&bytes(v, "proof", 64)).unwrap();
        let message = bytes(v, "message", 8192);
        for i in 0..count + warmup {
            let start = Instant::now();
            let ok = holder.verify(black_box(&message), &proof).is_ok()
                && key
                    .verify(
                        &Signature(token[98..].to_vec()),
                        None,
                        black_box(&token[..98]),
                    )
                    .is_ok();
            assert!(ok, "primitive must verify");
            if i >= warmup {
                samples.push(start.elapsed().as_secs_f64() * 1e6);
            }
        }
        json!({"samples_us":samples,"accepted":count})
    } else {
        assert_eq!(v["op"], "sign");
        let key_bytes = bytes(v, "key", 4096);
        let key = SecretKeySha384PSSDeterministic::from_der(&key_bytes).unwrap();
        let request = bytes(v, "request", 259);
        assert_eq!(request.len(), 259);
        let mut digest = String::new();
        for i in 0..count + warmup {
            let start = Instant::now();
            let response = key.blind_sign(black_box(&request[3..])).unwrap();
            if i >= warmup {
                samples.push(start.elapsed().as_secs_f64() * 1e6);
            }
            let response_bytes: &[u8] = response.as_ref();
            digest = Sha256::digest(response_bytes)
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect();
        }
        // Synthetic private key exists only in this process / private pipe.
        // No key, blinded request or blind response is written to evidence.
        json!({"samples_us":samples,"response_digest":digest})
    }
}
fn main() {
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    loop {
        let mut line = String::new();
        let n = (&mut input).take(32769).read_line(&mut line).unwrap();
        if n == 0 {
            break;
        }
        assert!(line.len() <= 32768 && line.ends_with('\n'));
        let value: Value = serde_json::from_str(&line).unwrap();
        writeln!(output, "{}", run(&value)).unwrap();
        output.flush().unwrap();
    }
}
