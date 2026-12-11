// SPDX-License-Identifier: GPL-3.0-or-later
// Packet behavior based on VESC Tool packet.cpp, copyright 2016–2019 Benjamin Vedder.

//! Framed protocol used by the host over serial, BLE and network streams.

use std::fmt;

pub const MAX_PAYLOAD: usize = 10_000;

const SHORT_HEADER: u8 = 2;
const LONG_HEADER: u8 = 3;
const EXTENDED_HEADER: u8 = 4;
const STOP: u8 = 3;
const TRAILER_LEN: usize = 3;
const MAX_FRAME: usize = MAX_PAYLOAD + LONG_HEADER as usize + TRAILER_LEN;

const CRC_TABLES: [[u16; 256]; 4] = crc_tables();

const fn crc_tables() -> [[u16; 256]; 4] {
    let mut tables = [[0; 256]; 4];
    let mut index = 0;
    while index < tables[0].len() {
        let mut crc = (index as u16) << 8;
        let mut bit = 0;
        while bit < 8 {
            crc = if crc & 0x8000 != 0 {
                (crc << 1) ^ 0x1021
            } else {
                crc << 1
            };
            bit += 1;
        }
        tables[0][index] = crc;
        index += 1;
    }
    let mut position = 1;
    while position < tables.len() {
        index = 0;
        while index < tables[position].len() {
            let crc = tables[position - 1][index];
            tables[position][index] = tables[0][(crc >> 8) as usize] ^ (crc << 8);
            index += 1;
        }
        position += 1;
    }
    tables
}

/// CRC-16/XMODEM calculated over the payload only.
pub fn crc16(payload: &[u8]) -> u16 {
    let (blocks, tail) = payload.as_chunks::<4>();
    let mut crc = 0u16;
    // CRC is linear. Each table includes the effect of the zero bytes after
    // its position in the block, so the four lookups are independent.
    for &[first, second, third, fourth] in blocks {
        let [high, low] = crc.to_be_bytes();
        crc = CRC_TABLES[3][usize::from(first ^ high)]
            ^ CRC_TABLES[2][usize::from(second ^ low)]
            ^ CRC_TABLES[1][usize::from(third)]
            ^ CRC_TABLES[0][usize::from(fourth)];
    }
    tail.iter().fold(crc, |crc, &byte| {
        CRC_TABLES[0][usize::from(((crc >> 8) as u8) ^ byte)] ^ (crc << 8)
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InvalidLength(pub usize);

impl fmt::Display for InvalidLength {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            formatter,
            "payload length {} outside 1..={MAX_PAYLOAD}",
            self.0
        )
    }
}

impl std::error::Error for InvalidLength {}

pub fn encode(payload: &[u8]) -> Result<Vec<u8>, InvalidLength> {
    if !(1..=MAX_PAYLOAD).contains(&payload.len()) {
        return Err(InvalidLength(payload.len()));
    }

    let len = payload.len() as u16;
    let mut frame = Vec::with_capacity(payload.len() + usize::from(LONG_HEADER) + TRAILER_LEN);
    if len <= u8::MAX.into() {
        frame.extend([SHORT_HEADER, len as u8]);
    } else {
        frame.push(LONG_HEADER);
        frame.extend(len.to_be_bytes());
    }
    frame.extend_from_slice(payload);
    frame.extend(crc16(payload).to_be_bytes());
    frame.push(STOP);
    Ok(frame)
}

/// Accepts arbitrary stream chunks and calls the receiver once per valid frame.
/// Memory used for pending input is bounded independently of chunk length.
#[derive(Debug, Default)]
pub struct Decoder {
    pending: Vec<u8>,
    required: usize,
}

impl Decoder {
    /// Clear incomplete data when a link is closed or reset.
    pub fn reset(&mut self) {
        self.pending.clear();
        self.required = 0;
    }

    pub fn push(&mut self, mut bytes: &[u8], mut receive: impl FnMut(&[u8])) {
        if !self.pending.is_empty() {
            let needed = self.required - self.pending.len();
            let take = bytes.len().min(needed);
            self.pending.extend_from_slice(&bytes[..take]);
            bytes = &bytes[take..];
            while self.pending.len() >= self.required {
                let (consumed, required) = scan(&self.pending, &mut receive);
                self.pending.drain(..consumed);
                self.required = required;
                if self.pending.is_empty() || bytes.is_empty() {
                    break;
                }
                let take = bytes.len().min(required - self.pending.len());
                self.pending.extend_from_slice(&bytes[..take]);
                bytes = &bytes[take..];
            }
        }

        if self.pending.is_empty() && !bytes.is_empty() {
            let (consumed, required) = scan(bytes, &mut receive);
            self.pending.extend_from_slice(&bytes[consumed..]);
            self.required = required;
        }
    }
}

/// Return bytes consumed and the size required for the incomplete candidate.
fn scan(bytes: &[u8], receive: &mut impl FnMut(&[u8])) -> (usize, usize) {
    let mut offset = 0;
    while let Some(&start) = bytes.get(offset) {
        let header_len = usize::from(start);
        if !matches!(start, SHORT_HEADER | LONG_HEADER | EXTENDED_HEADER) {
            offset += 1;
            continue;
        }

        let candidate = &bytes[offset..];
        if candidate.len() < header_len {
            return (offset, header_len);
        }

        let payload_len = match start {
            SHORT_HEADER => usize::from(candidate[1]),
            LONG_HEADER => usize::from(u16::from_be_bytes([candidate[1], candidate[2]])),
            // Every valid 24-bit length exceeds the Tool's payload limit.
            _ => 0,
        };
        let size = header_len + payload_len + TRAILER_LEN;
        if payload_len == 0 || size > MAX_FRAME || (start == LONG_HEADER && payload_len < 255) {
            offset += 1;
            continue;
        }
        if candidate.len() < size {
            return (offset, size);
        }

        let payload_end = header_len + payload_len;
        let payload = &candidate[header_len..payload_end];
        let expected = u16::from_be_bytes([candidate[payload_end], candidate[payload_end + 1]]);
        if candidate[size - 1] == STOP && crc16(payload) == expected {
            receive(payload);
            offset += size;
        } else {
            offset += 1;
        }
    }
    (offset, 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_crc_and_version_query() {
        assert_eq!(crc16(b"123456789"), 0x31c3);
        assert_eq!(encode(&[0]).unwrap(), [2, 1, 0, 0, 0, 3]);
    }

    #[test]
    fn partial_frames_resume_or_reset() {
        let frame = encode(&[13, 9]).unwrap();
        let mut decoder = Decoder::default();
        let mut received = Vec::new();
        decoder.push(&frame[..3], |_| panic!("incomplete frame"));
        decoder.reset();
        for chunk in frame.chunks(1) {
            decoder.push(chunk, |bytes| received.push(bytes.to_vec()));
        }
        assert_eq!(received, [vec![13, 9]]);
    }

    #[test]
    fn limits_and_multiple_frames() {
        assert_eq!(encode(&[]), Err(InvalidLength(0)));
        assert_eq!(
            encode(&[0; MAX_PAYLOAD + 1]),
            Err(InvalidLength(MAX_PAYLOAD + 1))
        );
        let first = vec![0x40; 255];
        let second = vec![0x50; MAX_PAYLOAD];
        let mut wire = encode(&first).unwrap();
        wire.extend(encode(&second).unwrap());
        let mut out = Vec::new();
        Decoder::default().push(&wire, |frame| out.push(frame.to_vec()));
        assert_eq!(out, [first, second]);
    }
}
