//! Offline operator snapshot renderer and a dedicated private export directory.
use serde_json::Value;
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::Path,
};
const STYLE: &str = include_str!("../assets/observer.css");
const SCRIPT: &str = include_str!("../assets/observer.js");
const MARKER: &str = "TF-OBSERVER-1\n";
fn invalid() -> io::Error {
    io::ErrorKind::InvalidData.into()
}
fn csp_hash(s: &str) -> String {
    let normalized = s.replace("\r\n", "\n").replace('\r', "\n");
    let hex = tokenforge_protocol::hash(normalized.as_bytes());
    let bytes: Vec<u8> = (0..64)
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).expect("SHA-256 hex"))
        .collect();
    tokenforge_protocol::b64(&bytes)
        .replace('-', "+")
        .replace('_', "/")
        + "="
}
pub fn render(value: &Value) -> io::Result<String> {
    crate::observer::validate(value)?;
    let data = serde_json::to_string(value)
        .map_err(|_| invalid())?
        .replace('&', "\\u0026")
        .replace('<', "\\u003c")
        .replace('>', "\\u003e");
    Ok(format!(
        r#"<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'; script-src 'sha256-{}'; style-src 'sha256-{}'"><title>TokenForge · Operator snapshot</title><style>{STYLE}</style></head><body><main><header><div><p class="eyebrow">TOKENFORGE / OPERATIONS</p><h1>Operator snapshot</h1><p id="context"></p></div><span id="ready" class="badge">Loading snapshot</span></header><p id="age" role="status"></p><section class="cards" id="summary"></section><section><h2>Authority &amp; capacity</h2><div class="split"><div id="authority"></div><div id="pools"></div></div></section><section><h2>Recent activity</h2><p>Two five-minute buckets. No per-client records.</p><div id="quality"></div><div class="counter-grid" id="counters"></div></section><section><h2>Timing summaries</h2><p>Bucket upper bounds in microseconds; success and failure are separate. Handler timing ends when a response is prepared, not delivered to the browser.</p><div class="table-wrap"><table><thead><tr><th>Stage</th><th>Success count</th><th>Success p50</th><th>Success p95</th><th>Failure count</th><th>Failure p95</th><th>Overflow</th></tr></thead><tbody id="timings"></tbody></table></div></section><section><h2>Lifecycle observations</h2><div id="lifecycle"></div></section><footer>Read-only exported snapshot. Regenerate with tokenforge-admin dashboard, then reload this file. No network requests, automatic refresh, quota reset or lease renewal.<br>Gateway dispatches and prepared responses are observations, not independent proof of origin arrivals or client delivery. Operational timings are not release benchmarks.</footer></main><script type="application/json" id="snapshot">{data}</script><script>{SCRIPT}</script></body></html>"#,
        csp_hash(SCRIPT),
        csp_hash(STYLE)
    ))
}
/// Exports cannot overwrite a ledger/key directory: only an empty dedicated
/// directory or our marker plus the two fixed output names is accepted.
pub fn write(directory: &Path, value: &Value, html: bool) -> io::Result<()> {
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
    crate::observer::validate(value)?;
    if !directory.is_absolute() {
        return Err(invalid());
    }
    if !directory.exists() {
        fs::DirBuilder::new().mode(0o700).create(directory)?;
    }
    let meta = fs::symlink_metadata(directory)?;
    if !meta.is_dir()
        || meta.uid() != fs::metadata("/proc/self")?.uid()
        || meta.mode() & 0o777 != 0o700
        || fs::canonicalize(directory)? != directory
    {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let mut names = Vec::new();
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let name = entry.file_name().into_string().map_err(|_| invalid())?;
        if ![".tokenforge-observer", "metrics.json", "dashboard.html"].contains(&name.as_str()) {
            return Err(invalid());
        }
        let m = fs::symlink_metadata(entry.path())?;
        if !m.is_file() || m.nlink() != 1 || m.uid() != meta.uid() || m.mode() & 0o777 != 0o600 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        names.push(name);
    }
    let marker = directory.join(".tokenforge-observer");
    if names.is_empty() {
        let mut f = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&marker)?;
        f.write_all(MARKER.as_bytes())?;
        f.sync_all()?;
    } else if !names.iter().any(|s| s == ".tokenforge-observer")
        || fs::read_to_string(&marker)? != MARKER
    {
        return Err(invalid());
    }
    let bytes = if html {
        render(value)?.into_bytes()
    } else {
        serde_json::to_vec_pretty(value).map_err(|_| invalid())?
    };
    let temp = directory.join(format!(".observer-{}.tmp", std::process::id()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&temp)?;
    let result = (|| {
        file.write_all(&bytes)?;
        file.sync_all()?;
        fs::rename(
            &temp,
            directory.join(if html {
                "dashboard.html"
            } else {
                "metrics.json"
            }),
        )?;
        File::open(directory)?.sync_all()
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt, symlink};
    struct Temp(std::path::PathBuf);
    impl Temp {
        fn new() -> Self {
            let mut id = [0; 16];
            getrandom::fill(&mut id).unwrap();
            let p =
                std::env::temp_dir().join(format!("tf-observer-{}", tokenforge_protocol::hex(&id)));
            fs::DirBuilder::new().mode(0o700).create(&p).unwrap();
            Self(p)
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            if self.0.parent() == Some(std::env::temp_dir().as_path())
                && self
                    .0
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with("tf-observer-")
            {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
    }
    #[test]
    fn export_is_private_and_rejected_updates_preserve_previous_snapshot() {
        let t = Temp::new();
        let value = crate::observer::fixture();
        let out = t.0.join("view");
        write(&out, &value, true).unwrap();
        write(&out, &value, false).unwrap();
        let before = fs::read(out.join("dashboard.html")).unwrap();
        assert!(String::from_utf8_lossy(&before).contains("connect-src 'none'"));
        assert_eq!(
            fs::metadata(out.join("dashboard.html"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
        let mut bad = value.clone();
        bad["token_b64url"] = serde_json::json!("forbidden");
        assert!(write(&out, &bad, true).is_err());
        assert_eq!(before, fs::read(out.join("dashboard.html")).unwrap());
        let protected = t.0.join("state");
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&protected)
            .unwrap();
        let mut f = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(protected.join("ledger.sqlite3"))
            .unwrap();
        f.write_all(b"retain-state").unwrap();
        assert!(write(&protected, &value, true).is_err());
        assert_eq!(
            fs::read(protected.join("ledger.sqlite3")).unwrap(),
            b"retain-state"
        );
    }
    #[test]
    fn export_refuses_symlinks_and_public_directories() {
        let t = Temp::new();
        let value = crate::observer::fixture();
        let out = t.0.join("view");
        write(&out, &value, true).unwrap();
        fs::remove_file(out.join("dashboard.html")).unwrap();
        let protected = t.0.join("key.der");
        fs::write(&protected, b"retain-key").unwrap();
        symlink(&protected, out.join("dashboard.html")).unwrap();
        assert!(write(&out, &value, true).is_err());
        assert_eq!(fs::read(&protected).unwrap(), b"retain-key");
        let public = t.0.join("public");
        fs::DirBuilder::new().mode(0o755).create(&public).unwrap();
        assert!(write(&public, &value, true).is_err());
    }
}
