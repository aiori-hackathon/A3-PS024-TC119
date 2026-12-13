//! Canonical holder-v2 messages. Validation is not authorization or a spend claim.
pub mod demo_events;
mod models;
pub mod runtime;
pub mod telemetry;
mod validation;
pub use models::*;
pub use validation::*;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use hmac::{Hmac, Mac};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, sync::OnceLock};

#[derive(Debug, Clone, Copy)]
pub struct ContractError;
pub type Result<T> = std::result::Result<T, ContractError>;
pub trait ContractMessage {
    const NAME: &'static str;
}
pub fn spec() -> &'static Value {
    static DATA: OnceLock<Value> = OnceLock::new();
    DATA.get_or_init(|| {
        serde_json::from_str(include_str!("../../../contracts/holder-v2.json"))
            .expect("embedded contract")
    })
}
fn schemas() -> &'static Value {
    static DATA: OnceLock<Value> = OnceLock::new();
    DATA.get_or_init(|| {
        serde_json::from_str(include_str!("../../../contracts/holder-v2.schema.json"))
            .expect("embedded schema")
    })
}
pub fn profile() -> &'static str {
    spec()["profile"].as_str().expect("profile")
}
fn limit(name: &str) -> u64 {
    spec()["limits"][name].as_u64().expect("limit")
}
fn ensure(ok: bool) -> Result<()> {
    if ok { Ok(()) } else { Err(ContractError) }
}
pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
pub fn hash(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}
pub fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}
pub fn unb64(text: &str, size: usize) -> Result<Vec<u8>> {
    ensure(
        text.len() <= 1024
            && text
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'),
    )?;
    let bytes = URL_SAFE_NO_PAD.decode(text).map_err(|_| ContractError)?;
    ensure(bytes.len() == size && b64(&bytes) == text)?;
    Ok(bytes)
}
fn is_hex(text: &str, size: usize) -> bool {
    text.len() == size * 2
        && text
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn ascii_id(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 64
        && text.as_bytes()[0].is_ascii_alphanumeric()
        && text
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}
fn canonical_value(v: &Value, depth: u64) -> Result<()> {
    ensure(depth <= limit("max_depth"))?;
    match v {
        Value::Null | Value::Bool(_) => Ok(()),
        Value::Number(n) => ensure(n.as_u64().is_some_and(|n| n <= limit("max_safe_integer"))),
        Value::String(s) => ensure(s.bytes().all(|b| (32..=126).contains(&b))),
        Value::Array(a) => {
            for item in a {
                canonical_value(item, depth + 1)?;
            }
            Ok(())
        }
        Value::Object(o) => {
            for (k, item) in o {
                canonical_value(&json!(k), depth + 1)?;
                canonical_value(item, depth + 1)?;
            }
            Ok(())
        }
    }
}
pub fn canonical(v: &Value) -> Result<Vec<u8>> {
    canonical_value(v, 0)?;
    let mut out = Vec::new();
    write_canonical(v, &mut out)?;
    ensure(out.len() <= limit("json_bytes") as usize)?;
    Ok(out)
}
fn write_canonical(v: &Value, out: &mut Vec<u8>) -> Result<()> {
    match v {
        Value::Object(object) => {
            out.push(b'{');
            let mut keys: Vec<_> = object.keys().collect();
            keys.sort();
            for (index, key) in keys.into_iter().enumerate() {
                if index > 0 {
                    out.push(b',');
                }
                serde_json::to_writer(&mut *out, key).map_err(|_| ContractError)?;
                out.push(b':');
                write_canonical(&object[key], out)?;
            }
            out.push(b'}');
        }
        Value::Array(array) => {
            out.push(b'[');
            for (index, item) in array.iter().enumerate() {
                if index > 0 {
                    out.push(b',');
                }
                write_canonical(item, out)?;
            }
            out.push(b']');
        }
        _ => serde_json::to_writer(out, v).map_err(|_| ContractError)?,
    }
    Ok(())
}
fn value<T: Serialize>(v: &T) -> Result<Value> {
    serde_json::to_value(v).map_err(|_| ContractError)
}
pub fn frame(domain: &str, fields: Vec<Value>) -> Result<Vec<u8>> {
    let name = spec()["domains"][domain].as_str().ok_or(ContractError)?;
    let mut all = vec![json!(name)];
    all.extend(fields);
    canonical(&Value::Array(all))
}
fn shape(s: &Value, v: &Value) -> Result<()> {
    ensure(s.is_object())?;
    if let Some(r) = s["$ref"].as_str() {
        return shape(
            &schemas()["$defs"][r.strip_prefix("#/$defs/").ok_or(ContractError)?],
            v,
        );
    }
    if let Some(choices) = s["anyOf"].as_array() {
        return ensure(choices.iter().any(|s| shape(s, v).is_ok()));
    }
    if let Some(c) = s.get("const") {
        ensure(v == c)?;
    }
    if let Some(choices) = s["enum"].as_array() {
        ensure(choices.contains(v))?;
    }
    match s["type"].as_str() {
        Some("null") => ensure(v.is_null())?,
        Some("boolean") => ensure(v.is_boolean())?,
        Some("integer") => {
            let n = v.as_u64().ok_or(ContractError)?;
            ensure(
                n >= s["minimum"].as_u64().unwrap_or(0)
                    && n <= s["maximum"].as_u64().unwrap_or(u64::MAX),
            )?;
        }
        Some("string") => {
            let text = v.as_str().ok_or(ContractError)?;
            ensure(
                text.len() >= s["minLength"].as_u64().unwrap_or(0) as usize
                    && text.len() <= s["maxLength"].as_u64().unwrap_or(u64::MAX) as usize,
            )?;
            if let Some(pattern) = s["pattern"].as_str() {
                ensure(match pattern {
                    "^[a-z0-9][a-z0-9-]{0,63}$" => ascii_id(text),
                    "^[0-9a-f]{32}$" => is_hex(text, 16),
                    "^[0-9a-f]{64}$" => is_hex(text, 32),
                    "^[A-Za-z0-9_-]+$" => {
                        !text.is_empty()
                            && text
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
                    }
                    _ => false,
                })?;
            }
        }
        Some("array") => {
            let a = v.as_array().ok_or(ContractError)?;
            ensure(
                a.len() >= s["minItems"].as_u64().unwrap_or(0) as usize
                    && a.len() <= s["maxItems"].as_u64().unwrap_or(u64::MAX) as usize,
            )?;
            if s["uniqueItems"] == true {
                let mut seen = HashSet::new();
                for x in a {
                    ensure(seen.insert(canonical(x)?))?;
                }
            }
            for item in a {
                shape(&s["items"], item)?;
            }
        }
        Some("object") => {
            let object = v.as_object().ok_or(ContractError)?;
            let props = s["properties"].as_object().ok_or(ContractError)?;
            for name in s["required"].as_array().ok_or(ContractError)? {
                ensure(object.contains_key(name.as_str().ok_or(ContractError)?))?;
            }
            for (name, item) in object {
                shape(props.get(name).ok_or(ContractError)?, item)?;
            }
        }
        None => {}
        _ => return Err(ContractError),
    }
    Ok(())
}
pub fn validate_shape<T: Serialize + ContractMessage>(message: &T) -> Result<()> {
    let v = value(message)?;
    canonical(&v)?;
    shape(&schemas()["$defs"][T::NAME], &v)
}
pub fn encode<T: Serialize + ContractMessage>(message: &T) -> Result<Vec<u8>> {
    validate_shape(message)?;
    canonical(&value(message)?)
}
pub fn decode<T: DeserializeOwned + ContractMessage>(wire: &[u8]) -> Result<T> {
    ensure(wire.len() <= limit("json_bytes") as usize)?;
    let v: Value = serde_json::from_slice(wire).map_err(|_| ContractError)?;
    ensure(canonical(&v)? == wire)?;
    shape(&schemas()["$defs"][T::NAME], &v)?;
    serde_json::from_value(v).map_err(|_| ContractError)
}
pub fn mac(key: &[u8], input: &[u8]) -> Result<String> {
    ensure(key.len() == 32)?;
    let mut h = Hmac::<Sha256>::new_from_slice(key).map_err(|_| ContractError)?;
    h.update(input);
    Ok(hex(&h.finalize().into_bytes()))
}
pub fn check_mac(key: &[u8], input: &[u8], expected: &str) -> Result<()> {
    ensure(key.len() == 32 && is_hex(expected, 32))?;
    let bytes: Vec<_> = (0..64)
        .step_by(2)
        .map(|i| u8::from_str_radix(&expected[i..i + 2], 16).map_err(|_| ContractError))
        .collect::<Result<_>>()?;
    let mut h = Hmac::<Sha256>::new_from_slice(key).map_err(|_| ContractError)?;
    h.update(input);
    h.verify_slice(&bytes).map_err(|_| ContractError)
}
