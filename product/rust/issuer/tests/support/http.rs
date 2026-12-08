//! Test-only HTTP client: a complete frame is evidence; EOF alone is not.
use std::io::{self, Read, Write};
type Response = (u16, Vec<u8>, String);
fn invalid() -> io::Error {
    io::ErrorKind::InvalidData.into()
}
pub fn read_response(stream: &mut impl Read) -> io::Result<Response> {
    let mut bytes = Vec::new();
    loop {
        if let Some(split) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
            if split > 8192 {
                return Err(invalid());
            }
            let head = std::str::from_utf8(&bytes[..split])
                .map_err(|_| invalid())?
                .to_owned();
            let mut lines = head.split("\r\n");
            let status_line = lines.next().ok_or_else(invalid)?;
            let fields: Vec<_> = status_line.splitn(3, ' ').collect();
            if fields.len() != 3 || fields[0] != "HTTP/1.1" || fields[1].len() != 3 {
                return Err(invalid());
            }
            let status: u16 = fields[1].parse().map_err(|_| invalid())?;
            if !(200..=599).contains(&status) {
                return Err(invalid());
            }
            let mut length = None;
            for line in lines {
                let (name, value) = line.split_once(':').ok_or_else(invalid)?;
                if name.eq_ignore_ascii_case("transfer-encoding") {
                    return Err(invalid());
                }
                if name.eq_ignore_ascii_case("content-length") {
                    if length.is_some() {
                        return Err(invalid());
                    }
                    let value = value.trim();
                    let n: usize = value.parse().map_err(|_| invalid())?;
                    if value != n.to_string() || n > 65536 {
                        return Err(invalid());
                    }
                    length = Some(n);
                }
            }
            let end = split + 4 + length.ok_or_else(invalid)?;
            if bytes.len() > end {
                return Err(invalid());
            }
            if bytes.len() == end {
                return Ok((status, bytes[split + 4..].to_vec(), head));
            }
            let remaining = end - bytes.len();
            let mut chunk = [0; 4096];
            let n = stream.read(&mut chunk[..remaining.min(4096)])?;
            if n == 0 {
                return Err(io::ErrorKind::UnexpectedEof.into());
            }
            bytes.extend_from_slice(&chunk[..n]);
        } else {
            if bytes.len() > 8192 {
                return Err(invalid());
            }
            let mut chunk = [0; 4096];
            let n = stream.read(&mut chunk)?;
            if n == 0 {
                return Err(io::ErrorKind::UnexpectedEof.into());
            }
            bytes.extend_from_slice(&chunk[..n]);
        }
    }
}
pub fn exchange(
    stream: &mut (impl Read + Write),
    head: &[u8],
    body: &[u8],
) -> io::Result<Response> {
    let mut request = Vec::with_capacity(head.len() + body.len());
    request.extend_from_slice(head);
    request.extend_from_slice(body);
    let write = stream.write_all(&request);
    let response = read_response(stream)?;
    // Early rejection may race the writer. An incomplete request can never
    // count as a successful delivery, even if a peer supplies a 2xx frame.
    if let Err(error) = write
        && response.0 < 400
    {
        return Err(error);
    }
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unread_request_reset_reproduces_old_panic_but_complete_frame_is_valid() {
        use std::os::unix::net::UnixStream;
        for old_reader in [true, false] {
            let (mut client, mut server) = UnixStream::pair().unwrap();
            client.write_all(b"unread body").unwrap();
            server
                .write_all(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 4\r\n\r\nBUSY")
                .unwrap();
            drop(server);
            if old_reader {
                let mut received = Vec::new();
                assert_eq!(
                    client.read_to_end(&mut received).unwrap_err().kind(),
                    io::ErrorKind::ConnectionReset
                );
                assert!(received.ends_with(b"\r\n\r\nBUSY"));
            } else {
                let (status, body, _) = read_response(&mut client).unwrap();
                assert_eq!(status, 503);
                assert_eq!(body, b"BUSY");
            }
        }
    }
    #[test]
    fn incomplete_or_ambiguous_frames_still_fail() {
        for data in [
            &b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nno"[..],
            &b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nContent-Length: 0\r\n\r\n"[..],
            &b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n"[..],
            &b"HTTP/1.1 200 OK\r\n\r\n"[..],
            &b"HTTP/1.1 200 OK\r\nContent-Length: 65537\r\n\r\n"[..],
        ] {
            assert!(read_response(&mut &data[..]).is_err());
        }
        let (mut client, mut server) = std::os::unix::net::UnixStream::pair().unwrap();
        client.write_all(b"unread").unwrap();
        server
            .write_all(b"HTTP/1.1 503 Busy\r\nContent-Length: 4\r\n\r\nB")
            .unwrap();
        drop(server);
        assert!(read_response(&mut client).is_err());
    }
}
