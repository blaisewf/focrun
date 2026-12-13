// SPDX-License-Identifier: GPL-3.0-or-later

//! Shared WebAssembly bindings for the static workbench frontend.

use controller_core::can::decode_vesc_status;
use controller_core::config::{
    Change, ConfigKind, ConfigWritePlan, Configuration, Schema, Value, WritePlanError,
};
use controller_core::control::{ControlCommand, ImuCalibration, GET_IMU_CALIBRATION};
use controller_core::dbc::DbcDatabase;
use controller_core::detection::{
    parse_detect_apply_all_foc, parse_encoder, parse_flux_linkage_openloop, parse_hall_foc,
    parse_motor_rl, parse_nrf_pairing, request_detect_apply_all_foc, request_encoder,
    request_flux_linkage_openloop, request_hall_foc, request_motor_rl, request_nrf_pairing,
};
use controller_core::device_code::{
    encode_lisp_set_running, parse_bool_ack, parse_lisp_print, parse_lisp_stats, CodeUpload,
    CodeUploadTarget, ERASE_LISP, ERASE_QML_APP, LISP_SET_RUNNING,
};
use controller_core::device_files::{DirectoryListing, FileDownload, FileMutation};
use controller_core::diagnostics::DiagnosticSnapshot;
use controller_core::firmware::{
    FirmwareTransfer, FirmwareTransferMode, HexImage, StagedApplication,
};
use controller_core::firmware_catalog::{check_firmware_hardware_match, reference_catalog};
use controller_core::frame::{encode, Decoder};
use controller_core::input_mapping::InputMapping;
use controller_core::legacy_backups::{self, LegacyBackup};
use controller_core::lisp::LispSource;
use controller_core::motor_model::{model_motor, MotorSpec};
use controller_core::package::{pack_device_qml, Package, PackageField};
use controller_core::read_command::ReadCommand;
use controller_core::sampled_data::{
    compute_spectrum, encode_sample_request, fir_lowpass, parse_sample, DebugSamplingMode,
    SAMPLE_PRINT,
};
use controller_core::setup::{NewMotorSetup, SetupInput};
use controller_core::telemetry::{MotorTelemetry, SetupTelemetry, MOTOR_VALUES, SETUP_VALUES};
use controller_core::terminal::parse_print;
use controller_core::version::{FirmwareVersion, FORWARD_CAN_COMMAND};
use virtual_controller::{VirtualController, DEMO_CAN_ID};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct Workspace {
    schema: Schema,
    baseline: Configuration,
    baseline_wire: Option<Vec<u8>>,
    custom_index: Option<u8>,
    draft: Configuration,
    kind: ConfigKind,
}

#[derive(serde::Serialize)]
struct DraftState<'a> {
    draft: &'a Configuration,
    changes: Vec<Change<'a>>,
}

fn parse_kind(kind: &str) -> Result<ConfigKind, String> {
    match kind {
        "motor" => Ok(ConfigKind::Motor),
        "application" => Ok(ConfigKind::Application),
        "custom" => Ok(ConfigKind::Custom),
        _ => Err("unknown configuration kind".into()),
    }
}

#[wasm_bindgen]
impl Workspace {
    #[wasm_bindgen(constructor)]
    pub fn new(schema: &[u8], kind: &str) -> Result<Self, String> {
        let kind = parse_kind(kind)?;
        let schema = if schema.starts_with(b"\xef\xbb\xbf")
            || schema
                .iter()
                .copied()
                .find(|byte| !byte.is_ascii_whitespace())
                == Some(b'<')
        {
            let xml = std::str::from_utf8(schema).map_err(message)?;
            Schema::from_xml(xml)
        } else {
            Schema::from_qt_compressed(schema)
        }
        .map_err(message)?;
        let baseline = Configuration::defaults(&schema);
        let draft = baseline.clone();
        Ok(Self {
            schema,
            baseline,
            baseline_wire: None,
            custom_index: None,
            draft,
            kind,
        })
    }

    pub fn schema_json(&self) -> Result<String, String> {
        json(&self.schema)
    }

    pub fn schema_signature(&self) -> u32 {
        self.schema.signature()
    }

    pub fn state_json(&self) -> Result<String, String> {
        json(&DraftState {
            draft: &self.draft,
            changes: self.baseline.diff(&self.draft, &self.schema),
        })
    }

    pub fn edit(&mut self, key: &str, value: &str) -> Result<(), String> {
        let parameter = self
            .schema
            .parameter(key)
            .ok_or_else(|| format!("unknown parameter {key}"))?;
        let value = Value::from_text(parameter.kind, value)
            .ok_or_else(|| format!("{} requires a {:?} value", parameter.label, parameter.kind))?;
        self.draft.set(&self.schema, key, value).map_err(message)
    }

    pub fn stage_setup(&mut self, input: &str) -> Result<(), String> {
        let input: SetupInput = serde_json::from_str(input).map_err(message)?;
        self.draft = input
            .calculate()
            .and_then(|values| values.stage(self.kind, &self.schema, &self.draft))
            .map_err(message)?;
        Ok(())
    }

    pub fn stage_input_mapping(&mut self, input: &str) -> Result<(), String> {
        let input: InputMapping = serde_json::from_str(input).map_err(message)?;
        self.draft = input
            .stage(self.kind, &self.schema, &self.draft)
            .map_err(message)?;
        Ok(())
    }

    pub fn stage_new_motor(&mut self, input: &str) -> Result<(), String> {
        let input: NewMotorSetup = serde_json::from_str(input).map_err(message)?;
        self.draft = input
            .stage(self.kind, &self.schema, &self.draft)
            .map_err(message)?;
        Ok(())
    }

    pub fn import_xml(&mut self, xml: &str) -> Result<(), String> {
        self.draft = self
            .draft
            .overlay_xml(&self.schema, self.kind, xml)
            .map_err(message)?;
        Ok(())
    }

    pub fn replace_draft(&mut self, xml: &str) -> Result<(), String> {
        self.draft = self
            .baseline
            .overlay_xml(&self.schema, self.kind, xml)
            .map_err(message)?;
        Ok(())
    }

    pub fn export_xml(&self) -> String {
        self.draft.to_xml(&self.schema, self.kind)
    }

    pub fn reset(&mut self) {
        self.draft = self.baseline.clone();
    }

    pub fn use_wire_config(&mut self, reply: &[u8], defaults: bool) -> Result<(), String> {
        let command = ReadCommand::config(self.kind, defaults)
            .ok_or("custom configuration requires an indexed command")?;
        let body = command
            .reply_body(reply)
            .ok_or("controller returned an unexpected configuration command")?;
        let snapshot = self.schema.decode_config(body).map_err(message)?;
        self.draft = snapshot.clone();
        self.baseline = snapshot;
        self.baseline_wire = (!defaults).then(|| body.to_vec());
        self.custom_index = None;
        Ok(())
    }

    pub fn use_custom_config(&mut self, reply: &[u8], index: u8) -> Result<(), String> {
        if self.kind != ConfigKind::Custom {
            return Err("select a custom schema first".into());
        }
        let command = ReadCommand::CustomConfig {
            index,
            defaults: false,
        };
        let body = command
            .reply_body(reply)
            .ok_or("controller returned an unexpected custom configuration")?;
        let snapshot = self.schema.decode_config(body).map_err(message)?;
        self.draft = snapshot.clone();
        self.baseline = snapshot;
        self.baseline_wire = Some(body.to_vec());
        self.custom_index = Some(index);
        Ok(())
    }

    pub fn snapshot_xml(&self) -> String {
        self.baseline.to_xml(&self.schema, self.kind)
    }

    pub fn check_simulated_draft(&self) -> Result<(), String> {
        self.write_plan().map(|_| ())
    }

    pub fn prepare_device_write(&self, can_id: Option<u8>) -> Result<String, String> {
        let plan = self.write_plan()?;
        let write_payload = plan.request(can_id).map_err(message)?;
        json(&serde_json::json!({
            "read_command": plan.read_command(),
            "write_command_id": plan.write_command_id(),
            "write_payload": write_payload,
            "snapshot_xml": self.baseline.to_xml(&self.schema, self.kind),
        }))
    }

    pub fn check_device_baseline(&self, reply: &[u8]) -> Result<(), String> {
        self.write_plan()?.check_baseline(reply).map_err(message)
    }

    pub fn accept_device_write_ack(&self, reply: &[u8]) -> Result<(), String> {
        let plan = self.write_plan()?;
        if !plan.accepts_acknowledgement(reply) {
            return Err(message(WritePlanError::MissingAcknowledgement));
        }
        Ok(())
    }

    pub fn verify_device_readback(&mut self, reply: &[u8]) -> Result<(), String> {
        let plan = self.write_plan()?;
        plan.verify(reply).map_err(message)?;
        if let Some(index) = self.custom_index {
            self.use_custom_config(reply, index)
        } else {
            self.use_wire_config(reply, false)
        }
    }

    /// Verify readback allowing firmware-clamped edits while rejecting any untouched-field mutation.
    /// Returns a JSON array of `{ key, expected, actual }` clamped fields (empty when byte-identical).
    pub fn verify_device_readback_report(&mut self, reply: &[u8]) -> Result<String, String> {
        let plan = self.write_plan()?;
        let clamped = plan
            .verify_with_report(&self.schema, reply)
            .map_err(message)?;
        if let Some(index) = self.custom_index {
            self.use_custom_config(reply, index)?;
        } else {
            self.use_wire_config(reply, false)?;
        }
        json(&clamped)
    }

    pub fn apply_simulated(&mut self, peer: &mut Simulator, forwarded: bool) -> Result<(), String> {
        let plan = self.write_plan()?;
        let target = forwarded.then_some(DEMO_CAN_ID);
        let read = plan.read_command();
        let current = peer.query(&read, target)?;
        plan.check_baseline(&current).map_err(message)?;
        let request = plan.request(target).map_err(message)?;
        peer.exchange(&request, |reply| plan.accepts_acknowledgement(reply))
            .ok_or_else(|| message(WritePlanError::MissingAcknowledgement))?;
        let readback = peer.query(&read, target)?;
        plan.verify(&readback).map_err(message)?;
        if let Some(index) = self.custom_index {
            self.use_custom_config(&readback, index)
        } else {
            self.use_wire_config(&readback, false)
        }
    }

    fn write_plan(&self) -> Result<ConfigWritePlan, String> {
        let original = self
            .baseline_wire
            .as_deref()
            .ok_or("read a configuration snapshot from the controller before writing")?;
        if let Some(index) = self.custom_index {
            ConfigWritePlan::new_custom(&self.schema, index, original, &self.draft).map_err(message)
        } else {
            ConfigWritePlan::new(&self.schema, self.kind, original, &self.draft).map_err(message)
        }
    }
}

#[wasm_bindgen]
pub struct Simulator(VirtualController);

#[wasm_bindgen]
impl Simulator {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Result<Self, String> {
        Ok(Self(VirtualController::demo().map_err(message)?))
    }

    pub fn request(&mut self, command: &str, can_id: Option<u8>) -> Result<Vec<u8>, String> {
        let command: ReadCommand = serde_json::from_str(command).map_err(message)?;
        self.query(&command, can_id)
    }

    pub fn write_file_chunk(
        &mut self,
        path: &str,
        offset: u32,
        total: u32,
        data: &[u8],
    ) -> Result<(), String> {
        self.mutate_files(FileMutation::Write {
            path,
            offset,
            total,
            data,
        })
    }

    pub fn create_directory(&mut self, path: &str) -> Result<(), String> {
        self.mutate_files(FileMutation::CreateDirectory(path))
    }

    pub fn remove_path(&mut self, path: &str) -> Result<(), String> {
        self.mutate_files(FileMutation::Remove(path))
    }

    pub fn motor_measurements(&self, can_id: Option<u8>) -> Result<String, String> {
        json(
            &self
                .0
                .motor_measurements(can_id)
                .ok_or("virtual motor is unavailable")?,
        )
    }

    pub fn set_throttle(&mut self, can_id: Option<u8>, percent: Option<u8>) -> Result<(), String> {
        if !self.0.set_throttle(can_id, percent) {
            return Err("invalid virtual throttle value or unavailable virtual motor".into());
        }
        Ok(())
    }

    pub fn send_control(&mut self, command_json: &str, can_id: Option<u8>) -> Result<(), String> {
        let command: ControlCommand = serde_json::from_str(command_json).map_err(message)?;
        let payload = command.encode(can_id).map_err(message)?;
        let request = encode(&payload).map_err(message)?;
        self.0.receive(&request, |_| {});
        Ok(())
    }

    pub fn calibrate_imu(&mut self, yaw_deg: f64, can_id: Option<u8>) -> Result<String, String> {
        let payload = ImuCalibration::request(yaw_deg, can_id).map_err(message)?;
        let reply = self
            .exchange(&payload, |frame| {
                frame.first() == Some(&GET_IMU_CALIBRATION)
            })
            .ok_or("virtual controller did not return IMU calibration")?;
        let cal = ImuCalibration::parse(&reply).map_err(message)?;
        json(&cal)
    }

    pub fn capture_samples(
        &mut self,
        mode: u8,
        count: u16,
        decimation: u8,
        can_id: Option<u8>,
    ) -> Result<String, String> {
        let mode = DebugSamplingMode::from_wire(mode).ok_or("unknown sampling mode")?;
        let payload =
            encode_sample_request(mode, count, decimation, false, can_id).map_err(message)?;
        let request = encode(&payload).map_err(message)?;
        let mut decoder = Decoder::default();
        let mut samples = Vec::new();
        self.0.receive(&request, |wire| {
            decoder.push(wire, |frame| {
                if frame.first() == Some(&SAMPLE_PRINT) {
                    if let Ok(point) = parse_sample(frame) {
                        samples.push(point);
                    }
                }
            });
        });
        json(&samples)
    }

    pub fn upload_lisp(&mut self, source: &str, can_id: Option<u8>) -> Result<(), String> {
        let bundle = LispSource {
            source: source.to_owned(),
            imports: Vec::new(),
        }
        .to_bytes()
        .map_err(message)?;
        let mut upload = CodeUpload::new(CodeUploadTarget::Lisp, bundle).map_err(message)?;
        while let Some(request) = upload.next_request(can_id) {
            let expected = request[usize::from(can_id.is_some()) * 2];
            let reply = self
                .exchange(&request, |frame| frame.first() == Some(&expected))
                .ok_or("virtual controller did not acknowledge LispBM upload")?;
            upload.accept(&reply).map_err(message)?;
        }
        Ok(())
    }

    pub fn erase_lisp(&mut self, can_id: Option<u8>) -> Result<(), String> {
        let payload = match can_id {
            None => vec![ERASE_LISP],
            Some(node) => vec![
                controller_core::version::FORWARD_CAN_COMMAND,
                node,
                ERASE_LISP,
            ],
        };
        let reply = self
            .exchange(&payload, |frame| frame.first() == Some(&ERASE_LISP))
            .ok_or("virtual controller did not acknowledge LispBM erase")?;
        if !parse_bool_ack(ERASE_LISP, &reply).map_err(message)? {
            return Err("virtual controller rejected LispBM erase".into());
        }
        Ok(())
    }

    pub fn set_lisp_running(&mut self, running: bool, can_id: Option<u8>) -> Result<bool, String> {
        let payload = encode_lisp_set_running(running, can_id);
        let reply = self
            .exchange(&payload, |frame| frame.first() == Some(&LISP_SET_RUNNING))
            .ok_or("virtual controller did not reply to LispBM state change")?;
        parse_bool_ack(LISP_SET_RUNNING, &reply).map_err(message)
    }

    pub fn can_status_frames(&self) -> Result<String, String> {
        let frames: Vec<_> = self
            .0
            .can_status_frames()
            .into_iter()
            .map(|(id, extended, data)| {
                let decoded = decode_vesc_status(id, extended, &data);
                serde_json::json!({
                    "id": id,
                    "extended": extended,
                    "data": data,
                    "vesc": decoded,
                })
            })
            .collect();
        json(&frames)
    }

    pub fn exchange_raw(
        &mut self,
        payload: &[u8],
        expected_reply_id: Option<u8>,
    ) -> Result<Option<Vec<u8>>, String> {
        let request = encode(payload).map_err(message)?;
        let mut reply = None;
        let mut decoder = Decoder::default();
        self.0.receive(&request, |wire| {
            decoder.push(wire, |frame| {
                if reply.is_none() && expected_reply_id.is_some_and(|id| frame.first() == Some(&id))
                {
                    reply = Some(frame.to_vec());
                }
            });
        });
        if expected_reply_id.is_some() && reply.is_none() {
            return Err("controller did not reply".into());
        }
        Ok(reply)
    }

    pub fn collect_frames(
        &mut self,
        payload: &[u8],
        reply_id: u8,
        max_frames: usize,
    ) -> Result<String, String> {
        let request = encode(payload).map_err(message)?;
        let mut frames: Vec<Vec<u8>> = Vec::new();
        let mut decoder = Decoder::default();
        self.0.receive(&request, |wire| {
            decoder.push(wire, |frame| {
                if frames.len() < max_frames && frame.first() == Some(&reply_id) {
                    frames.push(frame.to_vec());
                }
            });
        });
        json(&frames)
    }
}

#[wasm_bindgen]
pub struct LegacyBackupFile(Vec<LegacyBackup>);

#[wasm_bindgen]
impl LegacyBackupFile {
    #[wasm_bindgen(constructor)]
    pub fn new(input: &[u8]) -> Result<Self, String> {
        let text = std::str::from_utf8(input).map_err(message)?;
        Ok(Self(legacy_backups::read_settings(text).map_err(message)?))
    }

    pub fn entries_json(&self) -> Result<String, String> {
        json(&self.0.iter().map(LegacyBackup::summary).collect::<Vec<_>>())
    }

    pub fn xml(&self, index: usize, kind: &str) -> Result<String, String> {
        let kind = parse_kind(kind)?;
        self.0
            .iter()
            .find(|backup| backup.index == index)
            .and_then(|backup| backup.xml(kind))
            .map(str::to_owned)
            .ok_or_else(|| "The selected backup does not contain this configuration".into())
    }
}

impl Simulator {
    fn mutate_files(&mut self, mutation: FileMutation<'_>) -> Result<(), String> {
        let request = mutation.request().map_err(message)?;
        let reply = self
            .exchange(&request, |payload| payload.first() == Some(&mutation.id()))
            .ok_or("virtual controller did not reply")?;
        mutation.accept(&reply).map_err(message)
    }

    fn query(&mut self, command: &ReadCommand, can_id: Option<u8>) -> Result<Vec<u8>, String> {
        if !command.is_valid() {
            return Err("device query parameters exceed protocol bounds".into());
        }
        self.exchange(&command.request(can_id), |frame| {
            command.reply_body(frame).is_some()
        })
        .ok_or_else(|| "virtual controller did not reply".into())
    }

    fn exchange(&mut self, payload: &[u8], matches: impl Fn(&[u8]) -> bool) -> Option<Vec<u8>> {
        let request = encode(payload).ok()?;
        let mut reply = None;
        let mut decoder = Decoder::default();
        self.0.receive(&request, |wire| {
            decoder.push(wire, |frame| {
                if matches(frame) {
                    reply = Some(frame.to_vec());
                }
            });
        });
        reply
    }
}

#[wasm_bindgen]
pub fn firmware_json(payload: &[u8]) -> Result<String, String> {
    json(&FirmwareVersion::parse(payload).map_err(message)?)
}

#[wasm_bindgen]
pub fn telemetry_json(payload: &[u8]) -> Result<String, String> {
    match payload.first().copied() {
        Some(MOTOR_VALUES) => json(&MotorTelemetry::parse(payload).map_err(message)?),
        Some(SETUP_VALUES) => json(&SetupTelemetry::parse(payload).map_err(message)?),
        _ => Err("expected a full telemetry reply".into()),
    }
}

#[wasm_bindgen]
pub fn diagnostics_json(payload: &[u8]) -> Result<String, String> {
    json(&DiagnosticSnapshot::parse(payload).map_err(message)?)
}

#[wasm_bindgen]
pub fn calculate_setup(input: &str) -> Result<String, String> {
    let input: SetupInput = serde_json::from_str(input).map_err(message)?;
    json(&input.calculate().map_err(message)?)
}

#[wasm_bindgen]
pub fn can_scan_json(payload: &[u8]) -> Result<String, String> {
    json(&controller_core::can::scan_nodes(payload).map_err(message)?)
}

#[wasm_bindgen]
pub fn terminal_print_text(payload: &[u8]) -> Result<String, String> {
    parse_print(payload).map_err(message)
}

#[wasm_bindgen]
pub fn lisp_stats_json(payload: &[u8]) -> Result<String, String> {
    json(&parse_lisp_stats(payload).map_err(message)?)
}

#[wasm_bindgen]
pub fn lisp_print_text(payload: &[u8]) -> Result<String, String> {
    parse_lisp_print(payload).map_err(message)
}

#[wasm_bindgen]
pub fn compute_fft_json(samples: &[f64], sample_rate_hz: f64) -> Result<String, String> {
    json(&compute_spectrum(samples, sample_rate_hz))
}

#[wasm_bindgen]
pub fn filter_signal_json(
    samples: &[f64],
    cutoff: f64,
    taps: usize,
    hamming: bool,
) -> Result<String, String> {
    json(&fir_lowpass(samples, cutoff, taps, hamming))
}

#[wasm_bindgen]
pub fn parse_dbc_json(input: &str) -> Result<String, String> {
    json(&DbcDatabase::parse(input).map_err(message)?)
}

#[wasm_bindgen]
pub fn decode_can_frame_json(
    id: u32,
    extended: bool,
    data: &[u8],
    dbc_text: Option<String>,
) -> Result<String, String> {
    let vesc = decode_vesc_status(id, extended, data);
    let dbc = match dbc_text {
        Some(text) if !text.trim().is_empty() => DbcDatabase::parse(&text)
            .map_err(message)?
            .decode_frame(id, extended, data),
        _ => None,
    };
    json(&serde_json::json!({ "vesc": vesc, "dbc": dbc }))
}

fn json<T: serde::Serialize>(value: &T) -> Result<String, String> {
    serde_json::to_string(value).map_err(message)
}

fn message(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[wasm_bindgen]
pub struct WireExchange(controller_core::read_command::ReadExchange);

#[wasm_bindgen]
impl WireExchange {
    #[wasm_bindgen(constructor)]
    pub fn new(command: &str) -> Result<Self, String> {
        let command: ReadCommand = serde_json::from_str(command).map_err(message)?;
        if !command.is_valid() {
            return Err("device query parameters exceed protocol bounds".into());
        }
        Ok(Self(controller_core::read_command::ReadExchange::new(
            command,
        )))
    }

    pub fn request(&self, can_id: Option<u8>) -> Result<Vec<u8>, String> {
        if can_id == Some(255) {
            return Err("CAN node must be between 0 and 254".into());
        }
        Ok(self.0.wire_request(can_id))
    }

    pub fn receive(&mut self, chunk: &[u8]) -> Option<Vec<u8>> {
        self.0.receive(chunk)
    }

    pub fn timeout_ms(&self) -> u32 {
        self.0.timeout_ms()
    }
}

#[derive(serde::Serialize)]
struct FirmwareSummary {
    image_bytes: usize,
    base_address: Option<u32>,
    segment_count: Option<usize>,
    entry_address: Option<u32>,
    staged_encoding: Option<controller_core::firmware::ApplicationEncoding>,
    staged_crc: Option<u16>,
}

#[wasm_bindgen]
pub fn inspect_firmware(input: &[u8], format: &str) -> Result<String, String> {
    use controller_core::firmware::{HexImage, StagedApplication, MAX_IMAGE_BYTES};
    let mut result = FirmwareSummary {
        image_bytes: input.len(),
        base_address: None,
        segment_count: None,
        entry_address: None,
        staged_encoding: None,
        staged_crc: None,
    };
    match format {
        "bin" if input.is_empty() => return Err("firmware image contains no data".into()),
        "bin" if input.len() > MAX_IMAGE_BYTES => {
            return Err(format!("firmware exceeds {MAX_IMAGE_BYTES} bytes"))
        }
        "bin" => {}
        "hex" => {
            let image =
                HexImage::parse(std::str::from_utf8(input).map_err(message)?).map_err(message)?;
            let segments = image.segments();
            let first = &segments[0];
            let last = &segments[segments.len() - 1];
            result.image_bytes = (last.address - first.address) as usize + last.data.len();
            result.base_address = Some(first.address);
            result.segment_count = Some(segments.len());
            result.entry_address = image.start_linear;
        }
        "staged" => {
            let image = StagedApplication::parse(input).map_err(message)?;
            result.image_bytes = image.unpack().map_err(message)?.len();
            result.staged_encoding = Some(image.encoding());
            result.staged_crc = Some(image.checksum());
        }
        _ => return Err("unknown firmware image format".into()),
    }
    json(&result)
}

#[wasm_bindgen]
pub fn stage_firmware(input: &[u8], format: &str) -> Result<Vec<u8>, String> {
    use controller_core::firmware::{HexImage, StagedApplication};
    let packed = match format {
        "bin" => StagedApplication::pack(input).map_err(message)?,
        "hex" => {
            let image =
                HexImage::parse(std::str::from_utf8(input).map_err(message)?).map_err(message)?;
            let (_, image) = image.flatten().map_err(message)?;
            StagedApplication::pack(&image).map_err(message)?
        }
        "staged" => StagedApplication::parse(input).map_err(message)?,
        _ => return Err("unknown firmware image format".into()),
    };
    Ok(packed.to_bytes())
}

#[wasm_bindgen]
pub struct LogFile(controller_core::log::Log);

#[wasm_bindgen]
impl LogFile {
    #[wasm_bindgen(constructor)]
    pub fn new(input: &[u8]) -> Result<Self, String> {
        let csv = std::str::from_utf8(input).map_err(message)?;
        Ok(Self(
            controller_core::log::Log::from_csv(csv).map_err(message)?,
        ))
    }

    pub fn summary_json(&self) -> Result<String, String> {
        json(&self.0.summary())
    }

    pub fn series_json(&self, key: &str, points: usize) -> Result<String, String> {
        let points = self.0.series(key, points).map_err(message)?;
        let latest = self.0.last_value(key).map_err(message)?;
        json(&serde_json::json!({ "points": points, "latest": latest }))
    }

    pub fn sample_json(&self, key: &str, position: f64) -> Result<String, String> {
        json(&self.0.sample_at(key, position).map_err(message)?)
    }

    pub fn window_json(
        &self,
        key: &str,
        points: usize,
        start: f64,
        end: f64,
    ) -> Result<String, String> {
        json(&self.0.window(key, points, start, end).map_err(message)?)
    }
}

#[wasm_bindgen]
pub fn simulate_firmware(input: &[u8], format: &str) -> Result<String, String> {
    let staged = stage_firmware(input, format)?;
    let image = controller_core::firmware::StagedApplication::parse(&staged)
        .map_err(message)?
        .unpack()
        .map_err(message)?;
    let result = virtual_controller::simulate_update(&image, None).map_err(message)?;
    json(&serde_json::json!({
        "verified_bytes": result.verified_bytes,
        "staging_bytes": result.staging_bytes,
        "chunk_requests": result.chunk_requests,
    }))
}

#[wasm_bindgen]
pub struct PackageFile(controller_core::package::Package);

#[wasm_bindgen]
impl PackageFile {
    #[wasm_bindgen(constructor)]
    pub fn new(input: &[u8]) -> Result<Self, String> {
        Ok(Self(
            controller_core::package::Package::from_bytes(input).map_err(message)?,
        ))
    }

    pub fn summary_json(&self) -> Result<String, String> {
        json(&self.0.summary())
    }

    pub fn field(&self, name: &str) -> Option<Vec<u8>> {
        self.0.field(name).map(<[u8]>::to_vec)
    }
}

#[wasm_bindgen]
pub struct CustomSchemaReceiver(Option<controller_core::custom_config::CustomSchemaDownload>);

#[wasm_bindgen]
impl CustomSchemaReceiver {
    #[wasm_bindgen(constructor)]
    pub fn new(index: u8) -> Self {
        Self(Some(
            controller_core::custom_config::CustomSchemaDownload::new(index),
        ))
    }

    pub fn next_request(&self) -> Result<String, String> {
        json(&self.0.as_ref().and_then(|download| download.next_request()))
    }

    pub fn accept(&mut self, reply: &[u8]) -> Result<(), String> {
        self.0
            .as_mut()
            .ok_or("custom schema receiver has finished")?
            .accept(reply)
            .map_err(message)
    }

    pub fn finish(&mut self) -> Result<Vec<u8>, String> {
        self.0
            .take()
            .ok_or("custom schema receiver has finished")?
            .finish()
            .map_err(message)
    }
}

#[wasm_bindgen]
#[derive(Default)]
pub struct DeviceCode(controller_core::device_code::CodeRead);

#[wasm_bindgen]
impl DeviceCode {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn qml(slot_json: &str) -> Result<DeviceCode, String> {
        let slot = serde_json::from_str(slot_json).map_err(message)?;
        Ok(Self(controller_core::device_code::CodeRead::qml(slot)))
    }

    pub fn next_request(&self) -> Result<String, String> {
        json(&self.0.next_request())
    }

    pub fn accept(&mut self, reply: &[u8]) -> Result<Vec<u8>, String> {
        Ok(self.0.accept(reply).map_err(message)?.to_vec())
    }
}

#[wasm_bindgen]
pub fn qml_source(bytes: &[u8]) -> Result<String, String> {
    controller_core::device_code::decode_qml_source(bytes).map_err(message)
}

#[wasm_bindgen]
pub fn lisp_source_json(bytes: &[u8]) -> Result<String, String> {
    let bundle = controller_core::lisp::LispSource::from_bytes(bytes).ok();
    json(&bundle.map(|bundle| {
        serde_json::json!({
            "source": bundle.source,
            "imports": bundle.imports.iter().map(|import| &import.tag).collect::<Vec<_>>(),
        })
    }))
}

#[wasm_bindgen]
pub struct DeviceDirectory(DirectoryListing);

#[wasm_bindgen]
impl DeviceDirectory {
    #[wasm_bindgen(constructor)]
    pub fn new(path: String) -> Result<DeviceDirectory, String> {
        DirectoryListing::new(path).map(Self).map_err(message)
    }

    pub fn next_request(&self) -> Result<String, String> {
        json(&self.0.next_request())
    }

    pub fn accept(&mut self, reply: &[u8]) -> Result<String, String> {
        json(&self.0.accept(reply).map_err(message)?)
    }
}

#[wasm_bindgen]
pub struct DeviceFile(FileDownload);

#[wasm_bindgen]
impl DeviceFile {
    #[wasm_bindgen(constructor)]
    pub fn new(path: String, size: u32) -> Result<DeviceFile, String> {
        const DOWNLOAD_LIMIT: usize = 64 * 1024 * 1024;
        FileDownload::new(path, size, DOWNLOAD_LIMIT)
            .map(Self)
            .map_err(message)
    }

    pub fn next_request(&self) -> Result<String, String> {
        json(&self.0.next_request())
    }

    pub fn accept(&mut self, reply: &[u8]) -> Result<Vec<u8>, String> {
        Ok(self.0.accept(reply).map_err(message)?.to_vec())
    }
}

/// Generic framed raw payload exchange for Web Serial / Web Bluetooth transports.
#[wasm_bindgen]
pub struct RawWireExchange {
    expected_reply_id: Option<u8>,
    decoder: Decoder,
}

#[wasm_bindgen]
impl RawWireExchange {
    #[wasm_bindgen(constructor)]
    pub fn new(expected_reply_id: Option<u8>) -> Self {
        Self {
            expected_reply_id,
            decoder: Decoder::default(),
        }
    }

    pub fn encode_request(payload: &[u8]) -> Result<Vec<u8>, String> {
        encode(payload).map_err(message)
    }

    pub fn receive(&mut self, chunk: &[u8]) -> Option<Vec<u8>> {
        let expected = self.expected_reply_id?;
        let mut reply = None;
        self.decoder.push(chunk, |frame| {
            if reply.is_none() && frame.first() == Some(&expected) {
                reply = Some(frame.to_vec());
            }
        });
        reply
    }

    pub fn receive_all(&mut self, chunk: &[u8]) -> Result<String, String> {
        let mut replies: Vec<Vec<u8>> = Vec::new();
        self.decoder.push(chunk, |frame| {
            if self.expected_reply_id.is_none() || frame.first() == self.expected_reply_id.as_ref()
            {
                replies.push(frame.to_vec());
            }
        });
        json(&replies)
    }
}

#[wasm_bindgen]
pub fn encode_control_payload(command_json: &str, can_id: Option<u8>) -> Result<Vec<u8>, String> {
    let command: ControlCommand = serde_json::from_str(command_json).map_err(message)?;
    command.encode(can_id).map_err(message)
}

#[wasm_bindgen]
pub fn encode_imu_cal_payload(yaw_deg: f64, can_id: Option<u8>) -> Result<Vec<u8>, String> {
    ImuCalibration::request(yaw_deg, can_id).map_err(message)
}

#[wasm_bindgen]
pub fn parse_imu_cal_json(reply: &[u8]) -> Result<String, String> {
    json(&ImuCalibration::parse(reply).map_err(message)?)
}

#[wasm_bindgen]
pub fn encode_sample_payload(
    mode: u8,
    count: u16,
    decimation: u8,
    can_id: Option<u8>,
) -> Result<Vec<u8>, String> {
    let mode = DebugSamplingMode::from_wire(mode).ok_or("unknown sampling mode")?;
    encode_sample_request(mode, count, decimation, false, can_id).map_err(message)
}

#[wasm_bindgen]
pub fn parse_samples_json(frames_json: &str) -> Result<String, String> {
    let frames: Vec<Vec<u8>> = serde_json::from_str(frames_json).map_err(message)?;
    let mut points = Vec::with_capacity(frames.len());
    for frame in &frames {
        if frame.first() == Some(&SAMPLE_PRINT) {
            points.push(parse_sample(frame).map_err(message)?);
        }
    }
    json(&points)
}

#[wasm_bindgen]
pub fn encode_detect_rl(can_id: Option<u8>) -> Vec<u8> {
    request_motor_rl(can_id)
}

#[wasm_bindgen]
pub fn parse_detect_rl_json(reply: &[u8]) -> Result<String, String> {
    json(&parse_motor_rl(reply).map_err(message)?)
}

#[wasm_bindgen]
pub fn encode_detect_flux(
    current_a: f64,
    erpm_per_sec: f64,
    duty: f64,
    resistance_ohm: f64,
    inductance_h: f64,
    can_id: Option<u8>,
) -> Result<Vec<u8>, String> {
    request_flux_linkage_openloop(
        current_a,
        erpm_per_sec,
        duty,
        resistance_ohm,
        inductance_h,
        can_id,
    )
    .map_err(message)
}

#[wasm_bindgen]
pub fn parse_detect_flux_json(reply: &[u8]) -> Result<String, String> {
    json(&parse_flux_linkage_openloop(reply).map_err(message)?)
}

#[wasm_bindgen]
pub fn encode_detect_hall(current_a: f64, can_id: Option<u8>) -> Result<Vec<u8>, String> {
    request_hall_foc(current_a, can_id).map_err(message)
}

#[wasm_bindgen]
pub fn parse_detect_hall_json(reply: &[u8]) -> Result<String, String> {
    json(&parse_hall_foc(reply).map_err(message)?)
}

#[wasm_bindgen]
pub fn encode_detect_encoder(current_a: f64, can_id: Option<u8>) -> Result<Vec<u8>, String> {
    request_encoder(current_a, can_id).map_err(message)
}

#[wasm_bindgen]
pub fn parse_detect_encoder_json(reply: &[u8]) -> Result<String, String> {
    json(&parse_encoder(reply).map_err(message)?)
}

#[wasm_bindgen]
pub fn encode_nrf_pairing(timeout_ms: i32, can_id: Option<u8>) -> Result<Vec<u8>, String> {
    request_nrf_pairing(timeout_ms, can_id).map_err(message)
}

#[wasm_bindgen]
pub fn parse_nrf_pairing_json(reply: &[u8]) -> Result<String, String> {
    json(&parse_nrf_pairing(reply).map_err(message)?)
}

#[wasm_bindgen]
pub fn encode_detect_apply_all_foc(
    detect_can: bool,
    max_power_loss_w: f64,
    min_current_in_a: f64,
    max_current_in_a: f64,
    openloop_rpm: f64,
    sl_erpm: f64,
    can_id: Option<u8>,
) -> Result<Vec<u8>, String> {
    request_detect_apply_all_foc(
        detect_can,
        max_power_loss_w,
        min_current_in_a,
        max_current_in_a,
        openloop_rpm,
        sl_erpm,
        can_id,
    )
    .map_err(message)
}

#[wasm_bindgen]
pub fn parse_detect_apply_all_foc_json(reply: &[u8]) -> Result<String, String> {
    let code = parse_detect_apply_all_foc(reply).map_err(message)?;
    json(&serde_json::json!({
        "code": code,
        "ok": code >= 0,
    }))
}

#[wasm_bindgen]
pub fn encode_file_mutation_payload(
    kind: &str,
    path: &str,
    offset: u32,
    total: u32,
    data: &[u8],
    can_id: Option<u8>,
) -> Result<Vec<u8>, String> {
    let mutation = match kind {
        "write" => FileMutation::Write {
            path,
            offset,
            total,
            data,
        },
        "mkdir" => FileMutation::CreateDirectory(path),
        "remove" => FileMutation::Remove(path),
        _ => return Err("unknown file mutation".into()),
    };
    let req = mutation.request().map_err(message)?;
    Ok(match can_id {
        None => req,
        Some(node) => {
            let mut out = Vec::with_capacity(2 + req.len());
            out.push(FORWARD_CAN_COMMAND);
            out.push(node);
            out.extend_from_slice(&req);
            out
        }
    })
}

#[wasm_bindgen]
pub fn verify_file_mutation_reply(
    kind: &str,
    path: &str,
    offset: u32,
    total: u32,
    data: &[u8],
    reply: &[u8],
) -> Result<(), String> {
    let mutation = match kind {
        "write" => FileMutation::Write {
            path,
            offset,
            total,
            data,
        },
        "mkdir" => FileMutation::CreateDirectory(path),
        "remove" => FileMutation::Remove(path),
        _ => return Err("unknown file mutation".into()),
    };
    mutation.accept(reply).map_err(message)
}

#[wasm_bindgen]
pub fn encode_lisp_running_payload(running: bool, can_id: Option<u8>) -> Vec<u8> {
    encode_lisp_set_running(running, can_id)
}

#[wasm_bindgen]
pub fn encode_code_erase_payload(target: &str, can_id: Option<u8>) -> Result<Vec<u8>, String> {
    let cmd = match target {
        "lisp" => ERASE_LISP,
        "qml" => ERASE_QML_APP,
        _ => return Err("unknown code slot".into()),
    };
    Ok(match can_id {
        None => vec![cmd],
        Some(node) => vec![FORWARD_CAN_COMMAND, node, cmd],
    })
}

#[wasm_bindgen]
pub fn parse_code_bool_ack(expected_cmd: u8, reply: &[u8]) -> Result<bool, String> {
    parse_bool_ack(expected_cmd, reply).map_err(message)
}

#[wasm_bindgen]
pub struct CodeUploadSession(CodeUpload);

#[wasm_bindgen]
impl CodeUploadSession {
    pub fn lisp(source: &str) -> Result<CodeUploadSession, String> {
        let bundle = LispSource {
            source: source.to_owned(),
            imports: Vec::new(),
        }
        .to_bytes()
        .map_err(message)?;
        Ok(Self(
            CodeUpload::new(CodeUploadTarget::Lisp, bundle).map_err(message)?,
        ))
    }

    pub fn lisp_raw(bytes: &[u8]) -> Result<CodeUploadSession, String> {
        Ok(Self(
            CodeUpload::new(CodeUploadTarget::Lisp, bytes.to_vec()).map_err(message)?,
        ))
    }

    pub fn qml(source: &str, fullscreen: bool) -> Result<CodeUploadSession, String> {
        let packed = pack_device_qml(source, fullscreen).map_err(message)?;
        Ok(Self(
            CodeUpload::new(CodeUploadTarget::QmlApplication, packed).map_err(message)?,
        ))
    }

    pub fn next_request(&self, can_id: Option<u8>) -> Option<Vec<u8>> {
        self.0.next_request(can_id)
    }

    pub fn accept(&mut self, reply: &[u8]) -> Result<bool, String> {
        self.0.accept(reply).map_err(message)
    }
}

#[wasm_bindgen]
pub struct FirmwareFlashSession(FirmwareTransfer);

#[wasm_bindgen]
impl FirmwareFlashSession {
    #[wasm_bindgen(constructor)]
    pub fn new(
        input: &[u8],
        format: &str,
        can_id: Option<u8>,
    ) -> Result<FirmwareFlashSession, String> {
        Self::new_with_mode(input, format, "single_application", can_id)
    }

    pub fn new_with_mode(
        input: &[u8],
        format: &str,
        mode: &str,
        can_id: Option<u8>,
    ) -> Result<FirmwareFlashSession, String> {
        let transfer_mode = match mode {
            "single_application" => FirmwareTransferMode::SingleApplication,
            "all_can_application" => FirmwareTransferMode::AllCanApplication,
            "bootloader" => FirmwareTransferMode::Bootloader,
            "all_can_bootloader" => FirmwareTransferMode::AllCanBootloader,
            _ => return Err("unknown firmware transfer mode".into()),
        };
        let raw_image = match format {
            "bin" => input.to_vec(),
            "hex" => {
                let image = HexImage::parse(std::str::from_utf8(input).map_err(message)?)
                    .map_err(message)?;
                image.flatten().map_err(message)?.1
            }
            "staged" => StagedApplication::parse(input)
                .map_err(message)?
                .unpack()
                .map_err(message)?,
            _ => return Err("unknown firmware image format".into()),
        };
        Ok(Self(
            FirmwareTransfer::new_with_mode(&raw_image, can_id, transfer_mode).map_err(message)?,
        ))
    }

    pub fn staged_bytes(&self) -> usize {
        self.0.staged_bytes()
    }

    pub fn acknowledged_bytes(&self) -> usize {
        self.0.acknowledged_bytes()
    }

    pub fn state_json(&self) -> Result<String, String> {
        json(&self.0.state())
    }

    pub fn next_request(&mut self) -> Option<Vec<u8>> {
        self.0.next_request()
    }

    pub fn acknowledge(&mut self, reply: &[u8]) -> Result<(), String> {
        self.0.acknowledge(reply).map_err(message)
    }

    pub fn cancel(&mut self) {
        self.0.cancel();
    }
}

#[wasm_bindgen]
pub fn build_package_bytes(
    name: &str,
    description_md: &str,
    lisp_source: &str,
    qml_source: &str,
    fullscreen: bool,
) -> Result<Vec<u8>, String> {
    let mut fields = Vec::new();
    if !name.trim().is_empty() {
        fields.push(PackageField {
            name: "name".into(),
            data: name.trim().as_bytes().to_vec(),
        });
    }
    if !description_md.trim().is_empty() {
        fields.push(PackageField {
            name: "description_md".into(),
            data: description_md.as_bytes().to_vec(),
        });
    }
    if !lisp_source.trim().is_empty() {
        let bundle = LispSource {
            source: lisp_source.to_owned(),
            imports: Vec::new(),
        }
        .to_bytes()
        .map_err(message)?;
        fields.push(PackageField {
            name: "lispData".into(),
            data: bundle,
        });
    }
    if !qml_source.trim().is_empty() {
        fields.push(PackageField {
            name: "qmlFile".into(),
            data: qml_source.as_bytes().to_vec(),
        });
        fields.push(PackageField {
            name: "qmlIsFullscreen".into(),
            data: vec![u8::from(fullscreen)],
        });
    }
    if fields.is_empty() {
        return Err("add at least a package name, LispBM source, or QML interface".into());
    }
    let pkg = Package::from_fields(fields).map_err(message)?;
    pkg.to_bytes().map_err(message)
}

#[wasm_bindgen]
pub fn model_motor_json(spec_json: &str, steps: usize) -> Result<String, String> {
    let spec: MotorSpec = serde_json::from_str(spec_json).map_err(message)?;
    json(&model_motor(&spec, steps).map_err(message)?)
}

#[wasm_bindgen]
pub fn encode_can_fwd_frame_payload(
    id: u32,
    extended: bool,
    data: &[u8],
    can_id: Option<u8>,
) -> Result<Vec<u8>, String> {
    let payload =
        controller_core::can::encode_can_fwd_frame(id, extended, data).map_err(message)?;
    Ok(match can_id {
        None => payload,
        Some(node) => {
            let mut wrapped = Vec::with_capacity(payload.len() + 2);
            wrapped.push(FORWARD_CAN_COMMAND);
            wrapped.push(node);
            wrapped.extend_from_slice(&payload);
            wrapped
        }
    })
}

#[wasm_bindgen]
pub fn decode_can_fwd_frame_json(payload: &[u8]) -> Result<String, String> {
    let Some((id, extended, data)) = controller_core::can::decode_can_fwd_frame(payload) else {
        return Ok("null".into());
    };
    let status = decode_vesc_status(id, extended, &data);
    json(&serde_json::json!({
        "id": id,
        "extended": extended,
        "data": data,
        "status": status,
    }))
}

#[wasm_bindgen]
pub fn decode_print_text(payload: &[u8]) -> Option<String> {
    parse_print(payload).ok()
}

#[wasm_bindgen]
pub fn decode_lisp_print_text(payload: &[u8]) -> Option<String> {
    parse_lisp_print(payload).ok()
}

#[wasm_bindgen]
pub fn match_firmware_hardware_json(
    connected_hardware: &str,
    filename: &str,
) -> Result<String, String> {
    json(&check_firmware_hardware_match(connected_hardware, filename))
}

#[wasm_bindgen]
pub fn firmware_reference_catalog_json() -> Result<String, String> {
    json(&reference_catalog())
}

#[wasm_bindgen]
pub fn encode_swd_action_payload(action: &str, can_id: Option<u8>) -> Result<Vec<u8>, String> {
    let action = match action {
        "connect" => controller_core::swd::SwdAction::Connect,
        "erase_flash_all" => controller_core::swd::SwdAction::EraseAll,
        "reboot" => controller_core::swd::SwdAction::Reboot,
        "disconnect" => controller_core::swd::SwdAction::Disconnect,
        "map_pins_default" => controller_core::swd::SwdAction::MapPinsDefault,
        "map_pins_nrf5x" => controller_core::swd::SwdAction::MapPinsNrf5x,
        "halt" => controller_core::swd::SwdAction::Halt,
        _ => return Err("unknown SWD action".into()),
    };
    Ok(controller_core::swd::encode_swd_action(action, can_id))
}

#[wasm_bindgen]
pub fn encode_swd_write_flash_payload(
    address: u32,
    data: &[u8],
    can_id: Option<u8>,
) -> Result<Vec<u8>, String> {
    controller_core::swd::encode_swd_write_flash(address, data, can_id).map_err(message)
}

#[wasm_bindgen]
pub fn encode_swd_mem_read_payload(
    address: u32,
    length: u16,
    can_id: Option<u8>,
) -> Result<Vec<u8>, String> {
    controller_core::swd::encode_swd_mem_read(address, length, can_id).map_err(message)
}

#[wasm_bindgen]
pub fn parse_swd_status_json(expected_cmd: u8, reply: &[u8]) -> Result<String, String> {
    let code = if matches!(
        expected_cmd,
        controller_core::swd::BM_DISCONNECT | controller_core::swd::BM_HALT_REQ
    ) {
        if reply.first() == Some(&expected_cmd) {
            1
        } else {
            return Err("unexpected SWD reply command".into());
        }
    } else {
        controller_core::swd::parse_swd_status(expected_cmd, reply).map_err(message)?
    };
    json(&serde_json::json!({
        "command": expected_cmd,
        "code": code,
        "ok": code >= 0,
    }))
}

#[wasm_bindgen]
pub fn parse_swd_mem_read_json(reply: &[u8]) -> Result<String, String> {
    let data = controller_core::swd::parse_swd_mem_read(reply).map_err(message)?;
    json(&serde_json::json!({
        "ok": true,
        "data": data,
    }))
}
