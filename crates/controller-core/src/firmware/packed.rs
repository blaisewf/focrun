// SPDX-License-Identifier: GPL-3.0-or-later
// Staging envelope based on VESC Tool's fwUpload and packFirmware.

use heatshrink::{decoder::HeatshrinkDecoder, encoder::HeatshrinkEncoder, Finish, Poll, SinkError};
use serde::Serialize;

use super::{FirmwareError, MAX_IMAGE_BYTES};
use crate::frame::crc16;

pub const STAGING_HEADER_BYTES: usize = 6;
const MAX_STM32_STAGED_BYTES: usize = 393_208;
const ESP_IMAGE_THRESHOLD: usize = 700_000;
pub const STAGING_CHUNK_SIZE: usize = 384;
const COMPRESSED_MARKER: u8 = 0xcc;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ApplicationEncoding {
    Raw,
    Heatshrink,
}

#[derive(Debug, PartialEq, Eq)]
pub struct StagedApplication {
    encoding: ApplicationEncoding,
    payload: Vec<u8>,
}

impl StagedApplication {
    pub fn pack(image: &[u8]) -> Result<Self, FirmwareError> {
        if image.is_empty() {
            return Err(FirmwareError::Empty);
        }
        if image.len() > MAX_IMAGE_BYTES {
            return Err(FirmwareError::TooLarge(MAX_IMAGE_BYTES));
        }
        if image.len() > MAX_STM32_STAGED_BYTES && image.len() < ESP_IMAGE_THRESHOLD {
            return Ok(Self {
                encoding: ApplicationEncoding::Heatshrink,
                payload: encode_heatshrink(image)?,
            });
        }
        Ok(Self {
            encoding: ApplicationEncoding::Raw,
            payload: image.to_vec(),
        })
    }

    pub fn parse(bytes: &[u8]) -> Result<Self, FirmwareError> {
        let (header, payload) = bytes
            .split_first_chunk::<STAGING_HEADER_BYTES>()
            .ok_or(FirmwareError::Header)?;
        let [format, hi, mid, lo, crc_hi, crc_lo] = *header;
        let length = u32::from_be_bytes([0, hi, mid, lo]) as usize;
        if length == 0 || payload.len() != length {
            return Err(FirmwareError::Header);
        }
        let encoding = match format {
            0 => ApplicationEncoding::Raw,
            COMPRESSED_MARKER => ApplicationEncoding::Heatshrink,
            _ => return Err(FirmwareError::Header),
        };
        let limit = match encoding {
            ApplicationEncoding::Heatshrink => MAX_STM32_STAGED_BYTES,
            ApplicationEncoding::Raw => MAX_IMAGE_BYTES,
        };
        if length > limit {
            return Err(FirmwareError::TooLarge(limit));
        }
        let expected = u16::from_be_bytes([crc_hi, crc_lo]);
        let actual = crc16(payload);
        if expected != actual {
            return Err(FirmwareError::Checksum { expected, actual });
        }
        Ok(Self {
            encoding,
            payload: payload.to_vec(),
        })
    }

    pub fn encoding(&self) -> ApplicationEncoding {
        self.encoding
    }
    pub fn payload_len(&self) -> usize {
        self.payload.len()
    }
    pub fn checksum(&self) -> u16 {
        crc16(&self.payload)
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        let mut envelope = Vec::with_capacity(self.payload.len() + STAGING_HEADER_BYTES);
        let mut len = (self.payload.len() as u32).to_be_bytes();
        if self.encoding == ApplicationEncoding::Heatshrink {
            len[0] = COMPRESSED_MARKER;
        }
        envelope.extend(len);
        envelope.extend(crc16(&self.payload).to_be_bytes());
        envelope.extend_from_slice(&self.payload);
        envelope
    }

    pub fn unpack(&self) -> Result<Vec<u8>, FirmwareError> {
        match self.encoding {
            ApplicationEncoding::Raw => Ok(self.payload.clone()),
            ApplicationEncoding::Heatshrink => decode_heatshrink(&self.payload),
        }
    }
}

fn encode_heatshrink(bytes: &[u8]) -> Result<Vec<u8>, FirmwareError> {
    let mut encoder = Box::<HeatshrinkEncoder<13, 5, 16_384>>::default();
    let mut offset = 0;
    let mut output = Vec::new();
    let mut chunk = [0; 4096];
    loop {
        if offset < bytes.len() {
            match encoder.sink(&bytes[offset..]) {
                Ok(count) => offset += count,
                Err(SinkError::Full) => (),
                Err(SinkError::Misuse) => return Err(FirmwareError::Compression),
            }
        }
        if offset == bytes.len() && encoder.finish() == Finish::Done {
            return Ok(output);
        }
        let size = match encoder
            .poll(&mut chunk)
            .map_err(|_| FirmwareError::Compression)?
        {
            Poll::Empty(size) | Poll::More(size) => size,
        };
        if output.len() + size > MAX_STM32_STAGED_BYTES {
            return Err(FirmwareError::TooLarge(MAX_STM32_STAGED_BYTES));
        }
        output.extend_from_slice(&chunk[..size]);
    }
}

fn decode_heatshrink(bytes: &[u8]) -> Result<Vec<u8>, FirmwareError> {
    let mut decoder = Box::<HeatshrinkDecoder<13, 5, 32, 8192>>::default();
    let mut offset = 0;
    let mut output = Vec::new();
    let mut chunk = [0; 4096];
    loop {
        if offset < bytes.len() {
            match decoder.sink(&bytes[offset..]) {
                Ok(count) => offset += count,
                Err(SinkError::Full) => (),
                Err(SinkError::Misuse) => return Err(FirmwareError::Compression),
            }
        }
        let status = decoder
            .poll(&mut chunk)
            .map_err(|_| FirmwareError::Compression)?;
        match status {
            Poll::Empty(size) | Poll::More(size) => {
                if output.len() + size > MAX_IMAGE_BYTES {
                    return Err(FirmwareError::TooLarge(MAX_IMAGE_BYTES));
                }
                output.extend_from_slice(&chunk[..size]);
            }
        }
        if offset == bytes.len() && matches!(status, Poll::Empty(_)) {
            if decoder.finish() == Finish::Done {
                break;
            }
            return Err(FirmwareError::Compression);
        }
    }
    if output.is_empty() {
        return Err(FirmwareError::Compression);
    }
    Ok(output)
}
