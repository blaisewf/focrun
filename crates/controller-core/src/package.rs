// SPDX-License-Identifier: GPL-3.0-or-later
// Interoperability with VESC Tool's CodeLoader package and device UI formats.

use serde::Serialize;

use crate::frame::crc16;
use crate::qt_compressed::{self, QtCompressionError};

const MARKER: &[u8] = b"VESC Packet";
const MAX_PACKAGE_BYTES: usize = 32 * 1024 * 1024;
const MAX_QML_SLOT: usize = 120 * 1024;
const MAX_FIELDS: usize = 1024;

#[derive(Debug, thiserror::Error)]
pub enum PackageError {
    #[error(transparent)]
    Compression(#[from] QtCompressionError),
    #[error("invalid package header")]
    Header,
    #[error("malformed package field {0:?}")]
    Field(String),
    #[error("too many package fields")]
    TooManyFields,
    #[error("package or code exceeds {0} bytes")]
    TooLarge(usize),
    #[error("invalid device QML slot")]
    QmlSlot,
    #[error("invalid LispBM source or import table: {0}")]
    Lisp(&'static str),
    #[error("invalid LispBM import on line {0}")]
    Import(usize),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PackageField {
    pub name: String,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Package {
    fields: Vec<PackageField>,
}

#[derive(Debug, Serialize)]
pub struct PackageSummary<'a> {
    pub name: Option<&'a str>,
    pub fields: Vec<FieldSummary<'a>>,
    pub has_lisp: bool,
    pub has_qml: bool,
    pub fullscreen: bool,
}

#[derive(Debug, Serialize)]
pub struct FieldSummary<'a> {
    pub name: &'a str,
    pub bytes: usize,
}

impl Package {
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, PackageError> {
        let data = qt_compressed::decompress(bytes, MAX_PACKAGE_BYTES)?;
        let mut data = data.as_slice();
        if terminated(&mut data) != Some(MARKER) {
            return Err(PackageError::Header);
        }
        let mut fields = Vec::new();
        while !data.is_empty() {
            if fields.len() == MAX_FIELDS {
                return Err(PackageError::TooManyFields);
            }
            let name = terminated(&mut data)
                .and_then(|bytes| std::str::from_utf8(bytes).ok())
                .filter(|name| !name.is_empty())
                .ok_or_else(|| PackageError::Field(String::new()))?;
            let payload = take32(&mut data)
                .and_then(|len| {
                    let (payload, rest) = data.split_at_checked(len as usize)?;
                    data = rest;
                    Some(payload)
                })
                .ok_or_else(|| PackageError::Field(name.into()))?;
            if name == "qmlIsFullscreen" && payload.len() != 1 {
                return Err(PackageError::Field(name.into()));
            }
            fields.push(PackageField {
                name: name.into(),
                data: payload.to_vec(),
            });
        }
        Ok(Self { fields })
    }

    pub fn from_fields(fields: Vec<PackageField>) -> Result<Self, PackageError> {
        if fields.len() > MAX_FIELDS {
            return Err(PackageError::TooManyFields);
        }
        for field in &fields {
            validate_field(field)?;
        }
        Ok(Self { fields })
    }

    pub fn fields(&self) -> &[PackageField] {
        &self.fields
    }

    /// The original loader uses the last occurrence of a repeated field.
    pub fn field(&self, name: &str) -> Option<&[u8]> {
        self.fields
            .iter()
            .rev()
            .find(|field| field.name == name)
            .map(|field| field.data.as_slice())
    }

    pub fn summary(&self) -> PackageSummary<'_> {
        PackageSummary {
            name: self
                .field("name")
                .and_then(|data| std::str::from_utf8(data).ok()),
            has_lisp: self.field("lispData").is_some_and(|data| !data.is_empty()),
            has_qml: self.field("qmlFile").is_some_and(|data| !data.is_empty()),
            fullscreen: self
                .field("qmlIsFullscreen")
                .is_some_and(|data| data != [0]),
            fields: self
                .fields
                .iter()
                .map(|field| FieldSummary {
                    name: &field.name,
                    bytes: field.data.len(),
                })
                .collect(),
        }
    }

    pub fn to_bytes(&self) -> Result<Vec<u8>, PackageError> {
        let mut data = MARKER.to_vec();
        data.push(0);
        for field in &self.fields {
            if field.name.len() + field.data.len() + 5 > MAX_PACKAGE_BYTES - data.len() {
                return Err(PackageError::TooLarge(MAX_PACKAGE_BYTES));
            }
            data.extend_from_slice(field.name.as_bytes());
            data.push(0);
            data.extend((field.data.len() as u32).to_be_bytes());
            data.extend_from_slice(&field.data);
        }
        Ok(qt_compressed::compress(&data)?)
    }
}

fn validate_field(field: &PackageField) -> Result<(), PackageError> {
    if field.name.is_empty()
        || field.name.contains('\0')
        || (field.name == "qmlIsFullscreen" && field.data.len() != 1)
    {
        return Err(PackageError::Field(field.name.clone()));
    }
    Ok(())
}

pub fn pack_device_qml(source: &str, fullscreen: bool) -> Result<Vec<u8>, PackageError> {
    let mut text = String::from("import Vedder.vesc.vescinterface 1.0;import \"qrc:/mobile\";");
    if source.len() > MAX_PACKAGE_BYTES - text.len() {
        return Err(PackageError::TooLarge(MAX_PACKAGE_BYTES));
    }
    text.push_str(source);
    let zlib = qt_compressed::compress(text.as_bytes())?;
    if zlib.len() + 8 > MAX_QML_SLOT {
        return Err(PackageError::TooLarge(MAX_QML_SLOT));
    }
    let mode: u16 = if fullscreen { 2 } else { 1 };
    let mut bytes = (zlib.len() as u32).to_be_bytes().to_vec();
    let mut body = mode.to_be_bytes().to_vec();
    body.extend(zlib);
    bytes.extend(crc16(&body).to_be_bytes());
    bytes.extend(body);
    Ok(bytes)
}

pub fn unpack_device_qml(bytes: &[u8]) -> Result<(bool, String), PackageError> {
    let (header, body) = bytes
        .split_first_chunk::<8>()
        .ok_or(PackageError::QmlSlot)?;
    let [a, b, c, d, crc_hi, crc_lo, mode_hi, mode_lo] = *header;
    if bytes.len() > MAX_QML_SLOT
        || u32::from_be_bytes([a, b, c, d]) as usize != body.len()
        || crc16(&bytes[6..]) != u16::from_be_bytes([crc_hi, crc_lo])
    {
        return Err(PackageError::QmlSlot);
    }
    let mode = u16::from_be_bytes([mode_hi, mode_lo]);
    if !matches!(mode, 1 | 2) {
        return Err(PackageError::QmlSlot);
    }
    let text = qt_compressed::decompress(body, MAX_PACKAGE_BYTES)?;
    Ok((
        mode == 2,
        String::from_utf8(text).map_err(|_| PackageError::QmlSlot)?,
    ))
}

pub(crate) fn terminated<'a>(input: &mut &'a [u8]) -> Option<&'a [u8]> {
    let split = input.iter().position(|byte| *byte == 0)?;
    let (text, rest) = input.split_at(split);
    *input = &rest[1..];
    Some(text)
}

pub(crate) fn take32(input: &mut &[u8]) -> Option<u32> {
    let (value, rest) = input.split_first_chunk()?;
    *input = rest;
    Some(u32::from_be_bytes(*value))
}
