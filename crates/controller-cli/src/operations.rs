// SPDX-License-Identifier: GPL-3.0-or-later

use std::path::Path;
use std::time::Duration;

use controller_core::config::{ConfigKind, ConfigWritePlan, Schema};
use controller_core::control::ControlCommand;
use controller_core::device_code::{
    encode_lisp_set_running, parse_bool_ack, CodeUpload, CodeUploadTarget, LISP_SET_RUNNING,
};
use controller_core::firmware_catalog::{check_firmware_hardware_match, reference_catalog};
use controller_core::log::Log;
use controller_core::read_command::ReadCommand;
use controller_core::sampled_data::{
    compute_spectrum, encode_sample_request, parse_sample, DebugSamplingMode, SAMPLE_PRINT,
};
use controller_core::swd::{
    encode_swd_action, encode_swd_mem_read, parse_swd_mem_read, parse_swd_status, SwdAction,
    BM_CONNECT, BM_MEM_READ,
};
use controller_core::telemetry::MotorTelemetry;
use controller_core::version::FirmwareVersion;

use super::packages::read_lisp_bundle;
use super::transport::CliTarget;
use super::{print_json, read_local_schema, CommandResult};

const CONTROL_TIMEOUT_MS: u32 = 3_000;
const WRITE_TIMEOUT_MS: u32 = 5_000;
const SWD_TIMEOUT_MS: u32 = 5_000;
const SAMPLE_TIMEOUT_MS: u32 = 8_000;

pub(super) fn write_config(
    target: &CliTarget,
    kind: ConfigKind,
    schema_path: &Path,
    xml_path: &Path,
    dry_run: bool,
) -> CommandResult {
    let schema: Schema = read_local_schema(schema_path)?;
    let read_cmd =
        ReadCommand::config(kind, false).ok_or("write-config supports motor or app schemas")?;

    // Stage 1: read live baseline from the controller.
    let baseline_reply = target.query(read_cmd.clone())?;
    let baseline_bytes = read_cmd
        .reply_body(&baseline_reply)
        .ok_or("controller returned an unexpected configuration reply")?
        .to_vec();
    let baseline = schema.decode_config(&baseline_bytes)?;

    // Overlay user XML on top of the live controller baseline (preserving untouched bytes).
    let xml = std::fs::read_to_string(xml_path)?;
    let draft = baseline.overlay_xml(&schema, kind, &xml)?;
    let changes = baseline.diff(&draft, &schema);
    let plan = ConfigWritePlan::new(&schema, kind, &baseline_bytes, &draft)?;

    if dry_run {
        return print_json(&serde_json::json!({
            "dry_run": true,
            "kind": kind,
            "schema_signature": schema.signature(),
            "changes": changes,
            "verified": false,
        }));
    }

    // Stage 2: re-read baseline immediately before writing to prevent stale overwrites.
    let fresh_baseline = target.query(plan.read_command())?;
    plan.check_baseline(&fresh_baseline)?;

    // Stage 3: send overlay-encoded SET_MCCONF / SET_APPCONF and require controller ACK.
    let write_payload = plan.request(target.can_id)?;
    let ack = target
        .exchange_raw(
            &write_payload,
            Some(plan.write_command_id()),
            WRITE_TIMEOUT_MS,
        )?
        .ok_or("controller did not acknowledge configuration write")?;
    if !plan.accepts_acknowledgement(&ack) {
        return Err("controller returned an unexpected configuration acknowledgement".into());
    }

    // Stage 4: read back from controller and verify every byte (reporting any clamped values).
    let readback = target.query(plan.read_command())?;
    let clamped = plan.verify_with_report(&schema, &readback)?;

    print_json(&serde_json::json!({
        "dry_run": false,
        "kind": kind,
        "schema_signature": schema.signature(),
        "changes": changes,
        "verified": true,
        "clamped_fields": clamped,
    }))
}

pub(super) fn write_lisp(target: &CliTarget, source_path: &Path) -> CommandResult {
    let identity = target.query(ReadCommand::FirmwareVersion)?;
    if FirmwareVersion::parse(&identity)?.major < 6 {
        return Err("LispBM uploads require firmware 6.00 or later".into());
    }
    let bundled = read_lisp_bundle(source_path, None)?;
    let total_bytes = bundled.len();
    let mut upload = CodeUpload::new(CodeUploadTarget::Lisp, bundled)?;
    let mut chunks = 0usize;
    while let Some(request) = upload.next_request(target.can_id) {
        let expected_cmd = if target.can_id.is_some() {
            request[2]
        } else {
            request[0]
        };
        let reply = target
            .exchange_raw(&request, Some(expected_cmd), WRITE_TIMEOUT_MS)?
            .ok_or("controller did not acknowledge LispBM transfer")?;
        let done = upload.accept(&reply)?;
        chunks += 1;
        if done {
            break;
        }
    }
    print_json(&serde_json::json!({
        "uploaded_bytes": total_bytes,
        "packets": chunks,
    }))
}

pub(super) fn lisp_control(target: &CliTarget, running: bool) -> CommandResult {
    let payload = encode_lisp_set_running(running, target.can_id);
    let reply = target
        .exchange_raw(&payload, Some(LISP_SET_RUNNING), CONTROL_TIMEOUT_MS)?
        .ok_or("controller did not reply to LispBM state command")?;
    let ok = parse_bool_ack(LISP_SET_RUNNING, &reply)?;
    if !ok {
        return Err("controller rejected the LispBM start/stop command".into());
    }
    print_json(&serde_json::json!({
        "running": running,
        "acknowledged": ok,
    }))
}

pub(super) fn emergency_stop(target: &CliTarget, duration_ms: u16) -> CommandResult {
    let estop = ControlCommand::EmergencyStop { duration_ms }.encode(target.can_id)?;
    target.exchange_raw(&estop, None, CONTROL_TIMEOUT_MS)?;
    let zero = ControlCommand::Current { current_a: 0.0 }.encode(target.can_id)?;
    target.exchange_raw(&zero, None, CONTROL_TIMEOUT_MS)?;
    print_json(&serde_json::json!({
        "stopped": true,
        "estop_duration_ms": duration_ms,
    }))
}

pub(super) fn reboot(target: &CliTarget) -> CommandResult {
    let payload = ControlCommand::Reboot.encode(target.can_id)?;
    target.exchange_raw(&payload, None, CONTROL_TIMEOUT_MS)?;
    print_json(&serde_json::json!({
        "reboot_sent": true,
    }))
}

pub(super) fn telemetry_stream(
    target: &CliTarget,
    watch_ms: Option<u64>,
    count: Option<usize>,
) -> CommandResult {
    let iterations = match (watch_ms, count) {
        (None, None) => Some(1usize),
        (None, Some(n)) => Some(n),
        (Some(_), Some(n)) => Some(n),
        (Some(_), None) => None,
    };
    let mut emitted = 0usize;
    loop {
        let reply = target.query(ReadCommand::MotorTelemetry)?;
        print_json(&MotorTelemetry::parse(&reply)?)?;
        emitted += 1;
        if let Some(limit) = iterations {
            if emitted >= limit {
                break;
            }
        }
        if let Some(delay) = watch_ms {
            std::thread::sleep(Duration::from_millis(delay.max(20)));
        }
    }
    Ok(())
}

pub(super) fn sample_motor(
    target: &CliTarget,
    mode: DebugSamplingMode,
    samples: u16,
    decimation: u8,
) -> CommandResult {
    let request = encode_sample_request(mode, samples, decimation, false, target.can_id)?;
    let frames = target.collect_raw(
        &request,
        SAMPLE_PRINT,
        usize::from(samples),
        SAMPLE_TIMEOUT_MS,
    )?;
    let mut points = Vec::with_capacity(frames.len());
    for frame in &frames {
        points.push(parse_sample(frame)?);
    }
    let sample_rate_hz = points
        .first()
        .map(|pt| pt.f_sw_hz / f64::from(decimation.max(1)))
        .filter(|rate| rate.is_finite() && *rate > 0.0)
        .unwrap_or(20_000.0);
    let curr1: Vec<f64> = points.iter().map(|pt| pt.curr1_a).collect();
    let spectrum = compute_spectrum(&curr1, sample_rate_hz);
    let peak = spectrum
        .iter()
        .max_by(|a, b| a.magnitude.total_cmp(&b.magnitude));
    print_json(&serde_json::json!({
        "mode": mode,
        "requested_samples": samples,
        "captured_samples": points.len(),
        "decimation": decimation,
        "sample_rate_hz": sample_rate_hz,
        "peak_frequency_hz": peak.map(|b| b.frequency_hz),
        "peak_magnitude": peak.map(|b| b.magnitude),
        "samples": points,
    }))
}

pub(super) fn swd_connect(target: &CliTarget) -> CommandResult {
    let payload = encode_swd_action(SwdAction::Connect, target.can_id);
    let reply = target
        .exchange_raw(&payload, Some(BM_CONNECT), SWD_TIMEOUT_MS)?
        .ok_or("controller did not reply to SWD connect")?;
    let status = parse_swd_status(BM_CONNECT, &reply)?;
    print_json(&serde_json::json!({
        "connected": status > 0,
        "status_code": status,
    }))
}

pub(super) fn swd_read(target: &CliTarget, address: u32, length: u16) -> CommandResult {
    let payload = encode_swd_mem_read(address, length, target.can_id)?;
    let reply = target
        .exchange_raw(&payload, Some(BM_MEM_READ), SWD_TIMEOUT_MS)?
        .ok_or("controller did not reply to SWD memory read")?;
    let bytes = parse_swd_mem_read(&reply)?;
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    print_json(&serde_json::json!({
        "address": format!("0x{address:08x}"),
        "length": bytes.len(),
        "hex": hex,
    }))
}

pub(super) fn discover_lan(port: u16, timeout_ms: u32) -> CommandResult {
    let found = controller_host::discover_lan_controllers(port, timeout_ms)?;
    let entries: Vec<_> = found
        .into_iter()
        .map(|entry| {
            serde_json::json!({
                "address": entry.address,
                "hardware_name": entry.hardware_name,
                "firmware": entry.firmware,
            })
        })
        .collect();
    print_json(&entries)
}

pub(super) fn firmware_match(image: &str, hardware: &str) -> CommandResult {
    let filename = Path::new(image)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(image);
    print_json(&check_firmware_hardware_match(hardware, filename))
}

pub(super) fn firmware_catalog() -> CommandResult {
    print_json(&reference_catalog())
}

pub(super) fn log_info(path: &Path) -> CommandResult {
    let text = std::fs::read_to_string(path)?;
    let log = Log::from_csv(&text)?;
    print_json(&log.summary())
}
