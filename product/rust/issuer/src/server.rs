//! Local HTTP/1 adapters. No TCP listener or implicit product activation.
use crate::{Issuer, LedgerError, Result, storage};
use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    Request, Response,
    body::{Bytes, Incoming},
    server::conn::http1,
    service::service_fn,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use protocol::telemetry::{Counter, Metrics, Pool};
use std::{
    convert::Infallible,
    fs,
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokenforge_protocol::{
    self as protocol, BindIssueRequest, IssueRequest, Policy, RegisterGrant, RegisterVoucher,
};
use tokio::{net::UnixListener, sync::Semaphore};

type Reply = Response<Full<Bytes>>;
#[derive(Clone)]
struct State {
    issuer: Arc<Mutex<Issuer>>,
    policy: Arc<Policy>,
    worker: Arc<Semaphore>,
    connections: Arc<Semaphore>,
    private: bool,
    authority: Option<Arc<protocol::runtime::Authority>>,
    metrics: Arc<Metrics>,
}
pub fn now() -> Result<u64> {
    u64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| LedgerError::UnsafeClock)?
            .as_millis(),
    )
    .map_err(|_| LedgerError::UnsafeClock)
}
fn reply(status: u16, bytes: Vec<u8>) -> Reply {
    Response::builder()
        .status(status)
        .header("content-type", "application/json")
        .header("cache-control", "no-store")
        .header("x-content-type-options", "nosniff")
        .header("connection", "close")
        .body(Full::new(Bytes::from(bytes)))
        .expect("static response headers")
}
fn response_error(code: &str) -> Reply {
    let (status, body) = protocol::error(code).expect("fixed error code");
    reply(
        status,
        protocol::encode(&body).expect("fixed error envelope"),
    )
}
fn refusal(code: &str, metrics: &Metrics) -> Reply {
    let c = match code {
        "INVALID_REQUEST" => Counter::InvalidRefused,
        "ADMISSION_DENIED" => Counter::AdmissionDenied,
        "ISSUANCE_CONFLICT" => Counter::ConflictRefused,
        "EXPIRED" => Counter::ExpiredRefused,
        "GENERATION_RETIRED" => Counter::RetiredRefused,
        "BUSY" | "ISSUANCE_BUSY" => Counter::IssuerBusy,
        _ => Counter::DependencyUncertain,
    };
    metrics.add(c, 1);
    response_error(code)
}
fn failure(error_value: LedgerError, private: bool, metrics: &Metrics) -> Reply {
    refusal(
        match error_value {
            LedgerError::InvalidInput => "INVALID_REQUEST",
            LedgerError::Denied => "ADMISSION_DENIED",
            LedgerError::Conflict => "ISSUANCE_CONFLICT",
            LedgerError::WindowClosed => "EXPIRED",
            LedgerError::Retired => "GENERATION_RETIRED",
            LedgerError::Busy | LedgerError::Capacity => {
                if private {
                    "BUSY"
                } else {
                    "ISSUANCE_BUSY"
                }
            }
            _ => "DEPENDENCY_UNCERTAIN",
        },
        metrics,
    )
}
fn headers_valid(request: &Request<Incoming>, state: &State, post: bool) -> bool {
    let h = request.headers();
    if request.uri().query().is_some()
        || request.uri().scheme().is_some()
        || request.uri().authority().is_some()
        || request.version() != hyper::Version::HTTP_11
    {
        return false;
    }
    if h.keys().any(|name| {
        [
            "cookie",
            "authorization",
            "proxy-authorization",
            "transfer-encoding",
            "content-encoding",
            "expect",
            "forwarded",
        ]
        .contains(&name.as_str())
            || name.as_str().starts_with("x-forwarded-")
    }) {
        return false;
    }
    if h.keys().any(|name| h.get_all(name).iter().count() != 1) {
        return false;
    }
    let host = if state.private {
        "issuer-admission.local"
    } else {
        state
            .policy
            .issuer_origin
            .strip_prefix("https://")
            .expect("validated HTTPS policy")
    };
    if h.get("host").and_then(|s| s.to_str().ok()) != Some(host) {
        return false;
    }
    let length = match h.get("content-length") {
        None => 0,
        Some(v) => {
            let Ok(s) = v.to_str() else {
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
    let error = |code| refusal(code, &state.metrics);
    let post = request.method() == hyper::Method::POST;
    if !headers_valid(&request, &state, post) {
        return Ok(error("INVALID_REQUEST"));
    }
    let route = request.uri().path().to_owned();
    let path = route.as_str();
    if request.method() == hyper::Method::GET && !state.private {
        return Ok(match path {
            "/v2/holder/config" => reply(
                200,
                protocol::encode(state.policy.as_ref()).expect("validated policy"),
            ),
            "/health/live" => reply(200, b"{\"live\":true}".to_vec()),
            "/health/ready" if state.authority.as_ref().is_some_and(|a| a.ready()) => {
                reply(200, b"{\"ready\":true}".to_vec())
            }
            "/health/ready" => response_error("DEPENDENCY_UNCERTAIN"),
            _ => error("INVALID_REQUEST"),
        });
    }
    let allowed = if state.private {
        ["/v2/private/register-grant", "/v2/private/register-voucher"].contains(&path)
    } else {
        ["/v2/holder/issue", "/v2/holder/bind-issue"].contains(&path)
    };
    if !post || !allowed {
        return Ok(error("INVALID_REQUEST"));
    }
    let body = match tokio::time::timeout(
        Duration::from_secs(2),
        Limited::new(request.into_body(), 65536).collect(),
    )
    .await
    {
        Ok(Ok(body)) => body.to_bytes(),
        _ => return Ok(error("INVALID_REQUEST")),
    };
    // The 32-connection/two-second body bounds apply before reserving RSA work.
    let permit = match state.worker.clone().try_acquire_owned() {
        Ok(permit) => permit,
        Err(_) => {
            return Ok(error(if state.private {
                "BUSY"
            } else {
                "ISSUANCE_BUSY"
            }));
        }
    };
    let private = state.private;
    let occupancy = state.metrics.occupy(Pool::IssuerWork);
    // The worker owns capacity even if the HTTP peer disconnects. No SQL
    // transaction or async runtime thread spans private RSA computation.
    #[cfg(feature = "storage-measurement")]
    let queued = std::time::Instant::now();
    let work = tokio::task::spawn_blocking(move || -> Result<Vec<u8>> {
        let _permit = permit;
        let _occupancy = occupancy;
        let mut issuer = state.issuer.lock().map_err(|_| LedgerError::Faulted)?;
        #[cfg(feature = "storage-measurement")]
        let queue_wait = queued.elapsed();
        if private && route == "/v2/private/register-voucher" {
            let request = protocol::decode::<RegisterVoucher>(&body)?;
            let ack = issuer.register_voucher(&request, now()?)?;
            protocol::demo_events::emit(protocol::demo_events::Step::VoucherRegistered);
            Ok(protocol::encode(&ack)?)
        } else if private {
            let request = protocol::decode::<RegisterGrant>(&body)?;
            #[cfg(feature = "storage-measurement")]
            crate::storage_measurement::queue_for_next_scope(queue_wait);
            let ack = issuer.register(&request, now()?)?;
            protocol::demo_events::emit(protocol::demo_events::Step::GrantRegistered);
            Ok(protocol::encode(&ack)?)
        } else if route == "/v2/holder/bind-issue" {
            let request = protocol::decode::<BindIssueRequest>(&body)?;
            protocol::demo_events::emit(protocol::demo_events::Step::RequestReceived);
            let result = issuer.bind_issue(&request, now)?;
            protocol::demo_events::emit(protocol::demo_events::Step::VoucherBound);
            protocol::demo_events::emit(protocol::demo_events::Step::IssuanceCompleted);
            Ok(protocol::encode(&result)?)
        } else {
            let request = protocol::decode::<IssueRequest>(&body)?;
            protocol::demo_events::emit(protocol::demo_events::Step::RequestReceived);
            #[cfg(feature = "storage-measurement")]
            crate::storage_measurement::queue_for_next_scope(queue_wait);
            let result = issuer.issue(&request, now)?;
            protocol::demo_events::emit(protocol::demo_events::Step::IssuanceCompleted);
            Ok(protocol::encode(&result)?)
        }
    })
    .await;
    if state.authority.as_ref().is_some_and(|a| !a.ready()) {
        return Ok(error("DEPENDENCY_UNCERTAIN"));
    }
    Ok(match work {
        Ok(Ok(bytes)) => {
            if !private
                && crate::checkpoints::reach(
                    crate::checkpoints::Point::BeforeSuccessHeaders,
                    0,
                    None,
                )
                .is_err()
            {
                return Ok(error("DEPENDENCY_UNCERTAIN"));
            }
            reply(200, bytes)
        }
        Ok(Err(reason)) => {
            if matches!(
                reason,
                LedgerError::Storage | LedgerError::Faulted | LedgerError::UnsafeClock
            ) && let Some(a) = &state.authority
            {
                a.close();
            }
            if !private {
                let _ =
                    crate::checkpoints::reach(crate::checkpoints::Point::OperationRefused, 0, None);
            }
            failure(reason, private, &state.metrics)
        }
        Err(_) => {
            if let Some(a) = &state.authority {
                a.close();
            }
            error("DEPENDENCY_UNCERTAIN")
        }
    })
}
fn bind(directory: &Path, name: &str) -> Result<UnixListener> {
    use std::os::unix::fs::PermissionsExt;
    storage::directory(directory, true)?;
    let path = directory.join(name);
    // Never unlink an existing socket or guess that another process is dead.
    let listener = UnixListener::bind(&path).map_err(|_| LedgerError::UnsafePath)?;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))
        .map_err(|_| LedgerError::Storage)?;
    Ok(listener)
}
async fn accept(listener: UnixListener, state: State) -> Result<()> {
    loop {
        let (stream, _) = listener.accept().await.map_err(|_| LedgerError::Storage)?;
        let permit = match state.connections.clone().try_acquire_owned() {
            Ok(permit) => permit,
            Err(_) => {
                state.metrics.add(Counter::IssuerConnectionRefused, 1);
                drop(stream);
                continue;
            }
        };
        let state = state.clone();
        tokio::spawn(async move {
            let _permit = permit;
            let _occupancy = state.metrics.occupy(Pool::IssuerConnections);
            let mut builder = http1::Builder::new();
            builder
                .timer(TokioTimer::new())
                .header_read_timeout(Duration::from_secs(2))
                .max_headers(32)
                .max_buf_size(8192)
                .keep_alive(false);
            let connection = async move {
                let Ok(stream) = tokenforge_transport::check(stream).await else {
                    state.metrics.add(Counter::RawHeaderRefused, 1);
                    return;
                };
                let _ = builder
                    .serve_connection(
                        TokioIo::new(stream),
                        service_fn(move |request| handle(request, state.clone())),
                    )
                    .await;
            };
            // Dropping the connection does not cancel a durable signing worker.
            let _ = tokio::time::timeout(Duration::from_secs(10), connection).await;
        });
    }
}
pub async fn serve_local(
    issuer: Issuer,
    policy: Policy,
    public_directory: &Path,
    private_directory: &Path,
) -> Result<()> {
    serve_shared(
        Arc::new(Mutex::new(issuer)),
        policy,
        public_directory,
        private_directory,
        None,
    )
    .await
}
pub async fn serve_shared(
    issuer: Arc<Mutex<Issuer>>,
    policy: Policy,
    public_directory: &Path,
    private_directory: &Path,
    authority: Option<Arc<protocol::runtime::Authority>>,
) -> Result<()> {
    if public_directory.starts_with(private_directory)
        || private_directory.starts_with(public_directory)
    {
        return Err(LedgerError::UnsafePath);
    }
    let public = bind(public_directory, "issuer.sock")?;
    let private = bind(private_directory, "admission.sock")?;
    let metrics = issuer.lock().map_err(|_| LedgerError::Faulted)?.metrics();
    let state = State {
        issuer,
        policy: Arc::new(policy),
        worker: Arc::new(Semaphore::new(1)),
        connections: Arc::new(Semaphore::new(32)),
        private: false,
        authority,
        metrics,
    };
    let mut admission = state.clone();
    admission.private = true;
    if state.authority.is_some() {
        eprintln!("issuer-managed-started; activation-required");
    } else {
        eprintln!("issuer-local-started; product-readiness=unavailable");
    }
    tokio::select! {
        result = accept(public, state) => result,
        result = accept(private, admission) => result,
        signal = tokio::signal::ctrl_c() => signal.map_err(|_|LedgerError::Storage),
    }
}
