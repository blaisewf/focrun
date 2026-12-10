// SPDX-License-Identifier: GPL-3.0-or-later

use controller_core::config::{ConfigKind, Configuration, Schema, Value};
use controller_core::input_mapping::{InputMapping, InputRange, MappingError};

const APP8: &[u8] = include_bytes!("../../../resources/schemas/8.00/parameters_appconf.xml.qz");
const APP3: &[u8] = include_bytes!("../../../resources/schemas/3.55/parameters_appconf.xml.qz");

#[test]
fn ppm_mapping_preserves_other_settings_across_firmware_generations() {
    let input = InputMapping::Ppm {
        travel: InputRange {
            min: 1.05,
            max: 1.95,
        },
        neutral: 1.475,
    };
    for asset in [APP3, APP8] {
        let schema = Schema::from_qt_compressed(asset).unwrap();
        let draft = Configuration::defaults(&schema);
        let candidate = input
            .stage(ConfigKind::Application, &schema, &draft)
            .unwrap();
        let changes = draft.diff(&candidate, &schema);
        assert_eq!(changes.len(), 3);
        assert!(changes
            .iter()
            .all(|change| change.key.starts_with("app_ppm_conf.pulse_")));
        assert!(matches!(
            input.stage(ConfigKind::Motor, &schema, &draft),
            Err(MappingError::ApplicationDraft)
        ));
    }
}

#[test]
fn adc_preserves_an_unselected_secondary_channel_and_stages_both_when_requested() {
    let schema = Schema::from_qt_compressed(APP8).unwrap();
    let draft = Configuration::defaults(&schema);
    let stage = |secondary| {
        InputMapping::Adc {
            travel: InputRange { min: 0.8, max: 2.4 },
            neutral: 1.6,
            second_channel: secondary,
        }
        .stage(ConfigKind::Application, &schema, &draft)
    };
    let primary = stage(None).unwrap();
    assert_eq!(
        primary.value("app_adc_conf.voltage2_end"),
        draft.value("app_adc_conf.voltage2_end")
    );
    let both = stage(Some(InputRange {
        min: 0.85,
        max: 2.5,
    }))
    .unwrap();
    assert_eq!(
        both.value("app_adc_conf.voltage2_start"),
        Some(&Value::Decimal(0.85))
    );
    assert_eq!(
        both.value("app_adc_conf.voltage2_end"),
        Some(&Value::Decimal(2.5))
    );
    assert!(matches!(
        stage(Some(InputRange {
            min: 0.85,
            max: 1.0
        })),
        Err(MappingError::SecondaryTravel)
    ));
    assert_eq!(
        draft.value("app_adc_conf.voltage_start"),
        Some(&Value::Decimal(0.6))
    );
}

#[test]
fn mapping_rejects_an_endpoint_neutral_and_ranges_lost_to_rounding() {
    let schema = Schema::from_qt_compressed(APP8).unwrap();
    let draft = Configuration::defaults(&schema);
    let stage = |travel, neutral| {
        InputMapping::Adc {
            travel,
            neutral,
            second_channel: None,
        }
        .stage(ConfigKind::Application, &schema, &draft)
    };
    assert!(matches!(
        stage(InputRange { min: 0.8, max: 1.1 }, 0.95),
        Err(MappingError::AdcTravel)
    ));
    assert!(matches!(
        stage(InputRange { min: 0.8, max: 2.0 }, 0.8),
        Err(MappingError::Neutral)
    ));
    assert!(matches!(
        stage(
            InputRange {
                min: 0.8001,
                max: 1.10049
            },
            0.95
        ),
        Err(MappingError::WireResolution)
    ));
}
