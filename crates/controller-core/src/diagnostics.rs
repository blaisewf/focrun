// SPDX-License-Identifier: GPL-3.0-or-later
// Wire layouts based on VESC Tool commands.cpp and VESC firmware comm/commands.c and bms.c.
// Copyright Benjamin Vedder and contributors.

use crate::wire_float::auto_float_value;
use serde::{Deserialize, Serialize};

#[derive(Debug, Copy, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiagnosticKind {
    Bms,
    Imu,
    Stats,
    Gnss,
    Ppm,
    Adc,
    Nunchuk,
}

impl DiagnosticKind {
    pub const fn id(self) -> u8 {
        match self {
            Self::Bms => 96,
            Self::Imu => 65,
            Self::Stats => 128,
            Self::Gnss => 150,
            Self::Ppm => 31,
            Self::Adc => 32,
            Self::Nunchuk => 33,
        }
    }

    pub const fn from_id(id: u8) -> Option<Self> {
        match id {
            96 => Some(Self::Bms),
            65 => Some(Self::Imu),
            128 => Some(Self::Stats),
            150 => Some(Self::Gnss),
            31 => Some(Self::Ppm),
            32 => Some(Self::Adc),
            33 => Some(Self::Nunchuk),
            _ => None,
        }
    }

    pub const fn full_mask(self) -> Option<u16> {
        match self {
            Self::Bms | Self::Ppm | Self::Adc | Self::Nunchuk => None,
            Self::Imu => Some(u16::MAX),
            Self::Stats => Some(0x07ff),
            Self::Gnss => Some(0x03ff),
        }
    }
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum DiagnosticError {
    #[error("expected a controller diagnostics reply")]
    WrongCommand,
    #[error("truncated diagnostics field {0}")]
    Truncated(&'static str),
    #[error("non-finite diagnostics field {0}")]
    NonFinite(&'static str),
    #[error("unexpected trailing data in the input diagnostics reply")]
    TrailingInputData,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", content = "values", rename_all = "snake_case")]
pub enum DiagnosticSnapshot {
    Bms(Box<BmsValues>),
    Imu(ImuValues),
    Stats(StatsValues),
    Gnss(GnssValues),
    Ppm {
        level: f64,
        pulse_ms: f64,
    },
    Adc {
        level_1: f64,
        voltage_1_v: f64,
        level_2: f64,
        voltage_2_v: f64,
    },
    Nunchuk {
        level: f64,
    },
}

impl DiagnosticSnapshot {
    pub fn parse(payload: &[u8]) -> Result<Self, DiagnosticError> {
        let (kind, bytes) = payload
            .split_first()
            .and_then(|(&id, bytes)| Some((DiagnosticKind::from_id(id)?, bytes)))
            .ok_or(DiagnosticError::WrongCommand)?;
        let mut reader = Reader(bytes);
        let input = match kind {
            DiagnosticKind::Bms => return Ok(Self::Bms(Box::new(BmsValues::parse(reader)?))),
            DiagnosticKind::Imu => return Ok(Self::Imu(ImuValues::parse(reader)?)),
            DiagnosticKind::Stats => return Ok(Self::Stats(StatsValues::parse(reader)?)),
            DiagnosticKind::Gnss => return Ok(Self::Gnss(GnssValues::parse(reader)?)),
            DiagnosticKind::Ppm => Self::Ppm {
                level: reader.fixed32("decoded PPM level", 1e6)?,
                pulse_ms: reader.fixed32("PPM pulse width", 1e6)?,
            },
            DiagnosticKind::Adc => Self::Adc {
                level_1: reader.fixed32("decoded ADC 1 level", 1e6)?,
                voltage_1_v: reader.fixed32("ADC 1 voltage", 1e6)?,
                level_2: reader.fixed32("decoded ADC 2 level", 1e6)?,
                voltage_2_v: reader.fixed32("ADC 2 voltage", 1e6)?,
            },
            DiagnosticKind::Nunchuk => Self::Nunchuk {
                level: reader.fixed32("decoded Nunchuk level", 1e6)?,
            },
        };
        if !reader.0.is_empty() {
            return Err(DiagnosticError::TrailingInputData);
        }
        Ok(input)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct BmsValues {
    pub pack_voltage_v: f64,
    pub charge_voltage_v: f64,
    pub input_current_a: f64,
    pub measured_current_a: f64,
    pub amp_hours: f64,
    pub watt_hours: f64,
    pub cells: Vec<BmsCell>,
    pub sensor_temperatures_c: Vec<f64>,
    pub chip_temperature_c: f64,
    pub humidity_sensor_temperature_c: f64,
    pub humidity_percent: f64,
    pub highest_cell_temperature_c: f64,
    pub charge_ratio: Option<f64>,
    pub health_ratio: Option<f64>,
    pub can_id: Option<u8>,
    pub totals: Option<BmsTotals>,
    pub pressure_pa: Option<f64>,
    pub data_version: Option<u8>,
    pub status: Option<String>,
    pub unknown_tail: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct BmsCell {
    pub voltage_v: f64,
    pub balancing: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct BmsTotals {
    pub amp_hours_charged: f64,
    pub watt_hours_charged: f64,
    pub amp_hours_discharged: f64,
    pub watt_hours_discharged: f64,
}

impl BmsValues {
    fn parse(mut r: Reader<'_>) -> Result<Self, DiagnosticError> {
        let pack_voltage_v = r.fixed32("pack voltage", 1e6)?;
        let charge_voltage_v = r.fixed32("charge voltage", 1e6)?;
        let input_current_a = r.fixed32("input current", 1e6)?;
        let measured_current_a = r.fixed32("measured current", 1e6)?;
        let amp_hours = r.fixed32("amp-hours", 1e3)?;
        let watt_hours = r.fixed32("watt-hours", 1e3)?;
        let cell_count = r.byte("cell count")?;
        let mut cells = Vec::with_capacity(cell_count.into());
        for _ in 0..cell_count {
            cells.push(BmsCell {
                voltage_v: r.fixed16("cell voltage", 1e3)?,
                balancing: false,
            });
        }
        for cell in &mut cells {
            cell.balancing = r.byte("balancing state")? != 0;
        }
        let sensor_count = r.byte("temperature sensor count")?;
        let sensor_temperatures_c = (0..sensor_count)
            .map(|_| r.fixed16("sensor temperature", 1e2))
            .collect::<Result<_, _>>()?;
        let chip_temperature_c = r.fixed16("monitor chip temperature", 1e2)?;
        let humidity_sensor_temperature_c = r.fixed16("humidity sensor temperature", 1e2)?;
        let humidity_percent = r.fixed16("humidity", 1e2)?;
        let highest_cell_temperature_c = r.fixed16("highest cell temperature", 1e2)?;
        let charge_ratio = r.optional_fixed16(1e3);
        let health_ratio = r.optional_fixed16(1e3);
        let can_id = r.optional_byte();
        let totals = if r.0.len() >= 16 {
            Some(BmsTotals {
                amp_hours_charged: r.auto("amp-hours charged")?,
                watt_hours_charged: r.auto("watt-hours charged")?,
                amp_hours_discharged: r.auto("amp-hours discharged")?,
                watt_hours_discharged: r.auto("watt-hours discharged")?,
            })
        } else {
            None
        };
        let pressure_pa = r.optional_fixed16(1e-1);
        let data_version = r.optional_byte();
        let status = (!r.0.is_empty()).then(|| {
            let count = r.0.iter().position(|&b| b == 0).unwrap_or(r.0.len());
            let text = String::from_utf8_lossy(&r.0[..count]).into_owned();
            r.0 = r.0.get(count + 1..).unwrap_or_default();
            text
        });
        Ok(Self {
            pack_voltage_v,
            charge_voltage_v,
            input_current_a,
            measured_current_a,
            amp_hours,
            watt_hours,
            cells,
            sensor_temperatures_c,
            chip_temperature_c,
            humidity_sensor_temperature_c,
            humidity_percent,
            highest_cell_temperature_c,
            charge_ratio,
            health_ratio,
            can_id,
            totals,
            pressure_pa,
            data_version,
            status,
            unknown_tail: r.0.to_vec(),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ImuValues {
    pub mask: u16,
    pub attitude_rad: [Option<f64>; 3],
    pub acceleration_g: [Option<f64>; 3],
    pub rotation_deg_s: [Option<f64>; 3],
    pub magnetic_field: [Option<f64>; 3],
    pub quaternion: [Option<f64>; 4],
    pub controller_id: Option<u8>,
    pub unknown_tail: Vec<u8>,
}

impl ImuValues {
    fn parse(mut r: Reader<'_>) -> Result<Self, DiagnosticError> {
        let mask = u16::from_be_bytes(r.take("mask")?);
        let mut fields = Masked {
            mask: mask.into(),
            reader: r,
        };
        let mut axes = |first, names: [&'static str; 3]| {
            let [x, y, z] = names;
            Ok([
                fields.auto(first, x)?,
                fields.auto(first + 1, y)?,
                fields.auto(first + 2, z)?,
            ])
        };
        Ok(Self {
            mask,
            attitude_rad: axes(0, ["roll", "pitch", "yaw"])?,
            acceleration_g: axes(3, ["acceleration X", "acceleration Y", "acceleration Z"])?,
            rotation_deg_s: axes(6, ["rotation X", "rotation Y", "rotation Z"])?,
            magnetic_field: axes(
                9,
                ["magnetic field X", "magnetic field Y", "magnetic field Z"],
            )?,
            quaternion: [
                fields.auto(12, "quaternion W")?,
                fields.auto(13, "quaternion X")?,
                fields.auto(14, "quaternion Y")?,
                fields.auto(15, "quaternion Z")?,
            ],
            controller_id: fields.reader.optional_byte(),
            unknown_tail: fields.reader.0.to_vec(),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct StatsValues {
    pub mask: u32,
    pub average_speed_m_s: Option<f64>,
    pub peak_speed_m_s: Option<f64>,
    pub average_power_w: Option<f64>,
    pub peak_power_w: Option<f64>,
    pub average_current_a: Option<f64>,
    pub peak_current_a: Option<f64>,
    pub average_fet_temperature_c: Option<f64>,
    pub peak_fet_temperature_c: Option<f64>,
    pub average_motor_temperature_c: Option<f64>,
    pub peak_motor_temperature_c: Option<f64>,
    pub elapsed_s: Option<f64>,
    pub unknown_tail: Vec<u8>,
}

impl StatsValues {
    fn parse(r: Reader<'_>) -> Result<Self, DiagnosticError> {
        let mut fields = Masked::read_u32(r)?;
        Ok(Self {
            mask: fields.mask,
            average_speed_m_s: fields.auto(0, "average speed")?,
            peak_speed_m_s: fields.auto(1, "peak speed")?,
            average_power_w: fields.auto(2, "average power")?,
            peak_power_w: fields.auto(3, "peak power")?,
            average_current_a: fields.auto(4, "average current")?,
            peak_current_a: fields.auto(5, "peak current")?,
            average_fet_temperature_c: fields.auto(6, "average FET temperature")?,
            peak_fet_temperature_c: fields.auto(7, "peak FET temperature")?,
            average_motor_temperature_c: fields.auto(8, "average motor temperature")?,
            peak_motor_temperature_c: fields.auto(9, "peak motor temperature")?,
            elapsed_s: fields.auto(10, "sample duration")?,
            unknown_tail: fields.reader.0.to_vec(),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct GnssValues {
    pub mask: u32,
    pub latitude_deg: Option<f64>,
    pub longitude_deg: Option<f64>,
    pub altitude_m: Option<f64>,
    pub speed_m_s: Option<f64>,
    pub horizontal_dilution: Option<f64>,
    pub milliseconds_today: Option<i32>,
    pub year: Option<i16>,
    pub month: Option<i8>,
    pub day: Option<i8>,
    pub age_s: Option<f64>,
    pub unknown_tail: Vec<u8>,
}

impl GnssValues {
    fn parse(r: Reader<'_>) -> Result<Self, DiagnosticError> {
        let mut fields = Masked::read_u32(r)?;
        Ok(Self {
            mask: fields.mask,
            latitude_deg: fields.read(0, "latitude", |b| i64::from_be_bytes(b) as f64 / 1e16)?,
            longitude_deg: fields.read(1, "longitude", |b| i64::from_be_bytes(b) as f64 / 1e16)?,
            altitude_m: fields.auto(2, "altitude")?,
            speed_m_s: fields.auto(3, "ground speed")?,
            horizontal_dilution: fields.auto(4, "horizontal dilution")?,
            milliseconds_today: fields.read(5, "time of day", i32::from_be_bytes)?,
            year: fields.read(6, "year", i16::from_be_bytes)?,
            month: fields.read(7, "month", i8::from_be_bytes)?,
            day: fields.read(8, "day", i8::from_be_bytes)?,
            age_s: fields.auto(9, "fix age")?,
            unknown_tail: fields.reader.0.to_vec(),
        })
    }
}

struct Masked<'a> {
    mask: u32,
    reader: Reader<'a>,
}

impl<'a> Masked<'a> {
    fn read_u32(mut reader: Reader<'a>) -> Result<Self, DiagnosticError> {
        Ok(Self {
            mask: u32::from_be_bytes(reader.take("mask")?),
            reader,
        })
    }

    fn read<const N: usize, T>(
        &mut self,
        bit: u8,
        name: &'static str,
        decode: impl FnOnce([u8; N]) -> T,
    ) -> Result<Option<T>, DiagnosticError> {
        (self.mask & (1 << bit) != 0)
            .then(|| self.reader.take(name).map(decode))
            .transpose()
    }

    fn auto(&mut self, bit: u8, name: &'static str) -> Result<Option<f64>, DiagnosticError> {
        (self.mask & (1 << bit) != 0)
            .then(|| self.reader.auto(name))
            .transpose()
    }
}

struct Reader<'a>(&'a [u8]);

impl Reader<'_> {
    fn take_optional<const N: usize>(&mut self) -> Option<[u8; N]> {
        let (bytes, remainder) = self.0.split_first_chunk()?;
        self.0 = remainder;
        Some(*bytes)
    }

    fn take<const N: usize>(&mut self, name: &'static str) -> Result<[u8; N], DiagnosticError> {
        self.take_optional().ok_or(DiagnosticError::Truncated(name))
    }

    fn auto(&mut self, name: &'static str) -> Result<f64, DiagnosticError> {
        auto_float_value(u32::from_be_bytes(self.take(name)?))
            .ok_or(DiagnosticError::NonFinite(name))
    }

    fn byte(&mut self, name: &'static str) -> Result<u8, DiagnosticError> {
        self.take(name).map(u8::from_be_bytes)
    }

    fn optional_byte(&mut self) -> Option<u8> {
        self.take_optional().map(u8::from_be_bytes)
    }

    fn fixed32(&mut self, name: &'static str, scale: f64) -> Result<f64, DiagnosticError> {
        Ok(f64::from(i32::from_be_bytes(self.take(name)?)) / scale)
    }

    fn fixed16(&mut self, name: &'static str, scale: f64) -> Result<f64, DiagnosticError> {
        self.optional_fixed16(scale)
            .ok_or(DiagnosticError::Truncated(name))
    }

    fn optional_fixed16(&mut self, scale: f64) -> Option<f64> {
        Some(f64::from(i16::from_be_bytes(self.take_optional()?)) / scale)
    }
}

#[cfg(test)]
mod tests {
    use super::{DiagnosticError, DiagnosticSnapshot};

    #[test]
    fn input_diagnostics_reject_partial_or_extended_replies() {
        assert_eq!(
            DiagnosticSnapshot::parse(&[31, 0, 0, 0, 0]),
            Err(DiagnosticError::Truncated("PPM pulse width"))
        );
        assert_eq!(
            DiagnosticSnapshot::parse(&[33, 0, 0, 0, 0, 0]),
            Err(DiagnosticError::TrailingInputData)
        );
    }
}
