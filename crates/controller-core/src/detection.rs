// SPDX-License-Identifier: GPL-3.0-or-later
// Wire formats match VESC firmware comm/commands.c (4f42b961) and VESC Tool commands.cpp.
// Copyright Benjamin Vedder and contributors.

use serde::{Deserialize, Serialize};

use crate::version::FORWARD_CAN_COMMAND;

pub const DETECT_MOTOR_R_L: u8 = 25;
pub const DETECT_ENCODER: u8 = 27;
pub const DETECT_HALL_FOC: u8 = 28;
pub const NRF_START_PAIRING: u8 = 37;
pub const DETECT_MOTOR_FLUX_LINKAGE_OPENLOOP: u8 = 57;
pub const DETECT_APPLY_ALL_FOC: u8 = 58;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum DetectionError {
    #[error("detection parameter must be finite and within range")]
    InvalidParameter,
    #[error("unexpected detection reply command")]
    WrongCommand,
    #[error("truncated detection reply")]
    Truncated,
    #[error("motor measurement returned zero or failed on the controller")]
    MeasurementFailed,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct MotorRlResult {
    pub resistance_ohm: f64,
    pub resistance_mohm: f64,
    pub inductance_uh: f64,
    pub ld_lq_diff_uh: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct FluxLinkageResult {
    pub flux_linkage_wb: f64,
    pub flux_linkage_mwb: f64,
    pub encoder_offset: Option<f64>,
    pub encoder_ratio: Option<f64>,
    pub encoder_inverted: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct HallDetectionResult {
    pub table: [u8; 8],
    pub ok: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct EncoderDetectionResult {
    pub offset: f64,
    pub ratio: f64,
    pub inverted: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NrfPairResult {
    Started,
    Paired,
    Failed,
    Unknown(u8),
}

pub fn request_motor_rl(can_id: Option<u8>) -> Vec<u8> {
    prefix_can(can_id, DETECT_MOTOR_R_L)
}

pub fn parse_motor_rl(payload: &[u8]) -> Result<MotorRlResult, DetectionError> {
    let mut rest = payload
        .strip_prefix(&[DETECT_MOTOR_R_L])
        .ok_or(DetectionError::WrongCommand)?;
    let r_ohm = read_f32(&mut rest, 1e6)?;
    let l_uh = read_f32(&mut rest, 1e3)?;
    let ld_lq_diff_uh = if rest.len() >= 4 {
        Some(read_f32(&mut rest, 1e3)?)
    } else {
        None
    };
    if r_ohm <= 0.0 || l_uh <= 0.0 {
        return Err(DetectionError::MeasurementFailed);
    }
    Ok(MotorRlResult {
        resistance_ohm: r_ohm,
        resistance_mohm: r_ohm * 1e3,
        inductance_uh: l_uh,
        ld_lq_diff_uh,
    })
}

pub fn request_flux_linkage_openloop(
    current_a: f64,
    erpm_per_sec: f64,
    duty: f64,
    resistance_ohm: f64,
    inductance_h: f64,
    can_id: Option<u8>,
) -> Result<Vec<u8>, DetectionError> {
    if !(0.1..=500.0).contains(&current_a)
        || !(10.0..=50_000.0).contains(&erpm_per_sec)
        || !(0.05..=0.95).contains(&duty)
        || !(0.0001..=50.0).contains(&resistance_ohm)
        || !(0.0..=1.0).contains(&inductance_h)
    {
        return Err(DetectionError::InvalidParameter);
    }
    let mut bytes = prefix_can(can_id, DETECT_MOTOR_FLUX_LINKAGE_OPENLOOP);
    bytes.extend(scale_i32(current_a, 1e3)?.to_be_bytes());
    bytes.extend(scale_i32(erpm_per_sec, 1e3)?.to_be_bytes());
    bytes.extend(scale_i32(duty, 1e3)?.to_be_bytes());
    bytes.extend(scale_i32(resistance_ohm, 1e6)?.to_be_bytes());
    bytes.extend(scale_i32(inductance_h, 1e8)?.to_be_bytes());
    Ok(bytes)
}

pub fn parse_flux_linkage_openloop(payload: &[u8]) -> Result<FluxLinkageResult, DetectionError> {
    let mut rest = payload
        .strip_prefix(&[DETECT_MOTOR_FLUX_LINKAGE_OPENLOOP])
        .ok_or(DetectionError::WrongCommand)?;
    let flux_wb = read_f32(&mut rest, 1e7)?;
    if flux_wb <= 0.0 {
        return Err(DetectionError::MeasurementFailed);
    }
    let (encoder_offset, encoder_ratio, encoder_inverted) = if rest.len() >= 9 {
        let offset = read_f32(&mut rest, 1e6)?;
        let ratio = read_f32(&mut rest, 1e6)?;
        let inverted = rest[0] != 0;
        (Some(offset), Some(ratio), Some(inverted))
    } else {
        (None, None, None)
    };
    Ok(FluxLinkageResult {
        flux_linkage_wb: flux_wb,
        flux_linkage_mwb: flux_wb * 1e3,
        encoder_offset,
        encoder_ratio,
        encoder_inverted,
    })
}

pub fn request_hall_foc(current_a: f64, can_id: Option<u8>) -> Result<Vec<u8>, DetectionError> {
    if !(0.1..=200.0).contains(&current_a) {
        return Err(DetectionError::InvalidParameter);
    }
    let mut bytes = prefix_can(can_id, DETECT_HALL_FOC);
    bytes.extend(scale_i32(current_a, 1e3)?.to_be_bytes());
    Ok(bytes)
}

pub fn parse_hall_foc(payload: &[u8]) -> Result<HallDetectionResult, DetectionError> {
    let rest = payload
        .strip_prefix(&[DETECT_HALL_FOC])
        .ok_or(DetectionError::WrongCommand)?;
    if rest.len() < 9 {
        return Err(DetectionError::Truncated);
    }
    let table: [u8; 8] = rest[..8].try_into().unwrap();
    // Firmware commands.c:2299 sets byte 8 to `res ? 0 : 1` (0 == success).
    let ok = rest[8] == 0 && table.iter().any(|&v| v != 255);
    Ok(HallDetectionResult { table, ok })
}

pub fn request_encoder(current_a: f64, can_id: Option<u8>) -> Result<Vec<u8>, DetectionError> {
    if !(0.1..=200.0).contains(&current_a) {
        return Err(DetectionError::InvalidParameter);
    }
    let mut bytes = prefix_can(can_id, DETECT_ENCODER);
    bytes.extend(scale_i32(current_a, 1e3)?.to_be_bytes());
    Ok(bytes)
}

pub fn parse_encoder(payload: &[u8]) -> Result<EncoderDetectionResult, DetectionError> {
    let mut rest = payload
        .strip_prefix(&[DETECT_ENCODER])
        .ok_or(DetectionError::WrongCommand)?;
    let offset = read_f32(&mut rest, 1e6)?;
    let ratio = read_f32(&mut rest, 1e6)?;
    let &inv = rest.first().ok_or(DetectionError::Truncated)?;
    Ok(EncoderDetectionResult {
        offset,
        ratio,
        inverted: inv != 0,
    })
}

pub fn request_detect_apply_all_foc(
    detect_can: bool,
    max_power_loss_w: f64,
    min_current_in_a: f64,
    max_current_in_a: f64,
    openloop_rpm: f64,
    sl_erpm: f64,
    can_id: Option<u8>,
) -> Result<Vec<u8>, DetectionError> {
    if !(1.0..=5000.0).contains(&max_power_loss_w)
        || !(-1000.0..=0.0).contains(&min_current_in_a)
        || !(1.0..=1000.0).contains(&max_current_in_a)
        || !(10.0..=50_000.0).contains(&openloop_rpm)
        || !(100.0..=100_000.0).contains(&sl_erpm)
    {
        return Err(DetectionError::InvalidParameter);
    }
    let mut bytes = prefix_can(can_id, DETECT_APPLY_ALL_FOC);
    bytes.push(u8::from(detect_can));
    bytes.extend(scale_i32(max_power_loss_w, 1e3)?.to_be_bytes());
    bytes.extend(scale_i32(min_current_in_a, 1e3)?.to_be_bytes());
    bytes.extend(scale_i32(max_current_in_a, 1e3)?.to_be_bytes());
    bytes.extend(scale_i32(openloop_rpm, 1e3)?.to_be_bytes());
    bytes.extend(scale_i32(sl_erpm, 1e3)?.to_be_bytes());
    Ok(bytes)
}

pub fn parse_detect_apply_all_foc(payload: &[u8]) -> Result<i16, DetectionError> {
    let rest = payload
        .strip_prefix(&[DETECT_APPLY_ALL_FOC])
        .ok_or(DetectionError::WrongCommand)?;
    let (chunk, _) = rest
        .split_first_chunk::<2>()
        .ok_or(DetectionError::Truncated)?;
    Ok(i16::from_be_bytes(*chunk))
}

pub fn request_nrf_pairing(timeout_ms: i32, can_id: Option<u8>) -> Result<Vec<u8>, DetectionError> {
    if !(1_000..=120_000).contains(&timeout_ms) {
        return Err(DetectionError::InvalidParameter);
    }
    let mut bytes = prefix_can(can_id, NRF_START_PAIRING);
    bytes.extend(timeout_ms.to_be_bytes());
    Ok(bytes)
}

pub fn parse_nrf_pairing(payload: &[u8]) -> Result<NrfPairResult, DetectionError> {
    let rest = payload
        .strip_prefix(&[NRF_START_PAIRING])
        .ok_or(DetectionError::WrongCommand)?;
    let &code = rest.first().ok_or(DetectionError::Truncated)?;
    Ok(match code {
        0 => NrfPairResult::Started,
        1 => NrfPairResult::Paired,
        2 => NrfPairResult::Failed,
        other => NrfPairResult::Unknown(other),
    })
}

fn prefix_can(can_id: Option<u8>, cmd: u8) -> Vec<u8> {
    match can_id {
        None => vec![cmd],
        Some(node) => vec![FORWARD_CAN_COMMAND, node, cmd],
    }
}

fn scale_i32(value: f64, scale: f64) -> Result<i32, DetectionError> {
    let scaled = (value * scale).round();
    if !scaled.is_finite() || scaled < f64::from(i32::MIN) || scaled > f64::from(i32::MAX) {
        return Err(DetectionError::InvalidParameter);
    }
    Ok(scaled as i32)
}

fn read_f32(rest: &mut &[u8], scale: f64) -> Result<f64, DetectionError> {
    let (chunk, next) = rest
        .split_first_chunk::<4>()
        .ok_or(DetectionError::Truncated)?;
    *rest = next;
    Ok(f64::from(i32::from_be_bytes(*chunk)) / scale)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_and_parses_motor_detection_and_nrf_pairing() {
        let mut rl = vec![DETECT_MOTOR_R_L];
        rl.extend(16_400i32.to_be_bytes()); // 0.0164 ohm = 16.4 mohm
        rl.extend(23_800i32.to_be_bytes()); // 23.8 uH
        rl.extend(1_200i32.to_be_bytes()); // 1.2 uH diff
        let parsed = parse_motor_rl(&rl).unwrap();
        assert!((parsed.resistance_mohm - 16.4).abs() < 1e-6);
        assert!((parsed.inductance_uh - 23.8).abs() < 1e-6);
        assert_eq!(parsed.ld_lq_diff_uh, Some(1.2));

        let mut flux = vec![DETECT_MOTOR_FLUX_LINKAGE_OPENLOOP];
        flux.extend(52_000i32.to_be_bytes()); // 0.0052 Wb = 5.2 mWb
        let parsed_flux = parse_flux_linkage_openloop(&flux).unwrap();
        assert!((parsed_flux.flux_linkage_mwb - 5.2).abs() < 1e-6);

        let hall = [DETECT_HALL_FOC, 255, 166, 33, 0, 100, 133, 66, 255, 0];
        let parsed_hall = parse_hall_foc(&hall).unwrap();
        assert!(parsed_hall.ok);
        assert_eq!(parsed_hall.table[1], 166);

        assert_eq!(
            parse_nrf_pairing(&[NRF_START_PAIRING, 0]).unwrap(),
            NrfPairResult::Started
        );
        assert_eq!(
            request_nrf_pairing(10_000, None).unwrap(),
            [NRF_START_PAIRING, 0, 0, 0x27, 0x10]
        );
    }
}
