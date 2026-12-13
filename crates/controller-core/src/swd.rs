// SPDX-License-Identifier: GPL-3.0-or-later
// Wire formats match VESC firmware comm/commands.c (4f42b961) Black Magic SWD programmer.
// Copyright Benjamin Vedder and contributors.

use serde::{Deserialize, Serialize};

use crate::version::FORWARD_CAN_COMMAND;

pub const BM_CONNECT: u8 = 66;
pub const BM_ERASE_FLASH_ALL: u8 = 67;
pub const BM_WRITE_FLASH: u8 = 68;
pub const BM_REBOOT: u8 = 69;
pub const BM_DISCONNECT: u8 = 70;
pub const BM_MAP_PINS_DEFAULT: u8 = 71;
pub const BM_MAP_PINS_NRF5X: u8 = 72;
pub const BM_MEM_READ: u8 = 80;
pub const BM_HALT_REQ: u8 = 116;
pub const BM_MEM_WRITE: u8 = 125;

pub const SWD_CHUNK_SIZE: usize = 384;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum SwdError {
    #[error("unexpected SWD reply command")]
    WrongCommand,
    #[error("truncated SWD reply")]
    Truncated,
    #[error("SWD chunk size exceeds {SWD_CHUNK_SIZE} bytes")]
    ChunkTooLarge,
    #[error("SWD target returned error code {0}")]
    TargetError(i16),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SwdAction {
    Connect,
    EraseAll,
    Reboot,
    Disconnect,
    Halt,
    MapPinsDefault,
    MapPinsNrf5x,
}

impl SwdAction {
    pub fn command_id(self) -> u8 {
        match self {
            Self::Connect => BM_CONNECT,
            Self::EraseAll => BM_ERASE_FLASH_ALL,
            Self::Reboot => BM_REBOOT,
            Self::Disconnect => BM_DISCONNECT,
            Self::Halt => BM_HALT_REQ,
            Self::MapPinsDefault => BM_MAP_PINS_DEFAULT,
            Self::MapPinsNrf5x => BM_MAP_PINS_NRF5X,
        }
    }

    pub fn expects_status_code(self) -> bool {
        !matches!(self, Self::Disconnect | Self::Halt)
    }
}

pub fn encode_swd_action(action: SwdAction, can_id: Option<u8>) -> Vec<u8> {
    prefix_can(can_id, action.command_id())
}

pub fn encode_swd_write_flash(
    address: u32,
    data: &[u8],
    can_id: Option<u8>,
) -> Result<Vec<u8>, SwdError> {
    if data.is_empty() || data.len() > SWD_CHUNK_SIZE {
        return Err(SwdError::ChunkTooLarge);
    }
    let mut bytes = prefix_can(can_id, BM_WRITE_FLASH);
    bytes.extend(address.to_be_bytes());
    bytes.extend_from_slice(data);
    Ok(bytes)
}

pub fn encode_swd_mem_read(
    address: u32,
    length: u16,
    can_id: Option<u8>,
) -> Result<Vec<u8>, SwdError> {
    if length == 0 || usize::from(length) > SWD_CHUNK_SIZE {
        return Err(SwdError::ChunkTooLarge);
    }
    let mut bytes = prefix_can(can_id, BM_MEM_READ);
    bytes.extend(address.to_be_bytes());
    bytes.extend(length.to_be_bytes());
    Ok(bytes)
}

pub fn encode_swd_mem_write(
    address: u32,
    data: &[u8],
    can_id: Option<u8>,
) -> Result<Vec<u8>, SwdError> {
    if data.is_empty() || data.len() > SWD_CHUNK_SIZE {
        return Err(SwdError::ChunkTooLarge);
    }
    let mut bytes = prefix_can(can_id, BM_MEM_WRITE);
    bytes.extend(address.to_be_bytes());
    bytes.extend_from_slice(data);
    Ok(bytes)
}

pub fn parse_swd_status(expected_cmd: u8, reply: &[u8]) -> Result<i16, SwdError> {
    let rest = reply
        .strip_prefix(&[expected_cmd])
        .ok_or(SwdError::WrongCommand)?;
    if matches!(expected_cmd, BM_DISCONNECT | BM_HALT_REQ) {
        return Ok(1);
    }
    let (chunk, _) = rest.split_first_chunk::<2>().ok_or(SwdError::Truncated)?;
    let code = i16::from_be_bytes(*chunk);
    if code < 0 {
        return Err(SwdError::TargetError(code));
    }
    Ok(code)
}

pub fn parse_swd_mem_read(reply: &[u8]) -> Result<Vec<u8>, SwdError> {
    let rest = reply
        .strip_prefix(&[BM_MEM_READ])
        .ok_or(SwdError::WrongCommand)?;
    // Matches bldc/comm/commands.c (4f42b961): packet_id + int16 status (1 = ok, <0 = error) + data.
    let (status_bytes, data) = rest.split_first_chunk::<2>().ok_or(SwdError::Truncated)?;
    let status = i16::from_be_bytes(*status_bytes);
    if status <= 0 {
        return Err(SwdError::TargetError(status));
    }
    Ok(data.to_vec())
}

fn prefix_can(can_id: Option<u8>, cmd: u8) -> Vec<u8> {
    match can_id {
        None => vec![cmd],
        Some(node) => vec![FORWARD_CAN_COMMAND, node, cmd],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_and_parses_swd_commands() {
        assert_eq!(encode_swd_action(SwdAction::Connect, None), [BM_CONNECT]);
        assert_eq!(
            encode_swd_action(SwdAction::EraseAll, Some(7)),
            [FORWARD_CAN_COMMAND, 7, BM_ERASE_FLASH_ALL]
        );
        let write = encode_swd_write_flash(0x0800_0000, &[0xDE, 0xAD], None).unwrap();
        assert_eq!(write, [BM_WRITE_FLASH, 0x08, 0x00, 0x00, 0x00, 0xDE, 0xAD]);
        assert_eq!(
            parse_swd_status(BM_CONNECT, &[BM_CONNECT, 0, 1]).unwrap(),
            1
        );
        assert_eq!(
            parse_swd_status(BM_ERASE_FLASH_ALL, &[BM_ERASE_FLASH_ALL, 0xFF, 0xFE]),
            Err(SwdError::TargetError(-2))
        );
        assert_eq!(
            parse_swd_status(BM_DISCONNECT, &[BM_DISCONNECT]).unwrap(),
            1
        );
        assert_eq!(
            parse_swd_mem_read(&[BM_MEM_READ, 0x00, 0x01, 0x11, 0x22]).unwrap(),
            [0x11, 0x22]
        );
        assert_eq!(
            parse_swd_mem_read(&[BM_MEM_READ, 0xFF, 0xFF]),
            Err(SwdError::TargetError(-1))
        );
    }
}
