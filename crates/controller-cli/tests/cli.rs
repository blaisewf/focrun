// SPDX-License-Identifier: GPL-3.0-or-later

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};

const CLI: &str = env!("CARGO_BIN_EXE_controller-cli");

struct Simulator(Child);

struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!(
            "controller-cli-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn file(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

impl Drop for Simulator {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn runs_headless_simulation_and_firmware_queries() {
    let mut simulator = Simulator(
        Command::new(CLI)
            .args(["simulate", "0"])
            .stdout(Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let mut ready = String::new();
    BufReader::new(simulator.0.stdout.take().unwrap())
        .read_line(&mut ready)
        .unwrap();
    let address = ready.split_whitespace().last().unwrap();

    for (flags, version) in [
        (&[][..], "Firmware 8.00"),
        (&["--can", "7"][..], "Firmware 3.55"),
    ] {
        let output = Command::new(CLI)
            .args(["firmware-version", address])
            .args(flags)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(String::from_utf8(output.stdout)
            .unwrap()
            .lines()
            .any(|line| line == version));
    }

    let active = run_json(&["firmware-version", address, "--json"]);
    assert_eq!(active["major"], 8);
    assert_eq!(active["qml_modes"], serde_json::json!([1, 2]));
    let legacy = run_json(&["firmware-version", address, "--json", "--can", "7"]);
    assert_eq!(legacy["hardware_name"], "SIM-CAN");
    assert_eq!(legacy["qml_modes"], serde_json::Value::Null);

    let catalog = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../resources/schemas");
    let scan = Command::new(CLI)
        .args(["can-scan", address])
        .output()
        .unwrap();
    assert!(scan.status.success());
    assert_eq!(
        serde_json::from_slice::<Vec<u8>>(&scan.stdout).unwrap(),
        [7]
    );
    let custom = Command::new(CLI)
        .args(["read-custom-config", address, "0"])
        .output()
        .unwrap();
    assert!(
        custom.status.success(),
        "{}",
        String::from_utf8_lossy(&custom.stderr)
    );
    let xml = String::from_utf8(custom.stdout).unwrap();
    assert!(xml.contains("<CustomConfiguration>"));
    assert!(xml.contains("<threshold>-1.38</threshold>"));

    let output = Command::new(CLI)
        .args(["sd-list", address, "/logs"])
        .output()
        .unwrap();
    assert!(output.status.success());
    let entries: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(entries[0]["name"], "empty.csv");
    assert_eq!(entries[1]["name"], "session.csv");
    let session_log = include_bytes!("../../../resources/simulator/session.csv");
    assert_eq!(entries[1]["size"], session_log.len());

    let output_dir = Scratch::new();
    let file = output_dir.file("session.csv");
    let result = Command::new(CLI)
        .args(["sd-download", address, "/logs/session.csv"])
        .arg(&file)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert_eq!(std::fs::read(&file).unwrap(), session_log);
    let overwrite = Command::new(CLI)
        .args(["sd-download", address, "/logs/empty.csv"])
        .arg(&file)
        .output()
        .unwrap();
    assert_eq!(overwrite.status.code(), Some(1));
    assert!(overwrite.stdout.is_empty());
    assert_eq!(std::fs::read(&file).unwrap(), session_log);

    let program = output_dir.file("controller-program.lbm");
    let output = Command::new(CLI)
        .args(["read-lisp", address])
        .arg(&program)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let script =
        controller_core::lisp::LispSource::from_bytes(&std::fs::read(&program).unwrap()).unwrap();
    assert!(script.source.contains("(+ 1 2)"));
    assert_eq!(script.imports[0].tag, "example");
    assert_eq!(
        script.imports[0].data,
        (0..=u8::MAX).cycle().take(850).collect::<Vec<_>>()
    );
    let old_program = output_dir.file("legacy.lbm");
    let output = Command::new(CLI)
        .args(["read-lisp", address])
        .arg(&old_program)
        .args(["--can", "7"])
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr).contains("6.00"));
    assert!(!old_program.exists());

    for slot in ["hardware", "application"] {
        let output = output_dir.file(&format!("{slot}.qml"));
        let result = Command::new(CLI)
            .args(["read-qml", address, slot])
            .arg(&output)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        let source = std::fs::read_to_string(output).unwrap();
        assert!(source.contains(&format!("Virtual {slot} panel")));
        assert!(source.lines().count() > 200);
    }

    let schema = catalog.join("3.55/parameters_mcconf.xml.qz");
    let output = Command::new(CLI)
        .args(["read-config", address, "motor"])
        .arg(&schema)
        .args(["--can", "7"])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let xml = String::from_utf8(output.stdout).unwrap();
    assert!(xml.contains("<MCConfiguration>"));
    assert!(xml.contains("<foc_hall_table__0>255</foc_hall_table__0>"));

    let output = Command::new(CLI)
        .args(["read-config", address, "motor"])
        .arg(&schema)
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert!(String::from_utf8(output.stderr)
        .unwrap()
        .contains("schema signature"));
}

#[test]
fn calculator_commands_emit_json_and_reject_invalid_geometry_or_cutoffs() {
    let cutoff = run_json(&["battery-cutoff", "12"]);
    assert_eq!(
        cutoff,
        serde_json::json!({
            "kind": "battery", "cutoff_start_v": 40.8, "cutoff_end_v": 37.2
        })
    );
    let drive = run_json(&["drivetrain", "16", "120", "-24000", "15", "45"]);
    assert_eq!(drive["gear_ratio"], 3.0);
    assert_eq!(drive["shaft_rpm"], -3000.0);
    assert_eq!(drive["wheel_rpm"], -1000.0);
    assert!((drive["speed_m_s"].as_f64().unwrap() + 2.0 * std::f64::consts::PI).abs() < 1e-12);

    for (arguments, message) in [
        (
            &["drivetrain", "13", "120", "20000"][..],
            "even number of motor poles",
        ),
        (
            &["battery-cutoff", "12", "3.0", "3.1"][..],
            "start at or above the end",
        ),
    ] {
        let failed = Command::new(CLI).args(arguments).output().unwrap();
        assert_eq!(failed.status.code(), Some(1));
        assert!(failed.stdout.is_empty());
        assert!(String::from_utf8_lossy(&failed.stderr).contains(message));
    }
}

#[test]
fn configuration_diff_reports_typed_edits_and_unmapped_xml() {
    let scratch = Scratch::new();
    let before = scratch.file("before.xml");
    let after = scratch.file("after.xml");
    std::fs::write(&before, "<MCConfiguration><l_current_max>37</l_current_max><vendor>before</vendor></MCConfiguration>").unwrap();
    std::fs::write(&after, "<MCConfiguration><l_current_max>39</l_current_max><vendor>after</vendor></MCConfiguration>").unwrap();
    let schema = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../resources/schemas/8.00/parameters_mcconf.xml.qz");
    let diff = run_json(&[
        "config-diff",
        "motor",
        schema.to_str().unwrap(),
        before.to_str().unwrap(),
        after.to_str().unwrap(),
    ]);
    assert_eq!(diff["changes"].as_array().unwrap().len(), 1);
    assert_eq!(diff["changes"][0]["key"], "l_current_max");
    assert_eq!(diff["changes"][0]["before"]["value"], 37.0);
    assert_eq!(diff["changes"][0]["after"]["value"], 39.0);
    assert_eq!(
        diff["unknown_xml_changes"],
        serde_json::json!([
            { "key": "vendor", "before": "before", "after": "after" }
        ])
    );
}

#[test]
fn firmware_round_trip_checks_the_staged_image_before_simulation() {
    let scratch = Scratch::new();
    let hex = scratch.file("sample.hex");
    let staged = scratch.file("sample.staged.bin");
    std::fs::write(&hex, ":020010001122BB\n:00000001FF\n").unwrap();
    let packed = Command::new(CLI)
        .arg("pack-firmware")
        .arg(&hex)
        .arg(&staged)
        .output()
        .unwrap();
    assert!(
        packed.status.success(),
        "{}",
        String::from_utf8_lossy(&packed.stderr)
    );
    let simulate = |path: &Path| {
        Command::new(CLI)
            .arg("simulate-update")
            .arg(path)
            .args(["--can", "7"])
            .output()
            .unwrap()
    };
    let verified = simulate(&staged);
    assert!(
        verified.status.success(),
        "{}",
        String::from_utf8_lossy(&verified.stderr)
    );
    assert!(String::from_utf8(verified.stdout)
        .unwrap()
        .contains("Verified 2 image bytes"));

    let mut broken = std::fs::read(&staged).unwrap();
    *broken.last_mut().unwrap() ^= 1;
    std::fs::write(&staged, broken).unwrap();
    let rejected = simulate(&staged);
    assert_eq!(rejected.status.code(), Some(1));
    assert!(rejected.stdout.is_empty());
    assert!(String::from_utf8_lossy(&rejected.stderr).contains("staged firmware CRC"));
}

fn run_json(arguments: &[&str]) -> serde_json::Value {
    let output = Command::new(CLI).args(arguments).output().unwrap();
    assert!(
        output.status.success(),
        "{arguments:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(output.stderr.is_empty());
    serde_json::from_slice(&output.stdout).unwrap()
}

#[test]
fn invalid_can_target_returns_a_usage_error() {
    let output = Command::new(CLI)
        .args(["firmware-version", "127.0.0.1:1", "--can", "255"])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(2));
    assert!(String::from_utf8(output.stderr)
        .unwrap()
        .contains("CAN NODE"));
}

#[test]
fn serial_options_fail_before_opening_a_port() {
    for (command, flags, expected) in [
        ("firmware-version-serial", &["--baud", "0"][..], "baud RATE"),
        ("firmware-version-serial", &["--can", "255"][..], "CAN NODE"),
        (
            "firmware-version-serial",
            &["--json", "--json"][..],
            "duplicate serial option",
        ),
        ("telemetry-serial", &["--json"][..], "serial option"),
    ] {
        let output = Command::new(CLI)
            .args([command, "unused-device"])
            .args(flags)
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(2));
        assert!(output.stdout.is_empty());
        assert!(String::from_utf8_lossy(&output.stderr).contains(expected));
    }
}

#[cfg(target_os = "linux")]
#[test]
fn serial_cli_reads_identity_and_forwarded_telemetry() {
    use std::io::{Read, Write};
    use std::time::Duration;

    use serialport::{SerialPort, TTYPort};
    use virtual_controller::VirtualController;

    for (command, flags, key, value) in [
        (
            "firmware-version-serial",
            &["--json"][..],
            "hardware_name",
            serde_json::json!("SIM-LOCAL"),
        ),
        (
            "telemetry-serial",
            &["--can", "7", "--baud", "57600"][..],
            "controller_id",
            serde_json::json!(7),
        ),
    ] {
        let (mut master, slave) = TTYPort::pair().unwrap();
        let device = slave.name().unwrap();
        master.set_timeout(Duration::from_secs(3)).unwrap();
        let peer = std::thread::spawn(move || {
            let mut simulator = VirtualController::demo().unwrap();
            let mut buffer = [0; 128];
            let mut sent = false;
            while !sent {
                let count = master.read(&mut buffer).unwrap();
                simulator.receive(&buffer[..count], |reply| {
                    for chunk in reply.chunks(7) {
                        master.write_all(chunk).unwrap();
                    }
                    sent = true;
                });
            }
            master
        });
        let mut args = vec![command, &device];
        args.extend_from_slice(flags);
        assert_eq!(run_json(&args)[key], value);
        let _master = peer.join().unwrap();
        drop(slave);
    }
}

#[test]
fn firmware_query_works_over_udp_loopback() {
    let mut simulator = Simulator(
        Command::new(CLI)
            .args(["simulate-udp", "0"])
            .stdout(Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let mut ready = String::new();
    BufReader::new(simulator.0.stdout.take().unwrap())
        .read_line(&mut ready)
        .unwrap();
    let address = ready.split_whitespace().last().unwrap();
    let output = Command::new(CLI)
        .args(["firmware-version-udp", address, "--can", "7"])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(String::from_utf8(output.stdout)
        .unwrap()
        .contains("Firmware 3.55"));
    let identity = run_json(&["firmware-version-udp", address, "--can", "7", "--json"]);
    assert_eq!(identity["minor"], 55);
    assert_eq!(identity["uuid"], serde_json::Value::Null);
}

#[test]
fn runs_terminal_lisp_and_dbc_cli_commands() {
    let mut simulator = Simulator(
        Command::new(CLI)
            .args(["simulate", "0"])
            .stdout(Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let mut ready = String::new();
    BufReader::new(simulator.0.stdout.take().unwrap())
        .read_line(&mut ready)
        .unwrap();
    let address = ready.split_whitespace().last().unwrap();

    let term = Command::new(CLI)
        .args(["terminal", address, "hw_status"])
        .output()
        .unwrap();
    assert!(
        term.status.success(),
        "{}",
        String::from_utf8_lossy(&term.stderr)
    );
    assert!(String::from_utf8(term.stdout)
        .unwrap()
        .contains("SIM-LOCAL"));

    let stats = run_json(&["lisp-stats", address]);
    assert!(stats["cpu_use_percent"].as_f64().unwrap() > 0.0);

    let repl = Command::new(CLI)
        .args(["lisp-repl", address, "(+ 10 32)"])
        .output()
        .unwrap();
    assert!(
        repl.status.success(),
        "{}",
        String::from_utf8_lossy(&repl.stderr)
    );
    assert_eq!(String::from_utf8(repl.stdout).unwrap().trim(), "> 42");

    let scratch = Scratch::new();
    let dbc_path = scratch.file("sample.dbc");
    std::fs::write(
        &dbc_path,
        "BO_ 256 PACK: 4 BMS\n SG_ Volts : 0|16@1+ (0.01,0) [0|100] \"V\" Vector__XXX\n",
    )
    .unwrap();
    let decoded = run_json(&[
        "dbc-decode",
        dbc_path.to_str().unwrap(),
        "0x100",
        "50140000",
    ]);
    assert_eq!(decoded["name"], "PACK");
    assert!((decoded["signals"][0]["value"].as_f64().unwrap() - 52.0).abs() < 1e-6);
}

#[test]
fn runs_write_config_sd_mutations_lisp_upload_swd_and_sampling() {
    let mut simulator = Simulator(
        Command::new(CLI)
            .args(["simulate", "0"])
            .stdout(Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let mut ready = String::new();
    BufReader::new(simulator.0.stdout.take().unwrap())
        .read_line(&mut ready)
        .unwrap();
    let address = ready.split_whitespace().last().unwrap();
    let tcp_url = format!("tcp://{address}");

    // Unified tcp:// URL works on live commands.
    let identity = run_json(&["firmware-version", &tcp_url, "--json"]);
    assert_eq!(identity["hardware_name"], "SIM-LOCAL");

    // 4-stage write-config dry-run + live verified write + readback check.
    let schema = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../resources/schemas/8.00/parameters_mcconf.xml.qz");
    let baseline_xml = Command::new(CLI)
        .args(["read-config", &tcp_url, "motor", schema.to_str().unwrap()])
        .output()
        .unwrap();
    assert!(
        baseline_xml.status.success(),
        "{}",
        String::from_utf8_lossy(&baseline_xml.stderr)
    );
    let scratch = Scratch::new();
    let edited_xml_path = scratch.file("edited-motor.xml");
    std::fs::write(
        &edited_xml_path,
        "<MCConfiguration><l_current_max>55</l_current_max></MCConfiguration>",
    )
    .unwrap();

    let dry = run_json(&[
        "write-config",
        &tcp_url,
        "motor",
        schema.to_str().unwrap(),
        edited_xml_path.to_str().unwrap(),
        "--dry-run",
    ]);
    assert_eq!(dry["dry_run"], true);
    assert_eq!(dry["verified"], false);
    assert!(!dry["changes"].as_array().unwrap().is_empty());

    let committed = run_json(&[
        "write-config",
        &tcp_url,
        "motor",
        schema.to_str().unwrap(),
        edited_xml_path.to_str().unwrap(),
    ]);
    assert_eq!(committed["dry_run"], false);
    assert_eq!(committed["verified"], true);

    let after_xml = Command::new(CLI)
        .args(["read-config", &tcp_url, "motor", schema.to_str().unwrap()])
        .output()
        .unwrap();
    assert!(after_xml.status.success());
    assert!(String::from_utf8(after_xml.stdout)
        .unwrap()
        .contains("<l_current_max>55</l_current_max>"));

    // SD card mkdir -> upload -> download -> remove lifecycle.
    let mkdir = run_json(&["sd-mkdir", &tcp_url, "/bench"]);
    assert_eq!(mkdir["created"], "/bench");

    let local_payload = scratch.file("notes.txt");
    let payload_bytes = b"controller-studio cli sd upload test\n";
    std::fs::write(&local_payload, payload_bytes).unwrap();
    let uploaded = run_json(&[
        "sd-upload",
        &tcp_url,
        local_payload.to_str().unwrap(),
        "/bench/notes.txt",
    ]);
    assert_eq!(uploaded["bytes_written"], payload_bytes.len());

    let downloaded = scratch.file("downloaded.txt");
    let dl = Command::new(CLI)
        .args([
            "sd-download",
            &tcp_url,
            "/bench/notes.txt",
            downloaded.to_str().unwrap(),
        ])
        .output()
        .unwrap();
    assert!(
        dl.status.success(),
        "{}",
        String::from_utf8_lossy(&dl.stderr)
    );
    assert_eq!(std::fs::read(&downloaded).unwrap(), payload_bytes);

    let removed = run_json(&["sd-remove", &tcp_url, "/bench/notes.txt"]);
    assert_eq!(removed["removed"], "/bench/notes.txt");

    // LispBM upload + start/stop control + readback.
    let lisp_src = scratch.file("test.lisp");
    std::fs::write(&lisp_src, "(define x 77)\n(+ x 1)\n").unwrap();
    let upload_res = run_json(&["write-lisp", &tcp_url, lisp_src.to_str().unwrap()]);
    assert!(upload_res["uploaded_bytes"].as_u64().unwrap() > 0);
    let stopped = run_json(&["lisp-control", &tcp_url, "stop"]);
    assert_eq!(stopped["running"], false);
    assert_eq!(stopped["acknowledged"], true);
    let started = run_json(&["lisp-control", &tcp_url, "start"]);
    assert_eq!(started["running"], true);
    assert_eq!(started["acknowledged"], true);

    // Emergency stop & telemetry streaming (--count 2 --watch 20).
    let estop = run_json(&["stop", &tcp_url, "--duration-ms", "500"]);
    assert_eq!(estop["stopped"], true);
    let stream = Command::new(CLI)
        .args(["telemetry", &tcp_url, "--count", "2", "--watch", "20"])
        .output()
        .unwrap();
    assert!(
        stream.status.success(),
        "{}",
        String::from_utf8_lossy(&stream.stderr)
    );
    let lines: Vec<_> = String::from_utf8(stream.stdout)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str::<serde_json::Value>(line).unwrap())
        .collect();
    assert_eq!(lines.len(), 2);
    assert!(lines[0]["input_voltage_v"].as_f64().unwrap() > 10.0);

    // High-rate motor waveform sampling + FFT peak.
    let sampled = run_json(&["sample-motor", &tcp_url, "--mode", "now", "--samples", "8"]);
    assert_eq!(sampled["captured_samples"], 8);
    assert_eq!(sampled["samples"].as_array().unwrap().len(), 8);

    // Black Magic SWD connect + memory read.
    let swd = run_json(&["swd-connect", &tcp_url]);
    assert_eq!(swd["connected"], true);
    let mem = run_json(&["swd-read", &tcp_url, "0x08000000", "16"]);
    assert_eq!(mem["length"], 16);
    assert_eq!(mem["hex"].as_str().unwrap().len(), 32);
}

#[test]
fn runs_offline_firmware_match_catalog_log_info_and_udp_discovery() {
    let exact = run_json(&["firmware-match", "VESC_60_mk5_6.06.bin", "60_mk5"]);
    assert_eq!(exact["confidence"], "exact");

    let mismatch = run_json(&["firmware-match", "VESC_75_300.bin", "60_mk5"]);
    assert_eq!(mismatch["confidence"], "mismatch");

    let catalog = run_json(&["firmware-catalog"]);
    assert!(catalog.as_array().unwrap().len() >= 10);

    let session_csv =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../resources/simulator/session.csv");
    let info = run_json(&["log-info", session_csv.to_str().unwrap()]);
    assert!(info["samples"].as_u64().unwrap() > 0);
    assert!(!info["columns"].as_array().unwrap().is_empty());

    // Start UDP simulator and verify both udp:// URL and discover-lan find it.
    let mut simulator = Simulator(
        Command::new(CLI)
            .args(["simulate-udp", "0"])
            .stdout(Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let mut ready = String::new();
    BufReader::new(simulator.0.stdout.take().unwrap())
        .read_line(&mut ready)
        .unwrap();
    let address = ready.split_whitespace().last().unwrap();
    let port = address.rsplit_once(':').unwrap().1;

    let udp_identity = run_json(&["firmware-version", &format!("udp://{address}"), "--json"]);
    assert_eq!(udp_identity["hardware_name"], "SIM-LOCAL");

    let discovered = run_json(&["discover-lan", "--port", port, "--timeout-ms", "400"]);
    let found = discovered.as_array().unwrap();
    assert!(
        found
            .iter()
            .any(|entry| entry["hardware_name"] == "SIM-LOCAL"),
        "expected SIM-LOCAL in LAN discovery output: {discovered}"
    );
}

#[test]
fn runs_cs_and_controller_studio_ergonomic_cli_style() {
    let cs = env!("CARGO_BIN_EXE_cs");
    let full = env!("CARGO_BIN_EXE_controller-studio");

    // Prefix-aware help and version
    let cs_help = Command::new(cs).args(["help"]).output().unwrap();
    assert!(cs_help.status.success());
    let help_text = String::from_utf8(cs_help.stdout).unwrap();
    assert!(help_text.contains("cs <command>"));
    assert!(help_text.contains("cs config write"));

    let topic_help = Command::new(cs).args(["help", "config"]).output().unwrap();
    assert!(topic_help.status.success());
    assert!(String::from_utf8(topic_help.stdout)
        .unwrap()
        .contains("cs config read"));

    let cs_ver = Command::new(cs).args(["version"]).output().unwrap();
    assert!(cs_ver.status.success());
    assert!(String::from_utf8(cs_ver.stdout).unwrap().starts_with("cs "));

    let full_ver = Command::new(full).args(["version"]).output().unwrap();
    assert!(full_ver.status.success());
    assert!(String::from_utf8(full_ver.stdout)
        .unwrap()
        .starts_with("controller-studio "));

    let full_help = Command::new(full).args(["help"]).output().unwrap();
    assert!(full_help.status.success());
    assert!(String::from_utf8(full_help.stdout)
        .unwrap()
        .contains("controller-studio <command>"));

    // Live workflow using `cs sim` + nested/short commands
    let mut simulator = Simulator(
        Command::new(cs)
            .args(["sim", "0"])
            .stdout(Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let mut ready = String::new();
    BufReader::new(simulator.0.stdout.take().unwrap())
        .read_line(&mut ready)
        .unwrap();
    let address = ready.split_whitespace().last().unwrap();

    let run_cs_json = |args: &[&str]| -> serde_json::Value {
        let out = Command::new(cs).args(args).output().unwrap();
        assert!(
            out.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        serde_json::from_slice(&out.stdout).unwrap()
    };

    assert_eq!(
        run_cs_json(&["fw", address, "--json"])["hardware_name"],
        "SIM-LOCAL"
    );
    assert_eq!(run_cs_json(&["scan", address]), serde_json::json!([7]));
    assert!(
        run_cs_json(&["sd", "ls", address, "/logs"])
            .as_array()
            .unwrap()
            .len()
            >= 2
    );
    assert_eq!(
        run_cs_json(&["lisp", "stop", address])["acknowledged"],
        true
    );
    assert_eq!(
        run_cs_json(&["lisp", "start", address])["acknowledged"],
        true
    );
    assert_eq!(run_cs_json(&["swd", "connect", address])["connected"], true);
    assert_eq!(
        run_cs_json(&["swd", "read", address, "0x08000000", "8"])["length"],
        8
    );
    assert_eq!(run_cs_json(&["estop", address])["stopped"], true);
    assert_eq!(
        run_cs_json(&["fw", "match", "VESC_60_mk5.bin", "60_mk5"])["confidence"],
        "exact"
    );
}
