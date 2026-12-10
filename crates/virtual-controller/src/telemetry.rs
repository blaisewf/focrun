// SPDX-License-Identifier: GPL-3.0-or-later

use controller_core::config::{Configuration, Value};
use controller_core::read_command::ReadCommand;
use controller_core::setup::{Gearing, SetupCalculation, SetupInput};
use controller_core::{diagnostics::DiagnosticKind, frame};

/// Deterministic measurement generator. One tick represents the next sample
/// requested by a test or the live simulator.
#[derive(Debug)]
pub(crate) struct SimTelemetry {
    tick: u32,
    throttle: Option<u8>,
    metres_per_electrical_rotation: f64,
    distance_m: f64,
}

impl SimTelemetry {
    pub fn from_configuration(config: &Configuration) -> Self {
        let mut plant = Self {
            tick: 0,
            throttle: None,
            metres_per_electrical_rotation: 0.0,
            distance_m: 0.0,
        };
        plant.configure(config);
        plant
    }

    pub fn set_throttle(&mut self, percent: Option<u8>) {
        self.throttle = percent;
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
        let (current, rpm, duty) = self
            .throttle
            .map(|percent| {
                let percent = i32::from(percent);
                (50 * percent, 490 * percent, 9 * percent)
            })
            .unwrap_or((120 + 21 * load, 300 + 50 * load, 100 + 8 * load));
        let voltage = 526 - load / 16;
        let temperature = 268 + load / 5;
        let motor_temp = 326 + load / 3;
        let cycles = (self.tick % 1_000_000) as i32;
        let speed = f64::from(rpm) / 60.0 * self.metres_per_electrical_rotation;
        self.distance_m += speed.abs() * 0.1;
        let distance_mm = (self.distance_m * 1000.0).round() as i32;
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
                append32(&mut bytes, [0]);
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
                    [cycles, 0, cycles * 50, 0, distance_mm, distance_mm, 0],
                );
                bytes.extend([0, can_id, 2]);
                append32(&mut bytes, [412_000, self.distance_m as i32, cycles * 100]);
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
            append32(
                &mut bytes,
                [16_020_000, 16_400_000, -820_000, -817_000, 504, 8811],
            );
            bytes.push(4);
            append16(&mut bytes, [4012, 4000, 4008, 4000]);
            bytes.extend([1, 0, 0, 0, 2]);
            append16(&mut bytes, [2260, 2375, 2450, 2100, 5620, 2375, 815, 973]);
            bytes.push(can_id);
            append_auto(&mut bytes, u16::MAX, [3.5, 5.25, 4.5, 7.5]);
            append16(&mut bytes, [10_132]);
            bytes.push(1);
            bytes.extend(b"Ready\0");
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
            append_auto(
                &mut bytes,
                mask,
                [4.1, 8.25, 122., 320., 3.2, 8.5, 28., 39., 31., 46., 95.],
            );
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
