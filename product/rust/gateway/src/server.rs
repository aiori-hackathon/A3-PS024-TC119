//! Bounded local HTTP adapter; product readiness requires later lifecycle work.
use crate::{Gateway, GatewayError, Result, origin};
use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    Request, Response,
    body::{Bytes, Incoming},
    server::conn::http1,
    service::service_fn,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use p::telemetry::{Counter, Metrics, Pool, Stage};
use std::{
    convert::Infallible,
    fs,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tokenforge_protocol::{self as p, NonceRequest, PrepareRequest, RedeemRequest};
use tokio::{net::UnixListener, sync::Semaphore};
type Reply = Response<Full<Bytes>>;
#[derive(Clone)]
struct State {
    gateway: Arc<Gateway>,
    origin: Arc<PathBuf>,
    worker: Arc<Semaphore>,
    metrics: Arc<Metrics>,
}
fn reply(status: u16, bytes: Vec<u8>, resource: bool) -> Reply {
    Response::builder()
        .status(status)
        .header(
            "content-type",
            if resource {
                "text/plain; charset=utf-8"
            } else {
                "application/json"
            },
        )
        .header("cache-control", "no-store")
        .header("x-content-type-options", "nosniff")
        .header("connection", "close")
        .body(Full::new(Bytes::from(bytes)))
        .expect("static HTTP response")
}
fn response_error(reason: GatewayError) -> Reply {
    let code = match reason {
        GatewayError::Invalid => "INVALID_REQUEST",
        GatewayError::Denied => "ACCESS_DENIED",
        GatewayError::Expired => "EXPIRED",
        GatewayError::Spent => "ALREADY_SPENT",
        GatewayError::Busy => "BUSY",
        GatewayError::OriginUncertain => "RESOURCE_OUTCOME_UNCERTAIN",
        _ => "DEPENDENCY_UNCERTAIN",
    };
    let (status, body) = p::error(code).expect("fixed error code");
    reply(
        status,
        p::encode(&body).expect("fixed error envelope"),
        false,
    )
}
fn headers_valid(request: &Request<Incoming>, state: &State, post: bool) -> bool {
    let h = request.headers();
    if request.version() != hyper::Version::HTTP_11
        || request.uri().query().is_some()
        || request.uri().scheme().is_some()
        || request.uri().authority().is_some()
    {
        return false;
    }
    if h.keys().any(|k| {
        h.get_all(k).iter().count() != 1
            || [
                "cookie",
                "authorization",
                "proxy-authorization",
                "transfer-encoding",
                "content-encoding",
                "expect",
                "forwarded",
            ]
            .contains(&k.as_str())
            || k.as_str().starts_with("x-forwarded-")
    }) {
        return false;
    }
    if h.get("host").and_then(|v| v.to_str().ok())
        != state
            .gateway
            .policy()
            .gateway_origin
            .strip_prefix("https://")
    {
        return false;
    }
    let length = match h.get("content-length") {
        None => 0,
        Some(value) => {
            let Ok(s) = value.to_str() else {
                return false;
            };
            let Ok(n) = s.parse::<usize>() else {
                return false;
            };
            if n.to_string() != s {
                return false;
            }
            n
        }
    };
    if post {
        length > 0
            && length <= 65536
            && h.get("content-type")
                .is_some_and(|v| v == "application/json")
    } else {
        length == 0
    }
}
async fn handle(
    request: Request<Incoming>,
    state: State,
) -> std::result::Result<Reply, Infallible> {
    let mut timer = (!request.uri().path().starts_with("/health/"))
        .then(|| state.metrics.timer(Stage::GatewayHandler));
    let result = dispatch(request, state).await;
    if result.as_ref().is_ok_and(|r| r.status() == 200)
        && let Some(t) = &mut timer
    {
        t.success();
    }
    result
}
async fn dispatch(
    request: Request<Incoming>,
    state: State,
) -> std::result::Result<Reply, Infallible> {
    let error = |reason| {
        p::demo_events::emit(p::demo_events::Step::RequestRefused);
        let counter = match reason {
            GatewayError::Invalid => Some(Counter::InvalidRefused),
            GatewayError::Denied => Some(Counter::ProofRefused),
            GatewayError::Expired => Some(Counter::ExpiredRefused),
            GatewayError::Spent => Some(Counter::ReplayRefused),
            GatewayError::Busy => Some(Counter::GatewayBusy),
            GatewayError::OriginUncertain => None,
            _ => Some(Counter::DependencyUncertain),
        };
        if let Some(c) = counter {
            state.metrics.add(c, 1);
        }
        response_error(reason)
    };
    let post = request.method() == hyper::Method::POST;
    if !headers_valid(&request, &state, post) {
        return Ok(error(GatewayError::Invalid));
    }
    let path = request.uri().path().to_owned();
    if request.method() == hyper::Method::GET {
        return Ok(match path.as_str() {
            "/health/live" => reply(200, b"{\"live\":true}".to_vec(), false),
            "/health/ready" if state.gateway.ready() => {
                reply(200, b"{\"ready\":true}".to_vec(), false)
            }
            "/health/ready" => response_error(GatewayError::Uncertain),
            _ => error(GatewayError::Invalid),
        });
    }
    if !post
        || ![
            "/v2/holder/prepare",
            "/v2/holder/nonce",
            "/v2/holder/redeem",
        ]
        .contains(&path.as_str())
    {
        return Ok(error(GatewayError::Invalid));
    }
    let bytes = match tokio::time::timeout(
        Duration::from_secs(2),
        Limited::new(request.into_body(), 65536).collect(),
    )
    .await
    {
        Ok(Ok(body)) => body.to_bytes(),
        _ => return Ok(error(GatewayError::Invalid)),
    };
    p::demo_events::emit(p::demo_events::Step::RequestReceived);
    // Connection/body limits bound readers independently. Slow peers must not
    // occupy cryptographic capacity before a complete bounded body exists.
    let permit = match state.worker.clone().try_acquire_owned() {
        Ok(p) => p,
        Err(_) => return Ok(error(GatewayError::Busy)),
    };
    let gateway = state.gateway.clone();
    let occupancy = state.metrics.occupy(Pool::GatewayWork);
    let work = tokio::task::spawn_blocking(move || -> Result<(Vec<u8>, bool)> {
        let _permit = permit;
        let _occupancy = occupancy;
        let result = match path.as_str() {
            "/v2/holder/prepare" => {
                p::encode(&gateway.prepare(&p::decode::<PrepareRequest>(&bytes)?)?)?
            }
            "/v2/holder/nonce" => p::encode(&gateway.nonce(&p::decode::<NonceRequest>(&bytes)?)?)?,
            _ => {
                let receipt = gateway.authorize(&p::decode::<RedeemRequest>(&bytes)?)?;
                let resource = tokio::runtime::Handle::current().block_on(origin::fetch(
                    &gateway,
                    receipt,
                    &state.origin,
                ))?;
                p::demo_events::emit(p::demo_events::Step::ResourceReceived);
                return Ok((resource, true));
            }
        };
        Ok((result, false))
    })
    .await;
    Ok(match work {
        Ok(Ok((bytes, resource))) => {
            if resource {
                state.metrics.add(Counter::ResourcesPrepared, 1);
            }
            reply(200, bytes, resource)
        }
        Ok(Err(reason)) => error(reason),
        Err(_) => {
            state.gateway.close();
            error(GatewayError::Uncertain)
        }
    })
}
fn private_directory(path: &Path) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let m = fs::symlink_metadata(path).map_err(|_| GatewayError::Configuration)?;
    if !path.is_absolute()
        || !m.is_dir()
        || m.permissions().mode() & 0o777 != 0o700
        || fs::canonicalize(path).map_err(|_| GatewayError::Configuration)? != path
    {
        return Err(GatewayError::Configuration);
    }
    Ok(())
}
pub async fn serve_local(gateway: Gateway, origin_socket: &Path, directory: &Path) -> Result<()> {
    serve_shared(Arc::new(gateway), origin_socket, directory).await
}
pub async fn serve_shared(
    gateway: Arc<Gateway>,
    origin_socket: &Path,
    directory: &Path,
) -> Result<()> {
    use std::os::unix::fs::{DirBuilderExt, FileTypeExt, PermissionsExt};
    private_directory(origin_socket.parent().ok_or(GatewayError::Configuration)?)?;
    if !fs::symlink_metadata(origin_socket)
        .map_err(|_| GatewayError::Configuration)?
        .file_type()
        .is_socket()
    {
        return Err(GatewayError::Configuration);
    }
    if !directory.exists() {
        fs::DirBuilder::new()
            .mode(0o700)
            .create(directory)
            .map_err(|_| GatewayError::Configuration)?;
    }
    private_directory(directory)?;
    let socket = directory.join("gateway.sock");
    let listener = UnixListener::bind(&socket).map_err(|_| GatewayError::Configuration)?;
    fs::set_permissions(socket, fs::Permissions::from_mode(0o600))
        .map_err(|_| GatewayError::Configuration)?;
    let state = State {
        metrics: gateway.metrics(),
        gateway,
        origin: Arc::new(origin_socket.into()),
        worker: Arc::new(Semaphore::new(4)),
    };
    let connections = Arc::new(Semaphore::new(32));
    if state.gateway.authority.is_some() {
        eprintln!("gateway-managed-started; activation-required");
    } else {
        eprintln!("gateway-local-started; product-readiness=unavailable");
    }
    loop {
        let accepted = tokio::select! {
            accepted=listener.accept()=>accepted.map_err(|_|GatewayError::Uncertain)?,
            _=tokio::signal::ctrl_c()=>{state.gateway.close();return Ok(());}
        };
        let permit = match connections.clone().try_acquire_owned() {
            Ok(p) => p,
            Err(_) => {
                state.metrics.add(Counter::GatewayConnectionRefused, 1);
                drop(accepted);
                continue;
            }
        };
        let state = state.clone();
        tokio::spawn(async move {
            let _permit = permit;
            let _occupancy = state.metrics.occupy(Pool::GatewayConnections);
            let mut builder = http1::Builder::new();
            builder
                .timer(TokioTimer::new())
                .header_read_timeout(Duration::from_secs(2))
                .max_headers(32)
                .max_buf_size(8192)
                .keep_alive(false);
            let connection = async move {
                let Ok(stream) = tokenforge_transport::check(accepted.0).await else {
                    state.metrics.add(Counter::RawHeaderRefused, 1);
                    return;
                };
                let _ = builder
                    .serve_connection(
                        TokioIo::new(stream),
                        service_fn(move |r| handle(r, state.clone())),
                    )
                    .await;
            };
            let _ = tokio::time::timeout(Duration::from_secs(10), connection).await;
        });
    }
}
