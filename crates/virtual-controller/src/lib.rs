// SPDX-License-Identifier: GPL-3.0-or-later

//! Hardware-free protocol peer for firmware identity and read-only configuration.

#![forbid(unsafe_code)]

mod bootloader;
mod device_files;
mod telemetry;

use std::collections::BTreeMap;
use std::io::{self, Read, Write};

use bootloader::SimBootloader;
use controller_core::config::{
    ConfigError, Configuration, Schema, SET_APPLICATION_CONFIG, SET_MOTOR_CONFIG,
};
use controller_core::custom_config::{
    CHUNK_BYTES, CUSTOM_CONFIG, CUSTOM_CONFIG_DEFAULT, CUSTOM_CONFIG_XML,
};
use controller_core::device_code::{QmlSlot, READ_LISP, READ_QML_APP, READ_QML_HW};
use controller_core::device_files::{FILE_LIST, FILE_MKDIR, FILE_READ, FILE_REMOVE, FILE_WRITE};
use controller_core::diagnostics::DiagnosticKind;
use controller_core::frame::{self, Decoder};
use controller_core::lisp::{LispImport, LispSource};
use controller_core::package::pack_device_qml;
use controller_core::read_command::ReadCommand;
use controller_core::setup::MotorMeasurements;
use device_files::SimDeviceFiles;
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
    replies: BTreeMap<u8, Vec<u8>>,
    telemetry: Option<SimTelemetry>,
    schemas: BTreeMap<u8, Schema>,
    bootloader: Option<SimBootloader>,
    custom: Option<CustomConfig>,
    device_files: Option<SimDeviceFiles>,
    lisp_code: Option<Vec<u8>>,
    qml_hw: Option<Vec<u8>>,
    qml_app: Option<Vec<u8>>,
    input_sweep: telemetry::InputSweep,
    motor_model: Option<MotorMeasurements>,
}

impl Target {
    fn new(payload: &[u8]) -> Result<Self, ProfileError> {
        FirmwareVersion::parse(payload)?;
        Ok(Self {
            replies: BTreeMap::from([(FIRMWARE_VERSION_COMMAND, frame::encode(payload)?)]),
            telemetry: None,
            schemas: BTreeMap::new(),
            bootloader: None,
            custom: None,
            device_files: None,
            lisp_code: None,
            qml_hw: None,
            qml_app: None,
            input_sweep: telemetry::InputSweep::default(),
            motor_model: None,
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

    pub fn receive(&mut self, chunk: &[u8], mut transmit: impl FnMut(&[u8])) {
        let local = &mut self.local;
        let can_nodes = &mut self.can_nodes;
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
            ) {
                if let Some(reply) = target
                    .bootloader
                    .as_mut()
                    .and_then(|bootloader| bootloader.receive(command, body))
                {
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
                if let Some(reply) =
                    telemetry::diagnostics(kind, body, can_id, &mut target.input_sweep)
                {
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

#[derive(Debug)]
struct CustomConfig {
    xml: &'static [u8],
    config: Vec<u8>,
}

impl CustomConfig {
    fn new(xml: &'static [u8]) -> Result<Self, ProfileError> {
        let schema = Schema::from_qt_compressed(xml)?;
        let config = schema.encode_config(&Configuration::defaults(&schema))?;
        Ok(Self { xml, config })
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
