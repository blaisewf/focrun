// SPDX-License-Identifier: GPL-3.0-or-later
// VESC CAN packet layouts based on firmware comm/comm_can.c.

use crate::frame::crc16;

pub const MAX_CAN_PAYLOAD: usize = 512;
pub const DEFAULT_HOST_NODE: u8 = 254;
pub const SCAN_COMMAND: u8 = 62;
pub const CAN_FWD_FRAME_COMMAND: u8 = 85;
const FILL: u32 = 5;
const FILL_LONG: u32 = 6;
const PROCESS: u32 = 7;
const SHORT: u32 = 8;
const STATUS_1: u32 = 9;
const STATUS_2: u32 = 14;
const STATUS_3: u32 = 15;
const STATUS_4: u32 = 16;
const PING: u32 = 17;
const PONG: u32 = 18;
const STATUS_5: u32 = 27;
const STATUS_6: u32 = 58;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CanData {
    pub id: u32,
    data: [u8; 8],
    length: u8,
}

impl CanData {
    pub fn from_extended(id: u32, payload: &[u8]) -> Option<Self> {
        if id > 0x1fff_ffff || payload.len() > 8 {
            return None;
        }
        let mut data = [0; 8];
        data[..payload.len()].copy_from_slice(payload);
        Some(Self {
            id,
            data,
            length: payload.len() as u8,
        })
    }

    pub fn payload(&self) -> &[u8] {
        &self.data[..usize::from(self.length)]
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum CanMode {
    Process = 0,
    Reply = 1,
    WithoutReply = 2,
    ProcessWithLocalResponse = 3,
}

impl CanMode {
    fn from_wire(value: u8) -> Option<Self> {
        match value {
            0 => Some(Self::Process),
            1 => Some(Self::Reply),
            2 => Some(Self::WithoutReply),
            3 => Some(Self::ProcessWithLocalResponse),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CanPacket {
    pub sender: u8,
    pub mode: CanMode,
    pub payload: Vec<u8>,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum CanError {
    #[error("CAN packet length {0} outside 1..={MAX_CAN_PAYLOAD}")]
    Size(usize),
    #[error("invalid CAN packet fragment")]
    Fragment,
    #[error("CAN packet is missing fragments")]
    Incomplete,
    #[error("CAN packet checksum mismatch")]
    Crc,
    #[error("invalid CAN discovery reply")]
    Discovery,
}

/// Decode the node IDs returned by the controller which scanned its bus.
pub fn scan_nodes(reply: &[u8]) -> Result<Vec<u8>, CanError> {
    let nodes = reply
        .strip_prefix(&[SCAN_COMMAND])
        .ok_or(CanError::Discovery)?;
    if nodes.len() > 255 || nodes.contains(&255) {
        return Err(CanError::Discovery);
    }
    let mut nodes = nodes.to_vec();
    nodes.sort_unstable();
    if nodes.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err(CanError::Discovery);
    }
    Ok(nodes)
}

/// Split a controller command or reply for extended-ID Classic CAN.
pub fn fragment(
    target: u8,
    sender: u8,
    mode: CanMode,
    payload: &[u8],
) -> Result<Vec<CanData>, CanError> {
    if !(1..=MAX_CAN_PAYLOAD).contains(&payload.len()) {
        return Err(CanError::Size(payload.len()));
    }
    if payload.len() <= 6 {
        let mut data = [0; 8];
        data[..2].copy_from_slice(&[sender, mode as u8]);
        data[2..2 + payload.len()].copy_from_slice(payload);
        return Ok(vec![frame(target, SHORT, &data[..2 + payload.len()])]);
    }
    let mut frames = Vec::new();
    let mut offset = 0;
    while offset < payload.len() {
        let (kind, header): (u32, &[u8]) = if offset <= 255 {
            (FILL, &[(offset as u8)])
        } else {
            (FILL_LONG, &(offset as u16).to_be_bytes())
        };
        let end = (offset + 8 - header.len()).min(payload.len());
        let mut data = [0; 8];
        data[..header.len()].copy_from_slice(header);
        let len = header.len() + end - offset;
        data[header.len()..len].copy_from_slice(&payload[offset..end]);
        frames.push(frame(target, kind, &data[..len]));
        offset = end;
    }
    let [a, b] = (payload.len() as u16).to_be_bytes();
    let [crc_hi, crc_lo] = crc16(payload).to_be_bytes();
    frames.push(frame(
        target,
        PROCESS,
        &[sender, mode as u8, a, b, crc_hi, crc_lo],
    ));
    Ok(frames)
}

pub fn ping(target: u8, sender: u8) -> CanData {
    frame(target, PING, &[sender])
}

pub fn pong(data: &CanData, receiver: u8) -> Option<(u8, Option<u8>)> {
    if data.id != identifier(receiver, PONG) {
        return None;
    }
    match data.payload() {
        [sender] => Some((*sender, None)),
        [sender, hardware_type, ..] => Some((*sender, Some(*hardware_type))),
        _ => None,
    }
}

fn frame(target: u8, kind: u32, data: &[u8]) -> CanData {
    CanData::from_extended(identifier(target, kind), data)
        .expect("known extended CAN identifier and length")
}

fn identifier(target: u8, kind: u32) -> u32 {
    (kind << 8) | u32::from(target)
}

/// A single in-flight receive buffer for one addressed host node. Fragment
/// frames carry no sender ID. The final frame checks the byte layout
/// through its offset coverage and CRC before a sender is associated with it.
pub struct CanAssembler {
    receiver: u8,
    bytes: [u8; MAX_CAN_PAYLOAD],
    received: [bool; MAX_CAN_PAYLOAD],
}

impl CanAssembler {
    pub fn new(receiver: u8) -> Self {
        Self {
            receiver,
            bytes: [0; MAX_CAN_PAYLOAD],
            received: [false; MAX_CAN_PAYLOAD],
        }
    }

    pub fn push(&mut self, data: &CanData) -> Result<Option<CanPacket>, CanError> {
        if data.id as u8 != self.receiver {
            return Ok(None);
        }
        match (data.id >> 8, data.payload()) {
            (SHORT, [sender, mode, body @ ..]) if !body.is_empty() => {
                let mode = CanMode::from_wire(*mode).ok_or(CanError::Fragment)?;
                Ok(Some(CanPacket {
                    sender: *sender,
                    mode,
                    payload: body.to_vec(),
                }))
            }
            (FILL, [offset, bytes @ ..]) if !bytes.is_empty() => {
                self.fill(usize::from(*offset), bytes)
            }
            (FILL_LONG, [hi, lo, bytes @ ..]) if !bytes.is_empty() => {
                self.fill(usize::from(u16::from_be_bytes([*hi, *lo])), bytes)
            }
            (PROCESS, body) => {
                let result = self.finish(body);
                self.received.fill(false);
                result.map(Some)
            }
            (SHORT | FILL | FILL_LONG, _) => Err(CanError::Fragment),
            _ => Ok(None),
        }
    }

    fn fill(&mut self, start: usize, bytes: &[u8]) -> Result<Option<CanPacket>, CanError> {
        let end = start + bytes.len();
        if end > MAX_CAN_PAYLOAD {
            return Err(CanError::Fragment);
        }
        self.bytes[start..end].copy_from_slice(bytes);
        self.received[start..end].fill(true);
        Ok(None)
    }

    fn finish(&mut self, body: &[u8]) -> Result<CanPacket, CanError> {
        let [sender, mode, a, b, crc_hi, crc_lo] = *body else {
            return Err(CanError::Fragment);
        };
        let length = usize::from(u16::from_be_bytes([a, b]));
        if !(7..=MAX_CAN_PAYLOAD).contains(&length) {
            return Err(CanError::Size(length));
        }
        if !self.received[..length].iter().all(|filled| *filled) {
            return Err(CanError::Incomplete);
        }
        let payload = &self.bytes[..length];
        if crc16(payload) != u16::from_be_bytes([crc_hi, crc_lo]) {
            return Err(CanError::Crc);
        }
        let mode = CanMode::from_wire(mode).ok_or(CanError::Fragment)?;
        Ok(CanPacket {
            sender,
            mode,
            payload: payload.to_vec(),
        })
    }
}

/// Decoded VESC extended CAN status frame (`CAN_PACKET_STATUS` through `STATUS_6`).
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum VescCanStatus {
    Status1 {
        node: u8,
        erpm: i32,
        current_a: f64,
        duty_ratio: f64,
    },
    Status2 {
        node: u8,
        amp_hours: f64,
        amp_hours_charged: f64,
    },
    Status3 {
        node: u8,
        watt_hours: f64,
        watt_hours_charged: f64,
    },
    Status4 {
        node: u8,
        fet_temperature_c: f64,
        motor_temperature_c: f64,
        input_current_a: f64,
        pid_position_deg: f64,
    },
    Status5 {
        node: u8,
        tachometer: i32,
        input_voltage_v: f64,
    },
    Status6 {
        node: u8,
        adc_1_v: f64,
        adc_2_v: f64,
        adc_3_v: f64,
        ppm: f64,
    },
}

/// Decode a VESC extended CAN status message matching firmware `comm/comm_can.c`.
pub fn decode_vesc_status(id: u32, extended: bool, data: &[u8]) -> Option<VescCanStatus> {
    if !extended {
        return None;
    }
    let node = (id & 0xff) as u8;
    let packet_type = id >> 8;
    match packet_type {
        STATUS_1 if data.len() >= 8 => Some(VescCanStatus::Status1 {
            node,
            erpm: i32::from_be_bytes([data[0], data[1], data[2], data[3]]),
            current_a: f64::from(i16::from_be_bytes([data[4], data[5]])) / 10.0,
            duty_ratio: f64::from(i16::from_be_bytes([data[6], data[7]])) / 1000.0,
        }),
        STATUS_2 if data.len() >= 8 => Some(VescCanStatus::Status2 {
            node,
            amp_hours: f64::from(i32::from_be_bytes([data[0], data[1], data[2], data[3]])) / 1e4,
            amp_hours_charged: f64::from(i32::from_be_bytes([data[4], data[5], data[6], data[7]]))
                / 1e4,
        }),
        STATUS_3 if data.len() >= 8 => Some(VescCanStatus::Status3 {
            node,
            watt_hours: f64::from(i32::from_be_bytes([data[0], data[1], data[2], data[3]])) / 1e4,
            watt_hours_charged: f64::from(i32::from_be_bytes([data[4], data[5], data[6], data[7]]))
                / 1e4,
        }),
        STATUS_4 if data.len() >= 8 => Some(VescCanStatus::Status4 {
            node,
            fet_temperature_c: f64::from(i16::from_be_bytes([data[0], data[1]])) / 10.0,
            motor_temperature_c: f64::from(i16::from_be_bytes([data[2], data[3]])) / 10.0,
            input_current_a: f64::from(i16::from_be_bytes([data[4], data[5]])) / 10.0,
            pid_position_deg: f64::from(i16::from_be_bytes([data[6], data[7]])) / 50.0,
        }),
        STATUS_5 if data.len() >= 6 => Some(VescCanStatus::Status5 {
            node,
            tachometer: i32::from_be_bytes([data[0], data[1], data[2], data[3]]),
            input_voltage_v: f64::from(i16::from_be_bytes([data[4], data[5]])) / 10.0,
        }),
        STATUS_6 if data.len() >= 8 => Some(VescCanStatus::Status6 {
            node,
            adc_1_v: f64::from(i16::from_be_bytes([data[0], data[1]])) / 1e3,
            adc_2_v: f64::from(i16::from_be_bytes([data[2], data[3]])) / 1e3,
            adc_3_v: f64::from(i16::from_be_bytes([data[4], data[5]])) / 1e3,
            ppm: f64::from(i16::from_be_bytes([data[6], data[7]])) / 1e3,
        }),
        _ => None,
    }
}

/// Encode `COMM_CAN_FWD_FRAME` (85) to transmit a raw CAN frame via an attached controller.
pub fn encode_can_fwd_frame(id: u32, extended: bool, data: &[u8]) -> Result<Vec<u8>, CanError> {
    if data.len() > 8 || (!extended && id > 0x7ff) || (extended && id > 0x1fff_ffff) {
        return Err(CanError::Fragment);
    }
    let mut bytes = Vec::with_capacity(6 + data.len());
    bytes.push(CAN_FWD_FRAME_COMMAND);
    bytes.extend(id.to_be_bytes());
    bytes.push(u8::from(extended));
    bytes.extend_from_slice(data);
    Ok(bytes)
}

/// Decode a `COMM_CAN_FWD_FRAME` (85) reply carrying a received CAN frame.
pub fn decode_can_fwd_frame(payload: &[u8]) -> Option<(u32, bool, Vec<u8>)> {
    let body = payload.strip_prefix(&[CAN_FWD_FRAME_COMMAND])?;
    let (id_bytes, rest) = body.split_first_chunk::<4>()?;
    let (&ext_byte, data) = rest.split_first()?;
    if data.len() > 8 {
        return None;
    }
    Some((u32::from_be_bytes(*id_bytes), ext_byte != 0, data.to_vec()))
}
