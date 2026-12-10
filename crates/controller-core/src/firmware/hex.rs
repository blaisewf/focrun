// SPDX-License-Identifier: GPL-3.0-or-later
// Intel HEX behavior checked against VESC Tool's hexfile.cpp.

use serde::Serialize;

use super::{FirmwareError, MAX_IMAGE_BYTES};

#[derive(Debug, PartialEq, Eq)]
pub struct HexImage {
    segments: Vec<HexSegment>,
    pub start_linear: Option<u32>,
    pub start_segment: Option<[u16; 2]>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct HexSegment {
    pub address: u32,
    pub data: Vec<u8>,
}

impl HexImage {
    pub fn parse(text: &str) -> Result<Self, FirmwareError> {
        let mut segments = Vec::new();
        let mut base = 0u32;
        let mut bytes = 0;
        let mut eof = false;
        let mut start_linear = None;
        let mut start_segment = None;
        for (index, line) in text.lines().enumerate() {
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            let error = |reason| FirmwareError::Hex {
                line: index + 1,
                reason,
            };
            if eof {
                return Err(error("data after EOF"));
            }
            let record = parse_record(line).map_err(error)?;
            let address = u16::from_be_bytes([record[1], record[2]]);
            let data = &record[4..record.len() - 1];
            match (record[3], address, data) {
                (0, _, data) if !data.is_empty() => {
                    let absolute = base
                        .checked_add(u32::from(address))
                        .ok_or_else(|| error("address overflow"))?;
                    if u64::from(absolute) + data.len() as u64 > u64::from(u32::MAX) + 1 {
                        return Err(error("address overflow"));
                    }
                    bytes += data.len();
                    if bytes > MAX_IMAGE_BYTES {
                        return Err(FirmwareError::TooLarge(MAX_IMAGE_BYTES));
                    }
                    // Merge contiguous records early so normal compiled images
                    // allocate a few segments instead of one allocation per line.
                    let last: Option<&mut HexSegment> = segments.last_mut();
                    if let Some(last) = last.filter(|last| {
                        u64::from(last.address) + last.data.len() as u64 == u64::from(absolute)
                    }) {
                        last.data.extend_from_slice(data);
                    } else {
                        segments.push(HexSegment {
                            address: absolute,
                            data: data.to_vec(),
                        });
                    }
                }
                (0, _, []) => {}
                (1, 0, []) => eof = true,
                (2, 0, [a, b]) => base = u32::from(u16::from_be_bytes([*a, *b])) << 4,
                (3, 0, [a, b, c, d]) => {
                    if start_segment
                        .replace([u16::from_be_bytes([*a, *b]), u16::from_be_bytes([*c, *d])])
                        .is_some()
                    {
                        return Err(error("multiple segmented start addresses"));
                    }
                }
                (4, 0, [a, b]) => base = u32::from(u16::from_be_bytes([*a, *b])) << 16,
                (5, 0, [a, b, c, d]) => {
                    if start_linear
                        .replace(u32::from_be_bytes([*a, *b, *c, *d]))
                        .is_some()
                    {
                        return Err(error("multiple linear start addresses"));
                    }
                }
                _ => return Err(error("unknown record type or invalid address/length")),
            }
        }
        if !eof {
            return Err(FirmwareError::NoEof);
        }
        if segments.is_empty() {
            return Err(FirmwareError::Empty);
        }
        segments.sort_by_key(|segment| segment.address);
        let mut combined: Vec<HexSegment> = Vec::new();
        for segment in segments {
            if let Some(last) = combined.last_mut() {
                let end = u64::from(last.address) + last.data.len() as u64;
                let start = u64::from(segment.address);
                if start < end {
                    return Err(FirmwareError::Overlap(segment.address));
                }
                if start == end {
                    last.data.extend(segment.data);
                    continue;
                }
            }
            combined.push(segment);
        }
        Ok(Self {
            segments: combined,
            start_linear,
            start_segment,
        })
    }

    pub fn segments(&self) -> &[HexSegment] {
        &self.segments
    }

    /// Assemble the same address span used by the legacy tool, filling address
    /// gaps with erased flash bytes. The base is returned for target checks.
    pub fn flatten(&self) -> Result<(u32, Vec<u8>), FirmwareError> {
        let Some(first) = self.segments.first() else {
            return Err(FirmwareError::Empty);
        };
        let last = self.segments.last().expect("nonempty segments");
        let span = u64::from(last.address - first.address) + last.data.len() as u64;
        if span > MAX_IMAGE_BYTES as u64 {
            return Err(FirmwareError::TooLarge(MAX_IMAGE_BYTES));
        }
        let mut image = vec![0xff; span as usize];
        for segment in &self.segments {
            let offset = (segment.address - first.address) as usize;
            image[offset..offset + segment.data.len()].copy_from_slice(&segment.data);
        }
        Ok((first.address, image))
    }
}

fn parse_record(line: &str) -> Result<Vec<u8>, &'static str> {
    let line = line.strip_prefix(':').ok_or("missing record prefix")?;
    let (pairs, remainder) = line.as_bytes().as_chunks::<2>();
    if !remainder.is_empty() || !(5..=260).contains(&pairs.len()) {
        return Err("invalid record length");
    }
    let record = pairs
        .iter()
        .map(|pair| {
            let [first, second] = *pair;
            Ok(nibble(first).ok_or("invalid hex digit")? * 16
                + nibble(second).ok_or("invalid hex digit")?)
        })
        .collect::<Result<Vec<u8>, &'static str>>()?;
    if record.len() != usize::from(record[0]) + 5 {
        return Err("data length does not match the record");
    }
    if record.iter().copied().fold(0u8, u8::wrapping_add) != 0 {
        return Err("checksum mismatch");
    }
    Ok(record)
}

fn nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}
