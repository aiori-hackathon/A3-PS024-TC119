use crate::{App, AppError, Result};
use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    Request, Response,
    body::{Bytes, Incoming},
    client::conn::http1 as client,
    server::conn::http1,
    service::service_fn,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use std::{
    convert::Infallible,
    fs,
    path::Path,
    sync::{Arc, atomic::Ordering},
    time::Duration,
};
use tokenforge_protocol::{
    self as p, GrantAck, RegisterGrant, RegisterVoucher, VoucherAck, VoucherDescriptor,
};
use tokio::{
    net::{UnixListener, UnixStream},
    sync::Semaphore,
};
type Reply = Response<Full<Bytes>>;
fn reply(status: u16, bytes: Vec<u8>, mime: &str) -> Reply {
    Response::builder()
        .status(status)
        .header("content-type", mime)
        .header("cache-control", "no-store")
        .header("x-content-type-options", "nosniff")
        .header("referrer-policy", "no-referrer")
        .header("connection", "close")
        .body(Full::new(Bytes::from(bytes)))
        .expect("static headers")
}
fn json(status: u16, value: &serde_json::Value) -> Reply {
    reply(
        status,
        p::canonical(value).expect("bounded server JSON"),
        "application/json",
    )
}
fn error(reason: AppError) -> Reply {
    let (status, code) = match reason {
        AppError::Invalid => (400, "INVALID_REQUEST"),
        AppError::Denied => (403, "ACCESS_DENIED"),
        AppError::SignIn => (401, "SIGN_IN_REQUIRED"),
        AppError::Busy => (503, "BUSY"),
        AppError::Expired => (410, "EXPIRED"),
        _ => (503, "DEPENDENCY_UNCERTAIN"),
    };
    json(status, &serde_json::json!({"code":code}))
}
struct RpcTask(tokio::task::JoinHandle<()>);
impl Drop for RpcTask {
    fn drop(&mut self) {
        self.0.abort();
    }
}
async fn rpc(
    socket: &Path,
    host: &str,
    method: &str,
    path: &str,
    body: Vec<u8>,
) -> Result<(u16, Vec<u8>, String)> {
    tokio::time::timeout(Duration::from_secs(3), async {
        let stream = UnixStream::connect(socket)
            .await
            .map_err(|_| AppError::Uncertain)?;
        let (mut sender, connection) = client::Builder::new()
            .max_headers(32)
            .max_buf_size(8192)
            .handshake(TokioIo::new(stream))
            .await
            .map_err(|_| AppError::Uncertain)?;
        let _task = RpcTask(tokio::spawn(async move {
            let _ = connection.await;
        }));
        let request = Request::builder()
            .method(method)
            .uri(path)
            .header("host", host)
            .header("content-type", "application/json")
            .header("content-length", body.len())
            .header("connection", "close")
            .body(Full::new(Bytes::from(body)))
            .map_err(|_| AppError::Uncertain)?;
        let response = sender
            .send_request(request)
            .await
            .map_err(|_| AppError::Uncertain)?;
        let status = response.status().as_u16();
        let mime = response
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .ok_or(AppError::Uncertain)?
            .to_owned();
        let bytes = Limited::new(response.into_body(), 65536)
            .collect()
            .await
            .map_err(|_| AppError::Uncertain)?
            .to_bytes();
        Ok((status, bytes.to_vec(), mime))
    })
    .await
    .map_err(|_| AppError::Uncertain)?
}
fn cookie(request: &Request<Incoming>) -> Result<String> {
    let text = request
        .headers()
        .get("cookie")
        .and_then(|v| v.to_str().ok())
        .ok_or(AppError::SignIn)?;
    let mut values = text
        .split(';')
        .map(str::trim)
        .filter_map(|s| s.strip_prefix("__Host-tokenforge-session="));
    let value = values.next().ok_or(AppError::SignIn)?;
    if values.next().is_some() || value.len() != 64 || !value.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(AppError::SignIn);
    }
    Ok(value.into())
}
fn cookie_header(token: &str) -> String {
    format!("__Host-tokenforge-session={token}; Path=/; Secure; HttpOnly; SameSite=Strict")
}
fn valid_headers(request: &Request<Incoming>) -> bool {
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
                "transfer-encoding",
                "content-encoding",
                "expect",
                "authorization",
                "proxy-authorization",
                "forwarded",
            ]
            .contains(&k.as_str())
            || k.as_str().starts_with("x-forwarded-")
    }) {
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
    if request.method() == "POST" {
        length > 0
            && length <= 65536
            && h.get("content-type")
                .is_some_and(|v| v == "application/json")
    } else {
        length == 0
    }
}
async fn body(request: Request<Incoming>) -> Result<Vec<u8>> {
    Ok(tokio::time::timeout(
        Duration::from_secs(2),
        Limited::new(request.into_body(), 65536).collect(),
    )
    .await
    .map_err(|_| AppError::Invalid)?
    .map_err(|_| AppError::Invalid)?
    .to_bytes()
    .to_vec())
}
async fn dispatch(
    request: Request<Incoming>,
    app: &App,
    issuer: &Path,
    gateway: &Path,
) -> Result<Reply> {
    if !valid_headers(&request) {
        return Err(AppError::Invalid);
    }
    let host = request
        .headers()
        .get("host")
        .and_then(|v| v.to_str().ok())
        .ok_or(AppError::Invalid)?
        .to_owned();
    let path = request.uri().path().to_owned();
    let method = request.method().as_str().to_owned();
    let from = request
        .headers()
        .get("origin")
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let app_host = app
        .origin
        .strip_prefix("https://")
        .ok_or(AppError::Configuration)?;
    if host != app_host {
        if request.headers().contains_key("cookie") {
            return Err(AppError::Denied);
        }
        if from.as_ref().is_some_and(|s| s != &app.origin) {
            return Err(AppError::Denied);
        }
        let (backend, origin, allowed) =
            if Some(host.as_str()) == app.policy.issuer_origin.strip_prefix("https://") {
                (
                    issuer,
                    &app.policy.issuer_origin,
                    [
                        "/v2/holder/config",
                        "/v2/holder/issue",
                        "/v2/holder/bind-issue",
                    ]
                    .contains(&path.as_str()),
                )
            } else if Some(host.as_str()) == app.policy.gateway_origin.strip_prefix("https://") {
                (
                    gateway,
                    &app.policy.gateway_origin,
                    [
                        "/v2/holder/prepare",
                        "/v2/holder/nonce",
                        "/v2/holder/redeem",
                    ]
                    .contains(&path.as_str()),
                )
            } else {
                return Err(AppError::Denied);
            };
        if !allowed {
            return Err(AppError::Denied);
        }
        let expected = if path == "/v2/holder/config" {
            "GET"
        } else {
            "POST"
        };
        if method == "OPTIONS" {
            if from.is_none()
                || request
                    .headers()
                    .get("access-control-request-method")
                    .and_then(|v| v.to_str().ok())
                    != Some(expected)
                || request
                    .headers()
                    .get("access-control-request-headers")
                    .is_some_and(|v| v != "content-type")
            {
                return Err(AppError::Denied);
            }
            let mut response = reply(204, Vec::new(), "application/json");
            response
                .headers_mut()
                .insert("access-control-allow-methods", expected.parse().unwrap());
            response.headers_mut().insert(
                "access-control-allow-headers",
                "content-type".parse().unwrap(),
            );
            return Ok(response);
        }
        if method != expected {
            return Err(AppError::Invalid);
        }
        let bytes = body(request).await?;
        let (status, bytes, mime) = rpc(
            backend,
            origin.strip_prefix("https://").unwrap(),
            &method,
            &path,
            bytes,
        )
        .await?;
        return Ok(reply(status, bytes, &mime));
    }
    if from.as_ref().is_some_and(|s| s != &app.origin) {
        return Err(AppError::Denied);
    }
    if method == "GET" {
        if let Some((mime, bytes)) = app.assets.get(&path) {
            return Ok(reply(200, bytes.clone(), mime));
        }
        return match path.as_str() {
            "/health/live" => Ok(json(200, &serde_json::json!({"live":true}))),
            "/health/ready" => Err(AppError::Uncertain),
            "/app/config" => Ok(reply(200, p::encode(&app.policy)?, "application/json")),
            "/app/session" => Ok(json(200, &app.session(&cookie(&request)?)?)),
            _ => Err(AppError::Denied),
        };
    }
    if method != "POST" || from.as_deref() != Some(&app.origin) {
        return Err(AppError::Denied);
    }
    if path == "/app/login" {
        let bytes = body(request).await?;
        let value: serde_json::Value =
            serde_json::from_slice(&bytes).map_err(|_| AppError::Invalid)?;
        if p::canonical(&value)? != bytes || value.as_object().is_none_or(|o| o.len() != 1) {
            return Err(AppError::Invalid);
        }
        let code = value["code"].as_str().ok_or(AppError::Invalid)?;
        let (token, info) = app.login(code)?;
        let mut response = json(200, &info);
        response.headers_mut().insert(
            "set-cookie",
            cookie_header(&token)
                .parse()
                .map_err(|_| AppError::Uncertain)?,
        );
        return Ok(response);
    }
    let (session, csrf) = (
        cookie(&request)?,
        request
            .headers()
            .get("x-tokenforge-csrf")
            .and_then(|v| v.to_str().ok())
            .ok_or(AppError::Denied)?
            .to_owned(),
    );
    let principal = app.principal(&session, &csrf)?;
    if path == "/app/logout" {
        let bytes = body(request).await?;
        if bytes != b"{}" {
            return Err(AppError::Invalid);
        }
        app.logout(&session, &csrf)?;
        let mut response = json(200, &serde_json::json!({"signed_out":true}));
        response.headers_mut().insert(
            "set-cookie",
            format!("{}; Max-Age=0", cookie_header("")).parse().unwrap(),
        );
        return Ok(response);
    }
    if path == "/app/admit-voucher" {
        let descriptor: VoucherDescriptor = p::decode(&body(request).await?)?;
        p::validate_voucher_descriptor(&descriptor, &app.policy)?;
        let registration = RegisterVoucher {
            profile: p::profile().into(),
            admission_principal: principal,
            descriptor: descriptor.clone(),
        };
        app.admissions.fetch_add(1, Ordering::SeqCst);
        let (status, bytes, _) = rpc(
            &app.admission,
            "issuer-admission.local",
            "POST",
            "/v2/private/register-voucher",
            p::encode(&registration)?,
        )
        .await?;
        if status == 200 {
            let ack: VoucherAck = p::decode(&bytes)?;
            p::validate_voucher_ack(&ack, &descriptor, &app.policy)?;
        } else {
            let error: p::Error = p::decode(&bytes)?;
            p::validate_error(&error, status)?;
        }
        return Ok(reply(status, bytes, "application/json"));
    }
    if path != "/app/admit" {
        return Err(AppError::Denied);
    }
    let descriptor: p::GrantDescriptor = p::decode(&body(request).await?)?;
    p::validate_descriptor(&descriptor, &app.policy)?;
    let registration = RegisterGrant {
        profile: p::profile().into(),
        admission_principal: principal,
        descriptor: descriptor.clone(),
    };
    app.admissions.fetch_add(1, Ordering::SeqCst);
    let (status, bytes, _) = rpc(
        &app.admission,
        "issuer-admission.local",
        "POST",
        "/v2/private/register-grant",
        p::encode(&registration)?,
    )
    .await?;
    if status == 200 {
        let ack: GrantAck = p::decode(&bytes)?;
        p::validate_ack(&ack, &descriptor, &app.policy)?;
    } else {
        let error: p::Error = p::decode(&bytes)?;
        p::validate_error(&error, status)?;
    }
    Ok(reply(status, bytes, "application/json"))
}
async fn handle(
    request: Request<Incoming>,
    app: Arc<App>,
    issuer: Arc<std::path::PathBuf>,
    gateway: Arc<std::path::PathBuf>,
) -> std::result::Result<Reply, Infallible> {
    let host = request.headers().get("host").and_then(|v| v.to_str().ok());
    let holder = host == app.policy.issuer_origin.strip_prefix("https://")
        || host == app.policy.gateway_origin.strip_prefix("https://");
    let cors = holder
        && request
            .headers()
            .get("origin")
            .and_then(|v| v.to_str().ok())
            == Some(&app.origin);
    let mut response = match dispatch(request, &app, &issuer, &gateway).await {
        Ok(response) => response,
        Err(reason) if holder => {
            let code = match reason {
                AppError::Invalid => "INVALID_REQUEST",
                AppError::Denied | AppError::SignIn => "ACCESS_DENIED",
                AppError::Busy => "BUSY",
                AppError::Expired => "EXPIRED",
                _ => "DEPENDENCY_UNCERTAIN",
            };
            let (status, body) = p::error(code).expect("fixed holder error");
            reply(
                status,
                p::encode(&body).expect("fixed holder envelope"),
                "application/json",
            )
        }
        Err(reason) => error(reason),
    };
    let csp = format!(
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' {} {}; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
        app.policy.issuer_origin, app.policy.gateway_origin
    );
    response.headers_mut().insert(
        "content-security-policy",
        csp.parse().expect("validated origins"),
    );
    if cors {
        response
            .headers_mut()
            .insert("access-control-allow-origin", app.origin.parse().unwrap());
        response
            .headers_mut()
            .insert("vary", "Origin".parse().unwrap());
    }
    Ok(response)
}
fn bind(directory: &Path, name: &str) -> Result<UnixListener> {
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
    if !directory.exists() {
        fs::DirBuilder::new()
            .mode(0o700)
            .create(directory)
            .map_err(|_| AppError::Configuration)?;
    }
    let m = fs::symlink_metadata(directory).map_err(|_| AppError::Configuration)?;
    if !directory.is_absolute()
        || !m.is_dir()
        || m.permissions().mode() & 0o777 != 0o700
        || fs::canonicalize(directory).map_err(|_| AppError::Configuration)? != directory
    {
        return Err(AppError::Configuration);
    }
    let path = directory.join(name);
    let listener = UnixListener::bind(&path).map_err(|_| AppError::Configuration)?;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))
        .map_err(|_| AppError::Configuration)?;
    Ok(listener)
}
async fn accept(
    listener: UnixListener,
    app: Arc<App>,
    issuer: Arc<std::path::PathBuf>,
    gateway: Arc<std::path::PathBuf>,
    private: bool,
) -> Result<()> {
    let connections = Arc::new(Semaphore::new(32));
    loop {
        let (stream, _) = listener.accept().await.map_err(|_| AppError::Uncertain)?;
        let permit = match connections.clone().try_acquire_owned() {
            Ok(p) => p,
            Err(_) => {
                drop(stream);
                continue;
            }
        };
        let app = app.clone();
        let issuer = issuer.clone();
        let gateway = gateway.clone();
        tokio::spawn(async move {
            let _permit = permit;
            let service = service_fn(move |r: Request<Incoming>| {
                let app = app.clone();
                let issuer = issuer.clone();
                let gateway = gateway.clone();
                async move {
                    if !private {
                        return handle(r, app, issuer, gateway).await;
                    }
                    let valid = valid_headers(&r)
                        && r.method() == "GET"
                        && r.headers()
                            .get("host")
                            .is_some_and(|v| v == "protected-origin.local")
                        && !r.headers().contains_key("cookie");
                    Ok::<_, Infallible>(if !valid {
                        error(AppError::Denied)
                    } else if r.uri().path() == "/v2/private/evidence" {
                        json(200, &app.observations())
                    } else if r.uri().path() == "/v2/private/resource" {
                        app.resources.fetch_add(1, Ordering::SeqCst);
                        reply(
                            200,
                            b"TokenForge protected research brief".to_vec(),
                            "text/plain",
                        )
                    } else {
                        error(AppError::Denied)
                    })
                }
            });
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
                    .serve_connection(TokioIo::new(stream), service)
                    .await;
            })
            .await;
        });
    }
}
pub async fn serve_local(
    app: App,
    public: &Path,
    origin: &Path,
    issuer: std::path::PathBuf,
    gateway: std::path::PathBuf,
) -> Result<()> {
    if public.starts_with(origin) || origin.starts_with(public) {
        return Err(AppError::Configuration);
    }
    let (public, origin) = (bind(public, "app.sock")?, bind(origin, "resource.sock")?);
    let (app, issuer, gateway) = (Arc::new(app), Arc::new(issuer), Arc::new(gateway));
    eprintln!("example-local-started; product-readiness=unavailable");
    tokio::select! {result=accept(public,app.clone(),issuer.clone(),gateway.clone(),false)=>result,
    result=accept(origin,app,issuer,gateway,true)=>result,_=tokio::signal::ctrl_c()=>Ok(())}
}

/// Application/admission and fixed public routing only; no origin listener.
pub async fn serve_app(
    app: App,
    public: &Path,
    issuer: std::path::PathBuf,
    gateway: std::path::PathBuf,
) -> Result<()> {
    let listener = bind(public, "app.sock")?;
    eprintln!("example-app-started; product-readiness=unavailable");
    tokio::select! {
        result=accept(listener,Arc::new(app),Arc::new(issuer),Arc::new(gateway),false)=>result,
        _=tokio::signal::ctrl_c()=>Ok(())
    }
}
