// SPDX-License-Identifier: GPL-3.0-or-later

use serde::Deserialize;

use crate::config::{ConfigError, ConfigKind, Configuration, Schema, Value};

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct InputRange {
    pub min: f64,
    pub max: f64,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum InputMapping {
    Ppm {
        travel: InputRange,
        neutral: f64,
    },
    Adc {
        travel: InputRange,
        neutral: f64,
        second_channel: Option<InputRange>,
    },
}

#[derive(Debug, thiserror::Error)]
pub enum MappingError {
    #[error("open an application configuration before staging input mapping")]
    ApplicationDraft,
    #[error("PPM travel must span more than 0.4 ms")]
    PpmTravel,
    #[error("ADC 1 travel must span more than 0.3 V")]
    AdcTravel,
    #[error("ADC 2 travel must span more than 0.3 V")]
    SecondaryTravel,
    #[error("neutral must fall strictly between the measured endpoints")]
    Neutral,
    #[error("the selected firmware cannot preserve the measured range and neutral at its wire precision")]
    WireResolution,
    #[error(transparent)]
    Configuration(#[from] ConfigError),
}

struct Channels {
    start: &'static str,
    end: &'static str,
    neutral: Option<&'static str>,
    min_span: f64,
}

const PPM: Channels = Channels {
    start: "app_ppm_conf.pulse_start",
    end: "app_ppm_conf.pulse_end",
    neutral: Some("app_ppm_conf.pulse_center"),
    min_span: 0.4,
};
const ADC1: Channels = Channels {
    start: "app_adc_conf.voltage_start",
    end: "app_adc_conf.voltage_end",
    neutral: Some("app_adc_conf.voltage_center"),
    min_span: 0.3,
};
const ADC2: Channels = Channels {
    start: "app_adc_conf.voltage2_start",
    end: "app_adc_conf.voltage2_end",
    neutral: None,
    min_span: 0.3,
};

impl InputRange {
    fn spans(self, threshold: f64) -> bool {
        // Avoid passing a range exactly at the limit because of binary rounding.
        self.min.is_finite()
            && self.min >= 0.0
            && self.max.is_finite()
            && self.max - self.min - threshold > 1e-12
    }

    fn contains_neutral(self, neutral: f64) -> bool {
        self.min < neutral && neutral < self.max
    }
}

impl InputMapping {
    pub fn stage(
        self,
        kind: ConfigKind,
        schema: &Schema,
        current: &Configuration,
    ) -> Result<Configuration, MappingError> {
        if kind != ConfigKind::Application {
            return Err(MappingError::ApplicationDraft);
        }
        let mut candidate = current.clone();
        match self {
            Self::Ppm { travel, neutral } => {
                if travel.min < 0.001 || !travel.spans(PPM.min_span) {
                    return Err(MappingError::PpmTravel);
                }
                PPM.stage(schema, &mut candidate, travel, neutral)?;
            }
            Self::Adc {
                travel,
                neutral,
                second_channel,
            } => {
                if !travel.spans(ADC1.min_span) {
                    return Err(MappingError::AdcTravel);
                }
                ADC1.stage(schema, &mut candidate, travel, neutral)?;
                if let Some(travel) = second_channel {
                    if !travel.spans(ADC2.min_span) {
                        return Err(MappingError::SecondaryTravel);
                    }
                    ADC2.stage(schema, &mut candidate, travel, 0.0)?;
                }
            }
        }
        Ok(candidate)
    }
}

impl Channels {
    fn stage(
        &self,
        schema: &Schema,
        candidate: &mut Configuration,
        travel: InputRange,
        neutral: f64,
    ) -> Result<(), MappingError> {
        if self.neutral.is_some() && !travel.contains_neutral(neutral) {
            return Err(MappingError::Neutral);
        }
        let mut set_decimal =
            |key, value| match candidate.set_transmitted(schema, key, Value::Decimal(value))? {
                Value::Decimal(encoded) => Ok(encoded),
                _ => Err(MappingError::WireResolution),
            };
        let rounded = InputRange {
            min: set_decimal(self.start, travel.min)?,
            max: set_decimal(self.end, travel.max)?,
        };
        if !rounded.spans(self.min_span) {
            return Err(MappingError::WireResolution);
        }
        if let Some(key) = self.neutral {
            if !rounded.contains_neutral(set_decimal(key, neutral)?) {
                return Err(MappingError::WireResolution);
            }
        }
        Ok(())
    }
}
