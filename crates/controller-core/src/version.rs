// SPDX-License-Identifier: GPL-3.0-or-later
// Version layout based on VESC Tool commands.cpp, copyright 2016–2022 Benjamin Vedder.

use std::fmt;

pub const FIRMWARE_VERSION_COMMAND: u8 = 0;
pub const FORWARD_CAN_COMMAND: u8 = 34;

pub fn version_request(can_id: Option<u8>) -> Vec<u8> {
    crate::read_command::ReadCommand::FirmwareVersion.request(can_id)
}

#[derive(Debug, PartialEq, Eq, serde::Serialize)]
pub struct FirmwareVersion<'a> {
    pub major: u8,
    pub minor: u8,
    pub hardware_name: &'a str,
    pub uuid: Option<[u8; 12]>,
    pub paired: Option<bool>,
    pub test_build: Option<u8>,
    pub hardware_type: Option<u8>,
    pub custom_configs: Option<u8>,
    pub phase_filters: Option<bool>,
    pub qml_modes: Option<[u8; 2]>,
    pub nrf_flags: Option<u8>,
    pub firmware_name: Option<&'a str>,
    pub hardware_config_crc: Option<u32>,
    pub lisp_bytecode_version: Option<u8>,
    pub unrecognized_tail: &'a [u8],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VersionError {
    UnexpectedCommand,
    Truncated(&'static str),
    InvalidUtf8(&'static str),
}

impl fmt::Display for VersionError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnexpectedCommand => write!(formatter, "expected a firmware version reply"),
            Self::Truncated(field) => write!(formatter, "incomplete {field}"),
            Self::InvalidUtf8(field) => write!(formatter, "invalid UTF-8 in {field}"),
        }
    }
}

impl std::error::Error for VersionError {}

impl<'a> FirmwareVersion<'a> {
    /// Decode known fields in the order appended by firmware. Any optional
    /// field may be absent at the end of a reply from an older controller.
    pub fn parse(payload: &'a [u8]) -> Result<Self, VersionError> {
        let Some((&FIRMWARE_VERSION_COMMAND, mut rest)) = payload.split_first() else {
            return Err(VersionError::UnexpectedCommand);
        };
        let [major, minor] = take(&mut rest, "version")?;
        let hardware_name = string(&mut rest, "hardware name")?;
        Ok(Self {
            major,
            minor,
            hardware_name,
            uuid: optional(&mut rest, "UUID")?,
            paired: next(&mut rest).map(|flag| flag != 0),
            test_build: next(&mut rest),
            hardware_type: next(&mut rest),
            custom_configs: next(&mut rest),
            phase_filters: next(&mut rest).map(|flag| flag != 0),
            qml_modes: optional(&mut rest, "QML flags")?,
            nrf_flags: next(&mut rest),
            firmware_name: if rest.is_empty() {
                None
            } else {
                Some(string(&mut rest, "firmware name")?)
            },
            hardware_config_crc: optional(&mut rest, "hardware config CRC")?
                .map(u32::from_be_bytes),
            lisp_bytecode_version: next(&mut rest),
            unrecognized_tail: rest,
        })
    }
}

fn next(rest: &mut &[u8]) -> Option<u8> {
    let (value, remaining) = rest.split_first()?;
    *rest = remaining;
    Some(*value)
}

fn take<const N: usize>(rest: &mut &[u8], field: &'static str) -> Result<[u8; N], VersionError> {
    let (value, remaining) = rest
        .split_first_chunk()
        .ok_or(VersionError::Truncated(field))?;
    *rest = remaining;
    Ok(*value)
}

fn optional<const N: usize>(
    rest: &mut &[u8],
    field: &'static str,
) -> Result<Option<[u8; N]>, VersionError> {
    if rest.is_empty() {
        return Ok(None);
    }
    take(rest, field).map(Some)
}

fn string<'a>(rest: &mut &'a [u8], field: &'static str) -> Result<&'a str, VersionError> {
    let end = rest
        .iter()
        .position(|&byte| byte == 0)
        .ok_or(VersionError::Truncated(field))?;
    let (text, remaining) = rest.split_at(end);
    *rest = &remaining[1..];
    std::str::from_utf8(text).map_err(|_| VersionError::InvalidUtf8(field))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_legacy_prefix_and_preserves_absence() {
        let info = FirmwareVersion::parse(b"\0\x03\x37SIM\0").unwrap();
        assert_eq!((info.major, info.minor, info.hardware_name), (3, 55, "SIM"));
        assert_eq!(info.uuid, None);
        assert_eq!(info.custom_configs, None);
    }

    #[test]
    fn rejects_torn_multibyte_fields() {
        assert_eq!(
            FirmwareVersion::parse(b"\0\x03\x37SIM"),
            Err(VersionError::Truncated("hardware name"))
        );
        assert_eq!(
            FirmwareVersion::parse(b"\0\x03\x37SIM\0\x01"),
            Err(VersionError::Truncated("UUID"))
        );
    }
}
