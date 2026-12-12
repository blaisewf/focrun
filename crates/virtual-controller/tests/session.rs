// SPDX-License-Identifier: GPL-3.0-or-later

use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::time::Duration;

use controller_core::frame::{self, Decoder};
use controller_core::version::{version_request, FirmwareVersion};
use virtual_controller::{VirtualController, DEMO_CAN, DEMO_CAN_ID, DEMO_LOCAL};

#[test]
fn discovers_local_and_forwarded_nodes_over_loopback() {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let mut socket = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
    socket
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    let server = std::thread::spawn(move || {
        let (mut client, _) = listener.accept().unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let mut peer = VirtualController::new(DEMO_LOCAL).unwrap();
        peer.add_can_node(DEMO_CAN_ID, DEMO_CAN).unwrap();
        peer.serve(&mut client).unwrap();
    });

    let mut requests = frame::encode(&version_request(Some(6))).unwrap();
    requests.extend(frame::encode(&version_request(None)).unwrap());
    requests.extend(frame::encode(&version_request(Some(DEMO_CAN_ID))).unwrap());
    for chunk in requests.chunks(3) {
        socket.write_all(chunk).unwrap();
    }
    socket.shutdown(std::net::Shutdown::Write).unwrap();
    let mut wire = Vec::new();
    socket.read_to_end(&mut wire).unwrap();
    server.join().unwrap();

    let mut responses = Vec::new();
    Decoder::default().push(&wire, |frame| responses.push(frame.to_vec()));
    assert_eq!(responses.len(), 2);
    let local = FirmwareVersion::parse(&responses[0]).unwrap();
    assert_eq!(
        (local.major, local.minor, local.hardware_name),
        (8, 0, "SIM-LOCAL")
    );
    assert_eq!(local.hardware_config_crc, Some(0x01234567));
    assert_eq!(local.lisp_bytecode_version, Some(1));
    let forwarded = FirmwareVersion::parse(&responses[1]).unwrap();
    assert_eq!(
        (forwarded.major, forwarded.minor, forwarded.hardware_name),
        (3, 55, "SIM-CAN")
    );
    assert_eq!(forwarded.uuid, None);
}

fn sd_exchange(peer: &mut VirtualController, request: &[u8]) -> Vec<u8> {
    let mut reply = Vec::new();
    peer.receive(&frame::encode(request).unwrap(), |wire| {
        Decoder::default().push(wire, |payload| reply.extend(payload));
    });
    reply
}

#[test]
fn manages_virtual_sd_files_and_verifies_reads_after_mutations() {
    use controller_core::device_files::{
        DeviceFileError, DirectoryListing, FileDownload, FileMutation,
    };

    let mut peer = VirtualController::demo().unwrap();
    let mut exchange = |mutation: FileMutation<'_>| {
        let reply = sd_exchange(&mut peer, &mutation.request().unwrap());
        mutation.accept(&reply)
    };
    exchange(FileMutation::CreateDirectory("/logs/new")).unwrap();
    assert_eq!(
        exchange(FileMutation::CreateDirectory("/logs/new")),
        Err(DeviceFileError::Rejected)
    );

    let path = "/logs/new/record.bin";
    let input = [0x12; 385];
    let write = |path, offset, data| FileMutation::Write {
        path,
        offset,
        total: 385,
        data,
    };
    exchange(write(path, 0, &input[..384])).unwrap();
    assert_eq!(
        exchange(write("/logs/new/wrong.bin", 384, &input[384..])),
        Err(DeviceFileError::Rejected)
    );
    assert_eq!(
        exchange(write(path, 383, &input[384..])),
        Err(DeviceFileError::Rejected)
    );
    exchange(write(path, 384, &input[384..])).unwrap();

    let mut download = FileDownload::new(path.into(), input.len() as u32, 1024).unwrap();
    let reply = sd_exchange(&mut peer, &download.next_request().unwrap().request(None));
    assert_eq!(download.accept(&reply).unwrap(), input);
    assert!(download.next_request().is_none());

    let overwrite = FileMutation::Write {
        path,
        offset: 0,
        total: 0,
        data: b"",
    };
    overwrite
        .accept(&sd_exchange(&mut peer, &overwrite.request().unwrap()))
        .unwrap();
    let mut empty = FileDownload::new(path.into(), 0, 1024).unwrap();
    let reply = sd_exchange(&mut peer, &empty.next_request().unwrap().request(None));
    assert!(empty.accept(&reply).unwrap().is_empty());

    let remove = FileMutation::Remove("/logs/new");
    remove
        .accept(&sd_exchange(&mut peer, &remove.request().unwrap()))
        .unwrap();
    let mut listing = DirectoryListing::new("/logs/new".into()).unwrap();
    let reply = sd_exchange(&mut peer, &listing.next_request().unwrap().request(None));
    assert!(listing.accept(&reply).unwrap().is_empty());
    assert_eq!(sd_exchange(&mut peer, b"\x90/\0"), b"\x90\0");
}

#[test]
fn handles_terminal_motor_controls_lisp_vm_and_sampled_data() {
    use controller_core::can::decode_vesc_status;
    use controller_core::control::{ControlCommand, ImuCalibration};
    use controller_core::device_code::{
        encode_lisp_set_running, parse_bool_ack, parse_lisp_print, parse_lisp_stats, CodeRead,
        CodeUpload, CodeUploadTarget, LISP_SET_RUNNING,
    };
    use controller_core::diagnostics::{DiagnosticKind, DiagnosticSnapshot};
    use controller_core::lisp::LispSource;
    use controller_core::read_command::ReadCommand;
    use controller_core::sampled_data::{
        compute_spectrum, encode_sample_request, parse_sample, DebugSamplingMode, SAMPLE_PRINT,
    };
    use controller_core::telemetry::MotorTelemetry;
    use controller_core::terminal::parse_print;

    let mut peer = VirtualController::demo().unwrap();

    // Terminal direct and CAN-forwarded
    let help_req = ReadCommand::Terminal {
        command: "help".into(),
        sync: true,
    };
    let help = parse_print(&sd_exchange(&mut peer, &help_req.request(None))).unwrap();
    assert!(help.contains("hw_status"));
    let ping_req = ReadCommand::Terminal {
        command: "ping".into(),
        sync: false,
    };
    let pong = parse_print(&sd_exchange(
        &mut peer,
        &ping_req.request(Some(DEMO_CAN_ID)),
    ))
    .unwrap();
    assert!(pong.contains("SIM-CAN"));

    // Motor drive override + E-Stop + telemetry verification
    let _ = sd_exchange(
        &mut peer,
        &ControlCommand::Rpm { erpm: 12_000 }.encode(None).unwrap(),
    );
    let tel = MotorTelemetry::parse(&sd_exchange(
        &mut peer,
        &ReadCommand::MotorTelemetry.request(None),
    ))
    .unwrap();
    assert_eq!(tel.electrical_rpm, Some(12_000));

    let _ = sd_exchange(
        &mut peer,
        &ControlCommand::EmergencyStop { duration_ms: 2000 }
            .encode(None)
            .unwrap(),
    );
    let stopped = MotorTelemetry::parse(&sd_exchange(
        &mut peer,
        &ReadCommand::MotorTelemetry.request(None),
    ))
    .unwrap();
    assert_eq!(stopped.electrical_rpm, Some(0));

    // BMS controls & IMU calibration
    let _ = sd_exchange(
        &mut peer,
        &ControlCommand::BmsSetChargeAllowed { allowed: false }
            .encode(None)
            .unwrap(),
    );
    let bms_reply = sd_exchange(
        &mut peer,
        &ReadCommand::Diagnostics(DiagnosticKind::Bms).request(None),
    );
    let DiagnosticSnapshot::Bms(bms) = DiagnosticSnapshot::parse(&bms_reply).unwrap() else {
        panic!("expected BMS snapshot");
    };
    assert_eq!(bms.status.as_deref(), Some("Charge Disabled"));

    let cal_reply = sd_exchange(&mut peer, &ImuCalibration::request(45.0, None).unwrap());
    let cal = ImuCalibration::parse(&cal_reply).unwrap();
    assert!((cal.yaw_deg - 45.0).abs() < 1e-6);

    // LispBM upload, readback, run/stop, stats, and REPL
    let bundle = LispSource {
        source: "(define vt_custom 42)\n(+ vt_custom 8)\n".into(),
        imports: Vec::new(),
    }
    .to_bytes()
    .unwrap();
    let mut upload = CodeUpload::new(CodeUploadTarget::Lisp, bundle.clone()).unwrap();
    while let Some(req) = upload.next_request(None) {
        let rep = sd_exchange(&mut peer, &req);
        upload.accept(&rep).unwrap();
    }
    let mut read = CodeRead::default();
    let mut readback: Vec<u8> = Vec::new();
    while let Some(cmd) = read.next_request() {
        let rep = sd_exchange(&mut peer, &cmd.request(None));
        readback.extend(read.accept(&rep).unwrap());
    }
    assert_eq!(readback, bundle);

    assert!(parse_bool_ack(
        LISP_SET_RUNNING,
        &sd_exchange(&mut peer, &encode_lisp_set_running(true, None))
    )
    .unwrap());
    let repl_out = parse_lisp_print(&sd_exchange(
        &mut peer,
        &ReadCommand::LispRepl {
            expression: "(+ 20 22)".into(),
        }
        .request(None),
    ))
    .unwrap();
    assert_eq!(repl_out, "> 42");
    let stats = parse_lisp_stats(&sd_exchange(
        &mut peer,
        &ReadCommand::LispStats { all: true }.request(None),
    ))
    .unwrap();
    assert!(stats.cpu_use_percent > 0.0);
    assert!(!stats.bindings.is_empty());

    // Sampled waveforms & FFT
    let sample_req = encode_sample_request(DebugSamplingMode::Now, 128, 1, false, None).unwrap();
    let mut decoder = Decoder::default();
    let mut points = Vec::new();
    peer.receive(&frame::encode(&sample_req).unwrap(), |wire| {
        decoder.push(wire, |payload| {
            if payload.first() == Some(&SAMPLE_PRINT) {
                points.push(parse_sample(payload).unwrap());
            }
        });
    });
    assert_eq!(points.len(), 128);
    let curr1: Vec<f64> = points.iter().map(|p| p.curr1_a).collect();
    let fft = compute_spectrum(&curr1, points[0].f_sw_hz);
    assert!(!fft.is_empty());

    // CAN Status frames
    let can_frames = peer.can_status_frames();
    assert!(can_frames.len() >= 10);
    assert!(can_frames
        .iter()
        .all(|(id, ext, data)| decode_vesc_status(*id, *ext, data).is_some()));
}
