// SPDX-License-Identifier: GPL-3.0-or-later

use controller_core::telemetry::{MotorTelemetry, SetupTelemetry, TelemetryError, TelemetryKind};

#[test]
fn selective_motor_telemetry_keeps_missing_values_distinct_from_zero() {
    // Voltage, q-axis voltage, and the status byte. The selective layout
    // transmits each selected field independently.
    let payload = [
        50, 0x00, 0x30, 0x01, 0x00, 0x02, 0x10, 0xff, 0xff, 0xe9, 0x7c, 3,
    ];
    let telemetry = MotorTelemetry::parse(&payload).unwrap();
    assert_eq!(telemetry.fet_temperature_c, None);
    assert_eq!(telemetry.input_voltage_v, Some(52.8));
    assert_eq!(telemetry.q_voltage_v, Some(-5.764));
    let status = telemetry.status.unwrap();
    assert!(status.timed_out && status.kill_switch_active);
    assert_eq!(
        TelemetryKind::Motor.request(Some(9), telemetry.mask),
        [34, 9, 50, 0, 0x30, 1, 0]
    );
    assert!(matches!(
        MotorTelemetry::parse(&payload[..payload.len() - 1]),
        Err(TelemetryError::Truncated("status"))
    ));
}

#[test]
fn original_full_motor_reply_can_end_after_fault() {
    let mut payload = vec![0; 54];
    payload[0] = 4;
    payload[53] = 2;
    let telemetry = MotorTelemetry::parse(&payload).unwrap();
    assert_eq!(telemetry.fault_code, Some(2));
    assert_eq!(telemetry.pid_position, None);
    assert_eq!(telemetry.controller_id, None);
    assert_eq!(telemetry.electrical_rpm, Some(0));
    payload.push(0);
    assert!(matches!(
        MotorTelemetry::parse(&payload),
        Err(TelemetryError::Truncated("PID position"))
    ));
}

#[test]
fn setup_telemetry_uses_unsigned_counters_and_keeps_unknown_fields() {
    let payload = [
        51, 0x00, 0x50, 0x00, 0x40, 0xff, 0xff, 0xfc, 0x18, 0xff, 0xff, 0xff, 0xfe, 0xab,
    ];
    let telemetry = SetupTelemetry::parse(&payload).unwrap();
    assert_eq!(telemetry.speed_m_s, Some(-1.));
    assert_eq!(telemetry.odometer_m, Some(0xffff_fffe));
    assert_eq!(telemetry.unknown_tail, [0xab]);
    assert!(matches!(
        MotorTelemetry::parse(&payload),
        Err(TelemetryError::WrongCommand("motor"))
    ));
}
