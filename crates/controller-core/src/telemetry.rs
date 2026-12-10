// SPDX-License-Identifier: GPL-3.0-or-later
// Wire layout based on VESC Tool commands.cpp and VESC firmware comm/commands.c.
// Copyright Benjamin Vedder and contributors.

use serde::Serialize;

use crate::version::FORWARD_CAN_COMMAND;

pub const MOTOR_VALUES: u8 = 4;
pub const MOTOR_VALUES_SELECTIVE: u8 = 50;
pub const SETUP_VALUES: u8 = 47;
pub const SETUP_VALUES_SELECTIVE: u8 = 51;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum TelemetryError {
    #[error("expected a {0} telemetry reply")]
    WrongCommand(&'static str),
    #[error("truncated telemetry field {0}")]
    Truncated(&'static str),
}

#[derive(Debug, Copy, Clone, PartialEq, Eq)]
pub enum TelemetryKind {
    Motor,
    Setup,
}

impl TelemetryKind {
    pub fn request(self, can_id: Option<u8>, mask: Option<u32>) -> Vec<u8> {
        let id = match (self, mask) {
            (Self::Motor, None) => MOTOR_VALUES,
            (Self::Motor, Some(_)) => MOTOR_VALUES_SELECTIVE,
            (Self::Setup, None) => SETUP_VALUES,
            (Self::Setup, Some(_)) => SETUP_VALUES_SELECTIVE,
        };
        let mut bytes = match can_id {
            None => vec![id],
            Some(node) => vec![FORWARD_CAN_COMMAND, node, id],
        };
        if let Some(mask) = mask {
            bytes.extend(mask.to_be_bytes());
        }
        bytes
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct MotorTelemetry {
    pub mask: Option<u32>,
    pub fet_temperature_c: Option<f64>,
    pub motor_temperature_c: Option<f64>,
    pub motor_current_a: Option<f64>,
    pub input_current_a: Option<f64>,
    pub d_current_a: Option<f64>,
    pub q_current_a: Option<f64>,
    pub duty_ratio: Option<f64>,
    pub electrical_rpm: Option<i32>,
    pub input_voltage_v: Option<f64>,
    pub amp_hours: Option<f64>,
    pub amp_hours_charged: Option<f64>,
    pub watt_hours: Option<f64>,
    pub watt_hours_charged: Option<f64>,
    pub tachometer: Option<i32>,
    pub tachometer_absolute: Option<i32>,
    pub fault_code: Option<u8>,
    pub pid_position: Option<f64>,
    pub controller_id: Option<u8>,
    pub fet_temperatures_c: Option<[f64; 3]>,
    pub d_voltage_v: Option<f64>,
    pub q_voltage_v: Option<f64>,
    pub status: Option<MotorStatus>,
    pub unknown_tail: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct MotorStatus {
    pub timed_out: bool,
    pub kill_switch_active: bool,
    pub raw: u8,
}

impl MotorTelemetry {
    pub fn parse(payload: &[u8]) -> Result<Self, TelemetryError> {
        let mut values = Fields::new(payload, MOTOR_VALUES, MOTOR_VALUES_SELECTIVE, "motor")?;
        Ok(Self {
            mask: values.mask,
            fet_temperature_c: values.fixed16(0, "FET temperature", 10.)?,
            motor_temperature_c: values.fixed16(1, "motor temperature", 10.)?,
            motor_current_a: values.fixed32(2, "motor current", 100.)?,
            input_current_a: values.fixed32(3, "input current", 100.)?,
            d_current_a: values.fixed32(4, "d-axis current", 100.)?,
            q_current_a: values.fixed32(5, "q-axis current", 100.)?,
            duty_ratio: values.fixed16(6, "duty cycle", 1_000.)?,
            electrical_rpm: values.field(7, "electrical RPM", i32::from_be_bytes)?,
            input_voltage_v: values.fixed16(8, "input voltage", 10.)?,
            amp_hours: values.fixed32(9, "consumed amp-hours", 10_000.)?,
            amp_hours_charged: values.fixed32(10, "charged amp-hours", 10_000.)?,
            watt_hours: values.fixed32(11, "consumed watt-hours", 10_000.)?,
            watt_hours_charged: values.fixed32(12, "charged watt-hours", 10_000.)?,
            tachometer: values.field(13, "tachometer", i32::from_be_bytes)?,
            tachometer_absolute: values.field(14, "absolute tachometer", i32::from_be_bytes)?,
            fault_code: values.field(15, "fault code", u8::from_be_bytes)?,
            pid_position: values.fixed32(16, "PID position", 1_000_000.)?,
            controller_id: values.field(17, "controller ID", u8::from_be_bytes)?,
            fet_temperatures_c: values.field(
                18,
                "individual FET temperatures",
                |[a, b, c, d, e, f]| {
                    [[a, b], [c, d], [e, f]].map(|bytes| f64::from(i16::from_be_bytes(bytes)) / 10.)
                },
            )?,
            d_voltage_v: values.fixed32(19, "d-axis voltage", 1_000.)?,
            q_voltage_v: values.fixed32(20, "q-axis voltage", 1_000.)?,
            status: values.field(21, "status", |[raw]| MotorStatus {
                timed_out: raw & 1 != 0,
                kill_switch_active: raw & 2 != 0,
                raw,
            })?,
            unknown_tail: values.bytes.to_vec(),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SetupTelemetry {
    pub mask: Option<u32>,
    pub fet_temperature_c: Option<f64>,
    pub motor_temperature_c: Option<f64>,
    pub motor_current_a: Option<f64>,
    pub input_current_a: Option<f64>,
    pub duty_ratio: Option<f64>,
    pub electrical_rpm: Option<i32>,
    pub speed_m_s: Option<f64>,
    pub input_voltage_v: Option<f64>,
    pub battery_ratio: Option<f64>,
    pub amp_hours: Option<f64>,
    pub amp_hours_charged: Option<f64>,
    pub watt_hours: Option<f64>,
    pub watt_hours_charged: Option<f64>,
    pub distance_m: Option<f64>,
    pub distance_absolute_m: Option<f64>,
    pub pid_position: Option<f64>,
    pub fault_code: Option<u8>,
    pub controller_id: Option<u8>,
    pub controller_count: Option<u8>,
    pub battery_energy_wh: Option<f64>,
    pub odometer_m: Option<u32>,
    pub uptime_ms: Option<u32>,
    pub unknown_tail: Vec<u8>,
}

impl SetupTelemetry {
    pub fn parse(payload: &[u8]) -> Result<Self, TelemetryError> {
        let mut values = Fields::new(payload, SETUP_VALUES, SETUP_VALUES_SELECTIVE, "setup")?;
        Ok(Self {
            mask: values.mask,
            fet_temperature_c: values.fixed16(0, "FET temperature", 10.)?,
            motor_temperature_c: values.fixed16(1, "motor temperature", 10.)?,
            motor_current_a: values.fixed32(2, "motor current", 100.)?,
            input_current_a: values.fixed32(3, "input current", 100.)?,
            duty_ratio: values.fixed16(4, "duty cycle", 1_000.)?,
            electrical_rpm: values.field(5, "electrical RPM", i32::from_be_bytes)?,
            speed_m_s: values.fixed32(6, "speed", 1_000.)?,
            input_voltage_v: values.fixed16(7, "input voltage", 10.)?,
            battery_ratio: values.fixed16(8, "battery level", 1_000.)?,
            amp_hours: values.fixed32(9, "consumed amp-hours", 10_000.)?,
            amp_hours_charged: values.fixed32(10, "charged amp-hours", 10_000.)?,
            watt_hours: values.fixed32(11, "consumed watt-hours", 10_000.)?,
            watt_hours_charged: values.fixed32(12, "charged watt-hours", 10_000.)?,
            distance_m: values.fixed32(13, "distance", 1_000.)?,
            distance_absolute_m: values.fixed32(14, "absolute distance", 1_000.)?,
            pid_position: values.fixed32(15, "PID position", 1_000_000.)?,
            fault_code: values.field(16, "fault code", u8::from_be_bytes)?,
            controller_id: values.field(17, "controller ID", u8::from_be_bytes)?,
            controller_count: values.field(18, "controller count", u8::from_be_bytes)?,
            battery_energy_wh: values.fixed32(19, "battery energy", 1_000.)?,
            odometer_m: values.field(20, "odometer", u32::from_be_bytes)?,
            uptime_ms: values.field(21, "uptime", u32::from_be_bytes)?,
            unknown_tail: values.bytes.to_vec(),
        })
    }
}

struct Fields<'a> {
    mask: Option<u32>,
    bytes: &'a [u8],
}

impl<'a> Fields<'a> {
    fn new(
        payload: &'a [u8],
        full: u8,
        selective: u8,
        kind: &'static str,
    ) -> Result<Self, TelemetryError> {
        match payload.split_first() {
            Some((&id, bytes)) if id == full => Ok(Self { mask: None, bytes }),
            Some((&id, bytes)) if id == selective => {
                let (mask, bytes) = bytes
                    .split_first_chunk()
                    .ok_or(TelemetryError::Truncated("mask"))?;
                Ok(Self {
                    mask: Some(u32::from_be_bytes(*mask)),
                    bytes,
                })
            }
            _ => Err(TelemetryError::WrongCommand(kind)),
        }
    }

    fn field<const N: usize, T>(
        &mut self,
        index: u8,
        name: &'static str,
        decode: impl FnOnce([u8; N]) -> T,
    ) -> Result<Option<T>, TelemetryError> {
        if self.mask.is_some_and(|mask| mask & (1 << index) == 0) {
            return Ok(None);
        }
        // Older firmware ends its full reply after the fault code or a
        // subsequent complete optional field.
        if self.mask.is_none() && self.bytes.is_empty() && index >= 16 {
            return Ok(None);
        }
        let (bytes, remaining) = self
            .bytes
            .split_first_chunk()
            .ok_or(TelemetryError::Truncated(name))?;
        self.bytes = remaining;
        Ok(Some(decode(*bytes)))
    }

    fn fixed16(
        &mut self,
        bit: u8,
        name: &'static str,
        scale: f64,
    ) -> Result<Option<f64>, TelemetryError> {
        self.field(bit, name, |bytes| {
            f64::from(i16::from_be_bytes(bytes)) / scale
        })
    }

    fn fixed32(
        &mut self,
        bit: u8,
        name: &'static str,
        scale: f64,
    ) -> Result<Option<f64>, TelemetryError> {
        self.field(bit, name, |bytes| {
            f64::from(i32::from_be_bytes(bytes)) / scale
        })
    }
}
