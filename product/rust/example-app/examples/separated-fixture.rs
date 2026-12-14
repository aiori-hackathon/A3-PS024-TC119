//! Disposable T02 fixture provisioner/observer. Never package as a runtime API.
#[cfg(unix)]
#[path = "../../issuer/tests/support/http.rs"]
mod http;

#[cfg(unix)]
fn run() -> Result<(), Box<dyn std::error::Error>> {
    use std::{
        fs,
        io::Write,
        os::unix::{
            fs::{DirBuilderExt, OpenOptionsExt},
            net::UnixStream,
        },
        path::Path,
        time::Duration,
    };
    use tokenforge_protocol as p;
    fn write(path: &Path, data: &[u8]) -> std::io::Result<()> {
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(path)?;
        file.write_all(data)?;
        file.sync_all()
    }
    fn random() -> String {
        let mut bytes = [0; 32];
        getrandom::fill(&mut bytes).expect("fixture entropy");
        p::hex(&bytes)
    }
    fn parse_storage(
        args: &[String],
    ) -> Result<tokenforge_issuer::StorageConfig, Box<dyn std::error::Error>> {
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        match refs.as_slice() {
            [] | ["--storage-backend", "sqlite"] => Ok(tokenforge_issuer::StorageConfig::Sqlite),
            ["--storage-backend", "redis", "--redis-socket", socket] => {
                let p = Path::new(socket).to_path_buf();
                if !p.is_absolute() {
                    return Err("redis socket must be absolute".into());
                }
                Ok(tokenforge_issuer::StorageConfig::Redis { socket: p })
            }
            _ => Err("invalid storage backend options".into()),
        }
    }
    let args: Vec<String> = std::env::args().skip(1).collect();
    let tail = args.get(1..).unwrap_or(&[]);
    match args.first().map(String::as_str) {
        Some("provision")
        | Some("provision-separated")
        | Some("provision-network")
        | Some("provision-network-rolling") => {
            let storage = parse_storage(tail)?;
            let rolling = args[0] == "provision-network-rolling";
            let network = rolling || args[0] == "provision-network";
            let separated = network || args[0] == "provision-separated";
            let root = Path::new("/fixture");
            for name in [
                "config",
                "inventory",
                "issuer-public",
                "admission",
                "gateway",
                "origin",
                "app",
                "holder",
                "redis",
            ] {
                fs::DirBuilder::new().mode(0o700).create(root.join(name))?;
            }
            if separated {
                for name in [
                    "a-control",
                    "b-control",
                    "issuer-control",
                    "coordinator",
                    "gateway-b",
                    "origin-observer",
                ] {
                    fs::DirBuilder::new().mode(0o700).create(root.join(name))?;
                }
            }
            if network {
                for name in ["tls", "operator"] {
                    fs::DirBuilder::new().mode(0o700).create(root.join(name))?;
                }
            }
            tokenforge_issuer::generate_key(&root.join("issuer-key")).map_err(|_| "keygen")?;
            let fixture: serde_json::Value =
                serde_json::from_str(include_str!("../../../fixtures/holder-v2-golden.json"))?;
            let mut policy: p::Policy =
                serde_json::from_value(fixture["messages"]["Policy"].clone())?;
            let generation = random();
            policy.service_id = format!("separated-{}", &generation[..32]);
            policy.generation_id = generation[..32].to_owned();
            let public = fs::read(root.join("issuer-key/issuer-public.spki"))?;
            policy.issuer_key_id = p::hash(&public);
            policy.issuer_key_spki_b64url = p::b64(&public);
            policy.window_start_ms = tokenforge_issuer::server::now().map_err(|_| "clock")? - 1000;
            policy.window_end_ms = policy.window_start_ms + 300000;
            if network {
                let now = tokenforge_issuer::server::now().map_err(|_| "clock")?;
                policy.window_start_ms = now / 900000 * 900000;
                policy.window_end_ms = policy.window_start_ms + 900000;
                policy.issuer_origin = "https://issuer.localhost:8443".into();
                policy.gateway_origin = "https://gateway.localhost:8443".into();
            }
            policy.quota = 5;
            if rolling {
                let now = tokenforge_issuer::server::now().map_err(|_| "clock")?;
                policy.window_start_ms = now / 60000 * 60000;
                policy.window_end_ms = policy.window_start_ms + 86400000;
                policy.rolling = Some(p::RollingPolicy {
                    version: 1,
                    quota_anchor_ms: policy.window_start_ms,
                    quota_period_ms: 60000,
                    voucher_ttl_ms: 45000,
                    token_ttl_ms: 600000,
                });
            }
            let (quota_start, quota_end) = p::anchor_bounds(&policy).map_err(|_| "clock policy")?;
            policy.quota_epoch_id =
                p::epoch_id(&policy.service_id, quota_start, quota_end).map_err(|_| "epoch")?;
            p::validate_policy(&policy).map_err(|_| "policy")?;
            write(
                &root.join("config/policy.json"),
                &p::encode(&policy).map_err(|_| "encoding")?,
            )?;
            let mut ledger = tokenforge_issuer::Ledger::create_with_backend(
                &root.join("state"),
                &policy,
                &storage,
                tokenforge_issuer::server::now().map_err(|_| "clock")?,
            )
            .map_err(|_| "ledger")?;
            for name in ["context.key", "nonce.key"] {
                let mut key = [0; 32];
                getrandom::fill(&mut key).map_err(|_| "entropy")?;
                write(&root.join("holder").join(name), &key)?;
            }
            if separated {
                ledger
                    .stage_initial(
                        &fs::read(root.join("holder/context.key"))?,
                        &fs::read(root.join("holder/nonce.key"))?,
                        tokenforge_issuer::server::now().map_err(|_| "clock")?,
                    )
                    .map_err(|_| "stage")?;
                ledger.enable_separated().map_err(|_| "format3")?;
            }
            let code = random();
            let alias = random();
            let mut inventory = serde_json::json!({"accounts":[
                {"code_hash":p::hash(code.as_bytes()),"principal":"11".repeat(16)},
                {"code_hash":p::hash(alias.as_bytes()),"principal":"11".repeat(16)}]});
            let mut codes = vec![code.clone()];
            if network {
                for index in 2..=5 {
                    let value = random();
                    codes.push(value.clone());
                    inventory["accounts"].as_array_mut().ok_or("inventory")?.push(serde_json::json!({
                        "code_hash":p::hash(value.as_bytes()),"principal":format!("{index:032x}")}));
                }
            }
            write(
                &root.join("inventory/accounts.json"),
                &p::canonical(&inventory).map_err(|_| "inventory")?,
            )?;
            // Private stdout is captured by the supervisor, never copied to its report.
            if network {
                println!(
                    "{}",
                    serde_json::json!({"policy":policy,"codes":codes,"alias":alias})
                );
            } else {
                println!(
                    "{}",
                    serde_json::json!({"policy":policy,"code":code,"alias":alias})
                );
            }
        }
        Some("prepare-successor") => {
            let root = Path::new("/fixture");
            let mut next: p::Policy =
                p::decode(&fs::read(root.join("config/policy.json"))?).map_err(|_| "policy")?;
            tokenforge_issuer::generate_key(&root.join("next-issuer-key")).map_err(|_| "keygen")?;
            for name in ["next-config", "next-holder"] {
                fs::DirBuilder::new().mode(0o700).create(root.join(name))?;
            }
            let public = fs::read(root.join("next-issuer-key/issuer-public.spki"))?;
            next.issuer_key_id = p::hash(&public);
            next.issuer_key_spki_b64url = p::b64(&public);
            next.generation_id = random()[..32].into();
            for name in ["context.key", "nonce.key"] {
                let mut bytes = [0; 32];
                getrandom::fill(&mut bytes).map_err(|_| "entropy")?;
                write(&root.join("next-holder").join(name), &bytes)?;
            }
            write(
                &root.join("next-config/policy.json"),
                &p::encode(&next).map_err(|_| "policy")?,
            )?;
            println!("{{\"prepared\":true}}");
        }
        Some("allocation") => {
            let storage = parse_storage(tail)?;
            let policy: p::Policy =
                p::decode(&fs::read("/config/policy.json")?).map_err(|_| "policy")?;
            let ledger = tokenforge_issuer::Ledger::open_with_backend(
                Path::new("/state"),
                &policy,
                &storage,
                true,
                tokenforge_issuer::server::now().map_err(|_| "clock")?,
            )
            .map_err(|_| "ledger")?;
            let budget = ledger.allocation(&"11".repeat(16)).map_err(|_| "budget")?;
            println!(
                "{}",
                serde_json::json!({"allocated":budget.allocated,"quota":budget.quota,"binding_present":ledger.coordinator_binding().map_err(|_|"binding")?.is_some()})
            );
        }
        Some("stage") => {
            let policy: p::Policy =
                p::decode(&fs::read("/config/policy.json")?).map_err(|_| "policy")?;
            let mut connection =
                tokenforge_gateway::replay::connect(Path::new("/redis/redis.sock"))
                    .map_err(|_| "redis")?;
            let key = format!("{}:guard", tokenforge_gateway::replay::namespace(&policy));
            let exists: bool = redis::cmd("EXISTS").arg(&key).query(&mut connection)?;
            if exists {
                return Err("existing component guard".into());
            }
            let run_id =
                tokenforge_gateway::replay::run_id(&mut connection).map_err(|_| "incarnation")?;
            let _: usize = redis::cmd("HSET")
                .arg(key)
                .arg("phase")
                .arg("STAGED")
                .arg("run_id")
                .arg(run_id)
                .arg("generation")
                .arg(&policy.generation_id)
                .arg("policy")
                .arg(p::policy_digest(&policy).map_err(|_| "policy")?)
                .arg("start")
                .arg(policy.window_start_ms)
                .arg("end")
                .arg(policy.window_end_ms)
                .arg("last_now")
                .arg(0)
                .query(&mut connection)?;
            println!("{{\"staged\":true}}");
        }
        Some("observe") => {
            let mut stream = UnixStream::connect("/origin/resource.sock")?;
            stream.set_read_timeout(Some(Duration::from_secs(3)))?;
            stream.set_write_timeout(Some(Duration::from_secs(3)))?;
            let (status, body, _) = http::exchange(&mut stream, b"GET /v2/private/evidence HTTP/1.1\r\nHost: protected-origin.local\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", b"")?;
            if status != 200 {
                return Err("origin observation refused".into());
            }
            let value: serde_json::Value = serde_json::from_slice(&body)?;
            println!("{value}");
        }
        _ => return Err("fixture action refused".into()),
    }
    Ok(())
}
fn main() {
    #[cfg(unix)]
    if run().is_ok() {
        return;
    }
    eprintln!("separated-fixture-refused");
    std::process::exit(1);
}
