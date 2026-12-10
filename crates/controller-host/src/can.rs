// SPDX-License-Identifier: GPL-3.0-or-later

use std::io;
use std::time::Instant;

use controller_core::can::{fragment, CanAssembler, CanData, CanMode, DEFAULT_HOST_NODE};
use controller_core::read_command::ReadCommand;
use socketcan::{CanFrame, CanSocket, EmbeddedFrame, ExtendedId, Id, Socket};

use super::{timeout, validate_command, REQUEST_TIMEOUT};

pub fn query_socketcan(interface: &str, target: u8, command: ReadCommand) -> io::Result<Vec<u8>> {
    if target >= DEFAULT_HOST_NODE {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "direct CAN node must be between 0 and 253",
        ));
    }
    validate_command(&command)?;
    let socket = CanSocket::open(interface)?;
    socket.set_write_timeout(REQUEST_TIMEOUT)?;
    let frames = fragment(
        target,
        DEFAULT_HOST_NODE,
        CanMode::Process,
        &command.request(None),
    )
    .map_err(io::Error::other)?;
    for data in frames {
        let id = ExtendedId::new(data.id).expect("codec emits extended IDs");
        let frame = CanFrame::new(id, data.payload()).expect("codec emits Classic CAN frames");
        socket.write_frame(&frame)?;
    }
    let deadline = Instant::now() + std::time::Duration::from_millis(command.timeout_ms().into());
    let mut assembler = CanAssembler::new(DEFAULT_HOST_NODE);
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(timeout());
        }
        let frame = socket.read_frame_timeout(remaining)?;
        if let CanFrame::Data(frame) = frame {
            if let Id::Extended(id) = frame.id() {
                let data = CanData::from_extended(id.as_raw(), frame.data())
                    .expect("socket received a Classic CAN frame");
                if let Ok(Some(packet)) = assembler.push(&data) {
                    if packet.sender == target
                        && packet.mode == CanMode::Reply
                        && command.reply_body(&packet.payload).is_some()
                    {
                        return Ok(packet.payload);
                    }
                }
            }
        }
    }
}
