use crate::{ClaimReceipt, Gateway, GatewayError, Result};
use http_body_util::{BodyExt, Empty, Limited};
use hyper::{Request, body::Bytes, client::conn::http1};
use hyper_util::rt::TokioIo;
use std::{path::Path, time::Duration};
use tokio::{net::UnixStream, task::JoinHandle};
struct ConnectionTask(JoinHandle<()>);
impl Drop for ConnectionTask {
    fn drop(&mut self) {
        self.0.abort();
    }
}

pub(crate) async fn fetch(
    gateway: &Gateway,
    receipt: ClaimReceipt,
    path: &Path,
) -> Result<Vec<u8>> {
    let metrics = gateway.metrics();
    let mut timer = metrics.timer(tokenforge_protocol::telemetry::Stage::Origin);
    gateway.can_forward(&receipt)?;
    let result = tokio::time::timeout(Duration::from_secs(2), async {
        let stream = UnixStream::connect(path)
            .await
            .map_err(|_| GatewayError::OriginUncertain)?;
        let (mut sender, connection) = http1::Builder::new()
            .max_headers(32)
            .max_buf_size(8192)
            .handshake(TokioIo::new(stream))
            .await
            .map_err(|_| GatewayError::OriginUncertain)?;
        let _connection = ConnectionTask(tokio::spawn(async move {
            let _ = connection.await;
        }));
        // Fixed request only. No client URL, header, credential, token or proof
        // is forwarded to the protected application.
        let request = Request::builder()
            .method("GET")
            .uri("/v2/private/resource")
            .header("host", "protected-origin.local")
            .header("accept", "text/plain")
            .header("connection", "close")
            .body(Empty::<Bytes>::new())
            .map_err(|_| GatewayError::OriginUncertain)?;
        gateway.can_forward(&receipt)?;
        metrics.add(tokenforge_protocol::telemetry::Counter::OriginAttempts, 1);
        let response = sender
            .send_request(request)
            .await
            .map_err(|_| GatewayError::OriginUncertain)?;
        if response.status() != 200
            || response
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok())
                != Some("text/plain")
        {
            return Err(GatewayError::OriginUncertain);
        }
        let bytes = Limited::new(response.into_body(), 65536)
            .collect()
            .await
            .map_err(|_| GatewayError::OriginUncertain)?
            .to_bytes();
        std::str::from_utf8(&bytes).map_err(|_| GatewayError::OriginUncertain)?;
        metrics.add(tokenforge_protocol::telemetry::Counter::OriginValidated, 1);
        // A body arriving after local closure is not a prepared success. The
        // pre-existing claim remains spent; no retry or refund follows.
        gateway
            .can_forward(&receipt)
            .map_err(|_| GatewayError::OriginUncertain)?;
        Ok(bytes.to_vec())
    })
    .await;
    let result = result.unwrap_or(Err(GatewayError::OriginUncertain));
    if result.is_ok() {
        timer.success();
    }
    if matches!(result, Err(GatewayError::OriginUncertain)) {
        metrics.add(tokenforge_protocol::telemetry::Counter::OriginUncertain, 1);
    }
    result
}
