// SPDX-License-Identifier: GPL-3.0-or-later

use serde::{Deserialize, Serialize};

use crate::config::{ConfigError, ConfigKind, Configuration, Schema, Value};

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SetupInput {
    Battery {
        series_cells: u16,
        per_cell: Option<CellCutoff>,
    },
    Drivetrain {
        motor_poles: u16,
        wheel_diameter_mm: f64,
        electrical_rpm: f64,
        gearing: Gearing,
    },
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct CellCutoff {
    pub start_v: f64,
    pub end_v: f64,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
pub struct MotorMeasurements {
    pub resistance_mohm: f64,
    pub inductance_uh: f64,
    pub flux_linkage_mwb: f64,
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct NewMotorSetup {
    pub motor_poles: u16,
    pub wheel_diameter_mm: f64,
    pub gear_ratio: f64,
    pub battery_cells: u16,
    pub measurements: MotorMeasurements,
}

impl CellCutoff {
    // The lithium-ion preset from the original VESC Tool battery calculator.
    pub const VESC_LITHIUM_ION: Self = Self {
        start_v: 3.4,
        end_v: 3.1,
    };
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Gearing {
    Direct,
    Teeth { motor: u16, wheel: u16 },
    Ratio { motor_per_wheel: f64 },
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SetupCalculation {
    Battery {
        cutoff_start_v: f64,
        cutoff_end_v: f64,
    },
    Drivetrain {
        motor_poles: u16,
        wheel_diameter_m: f64,
        gear_ratio: f64,
        shaft_rpm: f64,
        wheel_rpm: f64,
        speed_m_s: f64,
    },
}

#[derive(Debug, thiserror::Error)]
pub enum SetupError {
    #[error("enter at least one series cell")]
    CellCount,
    #[error("enter positive cutoff voltages per cell, with the start at or above the end")]
    Cutoff,
    #[error("enter an even number of motor poles, at least two")]
    MotorPoles,
    #[error("enter a positive rolling wheel diameter")]
    Diameter,
    #[error("enter positive tooth counts or a positive gear ratio")]
    Gearing,
    #[error("enter a finite electrical RPM")]
    ElectricalRpm,
    #[error("the inputs produce a value outside the supported numeric range")]
    NumericRange,
    #[error("open a motor configuration before adding setup values to a draft")]
    MotorDraft,
    #[error("this firmware cannot represent the calculated values at its wire precision")]
    WireResolution,
    #[error("enter positive motor resistance, inductance, and flux linkage measurements")]
    MotorMeasurements,
    #[error("this motor schema does not expose a field-oriented control mode")]
    FocUnavailable,
    #[error(transparent)]
    Configuration(#[from] ConfigError),
}

impl NewMotorSetup {
    pub fn stage(
        self,
        kind: ConfigKind,
        schema: &Schema,
        current: &Configuration,
    ) -> Result<Configuration, SetupError> {
        let measurements = self.measurements;
        if ![
            measurements.resistance_mohm,
            measurements.inductance_uh,
            measurements.flux_linkage_mwb,
        ]
        .into_iter()
        .all(positive)
        {
            return Err(SetupError::MotorMeasurements);
        }
        if self.battery_cells == 0 {
            return Err(SetupError::CellCount);
        }
        let geometry = SetupInput::Drivetrain {
            motor_poles: self.motor_poles,
            wheel_diameter_mm: self.wheel_diameter_mm,
            electrical_rpm: 0.0,
            gearing: Gearing::Ratio {
                motor_per_wheel: self.gear_ratio,
            },
        }
        .calculate()?;
        let mut candidate = geometry.stage(kind, schema, current)?;
        let foc = schema
            .parameter("motor_type")
            .and_then(|parameter| {
                parameter
                    .options
                    .iter()
                    .position(|option| option.eq_ignore_ascii_case("FOC"))
            })
            .and_then(|index| i8::try_from(index).ok())
            .ok_or(SetupError::FocUnavailable)?;
        candidate.set_transmitted(schema, "motor_type", Value::Choice(foc))?;
        candidate.set_transmitted(
            schema,
            "si_battery_cells",
            Value::Integer(i64::from(self.battery_cells)),
        )?;
        for (key, value) in [
            ("foc_motor_r", measurements.resistance_mohm / 1000.0),
            ("foc_motor_l", measurements.inductance_uh / 1_000_000.0),
            (
                "foc_motor_flux_linkage",
                measurements.flux_linkage_mwb / 1000.0,
            ),
        ] {
            match candidate.set_transmitted(schema, key, Value::Decimal(value))? {
                Value::Decimal(encoded) if encoded > 0.0 => {}
                _ => return Err(SetupError::WireResolution),
            }
        }
        Ok(candidate)
    }
}

fn positive(value: f64) -> bool {
    value.is_finite() && value > 0.0
}

impl SetupInput {
    pub fn calculate(self) -> Result<SetupCalculation, SetupError> {
        match self {
            Self::Battery {
                series_cells,
                per_cell,
            } => {
                if series_cells == 0 {
                    return Err(SetupError::CellCount);
                }
                let CellCutoff { start_v, end_v } =
                    per_cell.unwrap_or(CellCutoff::VESC_LITHIUM_ION);
                if !positive(end_v) || !start_v.is_finite() || start_v < end_v {
                    return Err(SetupError::Cutoff);
                }
                let cutoff_start_v = start_v * f64::from(series_cells);
                let cutoff_end_v = end_v * f64::from(series_cells);
                if !cutoff_start_v.is_finite() {
                    return Err(SetupError::NumericRange);
                }
                Ok(SetupCalculation::Battery {
                    cutoff_start_v,
                    cutoff_end_v,
                })
            }
            Self::Drivetrain {
                motor_poles,
                wheel_diameter_mm,
                electrical_rpm,
                gearing,
            } => {
                if motor_poles < 2 || motor_poles % 2 != 0 {
                    return Err(SetupError::MotorPoles);
                }
                let wheel_diameter_m = wheel_diameter_mm / 1000.0;
                if !positive(wheel_diameter_m) {
                    return Err(SetupError::Diameter);
                }
                if !electrical_rpm.is_finite() {
                    return Err(SetupError::ElectricalRpm);
                }
                let gear_ratio = match gearing {
                    Gearing::Direct => 1.0,
                    Gearing::Teeth { motor, wheel } if motor > 0 && wheel > 0 => {
                        f64::from(wheel) / f64::from(motor)
                    }
                    Gearing::Ratio { motor_per_wheel } if positive(motor_per_wheel) => {
                        motor_per_wheel
                    }
                    _ => return Err(SetupError::Gearing),
                };
                let shaft_rpm = electrical_rpm / (f64::from(motor_poles) / 2.0);
                let wheel_rpm = shaft_rpm / gear_ratio;
                let speed_m_s = (wheel_rpm / 60.0) * (wheel_diameter_m * std::f64::consts::PI);
                if !wheel_rpm.is_finite() || !(speed_m_s * 3.6).is_finite() {
                    return Err(SetupError::NumericRange);
                }
                Ok(SetupCalculation::Drivetrain {
                    motor_poles,
                    wheel_diameter_m,
                    gear_ratio,
                    shaft_rpm,
                    wheel_rpm,
                    speed_m_s,
                })
            }
        }
    }
}

impl SetupCalculation {
    pub fn stage(
        self,
        kind: ConfigKind,
        schema: &Schema,
        current: &Configuration,
    ) -> Result<Configuration, SetupError> {
        if kind != ConfigKind::Motor {
            return Err(SetupError::MotorDraft);
        }
        let mut candidate = current.clone();
        let mut stage_decimal =
            |key, value| match candidate.set_transmitted(schema, key, Value::Decimal(value))? {
                Value::Decimal(encoded) if encoded > 0.0 => Ok(encoded),
                _ => Err(SetupError::WireResolution),
            };
        match self {
            Self::Battery {
                cutoff_start_v,
                cutoff_end_v,
            } => {
                let start = stage_decimal("l_battery_cut_start", cutoff_start_v)?;
                let end = stage_decimal("l_battery_cut_end", cutoff_end_v)?;
                if start < end || (start == end && cutoff_start_v > cutoff_end_v) {
                    return Err(SetupError::WireResolution);
                }
            }
            Self::Drivetrain {
                motor_poles,
                wheel_diameter_m,
                gear_ratio,
                ..
            } => {
                stage_decimal("si_gear_ratio", gear_ratio)?;
                stage_decimal("si_wheel_diameter", wheel_diameter_m)?;
                candidate.set_transmitted(
                    schema,
                    "si_motor_poles",
                    Value::Integer(i64::from(motor_poles)),
                )?;
            }
        }
        Ok(candidate)
    }
}
