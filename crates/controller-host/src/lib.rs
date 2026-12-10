// SPDX-License-Identifier: GPL-3.0-or-later

//! Native read-only transport entry points used by the GUI and CLI.

use std::io::{self, Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream, UdpSocket};
use std::time::{Duration, Instant};

use controller_core::read_command::{ReadCommand, ReadExchange};

#[cfg(any(target_os = "linux", target_os = "windows", target_os = "macos"))]
pub mod serial;

#[cfg(target_os = "linux")]
pub mod can;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(3);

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
