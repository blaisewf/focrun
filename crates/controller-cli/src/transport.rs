// SPDX-License-Identifier: GPL-3.0-or-later

use std::io;
use std::net::{SocketAddr, ToSocketAddrs};
use std::num::NonZeroU32;

use controller_core::read_command::ReadCommand;
use controller_host::{
    collect_tcp, collect_tcp_hub, exchange_tcp, exchange_tcp_hub, exchange_udp, query_tcp,
    query_tcp_hub, query_udp,
};

#[derive(Debug, Clone)]
pub(crate) enum TargetKind {
    Tcp(SocketAddr),
    Udp(SocketAddr),
    Serial {
        device: String,
        baud: u32,
    },
    Hub {
        server: String,
        vesc_id: String,
        password: String,
    },
}

#[derive(Debug, Clone)]
pub(crate) struct CliTarget {
    pub(crate) kind: TargetKind,
    pub(crate) can_id: Option<u8>,
}

#[derive(Debug, Default)]
pub(crate) struct TargetFlags {
    pub(crate) can_id: Option<u8>,
    pub(crate) baud: Option<u32>,
    pub(crate) password: Option<String>,
    pub(crate) json: bool,
    pub(crate) dry_run: bool,
}

pub(crate) fn parse_can_node(value: &str) -> Result<u8, &'static str> {
    match value.parse() {
        Ok(node @ 0..=254) => Ok(node),
        _ => Err("CAN NODE must be between 0 and 254"),
    }
}

pub(crate) fn parse_target_with_flags(
    spec: &str,
    mut flags: &[&str],
    allow_json: bool,
    allow_dry_run: bool,
) -> Result<(CliTarget, TargetFlags), String> {
    let mut parsed = TargetFlags::default();
    while !flags.is_empty() {
        flags = match flags {
            ["--can", node, rest @ ..] if parsed.can_id.is_none() => {
                parsed.can_id = Some(parse_can_node(node)?);
                rest
            }
            ["--baud", rate, rest @ ..] if parsed.baud.is_none() => {
                let baud = rate
                    .parse::<NonZeroU32>()
                    .map_err(|_| "baud RATE must be a positive 32-bit integer".to_owned())?
                    .get();
                parsed.baud = Some(baud);
                rest
            }
            ["--password", pass, rest @ ..] if parsed.password.is_none() => {
                parsed.password = Some((*pass).to_owned());
                rest
            }
            ["--json", rest @ ..] if allow_json && !parsed.json => {
                parsed.json = true;
                rest
            }
            ["--dry-run", rest @ ..] if allow_dry_run && !parsed.dry_run => {
                parsed.dry_run = true;
                rest
            }
            _ => return Err(format!("invalid or duplicate option near {:?}", flags[0])),
        };
    }

    let kind = parse_target_kind(spec, parsed.baud, parsed.password.as_deref())?;
    let target = CliTarget {
        kind,
        can_id: parsed.can_id,
    };
    Ok((target, parsed))
}

fn parse_target_kind(
    spec: &str,
    baud: Option<u32>,
    password: Option<&str>,
) -> Result<TargetKind, String> {
    if let Some(rest) = spec.strip_prefix("tcp://") {
        let addr = resolve_socket_addr(rest)?;
        return Ok(TargetKind::Tcp(addr));
    }
    if let Some(rest) = spec.strip_prefix("udp://") {
        let addr = resolve_socket_addr(rest)?;
        return Ok(TargetKind::Udp(addr));
    }
    if let Some(device) = spec.strip_prefix("serial://") {
        if device.is_empty() {
            return Err("serial:// target requires a device path".to_owned());
        }
        return Ok(TargetKind::Serial {
            device: device.to_owned(),
            baud: baud.unwrap_or(115_200),
        });
    }
    if let Some(rest) = spec.strip_prefix("hub://") {
        let (server, vesc_id) = rest
            .rsplit_once('/')
            .ok_or_else(|| "hub:// target must be hub://HOST:PORT/VESC_ID".to_owned())?;
        if server.is_empty() || vesc_id.is_empty() {
            return Err("hub:// target must be hub://HOST:PORT/VESC_ID".to_owned());
        }
        return Ok(TargetKind::Hub {
            server: server.to_owned(),
            vesc_id: vesc_id.to_owned(),
            password: password.unwrap_or_default().to_owned(),
        });
    }
    if looks_like_serial_path(spec) {
        return Ok(TargetKind::Serial {
            device: spec.to_owned(),
            baud: baud.unwrap_or(115_200),
        });
    }
    let addr = spec
        .parse::<SocketAddr>()
        .map_err(|_| "expected IP:PORT, tcp://HOST:PORT, udp://HOST:PORT, serial://DEVICE, /dev/..., COM*, or hub://HOST:PORT/ID".to_owned())?;
    Ok(TargetKind::Tcp(addr))
}

fn looks_like_serial_path(spec: &str) -> bool {
    spec.starts_with('/')
        || spec.starts_with(r"\\.\")
        || spec
            .get(..3)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case("com"))
            && spec[3..].chars().all(|ch| ch.is_ascii_digit())
            && spec.len() > 3
}

fn resolve_socket_addr(host_port: &str) -> Result<SocketAddr, String> {
    if let Ok(addr) = host_port.parse::<SocketAddr>() {
        return Ok(addr);
    }
    host_port
        .to_socket_addrs()
        .map_err(|err| format!("could not resolve {host_port:?}: {err}"))?
        .next()
        .ok_or_else(|| format!("could not resolve {host_port:?}"))
}

impl CliTarget {
    pub(crate) fn query(&self, command: ReadCommand) -> io::Result<Vec<u8>> {
        match &self.kind {
            TargetKind::Tcp(addr) => query_tcp(*addr, command, self.can_id),
            TargetKind::Udp(addr) => query_udp(*addr, command, self.can_id),
            TargetKind::Serial { device, baud } => {
                query_serial(device, *baud, command, self.can_id)
            }
            TargetKind::Hub {
                server,
                vesc_id,
                password,
            } => query_tcp_hub(server, vesc_id, password, command, self.can_id),
        }
    }

    pub(crate) fn exchange_raw(
        &self,
        payload: &[u8],
        expected_reply_id: Option<u8>,
        timeout_ms: u32,
    ) -> io::Result<Option<Vec<u8>>> {
        match &self.kind {
            TargetKind::Tcp(addr) => exchange_tcp(*addr, payload, expected_reply_id, timeout_ms),
            TargetKind::Udp(addr) => exchange_udp(*addr, payload, expected_reply_id, timeout_ms),
            TargetKind::Serial { device, baud } => {
                exchange_serial(device, *baud, payload, expected_reply_id, timeout_ms)
            }
            TargetKind::Hub {
                server,
                vesc_id,
                password,
            } => exchange_tcp_hub(
                server,
                vesc_id,
                password,
                payload,
                expected_reply_id,
                timeout_ms,
            ),
        }
    }

    pub(crate) fn collect_raw(
        &self,
        payload: &[u8],
        reply_id: u8,
        max_frames: usize,
        timeout_ms: u32,
    ) -> io::Result<Vec<Vec<u8>>> {
        match &self.kind {
            TargetKind::Tcp(addr) => collect_tcp(*addr, payload, reply_id, max_frames, timeout_ms),
            TargetKind::Udp(_) => Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "multi-frame streaming collection requires TCP, Serial, or VESC TCP Hub",
            )),
            TargetKind::Serial { device, baud } => {
                collect_serial(device, *baud, payload, reply_id, max_frames, timeout_ms)
            }
            TargetKind::Hub {
                server,
                vesc_id,
                password,
            } => collect_tcp_hub(
                server, vesc_id, password, payload, reply_id, max_frames, timeout_ms,
            ),
        }
    }
}

#[cfg(any(target_os = "linux", target_os = "windows", target_os = "macos"))]
pub(crate) fn query_serial(
    device: &str,
    baud: u32,
    command: ReadCommand,
    can_id: Option<u8>,
) -> io::Result<Vec<u8>> {
    controller_host::serial::SerialLink::open(device, baud)?.read(command, can_id)
}

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
pub(crate) fn query_serial(_: &str, _: u32, _: ReadCommand, _: Option<u8>) -> io::Result<Vec<u8>> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "native serial requires Linux, macOS or Windows",
    ))
}

#[cfg(any(target_os = "linux", target_os = "windows", target_os = "macos"))]
fn exchange_serial(
    device: &str,
    baud: u32,
    payload: &[u8],
    expected_reply_id: Option<u8>,
    timeout_ms: u32,
) -> io::Result<Option<Vec<u8>>> {
    controller_host::serial::SerialLink::open(device, baud)?.exchange_raw(
        payload,
        expected_reply_id,
        timeout_ms,
    )
}

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
fn exchange_serial(
    _: &str,
    _: u32,
    _: &[u8],
    _: Option<u8>,
    _: u32,
) -> io::Result<Option<Vec<u8>>> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "native serial requires Linux, macOS or Windows",
    ))
}

#[cfg(any(target_os = "linux", target_os = "windows", target_os = "macos"))]
fn collect_serial(
    device: &str,
    baud: u32,
    payload: &[u8],
    reply_id: u8,
    max_frames: usize,
    timeout_ms: u32,
) -> io::Result<Vec<Vec<u8>>> {
    controller_host::serial::SerialLink::open(device, baud)?
        .collect_frames(payload, reply_id, max_frames, timeout_ms)
}

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
fn collect_serial(_: &str, _: u32, _: &[u8], _: u8, _: usize, _: u32) -> io::Result<Vec<Vec<u8>>> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "native serial requires Linux, macOS or Windows",
    ))
}
