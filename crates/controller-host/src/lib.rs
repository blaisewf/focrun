// SPDX-License-Identifier: GPL-3.0-or-later

//! Native read-only transport entry points used by the GUI and CLI.

use std::io::{self, Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream, ToSocketAddrs, UdpSocket};
use std::time::{Duration, Instant};

use controller_core::frame::{self, Decoder};
use controller_core::read_command::{ReadCommand, ReadExchange};
use controller_core::version::{FirmwareVersion, FIRMWARE_VERSION_COMMAND};

#[cfg(any(target_os = "linux", target_os = "windows", target_os = "macos"))]
pub mod serial;

#[cfg(target_os = "linux")]
pub mod can;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(3);

/// Discovered VESC controller on the local network.
#[derive(Debug, Clone)]
pub struct DiscoveredController {
    pub address: String,
    pub hardware_name: String,
    pub firmware: String,
}

fn connect_tcp_hub(server: &str, vesc_id: &str, password: &str) -> io::Result<TcpStream> {
    let vesc_id = vesc_id.trim();
    if vesc_id.is_empty() || vesc_id.contains(['\n', '\r', '\0']) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Enter a valid VESC Hub device ID",
        ));
    }
    if password.contains(['\n', '\r', '\0']) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Hub password contains invalid control characters",
        ));
    }
    let addr = server
        .to_socket_addrs()?
        .next()
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "could not resolve VESC TCP Hub"))?;
    let mut stream = TcpStream::connect_timeout(&addr, REQUEST_TIMEOUT)?;
    stream.set_write_timeout(Some(REQUEST_TIMEOUT))?;
    // Official VESC Tool TCP Hub login handshake (vescinterface.cpp:3254).
    let login = format!("VESCTOOL:{vesc_id}:{password}\n\0");
    stream.write_all(login.as_bytes())?;
    stream.flush()?;
    Ok(stream)
}

/// Send a read command through a VESC TCP Hub relay (`VESCTOOL:<id>:<pass>\n\0`).
pub fn query_tcp_hub(
    server: &str,
    vesc_id: &str,
    password: &str,
    command: ReadCommand,
    can_id: Option<u8>,
) -> io::Result<Vec<u8>> {
    validate_node(can_id)?;
    let mut stream = connect_tcp_hub(server, vesc_id, password)?;
    exchange(&mut stream, command, can_id, |stream, remaining| {
        stream.set_read_timeout(Some(remaining))
    })
}

/// Send a raw framed payload through a VESC TCP Hub relay.
pub fn exchange_tcp_hub(
    server: &str,
    vesc_id: &str,
    password: &str,
    payload: &[u8],
    expected_reply_id: Option<u8>,
    timeout_ms: u32,
) -> io::Result<Option<Vec<u8>>> {
    let mut stream = connect_tcp_hub(server, vesc_id, password)?;
    exchange_raw_stream(
        &mut stream,
        payload,
        expected_reply_id,
        timeout_ms,
        |stream, remaining| stream.set_read_timeout(Some(remaining)),
    )
}

/// Collect multiple framed replies through a VESC TCP Hub relay.
pub fn collect_tcp_hub(
    server: &str,
    vesc_id: &str,
    password: &str,
    payload: &[u8],
    reply_id: u8,
    max_frames: usize,
    timeout_ms: u32,
) -> io::Result<Vec<Vec<u8>>> {
    let mut stream = connect_tcp_hub(server, vesc_id, password)?;
    collect_raw_stream(
        &mut stream,
        payload,
        reply_id,
        max_frames,
        timeout_ms,
        |stream, remaining| stream.set_read_timeout(Some(remaining)),
    )
}

/// Broadcast a `COMM_FW_VERSION` probe over UDP to discover VESC Express / Wi-Fi bridges on LAN.
pub fn discover_lan_controllers(
    port: u16,
    timeout_ms: u32,
) -> io::Result<Vec<DiscoveredController>> {
    let probe = frame::encode(&[FIRMWARE_VERSION_COMMAND])
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e))?;
    let socket = UdpSocket::bind(SocketAddr::new(IpAddr::V4(Ipv4Addr::UNSPECIFIED), 0))?;
    let _ = socket.set_broadcast(true);
    let _ = socket.send_to(
        &probe,
        SocketAddr::new(IpAddr::V4(Ipv4Addr::BROADCAST), port),
    );
    let _ = socket.send_to(
        &probe,
        SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port),
    );
    let deadline = Instant::now() + Duration::from_millis(u64::from(timeout_ms.clamp(250, 5_000)));
    let mut found = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    let mut buffer = [0u8; 4096];
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        let _ = socket.set_read_timeout(Some(remaining));
        let (count, peer) = match socket.recv_from(&mut buffer) {
            Ok(pair) => pair,
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock
                ) =>
            {
                break;
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        };
        let mut decoder = Decoder::default();
        decoder.push(&buffer[..count], |frame| {
            if let Ok(version) = FirmwareVersion::parse(frame) {
                let addr = peer.to_string();
                if seen.insert(addr.clone()) {
                    found.push(DiscoveredController {
                        address: addr,
                        hardware_name: version.hardware_name.to_owned(),
                        firmware: format!("{}.{:02}", version.major, version.minor),
                    });
                }
            }
        });
    }
    Ok(found)
}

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
