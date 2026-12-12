// SPDX-License-Identifier: GPL-3.0-or-later
// Standard CAN DBC parser and signal decoder for CAN bus analysis parity.

use serde::{Deserialize, Serialize};

const EXTENDED_ID_BIT: u32 = 0x8000_0000;
const MAX_DBC_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum DbcError {
    #[error("DBC file exceeds 8 MiB")]
    TooLarge,
    #[error("DBC file contains no valid CAN message definitions")]
    Empty,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DbcSignal {
    pub name: String,
    pub start_bit: u8,
    pub length: u8,
    pub little_endian: bool,
    pub signed: bool,
    pub scale: f64,
    pub offset: f64,
    pub min: f64,
    pub max: f64,
    pub unit: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DbcMessage {
    pub id: u32,
    pub extended: bool,
    pub name: String,
    pub dlc: u8,
    pub sender: String,
    pub signals: Vec<DbcSignal>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DbcDatabase {
    pub messages: Vec<DbcMessage>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DecodedDbcSignal {
    pub name: String,
    pub value: f64,
    pub unit: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DecodedDbcMessage {
    pub id: u32,
    pub extended: bool,
    pub name: String,
    pub signals: Vec<DecodedDbcSignal>,
}

impl DbcDatabase {
    pub fn parse(input: &str) -> Result<Self, DbcError> {
        if input.len() > MAX_DBC_BYTES {
            return Err(DbcError::TooLarge);
        }
        let mut messages: Vec<DbcMessage> = Vec::new();
        for raw_line in input.lines() {
            let line = raw_line.trim();
            if let Some(rest) = line.strip_prefix("BO_ ") {
                if let Some(message) = parse_message(rest) {
                    messages.push(message);
                }
            } else if let Some(rest) = line.strip_prefix("SG_ ") {
                if let Some(current) = messages.last_mut() {
                    if let Some(signal) = parse_signal(rest) {
                        current.signals.push(signal);
                    }
                }
            }
        }
        if messages.is_empty() {
            return Err(DbcError::Empty);
        }
        Ok(Self { messages })
    }

    pub fn decode_frame(&self, id: u32, extended: bool, data: &[u8]) -> Option<DecodedDbcMessage> {
        let message = self
            .messages
            .iter()
            .find(|msg| msg.id == id && msg.extended == extended)?;
        let signals = message
            .signals
            .iter()
            .filter_map(|signal| {
                let raw =
                    extract_bits(data, signal.start_bit, signal.length, signal.little_endian)?;
                let numeric = if signal.signed && signal.length < 64 {
                    let sign_bit = 1u64 << (signal.length - 1);
                    if raw & sign_bit != 0 {
                        let mask = !((1u64 << signal.length) - 1);
                        (raw | mask) as i64 as f64
                    } else {
                        raw as f64
                    }
                } else if signal.signed {
                    raw as i64 as f64
                } else {
                    raw as f64
                };
                Some(DecodedDbcSignal {
                    name: signal.name.clone(),
                    value: numeric * signal.scale + signal.offset,
                    unit: signal.unit.clone(),
                })
            })
            .collect();
        Some(DecodedDbcMessage {
            id: message.id,
            extended: message.extended,
            name: message.name.clone(),
            signals,
        })
    }
}

fn parse_message(rest: &str) -> Option<DbcMessage> {
    let mut parts = rest.split_whitespace();
    let raw_id: u32 = parts.next()?.parse().ok()?;
    let name_with_colon = parts.next()?;
    let name = name_with_colon.strip_suffix(':')?.to_owned();
    let dlc: u8 = parts.next()?.parse().ok()?;
    let sender = parts.next().unwrap_or("Vector__XXX").to_owned();
    let extended = raw_id & EXTENDED_ID_BIT != 0;
    let id = raw_id & !EXTENDED_ID_BIT;
    Some(DbcMessage {
        id,
        extended,
        name,
        dlc,
        sender,
        signals: Vec::new(),
    })
}

fn parse_signal(rest: &str) -> Option<DbcSignal> {
    let (head, tail) = rest.split_once(':')?;
    let name = head.split_whitespace().next()?.to_owned();
    let tail = tail.trim();
    let (bits_part, after_bits) = tail.split_once(' ')?;
    let (start_str, len_order) = bits_part.split_once('|')?;
    let (len_str, order_sign) = len_order.split_once('@')?;
    let start_bit: u8 = start_str.parse().ok()?;
    let length: u8 = len_str.parse().ok()?;
    if length == 0 || length > 64 {
        return None;
    }
    let mut order_chars = order_sign.chars();
    let little_endian = match order_chars.next()? {
        '1' => true,
        '0' => false,
        _ => return None,
    };
    let signed = match order_chars.next()? {
        '-' => true,
        '+' => false,
        _ => return None,
    };

    let after_bits = after_bits.trim();
    let paren_start = after_bits.find('(')?;
    let paren_end = after_bits[paren_start + 1..].find(')')? + paren_start + 1;
    let (scale_s, offset_s) = after_bits[paren_start + 1..paren_end].split_once(',')?;
    let scale: f64 = scale_s.trim().parse().ok()?;
    let offset: f64 = offset_s.trim().parse().ok()?;

    let after_paren = &after_bits[paren_end + 1..];
    let bracket_start = after_paren.find('[')?;
    let bracket_end = after_paren[bracket_start + 1..].find(']')? + bracket_start + 1;
    let (min_s, max_s) = after_paren[bracket_start + 1..bracket_end].split_once('|')?;
    let min: f64 = min_s.trim().parse().ok()?;
    let max: f64 = max_s.trim().parse().ok()?;

    let after_bracket = &after_paren[bracket_end + 1..];
    let unit = if let Some(q1) = after_bracket.find('"') {
        let rest_q = &after_bracket[q1 + 1..];
        rest_q
            .find('"')
            .map(|q2| rest_q[..q2].to_owned())
            .unwrap_or_default()
    } else {
        String::new()
    };

    Some(DbcSignal {
        name,
        start_bit,
        length,
        little_endian,
        signed,
        scale,
        offset,
        min,
        max,
        unit,
    })
}

fn extract_bits(data: &[u8], start_bit: u8, length: u8, little_endian: bool) -> Option<u64> {
    if data.is_empty() || length == 0 || length > 64 {
        return None;
    }
    let total_bits = data.len() * 8;
    let mut result = 0u64;
    if little_endian {
        let start = usize::from(start_bit);
        if start + usize::from(length) > total_bits {
            return None;
        }
        for i in 0..usize::from(length) {
            let bit_index = start + i;
            let byte = data[bit_index / 8];
            let bit = (byte >> (bit_index % 8)) & 1;
            result |= u64::from(bit) << i;
        }
    } else {
        // Big-endian (Motorola): start_bit is MSB in sawtooth numbering (byte * 8 + bit_in_byte)
        let mut byte_idx = usize::from(start_bit / 8);
        let mut bit_in_byte = start_bit % 8;
        for _ in 0..usize::from(length) {
            if byte_idx >= data.len() {
                return None;
            }
            let bit = (data[byte_idx] >> bit_in_byte) & 1;
            result = (result << 1) | u64::from(bit);
            if bit_in_byte == 0 {
                byte_idx += 1;
                bit_in_byte = 7;
            } else {
                bit_in_byte -= 1;
            }
        }
    }
    Some(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_DBC: &str = r#"
VERSION ""
BO_ 2147485959 VESC_STATUS_1: 8 VESC
 SG_ ERPM : 7|32@0- (1,0) [-2147483648|2147483647] "eRPM" Vector__XXX
 SG_ Current : 39|16@0- (0.1,0) [-3276.8|3276.7] "A" Vector__XXX
 SG_ Duty : 55|16@0- (0.001,0) [-32.768|32.767] "" Vector__XXX

BO_ 256 BATTERY_PACK: 4 BMS
 SG_ PackVoltage : 0|16@1+ (0.01,0) [0|655.35] "V" Vector__XXX
 SG_ PackCurrent : 16|16@1- (0.1,0) [-3276.8|3276.7] "A" Vector__XXX
"#;

    #[test]
    fn parses_dbc_and_decodes_big_and_little_endian_signals() {
        let db = DbcDatabase::parse(SAMPLE_DBC).unwrap();
        assert_eq!(db.messages.len(), 2);
        // Extended ID 0x8000_0907 -> (9 << 8) | 7 = 2311
        let decoded = db
            .decode_frame(
                0x0907,
                true,
                &[0x00, 0x00, 0x0b, 0xb8, 0x00, 0xfa, 0x01, 0xf4],
            )
            .unwrap();
        assert_eq!(decoded.name, "VESC_STATUS_1");
        assert_eq!(decoded.signals[0].value, 3000.0);
        assert!((decoded.signals[1].value - 25.0).abs() < 1e-6);
        assert!((decoded.signals[2].value - 0.5).abs() < 1e-6);

        // Standard ID 256, little-endian unsigned 5200 (52.00 V) and signed -125 (-12.5 A)
        let bms = db
            .decode_frame(256, false, &[0x50, 0x14, 0x83, 0xff])
            .unwrap();
        assert_eq!(bms.name, "BATTERY_PACK");
        assert!((bms.signals[0].value - 52.0).abs() < 1e-6);
        assert!((bms.signals[1].value - (-12.5)).abs() < 1e-6);
    }
}
