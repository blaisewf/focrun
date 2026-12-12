// SPDX-License-Identifier: GPL-3.0-or-later
// Wire formats match VESC firmware comm/commands.c and VESC Tool commands.cpp.
// Copyright Benjamin Vedder and contributors.

use serde::{Deserialize, Serialize};

use crate::version::FORWARD_CAN_COMMAND;

pub const SET_DUTY: u8 = 5;
pub const SET_CURRENT: u8 = 6;
pub const SET_CURRENT_BRAKE: u8 = 7;
pub const SET_RPM: u8 = 8;
pub const SET_POS: u8 = 9;
pub const SET_HANDBRAKE: u8 = 10;
pub const REBOOT: u8 = 29;
pub const ALIVE: u8 = 30;
pub const SET_CURRENT_REL: u8 = 84;
pub const GET_IMU_CALIBRATION: u8 = 90;
pub const BMS_SET_CHARGE_ALLOWED: u8 = 97;
pub const BMS_SET_BALANCE_OVERRIDE: u8 = 98;
pub const BMS_RESET_COUNTERS: u8 = 99;
pub const BMS_FORCE_BALANCE: u8 = 100;
pub const BMS_ZERO_CURRENT_OFFSET: u8 = 101;
pub const SET_ODOMETER: u8 = 110;
pub const RESET_STATS: u8 = 129;
pub const MOTOR_ESTOP: u8 = 159;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum ControlError {
    #[error("control value must be a finite number")]
    NonFinite,
    #[error("control value is outside the allowed wire range")]
    OutOfRange,
    #[error("unexpected controller calibration reply")]
    WrongReply,
    #[error("truncated calibration reply")]
    Truncated,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ControlCommand {
    Duty { duty: f64 },
    Current { current_a: f64 },
    CurrentBrake { current_a: f64 },
    Rpm { erpm: i32 },
    Position { degrees: f64 },
    Handbrake { current_a: f64 },
    CurrentRel { ratio: f64 },
    Alive,
    EmergencyStop { duration_ms: u16 },
    ResetStats { ack: bool },
    SetOdometer { meters: u32 },
    Reboot,
    BmsSetChargeAllowed { allowed: bool },
    BmsSetBalanceOverride { cell: u8, mode: u8 },
    BmsResetCounters { ah: bool, wh: bool },
    BmsForceBalance { enabled: bool },
    BmsZeroCurrentOffset,
}

impl ControlCommand {
    pub const fn id(&self) -> u8 {
        match self {
            Self::Duty { .. } => SET_DUTY,
            Self::Current { .. } => SET_CURRENT,
            Self::CurrentBrake { .. } => SET_CURRENT_BRAKE,
            Self::Rpm { .. } => SET_RPM,
            Self::Position { .. } => SET_POS,
            Self::Handbrake { .. } => SET_HANDBRAKE,
            Self::CurrentRel { .. } => SET_CURRENT_REL,
            Self::Alive => ALIVE,
            Self::EmergencyStop { .. } => MOTOR_ESTOP,
            Self::ResetStats { .. } => RESET_STATS,
            Self::SetOdometer { .. } => SET_ODOMETER,
            Self::Reboot => REBOOT,
            Self::BmsSetChargeAllowed { .. } => BMS_SET_CHARGE_ALLOWED,
            Self::BmsSetBalanceOverride { .. } => BMS_SET_BALANCE_OVERRIDE,
            Self::BmsResetCounters { .. } => BMS_RESET_COUNTERS,
            Self::BmsForceBalance { .. } => BMS_FORCE_BALANCE,
            Self::BmsZeroCurrentOffset => BMS_ZERO_CURRENT_OFFSET,
        }
    }

    pub fn encode(&self, can_id: Option<u8>) -> Result<Vec<u8>, ControlError> {
        let mut bytes = match can_id {
            None => vec![self.id()],
            Some(node) => vec![FORWARD_CAN_COMMAND, node, self.id()],
        };
        match *self {
            Self::Duty { duty } => {
                check_range(duty, -1.0, 1.0)?;
                bytes.extend(scale_i32(duty, 1e5)?.to_be_bytes());
            }
            Self::Current { current_a } => {
                check_range(current_a, -10_000.0, 10_000.0)?;
                bytes.extend(scale_i32(current_a, 1e3)?.to_be_bytes());
            }
            Self::CurrentBrake { current_a } => {
                check_range(current_a, -10_000.0, 10_000.0)?;
                bytes.extend(scale_i32(current_a, 1e3)?.to_be_bytes());
            }
            Self::Rpm { erpm } => {
                bytes.extend(erpm.to_be_bytes());
            }
            Self::Position { degrees } => {
                check_range(degrees, 0.0, 360.0)?;
                bytes.extend(scale_i32(degrees, 1e6)?.to_be_bytes());
            }
            Self::Handbrake { current_a } => {
                check_range(current_a, 0.0, 10_000.0)?;
                bytes.extend(scale_i32(current_a, 1e3)?.to_be_bytes());
            }
            Self::CurrentRel { ratio } => {
                check_range(ratio, -1.0, 1.0)?;
                bytes.extend(scale_i32(ratio, 1e5)?.to_be_bytes());
            }
            Self::Alive | Self::Reboot | Self::BmsZeroCurrentOffset => {}
            Self::EmergencyStop { duration_ms } => {
                bytes.extend(duration_ms.to_be_bytes());
            }
            Self::ResetStats { ack } => {
                bytes.push(u8::from(ack));
            }
            Self::SetOdometer { meters } => {
                bytes.extend(meters.to_be_bytes());
            }
            Self::BmsSetChargeAllowed { allowed } => {
                bytes.push(u8::from(allowed));
            }
            Self::BmsSetBalanceOverride { cell, mode } => {
                bytes.push(cell);
                bytes.push(mode);
            }
            Self::BmsResetCounters { ah, wh } => {
                bytes.push(u8::from(ah));
                bytes.push(u8::from(wh));
            }
            Self::BmsForceBalance { enabled } => {
                bytes.push(u8::from(enabled));
            }
        }
        Ok(bytes)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ImuCalibration {
    pub roll_deg: f64,
    pub pitch_deg: f64,
    pub yaw_deg: f64,
    pub accel_offset_g: [f64; 3],
    pub gyro_offset_deg_s: [f64; 3],
}

impl ImuCalibration {
    pub fn request(yaw_deg: f64, can_id: Option<u8>) -> Result<Vec<u8>, ControlError> {
        check_range(yaw_deg, -360.0, 360.0)?;
        let mut bytes = match can_id {
            None => vec![GET_IMU_CALIBRATION],
            Some(node) => vec![FORWARD_CAN_COMMAND, node, GET_IMU_CALIBRATION],
        };
        bytes.extend(scale_i32(yaw_deg, 1e3)?.to_be_bytes());
        Ok(bytes)
    }

    pub fn parse(payload: &[u8]) -> Result<Self, ControlError> {
        let mut rest = payload
            .strip_prefix(&[GET_IMU_CALIBRATION])
            .ok_or(ControlError::WrongReply)?;
        let mut values = [0.0; 9];
        for slot in &mut values {
            let (chunk, next) = rest
                .split_first_chunk::<4>()
                .ok_or(ControlError::Truncated)?;
            *slot = f64::from(i32::from_be_bytes(*chunk)) / 1e6;
            rest = next;
        }
        Ok(Self {
            roll_deg: values[0],
            pitch_deg: values[1],
            yaw_deg: values[2],
            accel_offset_g: [values[3], values[4], values[5]],
            gyro_offset_deg_s: [values[6], values[7], values[8]],
        })
    }
}

fn check_range(value: f64, min: f64, max: f64) -> Result<(), ControlError> {
    if !value.is_finite() {
        return Err(ControlError::NonFinite);
    }
    if !(min..=max).contains(&value) {
        return Err(ControlError::OutOfRange);
    }
    Ok(())
}

fn scale_i32(value: f64, scale: f64) -> Result<i32, ControlError> {
    let scaled = (value * scale).round();
    if !scaled.is_finite() || scaled < f64::from(i32::MIN) || scaled > f64::from(i32::MAX) {
        return Err(ControlError::OutOfRange);
    }
    Ok(scaled as i32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_motor_and_bms_control_commands_per_upstream_scales() {
        assert_eq!(
            ControlCommand::Duty { duty: 0.25 }.encode(None).unwrap(),
            [5, 0, 0, 0x61, 0xa8]
        );
        assert_eq!(
            ControlCommand::Current { current_a: -12.5 }
                .encode(Some(7))
                .unwrap(),
            [34, 7, 6, 0xff, 0xff, 0xcf, 0x2c]
        );
        assert_eq!(
            ControlCommand::EmergencyStop { duration_ms: 5000 }
                .encode(None)
                .unwrap(),
            [159, 0x13, 0x88]
        );
        assert_eq!(
            ControlCommand::BmsResetCounters {
                ah: true,
                wh: false
            }
            .encode(None)
            .unwrap(),
            [99, 1, 0]
        );
        assert_eq!(
            ControlCommand::Duty { duty: 1.5 }.encode(None),
            Err(ControlError::OutOfRange)
        );
    }

    #[test]
    fn parses_nine_value_imu_calibration_reply() {
        let mut reply = vec![GET_IMU_CALIBRATION];
        for i in 1..=9 {
            reply.extend((i * 100_000i32).to_be_bytes());
        }
        let cal = ImuCalibration::parse(&reply).unwrap();
        assert_eq!(cal.roll_deg, 0.1);
        assert_eq!(cal.yaw_deg, 0.3);
        assert_eq!(cal.accel_offset_g, [0.4, 0.5, 0.6]);
        assert_eq!(cal.gyro_offset_deg_s, [0.7, 0.8, 0.9]);
    }
}
