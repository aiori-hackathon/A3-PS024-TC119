//! Local stdin/stdout feasibility tool, not an issuer or an authorization API.
//! Ephemeral signing keys stay in this process. No files or sockets are opened.
use blind_rsa_signatures::{
    DefaultRng, KeyPairSha384PSSDeterministic, PublicKeySha384PSSDeterministic, Signature,
};
use p256::{
    ecdsa::{Signature as EcSignature, VerifyingKey, signature::Verifier},
    pkcs8::DecodePublicKey,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::io::{self, BufRead, Read, Write};

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn bytes(value: &Value, field: &str, max: usize) -> Result<Vec<u8>, &'static str> {
    let text = value[field].as_str().ok_or("invalid-input")?;
    if text.len() % 2 != 0
        || text.len() > max * 2
        || !text
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err("invalid-input");
    }
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).map_err(|_| "invalid-input"))
        .collect()
}

fn public_key(wire: &[u8]) -> Result<PublicKeySha384PSSDeterministic, &'static str> {
    let key = PublicKeySha384PSSDeterministic::from_spki(wire).map_err(|_| "invalid-key")?;
    // The crate's permissive import alone does not enforce the profile parameters.
    if key.to_spki().map_err(|_| "invalid-key")? != wire {
        return Err("noncanonical-key");
    }
    let exponent = key.components().e();
    let exponent = exponent
        .iter()
        .copied()
        .skip_while(|b| *b == 0)
        .collect::<Vec<_>>();
    let modulus = key.components().n();
    if modulus.len() != 256 || modulus[0] & 0x80 == 0 || exponent != [1, 0, 1] {
        return Err("invalid-key-parameters");
    }
    Ok(key)
}

fn handle(
    input: Value,
    keys: &mut Option<KeyPairSha384PSSDeterministic>,
) -> Result<Value, &'static str> {
    match input["op"].as_str().ok_or("invalid-input")? {
        "generate" => {
            if keys.is_some() {
                return Err("key-already-generated");
            }
            let pair = KeyPairSha384PSSDeterministic::generate(&mut DefaultRng, 2048)
                .map_err(|_| "key-generation-failed")?;
            let spki = pair.pk.to_spki().map_err(|_| "invalid-key")?;
            let result = json!({"spki":hex(&spki), "key_id":hex(&Sha256::digest(&spki))});
            *keys = Some(pair);
            Ok(result)
        }
        "sign" => {
            let request = bytes(&input, "request", 259)?;
            let pair = keys.as_ref().ok_or("no-key")?;
            let spki = pair.pk.to_spki().map_err(|_| "invalid-key")?;
            let id = Sha256::digest(&spki);
            if request.len() != 259
                || request[..2] != [0, 2]
                || request[2] != id[31]
                || request[3..].iter().all(|b| *b == 0)
            {
                return Err("invalid-request");
            }
            let sig = pair
                .sk
                .blind_sign(&request[3..])
                .map_err(|_| "signing-refused")?;
            Ok(json!({"response":hex(sig.as_ref())}))
        }
        "verify" => {
            let spki = bytes(&input, "spki", 800)?;
            let token = bytes(&input, "token", 354)?;
            let expected = bytes(&input, "challenge_digest", 32)?;
            let key = public_key(&spki)?;
            let accepted = token.len() == 354
                && expected.len() == 32
                && token[..2] == [0, 2]
                && token[34..66] == expected
                && token[66..98] == Sha256::digest(&spki)[..]
                && key
                    .verify(&Signature(token[98..].to_vec()), None, &token[..98])
                    .is_ok();
            Ok(json!({"accepted":accepted}))
        }
        "holder-verify" => {
            let spki = bytes(&input, "spki", 91)?;
            let message = bytes(&input, "message", 4096)?;
            let signature = bytes(&input, "signature", 64)?;
            let key = VerifyingKey::from_public_key_der(&spki).map_err(|_| "invalid-holder-key")?;
            let sig =
                EcSignature::from_slice(&signature).map_err(|_| "invalid-holder-signature")?;
            Ok(json!({"accepted": spki.len() == 91 && key.verify(&message, &sig).is_ok()}))
        }
        _ => Err("unknown-operation"),
    }
}

fn main() -> io::Result<()> {
    let mut keys = None;
    let mut reader = io::stdin().lock();
    let mut out = io::stdout().lock();
    loop {
        // A bounded line prevents an accidental unbounded allocation in this tool.
        let mut line = Vec::new();
        let n = reader.by_ref().take(32769).read_until(b'\n', &mut line)?;
        if n == 0 {
            break;
        }
        if line.len() > 32768 || !line.ends_with(b"\n") {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "invalid-frame"));
        }
        let result = serde_json::from_slice(&line)
            .map_err(|_| "invalid-json")
            .and_then(|v| handle(v, &mut keys));
        let response = match result {
            Ok(v) => json!({"ok":true,"result":v}),
            Err(code) => json!({"ok":false,"code":code}),
        };
        writeln!(out, "{response}")?;
        out.flush()?;
    }
    Ok(())
}
