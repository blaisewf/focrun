// SPDX-License-Identifier: GPL-3.0-or-later

use std::io;

use controller_core::read_command::ReadCommand;
use serialport::{ClearBuffer, SerialPort, SerialPortType};

use super::{exchange, validate_node, REQUEST_TIMEOUT};

pub fn ports() -> io::Result<Vec<(String, Option<String>)>> {
    let mut ports: Vec<_> = serialport::available_ports()
        .map_err(io::Error::from)?
        .into_iter()
        .map(|port| {
            let label = match port.port_type {
                SerialPortType::UsbPort(info) => info.product.or(info.manufacturer),
                _ => None,
            };
            (port.port_name, label)
        })
        .collect();
    ports.sort_by(|left, right| left.0.cmp(&right.0));
    Ok(ports)
}

/// A serial query sequence owns a single port. Once a transport error occurs,
/// the caller must open the port again before retrying.
pub struct SerialLink {
    port: Option<Box<dyn SerialPort>>,
}

impl SerialLink {
    pub fn open(path: &str, baud_rate: u32) -> io::Result<Self> {
        let port = serialport::new(path, baud_rate)
            .timeout(REQUEST_TIMEOUT)
            .open()?;
        port.clear(ClearBuffer::Input)?;
        Ok(Self { port: Some(port) })
    }

    pub fn read(&mut self, command: ReadCommand, can_id: Option<u8>) -> io::Result<Vec<u8>> {
        validate_node(can_id)?;
        let port = self.port.as_mut().ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::NotConnected,
                "reopen the serial port before retrying",
            )
        })?;
        port.set_timeout(REQUEST_TIMEOUT)?;
        let result = exchange(port, command, can_id, |port, timeout| {
            port.set_timeout(timeout).map_err(Into::into)
        });
        if result.is_err() {
            self.port = None;
        }
        result
    }
}
