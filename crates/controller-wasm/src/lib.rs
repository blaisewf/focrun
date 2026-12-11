// SPDX-License-Identifier: GPL-3.0-or-later

//! Shared WebAssembly bindings for the static workbench frontend.

use controller_core::config::{
    Change, ConfigKind, ConfigWritePlan, Configuration, Schema, Value, WritePlanError,
};
use controller_core::device_files::{DirectoryListing, FileDownload, FileMutation};
use controller_core::diagnostics::DiagnosticSnapshot;
use controller_core::frame::{encode, Decoder};
use controller_core::input_mapping::InputMapping;
use controller_core::legacy_backups::{self, LegacyBackup};
use controller_core::read_command::ReadCommand;
use controller_core::setup::{NewMotorSetup, SetupInput};
use controller_core::telemetry::{MotorTelemetry, SetupTelemetry, MOTOR_VALUES, SETUP_VALUES};
use controller_core::version::FirmwareVersion;
use virtual_controller::{VirtualController, DEMO_CAN_ID};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct Workspace {
    schema: Schema,
    baseline: Configuration,
    baseline_wire: Option<Vec<u8>>,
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
        self.baseline_wire = None;
        Ok(())
    }

    pub fn snapshot_xml(&self) -> String {
        self.baseline.to_xml(&self.schema, self.kind)
    }

    pub fn check_simulated_draft(&self) -> Result<(), String> {
        self.write_plan().map(|_| ())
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
        self.use_wire_config(&readback, false)
    }

    fn write_plan(&self) -> Result<ConfigWritePlan, String> {
        let original = self
            .baseline_wire
            .as_deref()
            .ok_or("load a controller snapshot before applying changes")?;
        ConfigWritePlan::new(&self.schema, self.kind, original, &self.draft).map_err(message)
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
