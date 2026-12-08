//! Bounded rejection-only raw header guard. Hyper remains the HTTP parser.
use std::{
    collections::HashSet,
    io,
    pin::Pin,
    task::{Context, Poll},
    time::Duration,
};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};
fn invalid() -> io::Error {
    io::ErrorKind::InvalidData.into()
}
async fn reject<S: AsyncWrite + Unpin>(stream: &mut S) {
    let _=tokio::time::timeout(Duration::from_millis(250),stream.write_all(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n")).await;
}
fn headers(bytes: &[u8]) -> io::Result<()> {
    let text = std::str::from_utf8(bytes).map_err(|_| invalid())?;
    let mut names = HashSet::new();
    for line in text.split("\r\n").skip(1).filter(|line| !line.is_empty()) {
        let (name, _) = line.split_once(':').ok_or_else(invalid)?;
        if name.is_empty()
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b))
            || !names.insert(name.to_ascii_lowercase())
            || names.len() > 32
        {
            return Err(invalid());
        }
    }
    Ok(())
}
pub struct Checked<S> {
    stream: S,
    prefix: Vec<u8>,
    position: usize,
}
pub async fn check<S: AsyncRead + AsyncWrite + Unpin>(mut stream: S) -> io::Result<Checked<S>> {
    tokio::time::timeout(Duration::from_secs(2), async move {
        let mut prefix = Vec::new();
        loop {
            if let Some(split) = prefix.windows(4).position(|w| w == b"\r\n\r\n") {
                if split + 4 > 8192 {
                    reject(&mut stream).await;
                    return Err(invalid());
                }
                if headers(&prefix[..split]).is_err() {
                    reject(&mut stream).await;
                    return Err(invalid());
                }
                return Ok(Checked {
                    stream,
                    prefix,
                    position: 0,
                });
            }
            if prefix.len() >= 8192 {
                reject(&mut stream).await;
                return Err(invalid());
            }
            let mut chunk = [0; 1024];
            let n = stream.read(&mut chunk).await?;
            if n == 0 {
                return Err(io::ErrorKind::UnexpectedEof.into());
            }
            prefix.extend_from_slice(&chunk[..n]);
        }
    })
    .await
    .map_err(|_| io::Error::from(io::ErrorKind::TimedOut))?
}
impl<S: AsyncRead + Unpin> AsyncRead for Checked<S> {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        if this.position < this.prefix.len() {
            let n = (this.prefix.len() - this.position).min(buf.remaining());
            buf.put_slice(&this.prefix[this.position..this.position + n]);
            this.position += n;
            Poll::Ready(Ok(()))
        } else {
            Pin::new(&mut this.stream).poll_read(cx, buf)
        }
    }
}
impl<S: AsyncWrite + Unpin> AsyncWrite for Checked<S> {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bytes: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.get_mut().stream).poll_write(cx, bytes)
    }
    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().stream).poll_flush(cx)
    }
    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().stream).poll_shutdown(cx)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncWriteExt;
    #[tokio::test]
    async fn original_bytes_including_body_prefix_are_preserved() {
        let (mut a, b) = tokio::io::duplex(1024);
        let wire = b"POST / HTTP/1.1\r\nHost: test\r\nContent-Length: 4\r\n\r\nbody";
        a.write_all(wire).await.unwrap();
        a.shutdown().await.unwrap();
        let mut checked = check(b).await.unwrap();
        let mut received = Vec::new();
        checked.read_to_end(&mut received).await.unwrap();
        assert_eq!(received, wire);
    }
    #[test]
    fn duplicates_cannot_disappear_during_parser_normalization() {
        for raw in [
            "POST / HTTP/1.1\r\nContent-Length: 2\r\ncontent-length: 2",
            "GET / HTTP/1.1\r\nHost: a\r\nHost: a",
            "GET / HTTP/1.1\r\n Host: a",
        ] {
            assert!(headers(raw.as_bytes()).is_err());
        }
        assert!(headers(b"GET / HTTP/1.1\r\nHost: a\r\nContent-Length: 0").is_ok());
    }
}
