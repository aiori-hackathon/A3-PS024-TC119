//! Trusted deployment provisioning. Fixed mounted paths, explicit mutations.
//! Never activated by container startup; no public network listener.
mod clock;
use std::{
    fs::{self, OpenOptions},
    io::Write,
    os::unix::{
        fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
        process::CommandExt,
    },
    path::Path,
    process::{Command, ExitCode},
};
use tokenforge_protocol::{self as p, Policy};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const ROOTS: [&str; 7] = [
    "/ledger",
    "/issuer-secrets",
    "/holder-secrets",
    "/config",
    "/inventory",
    "/operator",
    "/tls",
];
fn contract<T>(r: p::Result<T>) -> Result<T> {
    r.map_err(|_| "invalid deployment contract".into())
}
fn issuer<T>(r: tokenforge_issuer::Result<T>) -> Result<T> {
    r.map_err(|_| "issuer operation refused".into())
}
fn random(n: usize) -> Result<Vec<u8>> {
    let mut b = vec![0; n];
    getrandom::fill(&mut b).map_err(|_| "entropy unavailable")?;
    Ok(b)
}
fn private(path: &Path) -> Result<()> {
    let m = fs::symlink_metadata(path)?;
    if !path.is_absolute()
        || !m.is_dir()
        || m.mode() & 0o777 != 0o700
        || m.uid() != fs::metadata("/proc/self")?.uid()
        || fs::canonicalize(path)? != path
    {
        return Err("unsafe private directory".into());
    }
    Ok(())
}
fn write(path: &str, bytes: &[u8]) -> Result<()> {
    let mut f = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)?;
    f.write_all(bytes)?;
    f.sync_all()?;
    fs::File::open(Path::new(path).parent().ok_or("parent")?)?.sync_all()?;
    Ok(())
}
fn openssl(args: &[&str]) -> Result<()> {
    // OpenSSL diagnostics and keys are not forwarded to public logs.
    if !Command::new("openssl")
        .args(args)
        .output()?
        .status
        .success()
    {
        return Err("certificate operation refused".into());
    }
    Ok(())
}
fn load() -> Result<Policy> {
    let p = contract(p::decode(&fs::read("/config/policy.json")?))?;
    contract(p::validate_policy(&p))?;
    Ok(p)
}
fn keys(generation: &str) -> Result<()> {
    issuer(tokenforge_issuer::generate_key(Path::new(&format!(
        "/issuer-secrets/{generation}"
    ))))?;
    let holder = format!("/holder-secrets/{generation}");
    fs::DirBuilder::new().mode(0o700).create(&holder)?;
    write(&format!("{holder}/context.key"), &random(32)?)?;
    write(&format!("{holder}/nonce.key"), &random(32)?)?;
    fs::File::open("/issuer-secrets")?.sync_all()?;
    fs::File::open("/holder-secrets")?.sync_all()?;
    Ok(())
}
fn provision() -> Result<()> {
    // A partial/previous deployment is never repaired, overwritten or reset.
    for r in ROOTS {
        private(Path::new(r))?;
        if fs::read_dir(r)?.next().is_some() {
            return Err("provision requires unused volumes".into());
        }
    }
    let generation = p::hex(&random(16)?);
    keys(&generation)?;
    let now = issuer(tokenforge_issuer::server::now())?;
    let start = now / 900000 * 900000;
    let end = start + 900000;
    let spki = fs::read(format!("/issuer-secrets/{generation}/issuer-public.spki"))?;
    let service = "tokenforge-local".to_string();
    let policy = Policy {
        rolling: None,
        profile: p::profile().into(),
        service_id: service.clone(),
        generation_id: generation.clone(),
        quota_epoch_id: contract(p::epoch_id(&service, start, end))?,
        window_start_ms: start,
        window_end_ms: end,
        quota: 5,
        issuer_origin: "https://issuer.localhost:8443".into(),
        gateway_origin: "https://gateway.localhost:8443".into(),
        issuer_key_spki_b64url: p::b64(&spki),
        issuer_key_id: p::hash(&spki),
        resource_id: "research-brief".into(),
    };
    contract(p::validate_policy(&policy))?;
    write("/config/policy.json", &contract(p::encode(&policy))?)?;
    issuer(tokenforge_issuer::Ledger::create(
        Path::new("/ledger/state"),
        &policy,
        now,
    ))?;
    let mut rows = Vec::new();
    let mut codes = serde_json::Map::new();
    for i in 0..5 {
        let principal = p::hex(&random(16)?);
        let code = p::hex(&random(32)?);
        rows.push(serde_json::json!({"code_hash":p::hash(code.as_bytes()),"principal":principal}));
        codes.insert(format!("client-{}", i + 1), code.clone().into());
        if i == 0 {
            let alias = p::hex(&random(32)?);
            rows.push(
                serde_json::json!({"code_hash":p::hash(alias.as_bytes()),"principal":principal}),
            );
            codes.insert("client-1-alias".into(), alias.into());
        }
    }
    write(
        "/inventory/accounts.json",
        &contract(p::canonical(&serde_json::json!({"accounts":rows})))?,
    )?;
    write(
        "/operator/access-codes.json",
        &contract(p::canonical(&serde_json::Value::Object(codes)))?,
    )?;
    // Local CA is private to the operator volume; only the leaf reaches Nginx.
    openssl(&[
        "req",
        "-x509",
        "-newkey",
        "rsa:3072",
        "-sha256",
        "-nodes",
        "-days",
        "90",
        "-subj",
        "/CN=TokenForge Local Development CA",
        "-addext",
        "basicConstraints=critical,CA:TRUE,pathlen:0",
        "-addext",
        "keyUsage=critical,keyCertSign,cRLSign",
        "-keyout",
        "/operator/ca.key",
        "-out",
        "/operator/ca.crt",
    ])?;
    openssl(&[
        "req",
        "-new",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-subj",
        "/CN=app.localhost",
        "-keyout",
        "/tls/server.key",
        "-out",
        "/operator/server.csr",
    ])?;
    write("/operator/leaf.ext",b"basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:app.localhost,DNS:issuer.localhost,DNS:gateway.localhost\n")?;
    openssl(&[
        "x509",
        "-req",
        "-in",
        "/operator/server.csr",
        "-CA",
        "/operator/ca.crt",
        "-CAkey",
        "/operator/ca.key",
        "-CAcreateserial",
        "-days",
        "30",
        "-sha256",
        "-extfile",
        "/operator/leaf.ext",
        "-out",
        "/tls/server.crt",
    ])?;
    for dir in ["/operator", "/tls"] {
        for entry in fs::read_dir(dir)? {
            let path = entry?.path();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
            fs::File::open(path)?.sync_all()?;
        }
        fs::File::open(dir)?.sync_all()?;
    }
    let status = Command::new("/usr/local/bin/tokenforge-admin")
        .args([
            "stage-initial",
            "--policy",
            "/config/policy.json",
            "--state-dir",
            "/ledger/state",
            "--issuer-key",
            &format!("/issuer-secrets/{generation}/issuer-key.der"),
            "--context-key",
            &format!("/holder-secrets/{generation}/context.key"),
            "--nonce-key",
            &format!("/holder-secrets/{generation}/nonce.key"),
        ])
        .status()?;
    if !status.success() {
        return Err("stage refused; partial provisioning retained".into());
    }
    println!("{{\"provisioned\":true,\"activated\":false,\"window_end_ms\":{end}}}");
    Ok(())
}
fn control(action: &str) -> Result<()> {
    private(Path::new("/operator"))?;
    let policy = load()?;
    let command = p::AdminCommand {
        profile: p::profile().into(),
        operation_id: p::hex(&random(16)?),
        action: action.into(),
        expected_generation_id: Some(policy.generation_id.clone()),
        expected_policy_digest: Some(contract(p::policy_digest(&policy))?),
    };
    let file = format!("/operator/command-{}.json", command.operation_id);
    write(&file, &contract(p::encode(&command))?)?;
    let result = Command::new("/usr/local/bin/tokenforge-admin")
        .args(["command", "--socket", "/admin/admin.sock", "--file", &file])
        .status();
    let _ = fs::remove_file(file);
    if !result?.success() {
        return Err("control refused; no activation retry/reset".into());
    }
    Ok(())
}
fn serve(managed: bool) -> Result<()> {
    let p = load()?;
    let mut command = if managed {
        Command::new("/usr/local/bin/tokenforge-admin")
    } else {
        Command::new("/usr/local/bin/tokenforge-example-app")
    };
    if managed {
        command.args([
            "serve",
            "--policy",
            "/config/policy.json",
            "--state-dir",
            "/ledger/state",
            "--issuer-key",
            &format!("/issuer-secrets/{}/issuer-key.der", p.generation_id),
            "--context-key",
            &format!("/holder-secrets/{}/context.key", p.generation_id),
            "--nonce-key",
            &format!("/holder-secrets/{}/nonce.key", p.generation_id),
            "--redis-socket",
            "/redis/redis.sock",
            "--origin-socket",
            "/origin/resource.sock",
            "--public-dir",
            "/issuer-public",
            "--admission-dir",
            "/issuer-private",
            "--gateway-dir",
            "/gateway",
            "--admin-dir",
            "/admin",
        ]);
    } else {
        command.args([
            "serve-local",
            "--policy",
            "/config/policy.json",
            "--app-origin",
            "https://app.localhost:8443",
            "--inventory",
            "/inventory/accounts.json",
            "--assets",
            "/opt/tokenforge/assets",
            "--admission-socket",
            "/issuer-private/admission.sock",
            "--issuer-socket",
            "/issuer-public/issuer.sock",
            "--gateway-socket",
            "/gateway/gateway.sock",
            "--public-dir",
            "/edge",
            "--origin-dir",
            "/origin",
        ]);
    }
    Err(command.exec().into())
}
fn rotate() -> Result<()> {
    let old = load()?;
    let now = issuer(tokenforge_issuer::server::now())?;
    if now < old.window_start_ms {
        return Err("clock behind current epoch".into());
    }
    if !Command::new("/usr/local/bin/tokenforge-admin")
        .args([
            "recover-retire",
            "--policy",
            "/config/policy.json",
            "--state-dir",
            "/ledger/state",
        ])
        .status()?
        .success()
    {
        return Err("offline retirement refused".into());
    }
    let generation = p::hex(&random(16)?);
    keys(&generation)?;
    let spki = fs::read(format!("/issuer-secrets/{generation}/issuer-public.spki"))?;
    let mut next = old.clone();
    next.generation_id = generation.clone();
    next.issuer_key_id = p::hash(&spki);
    next.issuer_key_spki_b64url = p::b64(&spki);
    if now >= old.window_end_ms {
        next.window_start_ms = now / 900000 * 900000;
        next.window_end_ms = next.window_start_ms + 900000;
        next.quota_epoch_id = contract(p::epoch_id(
            &next.service_id,
            next.window_start_ms,
            next.window_end_ms,
        ))?;
    }
    contract(p::validate_policy(&next))?;
    write("/config/next-policy.json", &contract(p::encode(&next))?)?;
    let status = Command::new("/usr/local/bin/tokenforge-admin")
        .args([
            "stage-successor",
            "--policy",
            "/config/policy.json",
            "--next-policy",
            "/config/next-policy.json",
            "--state-dir",
            "/ledger/state",
            "--issuer-key",
            &format!("/issuer-secrets/{generation}/issuer-key.der"),
            "--context-key",
            &format!("/holder-secrets/{generation}/context.key"),
            "--nonce-key",
            &format!("/holder-secrets/{generation}/nonce.key"),
        ])
        .status()?;
    if !status.success() {
        return Err("successor refused; partial state retained".into());
    }
    fs::rename("/config/next-policy.json", "/config/policy.json")?;
    fs::File::open("/config")?.sync_all()?;
    println!("successor-staged; previous-allocation-retained; explicit-activation-required");
    Ok(())
}
fn cleanup() -> Result<()> {
    use std::os::unix::fs::FileTypeExt;
    let p = load()?;
    let ledger = issuer(tokenforge_issuer::Ledger::open(
        Path::new("/ledger/state"),
        &p,
        issuer(tokenforge_issuer::server::now())?,
    ))?;
    if issuer(ledger.generation_state())? != "STAGED" {
        return Err("cleanup requires a staged generation and stopped services".into());
    }
    for (dir, file) in [
        ("/issuer-public", "issuer.sock"),
        ("/issuer-private", "admission.sock"),
        ("/gateway", "gateway.sock"),
        ("/admin", "admin.sock"),
        ("/admin", "metrics.sock"),
        ("/edge", "app.sock"),
        ("/origin", "resource.sock"),
        ("/redis", "redis.sock"),
    ] {
        private(Path::new(dir))?;
        let path = Path::new(dir).join(file);
        match fs::symlink_metadata(&path) {
            Ok(m) => {
                if !m.file_type().is_socket() || m.uid() != fs::metadata("/proc/self")?.uid() {
                    return Err("unsafe stale endpoint".into());
                }
                fs::remove_file(path)?;
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }
    Ok(())
}
fn main() -> ExitCode {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args.first().is_some_and(|a| a == "check-clock") {
        return match args.as_slice() {
            [_, duration] => match duration.parse().ok().and_then(|s| clock::run(s).ok()) {
                Some(true) => ExitCode::SUCCESS,
                Some(false) => ExitCode::from(2),
                None => ExitCode::from(78),
            },
            _ => ExitCode::from(78),
        };
    }
    let result = match args
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>()
        .as_slice()
    {
        ["provision"] => provision(),
        ["serve-managed"] => serve(true),
        ["serve-app"] => serve(false),
        ["rotate"] => rotate(),
        ["cleanup-sockets"] => cleanup(),
        [a] if ["status", "activate", "fence"].contains(a) => control(a),
        ["--help"] => {
            println!(
                "TokenForge trusted operator: provision | status | activate | fence | rotate | cleanup-sockets | serve-managed | serve-app | check-clock 60|300 (read-only). Fixed deployment mounts only. Provision refuses existing/partial state; no reset or automatic activation."
            );
            Ok(())
        }
        ["--version"] => {
            println!("tokenforge-operator {}", env!("CARGO_PKG_VERSION"));
            Ok(())
        }
        _ => Err("invalid operator command".into()),
    };
    if result.is_ok() {
        ExitCode::SUCCESS
    } else {
        eprintln!("operator-refused; inspect private provisioning/state; no automatic reset");
        ExitCode::from(78)
    }
}
