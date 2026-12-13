#[cfg(unix)]
pub mod resource;
#[cfg(unix)]
pub mod server;
use serde::Deserialize;
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::{SystemTime, UNIX_EPOCH},
};
use subtle::ConstantTimeEq;
use tokenforge_protocol::{self as p, Policy};
pub type Result<T> = std::result::Result<T, AppError>;
#[derive(Clone, Copy, Debug)]
pub enum AppError {
    Invalid,
    Denied,
    SignIn,
    Busy,
    Uncertain,
    Configuration,
    Expired,
}
impl From<p::ContractError> for AppError {
    fn from(_: p::ContractError) -> Self {
        Self::Invalid
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Account {
    code_hash: String,
    principal: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Inventory {
    accounts: Vec<Account>,
}
struct Session {
    principal: String,
    csrf: String,
    expires: u64,
}
pub struct App {
    pub policy: Policy,
    pub origin: String,
    pub admission: PathBuf,
    pub assets: HashMap<String, (String, Vec<u8>)>,
    accounts: HashMap<String, String>,
    sessions: Mutex<HashMap<String, Session>>,
    pub admissions: AtomicU64,
    pub resources: AtomicU64,
}
pub fn now() -> Result<u64> {
    u64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| AppError::Uncertain)?
            .as_millis(),
    )
    .map_err(|_| AppError::Uncertain)
}
fn hex_id(s: &str, n: usize) -> bool {
    s.len() == n
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn random() -> Result<String> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| AppError::Uncertain)?;
    Ok(p::hex(&bytes))
}
#[cfg(unix)]
fn private_read(path: &Path) -> Result<Vec<u8>> {
    use std::{
        io::Read,
        os::unix::fs::{MetadataExt, PermissionsExt},
    };
    let parent = path.parent().ok_or(AppError::Configuration)?;
    let dir = fs::symlink_metadata(parent).map_err(|_| AppError::Configuration)?;
    let meta = fs::symlink_metadata(path).map_err(|_| AppError::Configuration)?;
    if !path.is_absolute()
        || fs::canonicalize(parent).map_err(|_| AppError::Configuration)? != parent
        || !dir.is_dir()
        || dir.permissions().mode() & 0o777 != 0o700
        || !meta.is_file()
        || meta.file_type().is_symlink()
        || meta.nlink() != 1
        || meta.uid() != dir.uid()
        || meta.permissions().mode() & 0o777 != 0o600
    {
        return Err(AppError::Configuration);
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(|_| AppError::Configuration)?
        .take(65537)
        .read_to_end(&mut bytes)
        .map_err(|_| AppError::Configuration)?;
    if bytes.len() > 65536 {
        return Err(AppError::Configuration);
    }
    Ok(bytes)
}
impl App {
    #[cfg(unix)]
    pub fn load(
        policy: Policy,
        origin: String,
        inventory: &Path,
        assets: &Path,
        admission: PathBuf,
    ) -> Result<Self> {
        p::validate_policy(&policy)?;
        let mut check = policy.clone();
        check.issuer_origin = origin.clone();
        p::validate_policy(&check)?;
        if origin == policy.issuer_origin {
            return Err(AppError::Configuration);
        }
        let bytes = private_read(inventory)?;
        let value: serde_json::Value =
            serde_json::from_slice(&bytes).map_err(|_| AppError::Configuration)?;
        if p::canonical(&value)? != bytes {
            return Err(AppError::Configuration);
        }
        let inventory: Inventory =
            serde_json::from_value(value).map_err(|_| AppError::Configuration)?;
        if inventory.accounts.is_empty() || inventory.accounts.len() > 32 {
            return Err(AppError::Configuration);
        }
        let mut accounts = HashMap::new();
        for row in inventory.accounts {
            if !hex_id(&row.code_hash, 64)
                || !hex_id(&row.principal, 32)
                || accounts.insert(row.code_hash, row.principal).is_some()
            {
                return Err(AppError::Configuration);
            }
        }
        let mut files = HashMap::new();
        for (name, mime) in [
            ("index.html", "text/html; charset=utf-8"),
            ("app.js", "text/javascript"),
            ("style.css", "text/css"),
        ] {
            let path = assets.join(name);
            let meta = fs::symlink_metadata(&path).map_err(|_| AppError::Configuration)?;
            if !meta.is_file() || meta.len() > 2097152 {
                return Err(AppError::Configuration);
            }
            files.insert(
                if name == "index.html" {
                    "/".into()
                } else {
                    format!("/{name}")
                },
                (
                    mime.into(),
                    fs::read(path).map_err(|_| AppError::Configuration)?,
                ),
            );
        }
        Ok(Self {
            policy,
            origin,
            admission,
            assets: files,
            accounts,
            sessions: Mutex::new(HashMap::new()),
            admissions: AtomicU64::new(0),
            resources: AtomicU64::new(0),
        })
    }
    fn window(&self) -> Result<u64> {
        let now = now()?;
        if now < self.policy.window_start_ms || now >= self.policy.window_end_ms {
            return Err(AppError::Expired);
        }
        Ok(now)
    }
    pub fn login(&self, code: &str) -> Result<(String, serde_json::Value)> {
        let now = self.window()?;
        if !hex_id(code, 64) {
            return Err(AppError::Denied);
        }
        let principal = self
            .accounts
            .get(&p::hash(code.as_bytes()))
            .ok_or(AppError::Denied)?;
        let mut sessions = self.sessions.lock().map_err(|_| AppError::Uncertain)?;
        sessions.retain(|_, v| v.expires > now);
        if sessions.len() >= 128
            || sessions
                .values()
                .filter(|s| &s.principal == principal)
                .count()
                >= 4
        {
            return Err(AppError::Busy);
        }
        let (token, csrf, expires) = (
            random()?,
            random()?,
            if self.policy.rolling.is_some() {
                self.policy.window_end_ms
            } else {
                now.saturating_add(900000).min(self.policy.window_end_ms)
            },
        );
        let info = serde_json::json!({"csrf":csrf,"expires_ms":expires});
        sessions.insert(
            token.clone(),
            Session {
                principal: principal.clone(),
                csrf,
                expires,
            },
        );
        Ok((token, info))
    }
    pub fn session(&self, cookie: &str) -> Result<serde_json::Value> {
        let now = self.window()?;
        let sessions = self.sessions.lock().map_err(|_| AppError::Uncertain)?;
        let session = sessions
            .get(cookie)
            .filter(|s| s.expires > now)
            .ok_or(AppError::SignIn)?;
        Ok(serde_json::json!({"csrf":session.csrf,"expires_ms":session.expires}))
    }
    pub fn principal(&self, cookie: &str, csrf: &str) -> Result<String> {
        let now = self.window()?;
        let sessions = self.sessions.lock().map_err(|_| AppError::Uncertain)?;
        let session = sessions
            .get(cookie)
            .filter(|s| s.expires > now)
            .ok_or(AppError::SignIn)?;
        if csrf.len() != 64 || !bool::from(session.csrf.as_bytes().ct_eq(csrf.as_bytes())) {
            return Err(AppError::Denied);
        }
        Ok(session.principal.clone())
    }
    pub fn logout(&self, cookie: &str, csrf: &str) -> Result<()> {
        self.principal(cookie, csrf)?;
        self.sessions
            .lock()
            .map_err(|_| AppError::Uncertain)?
            .remove(cookie);
        Ok(())
    }
    pub fn observations(&self) -> serde_json::Value {
        serde_json::json!({"admission_requests":self.admissions.load(Ordering::SeqCst),"resources_served":self.resources.load(Ordering::SeqCst)})
    }
}
