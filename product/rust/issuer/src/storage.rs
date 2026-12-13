use crate::ledger::{LedgerError, Result};
use rusqlite::{Connection, OpenFlags};
use std::{
    fs::{self, File, OpenOptions},
    path::Path,
    time::Duration,
};

#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};

pub const APP_ID: i64 = 0x54464931;
pub const VERSION: i64 = 2;

#[cfg(unix)]
pub fn directory(path: &Path, create: bool) -> Result<File> {
    if !path.is_absolute() {
        return Err(LedgerError::UnsafePath);
    }
    if create && !path.exists() {
        let mut builder = fs::DirBuilder::new();
        builder.mode(0o700);
        builder.create(path).map_err(|_| LedgerError::Storage)?;
    }
    let meta = fs::symlink_metadata(path).map_err(|_| LedgerError::Uninitialized)?;
    if !meta.is_dir()
        || meta.file_type().is_symlink()
        || meta.permissions().mode() & 0o777 != 0o700
        || fs::canonicalize(path).map_err(|_| LedgerError::UnsafePath)? != path
    {
        return Err(LedgerError::UnsafePath);
    }
    File::open(path).map_err(|_| LedgerError::Storage)
}
#[cfg(not(unix))]
pub fn directory(_path: &Path, _create: bool) -> Result<File> {
    Err(LedgerError::UnsafePath)
}

#[cfg(unix)]
pub(crate) fn regular(path: &Path, parent: &File) -> Result<()> {
    let m = fs::symlink_metadata(path).map_err(|_| LedgerError::Uninitialized)?;
    let owner = parent.metadata().map_err(|_| LedgerError::Storage)?.uid();
    if !m.is_file()
        || m.file_type().is_symlink()
        || m.nlink() != 1
        || m.uid() != owner
        || m.mode() & 0o777 != 0o600
    {
        return Err(LedgerError::UnsafePath);
    }
    Ok(())
}
#[cfg(not(unix))]
pub(crate) fn regular(_path: &Path, _parent: &File) -> Result<()> {
    Err(LedgerError::UnsafePath)
}

#[cfg(unix)]
pub(crate) fn sync_write_atomic(
    directory: &Path,
    parent: &File,
    filename: &str,
    bytes: &[u8],
) -> Result<()> {
    use std::io::Write;
    let target = directory.join(filename);
    let tmp = directory.join(format!("{filename}.tmp"));
    match fs::symlink_metadata(&tmp) {
        Ok(_) => {
            regular(&tmp, parent)?;
            fs::remove_file(&tmp).map_err(|_| LedgerError::Storage)?;
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err(LedgerError::Storage),
    }
    match fs::symlink_metadata(&target) {
        Ok(_) => regular(&target, parent)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err(LedgerError::Storage),
    }
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)
        .map_err(|_| LedgerError::Storage)?;
    file.write_all(bytes).map_err(|_| LedgerError::Storage)?;
    file.sync_all().map_err(|_| LedgerError::Storage)?;
    drop(file);
    fs::rename(&tmp, &target).map_err(|_| LedgerError::Storage)?;
    parent.sync_all().map_err(|_| LedgerError::Storage)?;
    Ok(())
}
#[cfg(not(unix))]
pub(crate) fn sync_write_atomic(
    _directory: &Path,
    _parent: &File,
    _filename: &str,
    _bytes: &[u8],
) -> Result<()> {
    Err(LedgerError::UnsafePath)
}

pub fn owner(path: &Path, parent: &File, create: bool) -> Result<File> {
    let target = path.join("issuer.lock");
    let mut options = OpenOptions::new();
    options.read(true).write(true);
    #[cfg(unix)]
    options.mode(0o600);
    let lock = if create {
        options.create_new(true).open(&target).map_err(|e| {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                LedgerError::AlreadyInitialized
            } else {
                LedgerError::Storage
            }
        })?
    } else {
        regular(&target, parent)?;
        options.open(&target).map_err(|_| LedgerError::Storage)?
    };
    regular(&target, parent)?;
    lock.try_lock().map_err(|_| LedgerError::AlreadyOpen)?;
    if create {
        lock.sync_all().map_err(|_| LedgerError::Storage)?;
        parent.sync_all().map_err(|_| LedgerError::Storage)?;
    }
    Ok(lock)
}
pub fn database(path: &Path, parent: &File, create: bool) -> Result<Connection> {
    database_version(path, parent, create, VERSION)
}
pub fn database_version(
    path: &Path,
    parent: &File,
    create: bool,
    expected: i64,
) -> Result<Connection> {
    let target = path.join("ledger.sqlite3");
    if create {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        options.mode(0o600);
        let file = options.open(&target).map_err(|e| {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                LedgerError::AlreadyInitialized
            } else {
                LedgerError::Storage
            }
        })?;
        file.sync_all().map_err(|_| LedgerError::Storage)?;
        parent.sync_all().map_err(|_| LedgerError::Storage)?;
    }
    regular(&target, parent)?;
    // URI mode and CREATE are deliberately absent on every SQLite open.
    for suffix in ["ledger.sqlite3-wal", "ledger.sqlite3-shm"] {
        let extra = path.join(suffix);
        match fs::symlink_metadata(&extra) {
            Ok(_) => regular(&extra, parent)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(LedgerError::Storage),
        }
    }
    let conn = Connection::open_with_flags(
        &target,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_NO_MUTEX
            | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(|_| LedgerError::Storage)?;
    // Reject another authority format before mutable database configuration.
    if !create {
        let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
        if version != expected {
            return Err(LedgerError::Uninitialized);
        }
    }
    if rusqlite::version_number() < 3_051_003 {
        return Err(LedgerError::UnsupportedSqlite);
    }
    conn.busy_timeout(Duration::from_millis(250))?;
    conn.set_db_config(rusqlite::config::DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true)?;
    conn.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; PRAGMA temp_store=MEMORY;")?;
    let mode: String = if create {
        conn.query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0))?
    } else {
        conn.query_row("PRAGMA journal_mode", [], |r| r.get(0))?
    };
    if mode != "wal" {
        return Err(LedgerError::Storage);
    }
    let max_pages: i64 = conn.query_row("PRAGMA max_page_count=65536", [], |r| r.get(0))?;
    if max_pages != 65536 {
        return Err(LedgerError::Storage);
    }
    for (pragma, expected) in [
        ("synchronous", 2),
        ("foreign_keys", 1),
        ("trusted_schema", 0),
        ("page_size", 4096),
    ] {
        let actual: i64 = conn.pragma_query_value(None, pragma, |r| r.get(0))?;
        if actual != expected {
            return Err(LedgerError::Storage);
        }
    }
    Ok(conn)
}
pub fn fingerprint(conn: &Connection) -> Result<String> {
    let mut statement=conn.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY type,name")?;
    let rows = statement
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(tokenforge_protocol::hash(
        &serde_json::to_vec(&rows).map_err(|_| LedgerError::Storage)?,
    ))
}
