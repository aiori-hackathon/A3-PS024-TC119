//! Bounded public-fixture differential/fuzz tool; not a runtime endpoint.
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::{Value, json};
use std::io::{self, BufRead, Read, Write};
use tokenforge_protocol::*;
fn accepts(kind: &str, wire: &[u8]) -> bool {
    macro_rules! kinds { ($($name:ident),*)=>{match kind{$(stringify!($name)=>decode::<$name>(wire).is_ok(),)*_=>false}}; }
    kinds!(
        Policy,
        GrantDescriptor,
        RegisterGrant,
        GrantAck,
        IssueRequest,
        IssueResponse,
        PrepareRequest,
        PrepareResponse,
        NonceRequest,
        NonceBody,
        Nonce,
        ProofContext,
        RedeemRequest,
        Error,
        AdminCommand,
        AdminResult
    )
}
fn fuzz(ms: u64) -> Value {
    assert!((1..=600000).contains(&ms));
    let f: Value =
        serde_json::from_str(include_str!("../../../fixtures/holder-v2-golden.json")).unwrap();
    let cases: Vec<_> = f["messages"]
        .as_object()
        .unwrap()
        .iter()
        .map(|(k, v)| (k.as_str(), canonical(v).unwrap()))
        .collect();
    let start = std::time::Instant::now();
    let mut seed = 0x51c21f_u32;
    let mut count = 0_u64;
    let mut accepted = 0_u64;
    while start.elapsed() < std::time::Duration::from_millis(ms) {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        let (kind, original) = &cases[seed as usize % cases.len()];
        let mut bytes = original.clone();
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        let index = seed as usize % bytes.len();
        match (seed >> 16) % 4 {
            0 => bytes[index] ^= (seed >> 24) as u8 | 1,
            1 => {
                bytes.remove(index);
            }
            2 => bytes.insert(index, (seed >> 24) as u8),
            _ => bytes.truncate(index),
        }
        accepted += u64::from(accepts(kind, &bytes));
        count += 1;
    }
    json!({"seed":0x51c21f_u32,"mutations":count,"accepted":accepted,"elapsed_ms":start.elapsed().as_millis()})
}
fn main() {
    if let Some(ms) = std::env::args().nth(1) {
        println!("{}", fuzz(ms.parse().unwrap()));
        return;
    }
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    loop {
        let mut line = Vec::new();
        if input
            .by_ref()
            .take(150001)
            .read_until(b'\n', &mut line)
            .unwrap()
            == 0
        {
            break;
        }
        assert!(
            line.len() <= 150000 && line.last() == Some(&b'\n'),
            "bounded parser bridge"
        );
        let request: Value = serde_json::from_slice(&line).expect("public test command");
        let cases = request["cases"].as_array().unwrap();
        assert!(cases.len() <= 16);
        let result: Vec<_> = cases
            .iter()
            .map(|c| {
                let wire = URL_SAFE_NO_PAD.decode(c["wire"].as_str().unwrap()).unwrap();
                accepts(c["kind"].as_str().unwrap(), &wire)
            })
            .collect();
        writeln!(output, "{}", json!({"accepted":result})).unwrap();
        output.flush().unwrap();
    }
}
