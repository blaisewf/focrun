// SPDX-License-Identifier: GPL-3.0-or-later

use controller_core::config::{ConfigKind, Configuration, Schema, Value};
use controller_core::setup::{CellCutoff, Gearing, SetupCalculation, SetupError, SetupInput};

const SCHEMA: &[u8] = include_bytes!("../../../resources/schemas/8.00/parameters_mcconf.xml.qz");

#[test]
fn cutoff_staging_preserves_other_edits_and_uses_firmware_precision() {
    let schema = Schema::from_qt_compressed(SCHEMA).unwrap();
    let mut original = Configuration::defaults(&schema);
    original
        .set(&schema, "l_current_max", Value::Decimal(37.0))
        .unwrap();
    let cutoff = SetupInput::Battery {
        series_cells: 12,
        per_cell: Some(CellCutoff {
            start_v: 3.4,
            end_v: 3.09,
        }),
    }
    .calculate()
    .unwrap();
    let candidate = cutoff.stage(ConfigKind::Motor, &schema, &original).unwrap();
    assert_eq!(
        candidate.value("l_battery_cut_start"),
        Some(&Value::Decimal(40.8))
    );
    assert_eq!(
        candidate.value("l_battery_cut_end"),
        Some(&Value::Decimal(37.1))
    );
    assert_eq!(
        candidate.value("l_current_max"),
        original.value("l_current_max")
    );
    assert_eq!(
        original.value("l_battery_cut_end"),
        Some(&Value::Decimal(8.0))
    );
    let decoded = schema
        .decode_config(&schema.encode_config(&candidate).unwrap())
        .unwrap();
    assert_eq!(
        decoded.value("l_battery_cut_end"),
        candidate.value("l_battery_cut_end")
    );
    assert!(matches!(
        cutoff.stage(ConfigKind::Application, &schema, &original),
        Err(SetupError::MotorDraft)
    ));
}

#[test]
fn the_firmware_precision_must_preserve_a_requested_taper_range() {
    let schema = Schema::from_qt_compressed(SCHEMA).unwrap();
    let original = Configuration::defaults(&schema);
    let result = SetupInput::Battery {
        series_cells: 12,
        per_cell: Some(CellCutoff {
            start_v: 3.101,
            end_v: 3.100,
        }),
    }
    .calculate()
    .unwrap();
    assert!(matches!(
        result.stage(ConfigKind::Motor, &schema, &original),
        Err(SetupError::WireResolution)
    ));
    assert_eq!(
        original.value("l_battery_cut_start"),
        Some(&Value::Decimal(10.0))
    );
}

#[test]
fn drivetrain_matches_the_upstream_reduction_and_speed_factor() {
    let diameter_mm = 120.0;
    let rpm = -21_000.0;
    let result = SetupInput::Drivetrain {
        motor_poles: 14,
        wheel_diameter_mm: diameter_mm,
        electrical_rpm: rpm,
        gearing: Gearing::Teeth {
            motor: 15,
            wheel: 45,
        },
    }
    .calculate()
    .unwrap();
    let SetupCalculation::Drivetrain {
        shaft_rpm,
        wheel_rpm,
        gear_ratio,
        speed_m_s,
        ..
    } = result
    else {
        panic!("expected drivetrain results");
    };
    assert_eq!((shaft_rpm, wheel_rpm, gear_ratio), (-3000.0, -1000.0, 3.0));
    let upstream_speed_factor = (7.0 * 60.0 * 3.0) / (diameter_mm / 1000.0 * std::f64::consts::PI);
    assert!((speed_m_s - rpm / upstream_speed_factor).abs() < 1e-12);

    let schema = Schema::from_qt_compressed(SCHEMA).unwrap();
    let candidate = result
        .stage(
            ConfigKind::Motor,
            &schema,
            &Configuration::defaults(&schema),
        )
        .unwrap();
    assert_eq!(candidate.value("si_gear_ratio"), Some(&Value::Decimal(3.0)));
    assert_eq!(
        candidate.value("si_wheel_diameter"),
        Some(&Value::Decimal(f64::from(0.12_f32)))
    );
}

#[test]
fn impossible_inputs_fail_before_building_setup_values() {
    let drive = |motor_poles, wheel_diameter_mm, electrical_rpm, gearing| {
        SetupInput::Drivetrain {
            motor_poles,
            wheel_diameter_mm,
            electrical_rpm,
            gearing,
        }
        .calculate()
    };
    assert!(matches!(
        drive(7, 120.0, 0.0, Gearing::Direct),
        Err(SetupError::MotorPoles)
    ));
    assert!(matches!(
        drive(14, 0.0, 0.0, Gearing::Direct),
        Err(SetupError::Diameter)
    ));
    assert!(matches!(
        drive(14, 120.0, f64::INFINITY, Gearing::Direct),
        Err(SetupError::ElectricalRpm)
    ));
    assert!(matches!(
        drive(
            14,
            120.0,
            0.0,
            Gearing::Teeth {
                motor: 0,
                wheel: 45
            }
        ),
        Err(SetupError::Gearing)
    ));
    assert!(matches!(
        SetupInput::Battery {
            series_cells: 1,
            per_cell: Some(CellCutoff {
                start_v: 3.0,
                end_v: 3.1
            })
        }
        .calculate(),
        Err(SetupError::Cutoff)
    ));
}
