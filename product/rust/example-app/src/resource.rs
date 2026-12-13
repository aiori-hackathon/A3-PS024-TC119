//! Fixed protected resource. No inventory, session, issuer or signing access.
use crate::{AppError, Result};
use http_body_util::Full;
use hyper::{
    Request, Response,
    body::{Bytes, Incoming},
    server::conn::http1,
    service::service_fn,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use std::{
    convert::Infallible,
    fs,
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio::{net::UnixListener, sync::Semaphore};

#[derive(Default)]
struct Counts {
    received: AtomicU64,
    served: AtomicU64,
    active: AtomicU64,
    closed: AtomicBool,
}
struct ConnectionWork {
    counts: Arc<Counts>,
    active: Arc<AtomicBool>,
    _owner: Option<Arc<fs::File>>,
}
impl Drop for ConnectionWork {
    fn drop(&mut self) {
        if self.active.load(Ordering::SeqCst) {
            self.counts.active.fetch_sub(1, Ordering::SeqCst);
        }
    }
}

fn dispatch(
    request: &Request<Incoming>,
    counts: &Counts,
    active: &AtomicBool,
    observations_only: bool,
) -> Response<Full<Bytes>> {
    let resource = !observations_only && request.uri().path() == "/v2/private/resource";
    if resource {
        tokenforge_protocol::demo_events::emit(
            tokenforge_protocol::demo_events::Step::OriginRequestReceived,
        );
        // Count before validation so a refused arrival cannot hide forwarding.
        counts.received.fetch_add(1, Ordering::SeqCst);
        if !active.swap(true, Ordering::SeqCst) {
            counts.active.fetch_add(1, Ordering::SeqCst);
        }
    }
    let fence = observations_only
        && request.method() == "POST"
        && request.uri().path() == "/v2/private/fence";
    let valid = request.version() == hyper::Version::HTTP_11
        && (request.method() == "GET" || fence)
        && request.uri().query().is_none()
        && request.uri().scheme().is_none()
        && request.uri().authority().is_none()
        && request
            .headers()
            .get("host")
            .is_some_and(|v| v == "protected-origin.local")
        && request.headers().keys().all(|k| {
            request.headers().get_all(k).iter().count() == 1
                && ["host", "accept", "connection", "content-length"].contains(&k.as_str())
        })
        && request
            .headers()
            .get("content-length")
            .is_none_or(|v| v == "0");
    if fence && valid {
        counts.closed.store(true, Ordering::SeqCst);
    }
    let (status, body, mime) = if !valid || (resource && counts.closed.load(Ordering::SeqCst)) {
        (403, b"ACCESS_DENIED".to_vec(), "text/plain")
    } else if resource {
        counts.served.fetch_add(1, Ordering::SeqCst);
        tokenforge_protocol::demo_events::emit(
            tokenforge_protocol::demo_events::Step::ResourcePrepared,
        );
        (
            200,
            b"TokenForge protected research brief".to_vec(),
            "text/plain",
        )
    } else if request.uri().path() == "/v2/private/evidence" || fence {
        (
            if fence && counts.active.load(Ordering::SeqCst) > 0 {
                503
            } else {
                200
            },
            tokenforge_protocol::canonical(&serde_json::json!({
                "protected_requests_received": counts.received.load(Ordering::SeqCst),
                "resources_served": counts.served.load(Ordering::SeqCst),
                "active_work":counts.active.load(Ordering::SeqCst),
                "acceptance_closed":counts.closed.load(Ordering::SeqCst)
            }))
            .expect("fixed numeric evidence"),
            "application/json",
        )
    } else {
        (403, b"ACCESS_DENIED".to_vec(), "text/plain")
    };
    Response::builder()
        .status(status)
        .header("content-type", mime)
        .header("cache-control", "no-store")
        .header("connection", "close")
        .header("x-content-type-options", "nosniff")
        .body(Full::new(Bytes::from(body)))
        .expect("fixed response")
}

fn bind(directory: &Path) -> Result<UnixListener> {
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
    if !directory.exists() {
        fs::DirBuilder::new()
            .mode(0o700)
            .create(directory)
            .map_err(|_| AppError::Configuration)?;
    }
    let meta = fs::symlink_metadata(directory).map_err(|_| AppError::Configuration)?;
    if !directory.is_absolute()
        || !meta.is_dir()
        || meta.permissions().mode() & 0o777 != 0o700
        || fs::canonicalize(directory).map_err(|_| AppError::Configuration)? != directory
    {
        return Err(AppError::Configuration);
    }
    let path = directory.join("resource.sock");
    // Never unlink an existing socket or guess whether its owner is dead.
    let listener = UnixListener::bind(&path).map_err(|_| AppError::Configuration)?;
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600))
        .map_err(|_| AppError::Configuration)?;
    Ok(listener)
}
pub async fn serve(directory: &Path) -> Result<()> {
    serve_observed(directory, None).await
}
pub async fn serve_observed(directory: &Path, observer: Option<&Path>) -> Result<()> {
    if observer.is_some_and(|p| p.starts_with(directory) || directory.starts_with(p)) {
        return Err(AppError::Configuration);
    }
    let listener = bind(directory)?;
    let observation = observer.map(bind).transpose()?;
    let owner = if let Some(path) = observer {
        use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
        let target = path.join("owner.lock");
        let file = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .open(&target)
            .map_err(|_| AppError::Configuration)?;
        let meta = file.metadata().map_err(|_| AppError::Configuration)?;
        let disk = fs::symlink_metadata(&target).map_err(|_| AppError::Configuration)?;
        if !disk.is_file()
            || disk.file_type().is_symlink()
            || disk.ino() != meta.ino()
            || disk.dev() != meta.dev()
            || meta.nlink() != 1
            || meta.mode() & 0o777 != 0o600
            || meta.uid()
                != fs::metadata(path)
                    .map_err(|_| AppError::Configuration)?
                    .uid()
        {
            return Err(AppError::Configuration);
        }
        file.try_lock().map_err(|_| AppError::Configuration)?;
        Some(Arc::new(file))
    } else {
        None
    };
    let counts = Arc::new(Counts::default());
    let capacity = Arc::new(Semaphore::new(32));
    eprintln!("resource-local-started; product-readiness=unavailable");
    loop {
        let (stream, observations_only) = tokio::select! {
            result=listener.accept()=>(result.map_err(|_|AppError::Uncertain)?.0,false),
            result=async {if let Some(ref listener)=observation {listener.accept().await}else{std::future::pending().await}}
                =>(result.map_err(|_|AppError::Uncertain)?.0,true),
            _=tokio::signal::ctrl_c()=>return Ok(())
        };
        let Ok(permit) = capacity.clone().try_acquire_owned() else {
            continue;
        };
        let counts = counts.clone();
        let owner = owner.clone();
        tokio::spawn(async move {
            let _permit = permit;
            let active = Arc::new(AtomicBool::new(false));
            let _work = ConnectionWork {
                counts: counts.clone(),
                active: active.clone(),
                _owner: owner,
            };
            let mut builder = http1::Builder::new();
            builder
                .timer(TokioTimer::new())
                .header_read_timeout(Duration::from_secs(2))
                .max_headers(32)
                .max_buf_size(8192)
                .keep_alive(false);
            let _ = tokio::time::timeout(Duration::from_secs(10), async move {
                let Ok(stream) = tokenforge_transport::check(stream).await else {
                    return;
                };
                let _ = builder
                    .serve_connection(
                        TokioIo::new(stream),
                        service_fn(move |request| {
                            let response = dispatch(&request, &counts, &active, observations_only);
                            async move { Ok::<_, Infallible>(response) }
                        }),
                    )
                    .await;
            })
            .await;
        });
    }
}
