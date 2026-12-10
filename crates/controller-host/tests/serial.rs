// SPDX-License-Identifier: GPL-3.0-or-later
#![cfg(target_os = "linux")]

use std::io::{Read, Write};
use std::time::Duration;

use controller_core::read_command::ReadCommand;
use controller_core::telemetry::MotorTelemetry;
use controller_core::version::FirmwareVersion;
use controller_host::serial::SerialLink;
use serialport::{SerialPort, TTYPort};
use virtual_controller::{VirtualController, DEMO_CAN_ID};

#[test]
fn serial_link_reads_identity_and_telemetry_over_a_pseudo_terminal() {
    let (mut master, slave) = TTYPort::pair().unwrap();
    let name = slave.name().unwrap();
    drop(slave);
    let mut link = SerialLink::open(&name, 115_200).unwrap();
    master.set_timeout(Duration::from_secs(3)).unwrap();
    let server = std::thread::spawn(move || {
        let mut controller = VirtualController::demo().unwrap();
        let mut buffer = [0; 128];
        let mut responses = 0;
        while responses < 2 {
            let count = master.read(&mut buffer).unwrap();
            controller.receive(&buffer[..count], |reply| {
                for part in reply.chunks(7) {
                    master.write_all(part).unwrap();
                }
                responses += 1;
            });
        }
        // Keep the master alive until the reader has consumed the last reply.
        master
    });
    let reply = link.read(ReadCommand::FirmwareVersion, None).unwrap();
    assert_eq!(
        FirmwareVersion::parse(&reply).unwrap().hardware_name,
        "SIM-LOCAL"
    );
    let reply = link
        .read(ReadCommand::MotorTelemetry, Some(DEMO_CAN_ID))
        .unwrap();
    assert_eq!(
        MotorTelemetry::parse(&reply).unwrap().controller_id,
        Some(DEMO_CAN_ID)
    );
    server.join().unwrap();
}
