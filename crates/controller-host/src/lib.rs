// SPDX-License-Identifier: GPL-3.0-or-later

//! Native read-only transport entry points used by the GUI and CLI.

use std::io::{self, Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream, UdpSocket};
use std::time::{Duration, Instant};

use controller_core::frame::{self, Decoder};
use controller_core::read_command::{ReadCommand, ReadExchange};

#[cfg(any(target_os = "linux", target_os = "windows", target_os = "macos"))]
pub mod serial;

#[cfg(target_os = "linux")]
pub mod can;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(3);

/// Send a framed raw payload over TCP and optionally wait for one matching reply frame.
pub fn exchange_tcp(
    address: SocketAddr,
    payload: &[u8],
    expected_reply_id: Option<u8>,
    timeout_ms: u32,
) -> io::Result<Option<Vec<u8>>> {
    let mut stream = TcpStream::connect_timeout(&address, REQUEST_TIMEOUT)?;
    stream.set_write_timeout(Some(REQUEST_TIMEOUT))?;
    exchange_raw_stream(
        &mut stream,
        payload,
        expected_reply_id,
        timeout_ms,
        |stream, remaining| stream.set_read_timeout(Some(remaining)),
    )
}

/// Send a framed raw payload over TCP and collect multiple reply frames (e.g. `COMM_SAMPLE_PRINT`).
pub fn collect_tcp(
    address: SocketAddr,
    payload: &[u8],
    reply_id: u8,
    max_frames: usize,
    timeout_ms: u32,
) -> io::Result<Vec<Vec<u8>>> {
    let mut stream = TcpStream::connect_timeout(&address, REQUEST_TIMEOUT)?;
    stream.set_write_timeout(Some(REQUEST_TIMEOUT))?;
    collect_raw_stream(
        &mut stream,
        payload,
        reply_id,
        max_frames,
        timeout_ms,
        |stream, remaining| stream.set_read_timeout(Some(remaining)),
    )
}

/// Send a framed raw payload over UDP and optionally wait for one matching reply frame.
pub fn exchange_udp(
    address: SocketAddr,
    payload: &[u8],
    expected_reply_id: Option<u8>,
    timeout_ms: u32,
) -> io::Result<Option<Vec<u8>>> {
    let encoded =
        frame::encode(payload).map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e))?;
    let local_address = match address.ip() {
        IpAddr::V4(_) => IpAddr::V4(Ipv4Addr::UNSPECIFIED),
        IpAddr::V6(_) => IpAddr::V6(Ipv6Addr::UNSPECIFIED),
    };
    let socket = UdpSocket::bind(SocketAddr::new(local_address, 0))?;
    socket.connect(address)?;
    socket.set_write_timeout(Some(REQUEST_TIMEOUT))?;
    socket.send(&encoded)?;
    let Some(expected) = expected_reply_id else {
        return Ok(None);
    };
    let deadline = Instant::now() + Duration::from_millis(u64::from(timeout_ms.clamp(100, 60_000)));
    let mut decoder = Decoder::default();
    let mut buffer = vec![0; 65_535];
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(timeout());
        }
        socket.set_read_timeout(Some(remaining))?;
        let count = match socket.recv(&mut buffer) {
            Ok(count) => count,
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock
                ) =>
            {
                return Err(timeout())
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        let mut reply = None;
        decoder.push(&buffer[..count], |frame| {
            if reply.is_none() && frame.first() == Some(&expected) {
                reply = Some(frame.to_vec());
            }
        });
        if let Some(reply) = reply {
            return Ok(Some(reply));
        }
    }
}

pub(crate) fn exchange_raw_stream<S: Read + Write>(
    stream: &mut S,
    payload: &[u8],
    expected_reply_id: Option<u8>,
    timeout_ms: u32,
    set_timeout: impl Fn(&mut S, Duration) -> io::Result<()>,
) -> io::Result<Option<Vec<u8>>> {
    let encoded =
        frame::encode(payload).map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e))?;
    stream.write_all(&encoded)?;
    let _ = stream.flush();
    let Some(expected) = expected_reply_id else {
        return Ok(None);
    };
    let deadline = Instant::now() + Duration::from_millis(u64::from(timeout_ms.clamp(100, 60_000)));
    let mut decoder = Decoder::default();
    let mut buffer = [0; 4096];
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(timeout());
        }
        set_timeout(stream, remaining)?;
        let received = match stream.read(&mut buffer) {
            Ok(0) => {
                return Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "controller closed the connection before replying",
                ))
            }
            Ok(count) => count,
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock
                ) =>
            {
                return Err(timeout())
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        let mut reply = None;
        decoder.push(&buffer[..received], |frame| {
            if reply.is_none() && frame.first() == Some(&expected) {
                reply = Some(frame.to_vec());
            }
        });
        if let Some(reply) = reply {
            return Ok(Some(reply));
        }
    }
}

pub(crate) fn collect_raw_stream<S: Read + Write>(
    stream: &mut S,
    payload: &[u8],
    reply_id: u8,
    max_frames: usize,
    timeout_ms: u32,
    set_timeout: impl Fn(&mut S, Duration) -> io::Result<()>,
) -> io::Result<Vec<Vec<u8>>> {
    let encoded =
        frame::encode(payload).map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e))?;
    stream.write_all(&encoded)?;
    let _ = stream.flush();
    let limit = max_frames.clamp(1, 4096);
    let deadline = Instant::now() + Duration::from_millis(u64::from(timeout_ms.clamp(200, 30_000)));
    let mut decoder = Decoder::default();
    let mut frames = Vec::with_capacity(limit.min(512));
    let mut buffer = [0; 4096];
    while frames.len() < limit {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        // Once we have received at least one frame, wait at most 350ms for the next one.
        let step = if frames.is_empty() {
            remaining
        } else {
            remaining.min(Duration::from_millis(350))
        };
        set_timeout(stream, step)?;
        match stream.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => {
                decoder.push(&buffer[..count], |frame| {
                    if frames.len() < limit && frame.first() == Some(&reply_id) {
                        frames.push(frame.to_vec());
                    }
                });
            }
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock
                ) =>
            {
                break;
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
    }
    if frames.is_empty() {
        return Err(timeout());
    }
    Ok(frames)
}

/// Send a read command on a fresh TCP connection. The wire protocol has no
/// request identifier, so no reply or decoder state is reused between queries.
pub fn query_tcp(
    address: SocketAddr,
    command: ReadCommand,
    can_id: Option<u8>,
) -> io::Result<Vec<u8>> {
    validate_node(can_id)?;
    let mut stream = TcpStream::connect_timeout(&address, REQUEST_TIMEOUT)?;
    stream.set_write_timeout(Some(REQUEST_TIMEOUT))?;
    exchange(&mut stream, command, can_id, |stream, remaining| {
        stream.set_read_timeout(Some(remaining))
    })
}

/// Read from a UDP peer. A connected socket filters other datagram senders.
pub fn query_udp(
    address: SocketAddr,
    command: ReadCommand,
    can_id: Option<u8>,
) -> io::Result<Vec<u8>> {
    validate_node(can_id)?;
    validate_command(&command)?;
    let local_address = match address.ip() {
        IpAddr::V4(_) => IpAddr::V4(Ipv4Addr::UNSPECIFIED),
        IpAddr::V6(_) => IpAddr::V6(Ipv6Addr::UNSPECIFIED),
    };
    let socket = UdpSocket::bind(SocketAddr::new(local_address, 0))?;
    socket.connect(address)?;
    socket.set_write_timeout(Some(REQUEST_TIMEOUT))?;
    let mut exchange = ReadExchange::new(command);
    socket.send(&exchange.wire_request(can_id))?;
    let deadline = Instant::now() + Duration::from_millis(exchange.timeout_ms().into());
    let mut buffer = vec![0; 65_535];
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(timeout());
        }
        socket.set_read_timeout(Some(remaining))?;
        let count = match socket.recv(&mut buffer) {
            Ok(count) => count,
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock
                ) =>
            {
                return Err(timeout())
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        if let Some(reply) = exchange.receive(&buffer[..count]) {
            return Ok(reply);
        }
    }
}

fn validate_node(can_id: Option<u8>) -> io::Result<()> {
    if can_id == Some(255) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "CAN queries require a single node between 0 and 254",
        ));
    }
    Ok(())
}

fn exchange<S: Read + Write>(
    stream: &mut S,
    command: ReadCommand,
    can_id: Option<u8>,
    set_timeout: impl Fn(&mut S, Duration) -> io::Result<()>,
) -> io::Result<Vec<u8>> {
    validate_command(&command)?;
    let mut exchange = ReadExchange::new(command);
    stream.write_all(&exchange.wire_request(can_id))?;
    let deadline = Instant::now() + Duration::from_millis(exchange.timeout_ms().into());
    let mut buffer = [0; 4096];
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(timeout());
        }
        set_timeout(stream, remaining)?;
        let received = match stream.read(&mut buffer) {
            Ok(0) => {
                return Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "controller closed the connection before replying",
                ))
            }
            Ok(count) => count,
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock
                ) =>
            {
                return Err(timeout())
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        if let Some(reply) = exchange.receive(&buffer[..received]) {
            return Ok(reply);
        }
    }
}

fn validate_command(command: &ReadCommand) -> io::Result<()> {
    if !command.is_valid() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "device query parameters exceed protocol bounds",
        ));
    }
    Ok(())
}

fn timeout() -> io::Error {
    io::Error::new(io::ErrorKind::TimedOut, "controller reply timed out")
}
