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
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio::{net::UnixListener, sync::Semaphore};

#[derive(Default)]
struct Counts {
    received: AtomicU64,
    served: AtomicU64,
}
fn dispatch(request: &Request<Incoming>, counts: &Counts) -> Response<Full<Bytes>> {
    let resource = request.uri().path() == "/v2/private/resource";
    if resource {
        // Count before validation so a refused arrival cannot hide forwarding.
        counts.received.fetch_add(1, Ordering::SeqCst);
    }
    let valid = request.version() == hyper::Version::HTTP_11
        && request.method() == "GET"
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
    let (status, body, mime) = if !valid {
        (403, b"ACCESS_DENIED".to_vec(), "text/plain")
    } else if resource {
        counts.served.fetch_add(1, Ordering::SeqCst);
        (
            200,
            b"TokenForge protected research brief".to_vec(),
            "text/plain",
        )
    } else if request.uri().path() == "/v2/private/evidence" {
        (
            200,
            tokenforge_protocol::canonical(&serde_json::json!({
                "protected_requests_received": counts.received.load(Ordering::SeqCst),
                "resources_served": counts.served.load(Ordering::SeqCst)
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

pub async fn serve(directory: &Path) -> Result<()> {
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
    let counts = Arc::new(Counts::default());
    let capacity = Arc::new(Semaphore::new(32));
    eprintln!("resource-local-started; product-readiness=unavailable");
    loop {
        let (stream, _) = tokio::select! {
            result=listener.accept()=>result.map_err(|_| AppError::Uncertain)?,
            _=tokio::signal::ctrl_c()=>return Ok(())
        };
        let Ok(permit) = capacity.clone().try_acquire_owned() else {
            continue;
        };
        let counts = counts.clone();
        tokio::spawn(async move {
            let _permit = permit;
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
                            let response = dispatch(&request, &counts);
                            async move { Ok::<_, Infallible>(response) }
                        }),
                    )
                    .await;
            })
            .await;
        });
    }
}
