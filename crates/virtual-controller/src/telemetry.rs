// SPDX-License-Identifier: GPL-3.0-or-later

use std::f64::consts::PI;

use controller_core::config::{Configuration, Value};
use controller_core::control::{
    ALIVE, BMS_FORCE_BALANCE, BMS_RESET_COUNTERS, BMS_SET_BALANCE_OVERRIDE, BMS_SET_CHARGE_ALLOWED,
    BMS_ZERO_CURRENT_OFFSET, GET_IMU_CALIBRATION, MOTOR_ESTOP, REBOOT, RESET_STATS, SET_CURRENT,
    SET_CURRENT_BRAKE, SET_CURRENT_REL, SET_DUTY, SET_HANDBRAKE, SET_ODOMETER, SET_POS, SET_RPM,
};
use controller_core::read_command::ReadCommand;
use controller_core::sampled_data::SAMPLE_PRINT;
use controller_core::setup::{Gearing, SetupCalculation, SetupInput};
use controller_core::{diagnostics::DiagnosticKind, frame};

#[derive(Debug, Clone, Copy)]
enum DriveOverride {
    Duty(f64),
    Current(f64),
    Brake(f64),
    Rpm(i32),
    Position,
    Handbrake(f64),
    EStop,
}

#[derive(Debug, Clone)]
pub(crate) struct SimBmsState {
    pub charge_allowed: bool,
    pub force_balance: bool,
    pub balance_overrides: [u8; 4],
    pub ah_counter: i32,
    pub wh_counter: i32,
    pub current_offset_zeroed: bool,
}

impl Default for SimBmsState {
    fn default() -> Self {
        Self {
            charge_allowed: true,
            force_balance: false,
            balance_overrides: [0, 0, 0, 0],
            ah_counter: 504,
            wh_counter: 8811,
            current_offset_zeroed: false,
        }
    }
}

/// Deterministic measurement generator. One tick represents the next sample
/// requested by a test or the live simulator.
#[derive(Debug)]
pub(crate) struct SimTelemetry {
    tick: u32,
    throttle: Option<u8>,
    drive: Option<DriveOverride>,
    metres_per_electrical_rotation: f64,
    distance_m: f64,
    odometer_m: u32,
    pid_position_deg: f64,
    stats_reset: bool,
    pub bms: SimBmsState,
}

impl SimTelemetry {
    pub fn from_configuration(config: &Configuration) -> Self {
        let mut plant = Self {
            tick: 0,
            throttle: None,
            drive: None,
            metres_per_electrical_rotation: 0.0,
            distance_m: 0.0,
            odometer_m: 0,
            pid_position_deg: 0.0,
            stats_reset: false,
            bms: SimBmsState::default(),
        };
        plant.configure(config);
        plant
    }

    pub fn set_throttle(&mut self, percent: Option<u8>) {
        self.throttle = percent;
        self.drive = None;
    }

    pub fn handle_control(&mut self, command: u8, body: &[u8]) -> Option<Option<Vec<u8>>> {
        match command {
            SET_DUTY if body.len() == 4 => {
                let duty = f64::from(i32::from_be_bytes(body.try_into().ok()?)) / 1e5;
                self.drive = Some(DriveOverride::Duty(duty.clamp(-1.0, 1.0)));
                Some(None)
            }
            SET_CURRENT if body.len() == 4 => {
                let amps = f64::from(i32::from_be_bytes(body.try_into().ok()?)) / 1e3;
                self.drive = Some(DriveOverride::Current(amps));
                Some(None)
            }
            SET_CURRENT_BRAKE if body.len() == 4 => {
                let amps = f64::from(i32::from_be_bytes(body.try_into().ok()?)) / 1e3;
                self.drive = Some(DriveOverride::Brake(amps.abs()));
                Some(None)
            }
            SET_RPM if body.len() == 4 => {
                let erpm = i32::from_be_bytes(body.try_into().ok()?);
                self.drive = Some(DriveOverride::Rpm(erpm));
                Some(None)
            }
            SET_POS if body.len() == 4 => {
                let deg = f64::from(i32::from_be_bytes(body.try_into().ok()?)) / 1e6;
                self.pid_position_deg = deg.rem_euclid(360.0);
                self.drive = Some(DriveOverride::Position);
                Some(None)
            }
            SET_HANDBRAKE if body.len() == 4 => {
                let amps = f64::from(i32::from_be_bytes(body.try_into().ok()?)) / 1e3;
                self.drive = Some(DriveOverride::Handbrake(amps.abs()));
                Some(None)
            }
            SET_CURRENT_REL if body.len() == 4 => {
                let rel = f64::from(i32::from_be_bytes(body.try_into().ok()?)) / 1e5;
                self.drive = Some(DriveOverride::Current(rel.clamp(-1.0, 1.0) * 60.0));
                Some(None)
            }
            ALIVE => Some(None),
            MOTOR_ESTOP if body.len() == 2 => {
                self.throttle = Some(0);
                self.drive = Some(DriveOverride::EStop);
                Some(None)
            }
            SET_ODOMETER if body.len() == 4 => {
                self.odometer_m = u32::from_be_bytes(body.try_into().ok()?);
                Some(None)
            }
            RESET_STATS => {
                self.stats_reset = true;
                let ack = body.first().copied().unwrap_or(0) != 0;
                if ack {
                    Some(frame::encode(&[RESET_STATS]).ok())
                } else {
                    Some(None)
                }
            }
            REBOOT => {
                self.tick = 0;
                self.drive = None;
                self.throttle = None;
                Some(None)
            }
            BMS_SET_CHARGE_ALLOWED if !body.is_empty() => {
                self.bms.charge_allowed = body[0] != 0;
                Some(None)
            }
            BMS_SET_BALANCE_OVERRIDE if body.len() >= 2 => {
                let cell = usize::from(body[0]);
                if cell < self.bms.balance_overrides.len() {
                    self.bms.balance_overrides[cell] = body[1];
                }
                Some(None)
            }
            BMS_RESET_COUNTERS if body.len() >= 2 => {
                if body[0] != 0 {
                    self.bms.ah_counter = 0;
                }
                if body[1] != 0 {
                    self.bms.wh_counter = 0;
                }
                Some(None)
            }
            BMS_FORCE_BALANCE if !body.is_empty() => {
                self.bms.force_balance = body[0] != 0;
                Some(None)
            }
            BMS_ZERO_CURRENT_OFFSET => {
                self.bms.current_offset_zeroed = true;
                Some(None)
            }
            GET_IMU_CALIBRATION if body.len() == 4 => {
                let yaw = f64::from(i32::from_be_bytes(body.try_into().ok()?)) / 1e3;
                let mut reply = vec![GET_IMU_CALIBRATION];
                let values = [0.0, 0.0, yaw, 0.012, -0.008, 0.004, 0.045, -0.021, 0.015];
                for val in values {
                    reply.extend(((val * 1e6).round() as i32).to_be_bytes());
                }
                Some(frame::encode(&reply).ok())
            }
            _ => None,
        }
    }

    pub fn current_state(&self) -> (i32, i32, i32, i32, i32, i32) {
        let phase = i32::try_from(self.tick % 160).unwrap();
        let load = 80 - (phase - 80).abs();
        let (current, rpm, duty) = match self.drive {
            Some(DriveOverride::Duty(d)) => {
                let duty_milli = (d * 1000.0).round() as i32;
                let rpm = (d * 52_000.0).round() as i32;
                let current_centi = (d * 4_800.0).round() as i32;
                (current_centi, rpm, duty_milli)
            }
            Some(DriveOverride::Current(amps)) => {
                let current_centi = (amps * 100.0).round() as i32;
                let rpm = (amps * 850.0).round() as i32;
                let duty_milli = ((amps / 60.0).clamp(-0.95, 0.95) * 1000.0).round() as i32;
                (current_centi, rpm, duty_milli)
            }
            Some(DriveOverride::Brake(amps)) => (-(amps * 100.0).round() as i32, 0, 0),
            Some(DriveOverride::Rpm(target)) => {
                let duty_milli =
                    ((f64::from(target) / 55_000.0).clamp(-0.95, 0.95) * 1000.0).round() as i32;
                let current_centi = (f64::from(target) / 14.0).round() as i32;
                (current_centi, target, duty_milli)
            }
            Some(DriveOverride::Position) => (180, 0, 12),
            Some(DriveOverride::Handbrake(amps)) => ((amps * 100.0).round() as i32, 0, 0),
            Some(DriveOverride::EStop) => (0, 0, 0),
            None => self
                .throttle
                .map(|percent| {
                    let percent = i32::from(percent);
                    (50 * percent, 490 * percent, 9 * percent)
                })
                .unwrap_or((120 + 21 * load, 300 + 50 * load, 100 + 8 * load)),
        };
        let voltage = 526 - load / 16;
        let temperature = 268 + load / 5;
        let motor_temp = 326 + load / 3;
        (current, rpm, duty, voltage, temperature, motor_temp)
    }

    pub fn uptime_ms(&self) -> u32 {
        self.tick.saturating_mul(100)
    }

    pub fn sample_waveforms(&self, body: &[u8]) -> Option<Vec<Vec<u8>>> {
        if body.len() < 4 {
            return None;
        }
        let mode = body[0];
        let count = u16::from_be_bytes([body[1], body[2]]).min(512);
        let decimation = body[3].max(1);
        if mode == 0 || count == 0 {
            return Some(Vec::new());
        }
        let (current_centi, rpm, _, voltage_deci, _, _) = self.current_state();
        let peak_current = (f64::from(current_centi.abs()) / 100.0).max(8.0);
        let v_bus = f64::from(voltage_deci) / 10.0;
        let f_sw = 20_000.0_f32;
        let fs = f64::from(f_sw) / f64::from(decimation);
        let f_elec = (f64::from(rpm.abs()) / 60.0).clamp(150.0, 2000.0);

        let mut frames = Vec::with_capacity(usize::from(count));
        for i in 0..count {
            let t = f64::from(i) / fs;
            let theta = 2.0 * PI * f_elec * t;
            // Include slight 5th harmonic for realistic FFT inspection
            let harmonic = 0.08 * peak_current * (5.0 * theta).sin();
            let c1 = (peak_current * theta.sin() + harmonic) as f32;
            let c2 = (peak_current * (theta - 2.0 * PI / 3.0).sin() + harmonic) as f32;
            let c3 = -(c1 + c2);
            let v_half = (v_bus * 0.5) as f32;
            let v_amp = (v_bus * 0.35) as f32;
            let p1 = v_half + v_amp * theta.sin() as f32;
            let p2 = v_half + v_amp * (theta - 2.0 * PI / 3.0).sin() as f32;
            let p3 = v_half + v_amp * (theta + 2.0 * PI / 3.0).sin() as f32;
            let vzero = (p1 + p2 + p3) / 3.0;
            let c_tot = (c1.abs() + c2.abs() + c3.abs()) * 0.5;

            let mut reply = Vec::with_capacity(45);
            reply.push(SAMPLE_PRINT);
            reply.extend((i as i16).to_be_bytes());
            for val in [c1, c2, c3, p1, p2, p3, vzero, c_tot, f_sw] {
                reply.extend(val.to_be_bytes());
            }
            reply.push(1);
            reply.push(((theta.rem_euclid(2.0 * PI) / (2.0 * PI)) * 6.0) as i8 as u8);
            reply.extend(i32::from(i).to_be_bytes());
            frames.push(frame::encode(&reply).ok()?);
        }
        Some(frames)
    }

    pub fn can_status_frames(&self, node: u8) -> Vec<(u32, bool, Vec<u8>)> {
        let (current_centi, rpm, duty_milli, voltage_deci, temp_fet, temp_motor) =
            self.current_state();
        let cycles = (self.tick % 1_000_000) as i32;
        let mut s1 = Vec::with_capacity(8);
        s1.extend(rpm.to_be_bytes());
        s1.extend(((current_centi / 10) as i16).to_be_bytes());
        s1.extend((duty_milli as i16).to_be_bytes());

        let mut s2 = Vec::with_capacity(8);
        s2.extend((cycles * 2).to_be_bytes());
        s2.extend(0i32.to_be_bytes());

        let mut s3 = Vec::with_capacity(8);
        s3.extend((cycles * 100).to_be_bytes());
        s3.extend(0i32.to_be_bytes());

        let mut s4 = Vec::with_capacity(8);
        s4.extend((temp_fet as i16).to_be_bytes());
        s4.extend((temp_motor as i16).to_be_bytes());
        s4.extend(((current_centi / 20) as i16).to_be_bytes());
        s4.extend(((self.pid_position_deg * 50.0).round() as i16).to_be_bytes());

        let mut s5 = Vec::with_capacity(6);
        s5.extend((cycles * 7).to_be_bytes());
        s5.extend((voltage_deci as i16).to_be_bytes());

        vec![
            ((9u32 << 8) | u32::from(node), true, s1),
            ((14u32 << 8) | u32::from(node), true, s2),
            ((15u32 << 8) | u32::from(node), true, s3),
            ((16u32 << 8) | u32::from(node), true, s4),
            ((27u32 << 8) | u32::from(node), true, s5),
        ]
    }

    pub fn configure(&mut self, config: &Configuration) {
        self.metres_per_electrical_rotation = 0.0;
        if let (
            Some(Value::Integer(poles)),
            Some(Value::Decimal(diameter)),
            Some(Value::Decimal(ratio)),
        ) = (
            config.value("si_motor_poles"),
            config.value("si_wheel_diameter"),
            config.value("si_gear_ratio"),
        ) {
            let input = SetupInput::Drivetrain {
                motor_poles: u16::try_from(*poles).unwrap_or(0),
                wheel_diameter_mm: diameter * 1000.0,
                electrical_rpm: 60.0,
                gearing: Gearing::Ratio {
                    motor_per_wheel: *ratio,
                },
            };
            if let Ok(SetupCalculation::Drivetrain { speed_m_s, .. }) = input.calculate() {
                self.metres_per_electrical_rotation = speed_m_s;
            }
        }
    }

    pub fn sample(&mut self, command: u8, can_id: u8) -> Option<Vec<u8>> {
        let phase = i32::try_from(self.tick % 160).unwrap();
        let load = 80 - (phase - 80).abs();
        let (current, rpm, duty, voltage, temperature, motor_temp) = self.current_state();
        let cycles = (self.tick % 1_000_000) as i32;
        let speed = f64::from(rpm) / 60.0 * self.metres_per_electrical_rotation;
        self.distance_m += speed.abs() * 0.1;
        let distance_mm = (self.distance_m * 1000.0).round() as i32;
        let pid_pos_wire = (self.pid_position_deg * 1e6).round() as i32;
        let odometer_wire = self.odometer_m.saturating_add(self.distance_m as u32) as i32;
        let mut bytes = vec![command];
        match command {
            id if id == ReadCommand::MotorTelemetry.id() => {
                append16(&mut bytes, [temperature, motor_temp]);
                append32(&mut bytes, [current, current / 2, 0, current]);
                append16(&mut bytes, [duty]);
                append32(&mut bytes, [rpm]);
                append16(&mut bytes, [voltage]);
                append32(
                    &mut bytes,
                    [cycles, 0, cycles * 50, 0, cycles * 7, cycles * 7],
                );
                bytes.push(0);
                append32(&mut bytes, [pid_pos_wire]);
                bytes.push(can_id);
                append16(&mut bytes, [temperature - 3, temperature, temperature + 3]);
                append32(&mut bytes, [0, 1000 + 60 * load]);
                bytes.push(0);
            }
            id if id == ReadCommand::SetupTelemetry.id() => {
                append16(&mut bytes, [temperature, motor_temp]);
                append32(&mut bytes, [current, current / 2]);
                append16(&mut bytes, [duty]);
                append32(&mut bytes, [rpm, (speed * 1000.0).round() as i32]);
                append16(&mut bytes, [voltage, 830 - cycles / 1500]);
                append32(
                    &mut bytes,
                    [
                        cycles,
                        0,
                        cycles * 50,
                        0,
                        distance_mm,
                        distance_mm,
                        pid_pos_wire,
                    ],
                );
                bytes.extend([0, can_id, 2]);
                append32(&mut bytes, [412_000, odometer_wire, cycles * 100]);
            }
            _ => return None,
        }
        self.tick = self.tick.wrapping_add(1);
        Some(frame::encode(&bytes).expect("fixed telemetry fits the framing limit"))
    }
}

fn append16<const N: usize>(bytes: &mut Vec<u8>, values: [i32; N]) {
    for value in values {
        bytes.extend(
            i16::try_from(value)
                .expect("simulated measurement within wire limits")
                .to_be_bytes(),
        );
    }
}

fn append32<const N: usize>(bytes: &mut Vec<u8>, values: [i32; N]) {
    for value in values {
        bytes.extend(value.to_be_bytes());
    }
}

#[derive(Debug, Default)]
pub(crate) struct InputSweep {
    ppm: usize,
    adc: usize,
}

pub(crate) fn diagnostics(
    kind: DiagnosticKind,
    body: &[u8],
    can_id: u8,
    input: &mut InputSweep,
    telemetry: Option<&SimTelemetry>,
) -> Option<Vec<u8>> {
    let mut bytes = vec![kind.id()];
    let mask = if kind.full_mask().is_none() {
        if !body.is_empty() {
            return None;
        }
        0
    } else {
        u16::from_be_bytes(body.try_into().ok()?)
    };
    match kind {
        DiagnosticKind::Bms => {
            let bms = telemetry.map(|t| &t.bms);
            let ah = bms.map(|b| b.ah_counter).unwrap_or(504);
            let wh = bms.map(|b| b.wh_counter).unwrap_or(8811);
            let charge_ok = bms.map(|b| b.charge_allowed).unwrap_or(true);
            let force_bal = bms.map(|b| b.force_balance).unwrap_or(false);
            let overrides = bms.map(|b| b.balance_overrides).unwrap_or([0; 4]);
            let bal_flags = [
                u8::from(force_bal || overrides[0] == 2 || (overrides[0] == 0)),
                u8::from(force_bal || overrides[1] == 2),
                u8::from(force_bal || overrides[2] == 2),
                u8::from(force_bal || overrides[3] == 2),
            ];
            let current = if bms.is_some_and(|b| b.current_offset_zeroed) {
                0
            } else {
                -820_000
            };
            append32(
                &mut bytes,
                [16_020_000, 16_400_000, current, current, ah, wh],
            );
            bytes.push(4);
            append16(&mut bytes, [4012, 4000, 4008, 4000]);
            bytes.extend(bal_flags);
            bytes.push(2);
            append16(&mut bytes, [2260, 2375, 2450, 2100, 5620, 2375, 815, 973]);
            bytes.push(can_id);
            append_auto(&mut bytes, u16::MAX, [3.5, 5.25, 4.5, 7.5]);
            append16(&mut bytes, [10_132]);
            bytes.push(1);
            let status = match (charge_ok, force_bal) {
                (false, _) => b"Charge Disabled\0".as_slice(),
                (true, true) => b"Balancing\0".as_slice(),
                (true, false) => b"Ready\0".as_slice(),
            };
            bytes.extend(status);
        }
        DiagnosticKind::Imu => {
            bytes.extend(mask.to_be_bytes());
            append_auto(
                &mut bytes,
                mask,
                [
                    -0.02, 0.01, 0.15, 0.02, 0.01, 0.99, 0.05, 0.09, 0.01, 21., 3., 42., 0.997,
                    -0.01, 0.004, 0.075,
                ],
            );
            bytes.push(can_id);
        }
        DiagnosticKind::Stats => {
            bytes.extend(u32::from(mask).to_be_bytes());
            let values = if telemetry.is_some_and(|t| t.stats_reset) {
                [0.0; 11]
            } else {
                [4.1, 8.25, 122., 320., 3.2, 8.5, 28., 39., 31., 46., 95.]
            };
            append_auto(&mut bytes, mask, values);
        }
        DiagnosticKind::Gnss => {
            bytes.extend(u32::from(mask).to_be_bytes());
            // Fixed virtual test coordinate. No host location is read.
            if mask & 1 != 0 {
                bytes.extend(377_749_000_000_000_000i64.to_be_bytes());
            }
            if mask & 2 != 0 {
                bytes.extend((-1_224_194_000_000_000_000i64).to_be_bytes());
            }
            append_auto(&mut bytes, mask >> 2, [17.5, 4.2, 0.8]);
            if mask & (1 << 5) != 0 {
                bytes.extend(46_213_000i32.to_be_bytes());
            }
            if mask & (1 << 6) != 0 {
                bytes.extend(2026i16.to_be_bytes());
            }
            if mask & (1 << 7) != 0 {
                bytes.push(10);
            }
            if mask & (1 << 8) != 0 {
                bytes.push(17);
            }
            append_auto(&mut bytes, mask >> 9, [0.125]);
        }
        DiagnosticKind::Ppm => {
            let samples = [
                [-125_000, 1_475_000],
                [-1_000_000, 1_050_000],
                [1_000_000, 1_950_000],
                [-125_000, 1_475_000],
            ];
            append32(&mut bytes, samples[input.ppm]);
            input.ppm = (input.ppm + 1) % samples.len();
        }
        DiagnosticKind::Adc => {
            let samples = [
                [250_000, 1_252_000, 500_000, 1_895_000],
                [0, 800_000, 0, 850_000],
                [1_000_000, 2_400_000, 1_000_000, 2_500_000],
                [500_000, 1_600_000, 500_000, 1_895_000],
            ];
            append32(&mut bytes, samples[input.adc]);
            input.adc = (input.adc + 1) % samples.len();
        }
        DiagnosticKind::Nunchuk => append32(&mut bytes, [-312_500]),
    }
    Some(frame::encode(&bytes).expect("fixed diagnostics fit the framing limit"))
}

fn append_auto<const N: usize>(bytes: &mut Vec<u8>, mask: u16, values: [f32; N]) {
    for (bit, value) in values.into_iter().enumerate() {
        if mask & (1 << bit) != 0 {
            bytes.extend(value.to_be_bytes());
        }
    }
}
