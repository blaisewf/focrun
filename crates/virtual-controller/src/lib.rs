// SPDX-License-Identifier: GPL-3.0-or-later

//! Hardware-free protocol peer for firmware identity and read-only configuration.

#![forbid(unsafe_code)]

mod bootloader;
mod device_files;
mod lisp_vm;
mod telemetry;

use std::collections::BTreeMap;
use std::io::{self, Read, Write};

use bootloader::SimBootloader;
use controller_core::config::{
    ConfigError, Configuration, Schema, SET_APPLICATION_CONFIG, SET_CUSTOM_CONFIG, SET_MOTOR_CONFIG,
};
use controller_core::control::{
    ALIVE, BMS_FORCE_BALANCE, BMS_RESET_COUNTERS, BMS_SET_BALANCE_OVERRIDE, BMS_SET_CHARGE_ALLOWED,
    BMS_ZERO_CURRENT_OFFSET, GET_IMU_CALIBRATION, MOTOR_ESTOP, REBOOT, RESET_STATS, SET_CURRENT,
    SET_CURRENT_BRAKE, SET_CURRENT_REL, SET_DUTY, SET_HANDBRAKE, SET_ODOMETER, SET_POS, SET_RPM,
};
use controller_core::custom_config::{
    CHUNK_BYTES, CUSTOM_CONFIG, CUSTOM_CONFIG_DEFAULT, CUSTOM_CONFIG_XML,
};
use controller_core::detection::{
    DETECT_APPLY_ALL_FOC, DETECT_ENCODER, DETECT_HALL_FOC, DETECT_MOTOR_FLUX_LINKAGE_OPENLOOP,
    DETECT_MOTOR_R_L, NRF_START_PAIRING,
};
use controller_core::device_code::{
    QmlSlot, ERASE_LISP, ERASE_QML_APP, LISP_GET_STATS, LISP_REPL_CMD, LISP_SET_RUNNING, READ_LISP,
    READ_QML_APP, READ_QML_HW, WRITE_LISP, WRITE_QML_APP,
};
use controller_core::device_files::{FILE_LIST, FILE_MKDIR, FILE_READ, FILE_REMOVE, FILE_WRITE};
use controller_core::diagnostics::DiagnosticKind;
use controller_core::frame::{self, Decoder};
use controller_core::lisp::{LispImport, LispSource};
use controller_core::package::pack_device_qml;
use controller_core::read_command::ReadCommand;
use controller_core::sampled_data::SAMPLE_PRINT;
use controller_core::setup::MotorMeasurements;
use controller_core::swd::{
    BM_CONNECT, BM_DISCONNECT, BM_ERASE_FLASH_ALL, BM_HALT_REQ, BM_MAP_PINS_DEFAULT,
    BM_MAP_PINS_NRF5X, BM_MEM_READ, BM_MEM_WRITE, BM_REBOOT, BM_WRITE_FLASH,
};
use controller_core::terminal::{TERMINAL_CMD, TERMINAL_CMD_SYNC};
use device_files::SimDeviceFiles;
use lisp_vm::{terminal_reply, SimLispVm};
use telemetry::SimTelemetry;

use controller_core::version::{
    FirmwareVersion, VersionError, FIRMWARE_VERSION_COMMAND, FORWARD_CAN_COMMAND,
};

pub const DEMO_LOCAL: &[u8] = b"\x00\x08\x00SIM-LOCAL\0abcdefghijkl\0\0\0\x01\x01\x01\x02\x03simulation\0\x01\x23\x45\x67\x01";
pub const DEMO_CAN: &[u8] = b"\x00\x03\x37SIM-CAN\0";
pub const DEMO_CAN_ID: u8 = 7;

#[derive(Debug, thiserror::Error)]
pub enum ProfileError {
    #[error(transparent)]
    Version(#[from] VersionError),
    #[error(transparent)]
    Frame(#[from] frame::InvalidLength),
    #[error(transparent)]
    Schema(#[from] ConfigError),
    #[error(transparent)]
    Script(#[from] controller_core::package::PackageError),
}

#[derive(Debug)]
struct Target {
    hardware_name: String,
    replies: BTreeMap<u8, Vec<u8>>,
    telemetry: Option<SimTelemetry>,
    schemas: BTreeMap<u8, Schema>,
    bootloader: Option<SimBootloader>,
    custom: Option<CustomConfig>,
    device_files: Option<SimDeviceFiles>,
    lisp_code: Option<Vec<u8>>,
    lisp_vm: SimLispVm,
    qml_hw: Option<Vec<u8>>,
    qml_app: Option<Vec<u8>>,
    input_sweep: telemetry::InputSweep,
    motor_model: Option<MotorMeasurements>,
    swd_connected: bool,
    swd_memory: BTreeMap<u32, u8>,
}

impl Target {
    fn new(payload: &[u8]) -> Result<Self, ProfileError> {
        let version = FirmwareVersion::parse(payload)?;
        Ok(Self {
            hardware_name: version.hardware_name.to_owned(),
            replies: BTreeMap::from([(FIRMWARE_VERSION_COMMAND, frame::encode(payload)?)]),
            telemetry: None,
            schemas: BTreeMap::new(),
            bootloader: None,
            custom: None,
            device_files: None,
            lisp_code: None,
            lisp_vm: SimLispVm::default(),
            qml_hw: None,
            qml_app: None,
            input_sweep: telemetry::InputSweep::default(),
            motor_model: None,
            swd_connected: false,
            swd_memory: BTreeMap::new(),
        })
    }

    fn add_config(&mut self, commands: [ReadCommand; 2], asset: &[u8]) -> Result<(), ProfileError> {
        let schema = Schema::from_qt_compressed(asset)?;
        let defaults = Configuration::defaults(&schema);
        let config = schema.encode_config(&defaults)?;
        for command in &commands {
            let mut reply = Vec::with_capacity(config.len() + 1);
            reply.push(command.id());
            reply.extend_from_slice(&config);
            self.replies.insert(command.id(), frame::encode(&reply)?);
        }
        self.schemas.insert(commands[0].id(), schema);
        if commands[0] == ReadCommand::MotorConfig {
            self.telemetry = Some(SimTelemetry::from_configuration(&defaults));
        }
        Ok(())
    }

    fn set_config(&mut self, command: u8, body: &[u8]) -> Option<Vec<u8>> {
        let read = match command {
            SET_MOTOR_CONFIG => ReadCommand::MotorConfig,
            SET_APPLICATION_CONFIG => ReadCommand::ApplicationConfig,
            _ => return None,
        };
        let config = self.schemas.get(&read.id())?.decode_config(body).ok()?;
        let mut reply = vec![read.id()];
        reply.extend_from_slice(body);
        let reply = frame::encode(&reply).ok()?;
        let acknowledgement = frame::encode(&[command]).ok()?;
        self.replies.insert(read.id(), reply);
        if read == ReadCommand::MotorConfig {
            if let Some(plant) = &mut self.telemetry {
                plant.configure(&config);
            }
        }
        Some(acknowledgement)
    }
}

#[derive(Debug)]
pub struct VirtualController {
    local: Target,
    can_nodes: BTreeMap<u8, Target>,
    receiver: Decoder,
}

impl VirtualController {
    /// Version payloads can come from independently captured transcripts.
    pub fn new(local: &[u8]) -> Result<Self, ProfileError> {
        Ok(Self {
            local: Target::new(local)?,
            can_nodes: BTreeMap::new(),
            receiver: Decoder::default(),
        })
    }

    pub fn add_can_node(&mut self, can_id: u8, payload: &[u8]) -> Result<(), ProfileError> {
        self.can_nodes.insert(can_id, Target::new(payload)?);
        Ok(())
    }

    pub fn demo() -> Result<Self, ProfileError> {
        let mut controller = Self::new(DEMO_LOCAL)?;
        controller.add_can_node(DEMO_CAN_ID, DEMO_CAN)?;
        let remote = controller.can_nodes.get_mut(&DEMO_CAN_ID).unwrap();
        demo_config(
            &mut controller.local,
            include_bytes!("../../../resources/schemas/8.00/parameters_mcconf.xml.qz"),
            include_bytes!("../../../resources/schemas/8.00/parameters_appconf.xml.qz"),
        )?;
        demo_config(
            remote,
            include_bytes!("../../../resources/schemas/3.55/parameters_mcconf.xml.qz"),
            include_bytes!("../../../resources/schemas/3.55/parameters_appconf.xml.qz"),
        )?;
        controller.local.motor_model = Some(MotorMeasurements {
            resistance_mohm: 16.4,
            inductance_uh: 23.8,
            flux_linkage_mwb: 5.2,
        });
        controller.local.device_files = Some(SimDeviceFiles::default());
        controller.local.lisp_code = Some(
            LispSource {
                source:
                    "; Virtual controller example\n(import \"example.bin\" 'example)\n(+ 1 2)\n"
                        .into(),
                imports: vec![LispImport {
                    tag: "example".into(),
                    data: (0..=u8::MAX).cycle().take(850).collect(),
                }],
            }
            .to_bytes()?,
        );
        controller.local.qml_hw = Some(device_qml_fixture("Virtual hardware panel", false)?);
        controller.local.qml_app = Some(device_qml_fixture("Virtual application panel", true)?);
        remote.motor_model = Some(MotorMeasurements {
            resistance_mohm: 22.8,
            inductance_uh: 41.6,
            flux_linkage_mwb: 6.8,
        });
        controller.local.custom = Some(CustomConfig::new(include_bytes!(
            "../../../resources/simulator/custom-schema.xml.qz"
        ))?);
        controller.local.bootloader = Some(SimBootloader::default());
        remote.bootloader = Some(SimBootloader::default());
        Ok(controller)
    }

    pub fn installed_simulated_image(&self, target: Option<u8>) -> Option<&[u8]> {
        let target = match target {
            None => &self.local,
            Some(node) => self.can_nodes.get(&node)?,
        };
        target.bootloader.as_ref()?.booted()
    }

    pub fn motor_measurements(&self, can_id: Option<u8>) -> Option<MotorMeasurements> {
        match can_id {
            None => self.local.motor_model,
            Some(id) => self.can_nodes.get(&id)?.motor_model,
        }
    }

    pub fn set_throttle(&mut self, can_id: Option<u8>, percent: Option<u8>) -> bool {
        if percent.is_some_and(|value| value > 100) {
            return false;
        }
        let target = match can_id {
            None => Some(&mut self.local),
            Some(id) => self.can_nodes.get_mut(&id),
        };
        let Some(plant) = target.and_then(|target| target.telemetry.as_mut()) else {
            return false;
        };
        plant.set_throttle(percent);
        true
    }

    pub fn can_status_frames(&self) -> Vec<(u32, bool, Vec<u8>)> {
        let mut frames = Vec::new();
        if let Some(t) = &self.local.telemetry {
            frames.extend(t.can_status_frames(0));
        }
        for (&node, target) in &self.can_nodes {
            if let Some(t) = &target.telemetry {
                frames.extend(t.can_status_frames(node));
            }
        }
        frames
    }

    pub fn receive(&mut self, chunk: &[u8], mut transmit: impl FnMut(&[u8])) {
        let local = &mut self.local;
        let can_nodes = &mut self.can_nodes;
        let discovered_nodes: Vec<u8> = can_nodes.keys().copied().collect();
        self.receiver.push(chunk, |request| {
            if request == [controller_core::can::SCAN_COMMAND] {
                let mut reply = vec![controller_core::can::SCAN_COMMAND];
                reply.extend(can_nodes.keys().copied());
                if let Ok(frame) = frame::encode(&reply) {
                    transmit(&frame);
                }
                return;
            }
            let (target, can_id, command, body) = match request {
                [FORWARD_CAN_COMMAND, node, command, body @ ..] => {
                    (can_nodes.get_mut(node), *node, *command, body)
                }
                [command, body @ ..] => (Some(&mut *local), 0, *command, body),
                _ => return,
            };
            let Some(target) = target else { return };
            if matches!(
                command,
                controller_core::firmware::ERASE_APPLICATION
                    | controller_core::firmware::WRITE_APPLICATION
                    | controller_core::firmware::REBOOT_TO_BOOTLOADER
                    | controller_core::firmware::ERASE_APPLICATION_ALL_CAN
                    | controller_core::firmware::WRITE_APPLICATION_ALL_CAN
                    | controller_core::firmware::REBOOT_ALL_CAN
                    | controller_core::firmware::ERASE_BOOTLOADER
                    | controller_core::firmware::ERASE_BOOTLOADER_ALL_CAN
            ) {
                if let Some(reply) = target
                    .bootloader
                    .as_mut()
                    .and_then(|bootloader| bootloader.receive(command, body))
                {
                    transmit(&reply);
                }
            } else if matches!(
                command,
                BM_CONNECT
                    | BM_ERASE_FLASH_ALL
                    | BM_WRITE_FLASH
                    | BM_REBOOT
                    | BM_DISCONNECT
                    | BM_MAP_PINS_DEFAULT
                    | BM_MAP_PINS_NRF5X
                    | BM_MEM_READ
                    | BM_HALT_REQ
                    | BM_MEM_WRITE
            ) {
                if let Some(reply) = swd_reply(target, command, body) {
                    transmit(&reply);
                }
            } else if matches!(command, TERMINAL_CMD | TERMINAL_CMD_SYNC) {
                let cmd_text = String::from_utf8_lossy(body);
                if let Some(reply) = terminal_reply(
                    &cmd_text,
                    &target.hardware_name,
                    can_id,
                    &discovered_nodes,
                    target.telemetry.as_ref(),
                    target.lisp_vm.running,
                ) {
                    transmit(&reply);
                }
            } else if matches!(
                command,
                ERASE_LISP | WRITE_LISP | ERASE_QML_APP | WRITE_QML_APP
            ) {
                if let Some(reply) = code_write_reply(target, command, body) {
                    transmit(&reply);
                }
            } else if matches!(command, LISP_SET_RUNNING | LISP_GET_STATS | LISP_REPL_CMD) {
                if let Some(reply) = target
                    .lisp_vm
                    .handle(command, body, target.telemetry.as_ref())
                {
                    transmit(&reply);
                }
            } else if command == SAMPLE_PRINT {
                if let Some(frames) = target
                    .telemetry
                    .as_ref()
                    .and_then(|plant| plant.sample_waveforms(body))
                {
                    for wire in frames {
                        transmit(&wire);
                    }
                }
            } else if matches!(
                command,
                SET_DUTY
                    | SET_CURRENT
                    | SET_CURRENT_BRAKE
                    | SET_RPM
                    | SET_POS
                    | SET_HANDBRAKE
                    | SET_CURRENT_REL
                    | ALIVE
                    | MOTOR_ESTOP
                    | SET_ODOMETER
                    | RESET_STATS
                    | REBOOT
                    | GET_IMU_CALIBRATION
                    | BMS_SET_CHARGE_ALLOWED
                    | BMS_SET_BALANCE_OVERRIDE
                    | BMS_RESET_COUNTERS
                    | BMS_FORCE_BALANCE
                    | BMS_ZERO_CURRENT_OFFSET
            ) {
                if let Some(Some(reply)) = target
                    .telemetry
                    .as_mut()
                    .and_then(|plant| plant.handle_control(command, body))
                {
                    transmit(&reply);
                }
            } else if matches!(
                command,
                DETECT_MOTOR_R_L
                    | DETECT_MOTOR_FLUX_LINKAGE_OPENLOOP
                    | DETECT_HALL_FOC
                    | DETECT_ENCODER
                    | DETECT_APPLY_ALL_FOC
                    | NRF_START_PAIRING
            ) {
                if let Some(reply) = detection_reply(target, command, body) {
                    transmit(&reply);
                }
            } else if command == SET_CUSTOM_CONFIG {
                if let Some(reply) = target.custom.as_mut().and_then(|custom| custom.write(body)) {
                    transmit(&reply);
                }
            } else if matches!(command, READ_LISP | READ_QML_HW | READ_QML_APP) {
                if let Some(reply) = code_reply(target, command, body) {
                    transmit(&reply);
                }
            } else if matches!(
                command,
                CUSTOM_CONFIG | CUSTOM_CONFIG_DEFAULT | CUSTOM_CONFIG_XML
            ) {
                if let Some(reply) = target
                    .custom
                    .as_ref()
                    .and_then(|custom| custom.reply(command, body))
                {
                    transmit(&reply);
                }
            } else if let Some(kind) = DiagnosticKind::from_id(command) {
                if let Some(reply) = telemetry::diagnostics(
                    kind,
                    body,
                    can_id,
                    &mut target.input_sweep,
                    target.telemetry.as_ref(),
                ) {
                    transmit(&reply);
                }
            } else if matches!(
                command,
                FILE_LIST | FILE_READ | FILE_WRITE | FILE_MKDIR | FILE_REMOVE
            ) {
                if let Some(reply) = target
                    .device_files
                    .as_mut()
                    .and_then(|files| files.reply(command, body))
                {
                    transmit(&reply);
                }
            } else if !body.is_empty() {
                if let Some(reply) = target.set_config(command, body) {
                    transmit(&reply);
                }
            } else if let Some(reply) = target.replies.get(&command) {
                transmit(reply);
            } else if let Some(reply) = target
                .telemetry
                .as_mut()
                .and_then(|plant| plant.sample(command, can_id))
            {
                transmit(&reply);
            }
        });
    }

    pub fn reset_receiver(&mut self) {
        self.receiver.reset();
    }

    /// Serve one byte stream and discard partial receive state at its boundary.
    pub fn serve(&mut self, stream: &mut (impl Read + Write)) -> io::Result<()> {
        self.reset_receiver();
        let mut buffer = [0; 4096];
        loop {
            let len = stream.read(&mut buffer)?;
            if len == 0 {
                return Ok(());
            }
            let mut result = Ok(());
            self.receive(&buffer[..len], |reply| {
                if result.is_ok() {
                    result = stream.write_all(reply);
                }
            });
            result?;
        }
    }
}

fn device_qml_fixture(title: &str, fullscreen: bool) -> Result<Vec<u8>, ProfileError> {
    let mut source =
        format!("import QtQuick\nItem {{ property string panelTitle: \"{title}\" }}\n");
    // Keep the compressed fixture large enough to exercise several wire chunks.
    for seed in 0u32..220 {
        use std::fmt::Write as _;
        writeln!(source, "// {:08x}", seed.wrapping_mul(2654435761)).unwrap();
    }
    // Firmware excludes the flash envelope from read replies.
    Ok(pack_device_qml(&source, fullscreen)?[8..].to_vec())
}

fn code_reply(target: &Target, command: u8, request: &[u8]) -> Option<Vec<u8>> {
    let &[a, b, c, d, e, f, g, h] = <&[u8; 8]>::try_from(request).ok()?;
    let length = u32::from_be_bytes([a, b, c, d]);
    let offset = u32::from_be_bytes([e, f, g, h]);
    let (read, code) = match command {
        READ_LISP => (
            ReadCommand::LispCode { length, offset },
            target.lisp_code.as_deref(),
        ),
        READ_QML_HW => (
            ReadCommand::DeviceQml {
                slot: QmlSlot::Hardware,
                length,
                offset,
            },
            target.qml_hw.as_deref(),
        ),
        READ_QML_APP => (
            ReadCommand::DeviceQml {
                slot: QmlSlot::Application,
                length,
                offset,
            },
            target.qml_app.as_deref(),
        ),
        _ => return None,
    };
    if !read.is_valid() {
        return None;
    }
    let code = code?;
    let chunk = code.get(offset as usize..(offset + length) as usize)?;
    let mut reply = vec![command];
    reply.extend((code.len() as u32).to_be_bytes());
    reply.extend(offset.to_be_bytes());
    reply.extend(chunk);
    frame::encode(&reply).ok()
}

fn code_write_reply(target: &mut Target, command: u8, body: &[u8]) -> Option<Vec<u8>> {
    match command {
        ERASE_LISP => {
            target.lisp_vm.running = false;
            target.lisp_code = Some(Vec::new());
            frame::encode(&[ERASE_LISP, 1]).ok()
        }
        ERASE_QML_APP => {
            target.qml_app = Some(Vec::new());
            frame::encode(&[ERASE_QML_APP, 1]).ok()
        }
        WRITE_LISP | WRITE_QML_APP => {
            let (offset_bytes, data) = body.split_first_chunk::<4>()?;
            let offset = u32::from_be_bytes(*offset_bytes);
            let slot = if command == WRITE_LISP {
                &mut target.lisp_code
            } else {
                &mut target.qml_app
            };
            let buf = slot.get_or_insert_with(Vec::new);
            let start = offset as usize;
            let end = start.checked_add(data.len())?;
            if end > 2 * 1024 * 1024 {
                let mut reply = vec![command, 0];
                reply.extend(offset.to_be_bytes());
                return frame::encode(&reply).ok();
            }
            if buf.len() < end {
                buf.resize(end, 0);
            }
            buf[start..end].copy_from_slice(data);
            let mut reply = vec![command, 1];
            reply.extend(offset.to_be_bytes());
            frame::encode(&reply).ok()
        }
        _ => None,
    }
}

#[derive(Debug)]
struct CustomConfig {
    xml: &'static [u8],
    schema: Schema,
    config: Vec<u8>,
}

impl CustomConfig {
    fn new(xml: &'static [u8]) -> Result<Self, ProfileError> {
        let schema = Schema::from_qt_compressed(xml)?;
        let config = schema.encode_config(&Configuration::defaults(&schema))?;
        Ok(Self {
            xml,
            schema,
            config,
        })
    }

    fn write(&mut self, body: &[u8]) -> Option<Vec<u8>> {
        let (&0, config_bytes) = body.split_first()? else {
            return None;
        };
        let _ = self.schema.decode_config(config_bytes).ok()?;
        self.config = config_bytes.to_vec();
        frame::encode(&[SET_CUSTOM_CONFIG]).ok()
    }

    fn reply(&self, command: u8, body: &[u8]) -> Option<Vec<u8>> {
        let mut reply = vec![command, 0];
        match (command, body) {
            (CUSTOM_CONFIG | CUSTOM_CONFIG_DEFAULT, [0]) => reply.extend_from_slice(&self.config),
            (CUSTOM_CONFIG_XML, [0, a, b, c, d, e, f, g, h]) => {
                let length = u32::from_be_bytes([*a, *b, *c, *d]) as usize;
                let offset = u32::from_be_bytes([*e, *f, *g, *h]) as usize;
                if length > CHUNK_BYTES {
                    return None;
                }
                let chunk = self.xml.get(offset..offset.checked_add(length)?)?;
                reply.extend((self.xml.len() as u32).to_be_bytes());
                reply.extend((offset as u32).to_be_bytes());
                reply.extend_from_slice(chunk);
            }
            _ => return None,
        }
        frame::encode(&reply).ok()
    }
}

fn detection_reply(target: &Target, command: u8, _body: &[u8]) -> Option<Vec<u8>> {
    let model = target.motor_model?;
    let mut reply = vec![command];
    match command {
        DETECT_MOTOR_R_L => {
            reply.extend(((model.resistance_mohm * 1e3).round() as i32).to_be_bytes());
            reply.extend(((model.inductance_uh * 1e3).round() as i32).to_be_bytes());
            reply.extend(1_200i32.to_be_bytes());
        }
        DETECT_MOTOR_FLUX_LINKAGE_OPENLOOP => {
            reply.extend(((model.flux_linkage_mwb * 1e4).round() as i32).to_be_bytes());
            reply.extend(0i32.to_be_bytes());
            reply.extend(0i32.to_be_bytes());
            reply.push(0);
        }
        DETECT_HALL_FOC => {
            reply.extend([255, 166, 33, 0, 100, 133, 66, 255, 0]);
        }
        DETECT_ENCODER => {
            reply.extend(125_000_000i32.to_be_bytes());
            reply.extend(7_000_000i32.to_be_bytes());
            reply.push(0);
        }
        DETECT_APPLY_ALL_FOC => {
            reply.extend(1i16.to_be_bytes());
        }
        NRF_START_PAIRING => {
            reply.push(0);
        }
        _ => return None,
    }
    frame::encode(&reply).ok()
}

fn swd_reply(target: &mut Target, command: u8, body: &[u8]) -> Option<Vec<u8>> {
    match command {
        BM_CONNECT => {
            target.swd_connected = true;
            let mut reply = vec![BM_CONNECT];
            reply.extend(1i16.to_be_bytes());
            frame::encode(&reply).ok()
        }
        BM_DISCONNECT => {
            target.swd_connected = false;
            frame::encode(&[BM_DISCONNECT]).ok()
        }
        BM_HALT_REQ => frame::encode(&[BM_HALT_REQ]).ok(),
        BM_MAP_PINS_DEFAULT | BM_MAP_PINS_NRF5X => {
            let mut reply = vec![command];
            reply.extend(1i16.to_be_bytes());
            frame::encode(&reply).ok()
        }
        BM_ERASE_FLASH_ALL => {
            if !target.swd_connected {
                let mut reply = vec![BM_ERASE_FLASH_ALL];
                reply.extend((-1i16).to_be_bytes());
                return frame::encode(&reply).ok();
            }
            target.swd_memory.clear();
            let mut reply = vec![BM_ERASE_FLASH_ALL];
            reply.extend(1i16.to_be_bytes());
            frame::encode(&reply).ok()
        }
        BM_WRITE_FLASH | BM_MEM_WRITE => {
            if !target.swd_connected {
                let mut reply = vec![command];
                reply.extend((-1i16).to_be_bytes());
                return frame::encode(&reply).ok();
            }
            let (addr_bytes, data) = body.split_first_chunk::<4>()?;
            let base = u32::from_be_bytes(*addr_bytes);
            for (idx, &byte) in data.iter().enumerate() {
                target
                    .swd_memory
                    .insert(base.wrapping_add(idx as u32), byte);
            }
            let mut reply = vec![command];
            reply.extend(1i16.to_be_bytes());
            frame::encode(&reply).ok()
        }
        BM_REBOOT => {
            let status: i16 = if target.swd_connected { 1 } else { -1 };
            let mut reply = vec![BM_REBOOT];
            reply.extend(status.to_be_bytes());
            frame::encode(&reply).ok()
        }
        BM_MEM_READ => {
            let &[a, b, c, d, e, f] = <&[u8; 6]>::try_from(body).ok()?;
            let base = u32::from_be_bytes([a, b, c, d]);
            let len = usize::from(u16::from_be_bytes([e, f]));
            if !target.swd_connected || len > 480 {
                let mut reply = vec![BM_MEM_READ];
                reply.extend((-1i16).to_be_bytes());
                return frame::encode(&reply).ok();
            }
            let mut reply = Vec::with_capacity(3 + len);
            reply.push(BM_MEM_READ);
            reply.extend(1i16.to_be_bytes());
            for idx in 0..len {
                let byte = target
                    .swd_memory
                    .get(&base.wrapping_add(idx as u32))
                    .copied()
                    .unwrap_or(0xff);
                reply.push(byte);
            }
            frame::encode(&reply).ok()
        }
        _ => None,
    }
}

fn demo_config(target: &mut Target, motor: &[u8], app: &[u8]) -> Result<(), ProfileError> {
    target.add_config(
        [ReadCommand::MotorConfig, ReadCommand::MotorDefaults],
        motor,
    )?;
    target.add_config(
        [
            ReadCommand::ApplicationConfig,
            ReadCommand::ApplicationDefaults,
        ],
        app,
    )?;
    Ok(())
}

mod update;
pub use update::{simulate_update, SimulationError, UpdateSimulation};
