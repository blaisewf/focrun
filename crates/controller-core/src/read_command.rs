// SPDX-License-Identifier: GPL-3.0-or-later

use crate::config::ConfigKind;
use crate::custom_config::{CUSTOM_CONFIG, CUSTOM_CONFIG_DEFAULT, CUSTOM_CONFIG_XML};
use crate::device_code::{QmlSlot, READ_CHUNK, READ_LISP};
use crate::device_files::{valid_marker, valid_path, FILE_LIST, FILE_READ};
use crate::diagnostics::DiagnosticKind;
use crate::version::FORWARD_CAN_COMMAND;

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReadCommand {
    FirmwareVersion,
    CanScan,
    MotorTelemetry,
    MotorConfig,
    MotorDefaults,
    ApplicationConfig,
    ApplicationDefaults,
    SetupTelemetry,
    Diagnostics(DiagnosticKind),
    LispCode {
        length: u32,
        offset: u32,
    },
    DeviceQml {
        slot: QmlSlot,
        length: u32,
        offset: u32,
    },
    CustomSchema {
        index: u8,
        length: u32,
        offset: u32,
    },
    CustomConfig {
        index: u8,
        defaults: bool,
    },
    FileList {
        path: String,
        after: String,
    },
    FileRead {
        path: String,
        offset: u32,
    },
}

impl ReadCommand {
    pub const fn config(kind: ConfigKind, defaults: bool) -> Option<Self> {
        match (kind, defaults) {
            (ConfigKind::Motor, false) => Some(Self::MotorConfig),
            (ConfigKind::Motor, true) => Some(Self::MotorDefaults),
            (ConfigKind::Application, false) => Some(Self::ApplicationConfig),
            (ConfigKind::Application, true) => Some(Self::ApplicationDefaults),
            (ConfigKind::Custom, _) => None,
        }
    }

    pub const fn id(&self) -> u8 {
        match self {
            Self::FirmwareVersion => 0,
            Self::CanScan => crate::can::SCAN_COMMAND,
            Self::MotorTelemetry => crate::telemetry::MOTOR_VALUES,
            Self::MotorConfig => 14,
            Self::MotorDefaults => 15,
            Self::ApplicationConfig => 17,
            Self::ApplicationDefaults => 18,
            Self::SetupTelemetry => crate::telemetry::SETUP_VALUES,
            Self::Diagnostics(kind) => kind.id(),
            Self::LispCode { .. } => READ_LISP,
            Self::DeviceQml { slot, .. } => slot.command_id(),
            Self::CustomSchema { .. } => CUSTOM_CONFIG_XML,
            Self::CustomConfig {
                defaults: false, ..
            } => CUSTOM_CONFIG,
            Self::CustomConfig { defaults: true, .. } => CUSTOM_CONFIG_DEFAULT,
            Self::FileList { .. } => FILE_LIST,
            Self::FileRead { .. } => FILE_READ,
        }
    }

    pub const fn timeout_ms(&self) -> u32 {
        match self {
            // Upstream allows five seconds for up to 255 consecutive pings.
            Self::CanScan => 5_000,
            _ => 3_000,
        }
    }

    pub fn is_valid(&self) -> bool {
        match self {
            Self::CustomSchema { length, offset, .. } => {
                (1..=crate::custom_config::CHUNK_BYTES as u32).contains(length)
                    && offset.checked_add(*length).is_some_and(|end| {
                        end as usize <= crate::custom_config::MAX_COMPRESSED_BYTES
                    })
            }
            Self::FileList { path, after } => valid_path(path) && valid_marker(after, true),
            Self::FileRead { path, offset } => {
                path != "/" && valid_path(path) && i32::try_from(*offset).is_ok()
            }
            Self::LispCode { length, offset } | Self::DeviceQml { length, offset, .. } => {
                *length <= READ_CHUNK
                    && (*length != 0 || *offset == 0)
                    && offset
                        .checked_add(*length)
                        .is_some_and(|end| i32::try_from(end).is_ok())
            }
            _ => true,
        }
    }

    pub fn request(&self, can_id: Option<u8>) -> Vec<u8> {
        let mut bytes = match can_id {
            None => vec![self.id()],
            Some(id) => vec![FORWARD_CAN_COMMAND, id, self.id()],
        };
        match self {
            Self::CustomSchema {
                index,
                length,
                offset,
            } => {
                bytes.push(*index);
                bytes.extend(length.to_be_bytes());
                bytes.extend(offset.to_be_bytes());
            }
            Self::CustomConfig { index, .. } => bytes.push(*index),
            Self::LispCode { length, offset } | Self::DeviceQml { length, offset, .. } => {
                bytes.extend(length.to_be_bytes());
                bytes.extend(offset.to_be_bytes());
            }
            Self::Diagnostics(kind) => {
                if let Some(mask) = kind.full_mask() {
                    bytes.extend(mask.to_be_bytes());
                }
            }
            Self::FileList { path, after } => {
                bytes.extend(path.as_bytes());
                bytes.push(0);
                bytes.extend(after.as_bytes());
                bytes.push(0);
            }
            Self::FileRead { path, offset } => {
                bytes.extend(path.as_bytes());
                bytes.push(0);
                bytes.extend(offset.to_be_bytes());
            }
            _ => {}
        }
        bytes
    }

    pub fn reply_body<'a>(&self, payload: &'a [u8]) -> Option<&'a [u8]> {
        let (&id, body) = payload.split_first()?;
        if id != self.id() {
            return None;
        }
        match self {
            Self::LispCode { offset, .. } | Self::DeviceQml { offset, .. } => {
                let (_, rest) = body.split_first_chunk::<4>()?;
                rest.starts_with(&offset.to_be_bytes()).then_some(body)
            }
            Self::CustomConfig { index, .. } => body.strip_prefix(&[*index]),
            Self::CustomSchema { index, offset, .. } => {
                let body = body.strip_prefix(&[*index])?;
                let (_, rest) = body.split_first_chunk::<4>()?;
                rest.starts_with(&offset.to_be_bytes()).then_some(body)
            }
            Self::FileRead { offset, .. } => {
                body.starts_with(&offset.to_be_bytes()).then_some(body)
            }
            _ => Some(body),
        }
    }
}

/// Shared request framing and response filtering for transport adapters.
pub struct ReadExchange {
    command: ReadCommand,
    decoder: crate::frame::Decoder,
}

impl ReadExchange {
    pub fn new(command: ReadCommand) -> Self {
        Self {
            command,
            decoder: crate::frame::Decoder::default(),
        }
    }

    pub fn wire_request(&self, can_id: Option<u8>) -> Vec<u8> {
        crate::frame::encode(&self.command.request(can_id))
            .expect("read request fits the framing limit")
    }

    pub fn timeout_ms(&self) -> u32 {
        self.command.timeout_ms()
    }

    pub fn receive(&mut self, bytes: &[u8]) -> Option<Vec<u8>> {
        let mut reply = None;
        self.decoder.push(bytes, |frame| {
            if reply.is_none() && self.command.reply_body(frame).is_some() {
                reply = Some(frame.to_vec());
            }
        });
        reply
    }
}
