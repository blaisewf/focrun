// SPDX-License-Identifier: GPL-3.0-or-later

use controller_core::config::{ConfigKind, ConfigWritePlan, Schema, Value, WritePlanError};
use controller_core::frame::{encode, Decoder};
use controller_core::read_command::ReadCommand;
use controller_core::setup::NewMotorSetup;
use controller_core::telemetry::SetupTelemetry;
use virtual_controller::{VirtualController, DEMO_CAN_ID};

#[test]
fn config_write_requires_fresh_baseline_and_verifies_readback_on_the_target() {
    let schema = Schema::from_qt_compressed(include_bytes!(
        "../../../resources/schemas/3.55/parameters_mcconf.xml.qz"
    ))
    .unwrap();
    let mut device = VirtualController::demo().unwrap();
    let read = ReadCommand::MotorConfig;
    let route = Some(DEMO_CAN_ID);
    let original = query(&mut device, &read.request(route)).unwrap();
    let defaults_before = query(&mut device, &ReadCommand::MotorDefaults.request(route)).unwrap();
    let local_before = query(&mut device, &read.request(None)).unwrap();
    let body = read.reply_body(&original).unwrap();
    let mut draft = schema.decode_config(body).unwrap();
    draft
        .set(&schema, "l_current_max", Value::Decimal(37.))
        .unwrap();

    let plan = ConfigWritePlan::new(&schema, ConfigKind::Motor, body, &draft).unwrap();
    plan.check_baseline(&original).unwrap();
    assert!(matches!(
        plan.check_baseline(&local_before),
        Err(WritePlanError::StaleBaseline)
    ));
    let ack = query(&mut device, &plan.request(route).unwrap()).unwrap();
    assert!(plan.accepts_acknowledgement(&ack));
    let readback = query(&mut device, &read.request(route)).unwrap();
    plan.verify(&readback).unwrap();
    assert!(matches!(
        plan.check_baseline(&readback),
        Err(WritePlanError::StaleBaseline)
    ));
    assert_eq!(
        schema
            .decode_config(read.reply_body(&readback).unwrap())
            .unwrap()
            .value("l_current_max"),
        Some(&Value::Decimal(37.))
    );
    assert_eq!(
        query(&mut device, &read.request(None)).unwrap(),
        local_before
    );
    assert_eq!(
        query(&mut device, &ReadCommand::MotorDefaults.request(route)).unwrap(),
        defaults_before
    );

    let mut malformed = plan.request(route).unwrap();
    malformed[3] ^= 0xff;
    assert!(query(&mut device, &malformed).is_none());
    assert_eq!(query(&mut device, &read.request(route)).unwrap(), readback);
}

fn query(device: &mut VirtualController, request: &[u8]) -> Option<Vec<u8>> {
    let framed = encode(request).unwrap();
    let mut decoder = Decoder::default();
    let mut answer = None;
    for chunk in framed.chunks(3) {
        device.receive(chunk, |bytes| {
            decoder.push(bytes, |reply| answer = Some(reply.to_vec()))
        });
    }
    answer
}

#[test]
fn virtual_setup_measures_then_writes_only_the_reviewed_target() {
    let schema = Schema::from_qt_compressed(include_bytes!(
        "../../../resources/schemas/3.55/parameters_mcconf.xml.qz"
    ))
    .unwrap();
    let mut device = VirtualController::demo().unwrap();
    let target = Some(DEMO_CAN_ID);
    let motor = ReadCommand::MotorConfig;
    let baseline_reply = query(&mut device, &motor.request(target)).unwrap();
    let baseline = motor.reply_body(&baseline_reply).unwrap();
    let current = schema.decode_config(baseline).unwrap();
    let measurements = device.motor_measurements(target).unwrap();
    let draft = NewMotorSetup {
        motor_poles: 14,
        wheel_diameter_mm: 120.0,
        gear_ratio: 1.0,
        battery_cells: 12,
        measurements,
    }
    .stage(ConfigKind::Motor, &schema, &current)
    .unwrap();
    assert_eq!(draft.value("l_current_max"), current.value("l_current_max"));
    assert_eq!(
        draft.value("l_battery_cut_start"),
        current.value("l_battery_cut_start")
    );
    assert_eq!(
        query(&mut device, &motor.request(target)).unwrap(),
        baseline_reply
    );

    assert!(device.set_throttle(target, Some(50)));
    let setup = ReadCommand::SetupTelemetry;
    let before =
        SetupTelemetry::parse(&query(&mut device, &setup.request(target)).unwrap()).unwrap();
    let plan = ConfigWritePlan::new(&schema, ConfigKind::Motor, baseline, &draft).unwrap();
    let ack = query(&mut device, &plan.request(target).unwrap()).unwrap();
    assert!(plan.accepts_acknowledgement(&ack));
    plan.verify(&query(&mut device, &motor.request(target)).unwrap())
        .unwrap();
    let after =
        SetupTelemetry::parse(&query(&mut device, &setup.request(target)).unwrap()).unwrap();
    assert_eq!(before.input_current_a, after.input_current_a);
    assert!(after.speed_m_s > before.speed_m_s);
    assert!(!device.set_throttle(target, Some(101)));
    assert!(device.set_throttle(target, Some(0)));
    let stopped =
        SetupTelemetry::parse(&query(&mut device, &setup.request(target)).unwrap()).unwrap();
    assert_eq!(
        (stopped.speed_m_s, stopped.input_current_a),
        (Some(0.0), Some(0.0))
    );
}
