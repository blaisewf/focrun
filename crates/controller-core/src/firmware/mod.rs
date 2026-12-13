// SPDX-License-Identifier: GPL-3.0-or-later

//! Firmware file inspection and application staging formats.

mod hex;
mod packed;
mod transfer;

pub use hex::{HexImage, HexSegment};
pub use packed::{
    ApplicationEncoding, StagedApplication, STAGING_CHUNK_SIZE, STAGING_HEADER_BYTES,
};
use thiserror::Error;
pub use transfer::{
    FirmwareTransfer, FirmwareTransferMode, TransferError, TransferState, BOOTLOADER_FLASH_OFFSET,
    ERASE_APPLICATION, ERASE_APPLICATION_ALL_CAN, ERASE_BOOTLOADER, ERASE_BOOTLOADER_ALL_CAN,
    REBOOT_ALL_CAN, REBOOT_TO_BOOTLOADER, WRITE_APPLICATION, WRITE_APPLICATION_ALL_CAN,
};

pub const MAX_IMAGE_BYTES: usize = 8_000_000;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum FirmwareError {
    #[error("firmware image contains no data")]
    Empty,
    #[error("a firmware transfer requires a single controller address")]
    BroadcastTarget,
    #[error("firmware size or address span exceeds {0} bytes")]
    TooLarge(usize),
    #[error("Intel HEX line {line}: {reason}")]
    Hex { line: usize, reason: &'static str },
    #[error("Intel HEX file has no EOF record")]
    NoEof,
    #[error("Intel HEX contains overlapping records at address {0:08x}")]
    Overlap(u32),
    #[error("invalid staged firmware header")]
    Header,
    #[error("staged firmware CRC is {actual:04x}, expected {expected:04x}")]
    Checksum { expected: u16, actual: u16 },
    #[error("invalid Heatshrink stream")]
    Compression,
}
