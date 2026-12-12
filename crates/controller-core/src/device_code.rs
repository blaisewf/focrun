// SPDX-License-Identifier: GPL-3.0-or-later

use crate::read_command::ReadCommand;
use crate::version::FORWARD_CAN_COMMAND;
use crate::wire_float::auto_float_value;

pub const READ_LISP: u8 = 130;
pub const WRITE_LISP: u8 = 131;
pub const ERASE_LISP: u8 = 132;
pub const LISP_SET_RUNNING: u8 = 133;
pub const LISP_GET_STATS: u8 = 134;
pub const LISP_PRINT: u8 = 135;
pub const LISP_REPL_CMD: u8 = 138;
pub const READ_QML_HW: u8 = 117;
pub const READ_QML_APP: u8 = 118;
pub const ERASE_QML_APP: u8 = 120;
pub const WRITE_QML_APP: u8 = 121;
pub(crate) const MAX_LISP_CODE: usize = 32 * 1024 * 1024;
const MAX_QML_WIRE: usize = 2 * 1024 * 1024;
pub const WRITE_CHUNK: usize = 384;
pub const MAX_REPL_BYTES: usize = 511;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QmlSlot {
    Hardware,
    Application,
}

impl QmlSlot {
    pub const fn command_id(self) -> u8 {
        match self {
            Self::Hardware => READ_QML_HW,
            Self::Application => READ_QML_APP,
        }
    }

    pub const fn advertised_mode(self, modes: Option<[u8; 2]>) -> u8 {
        let Some([hardware, application]) = modes else {
            return 0;
        };
        match self {
            Self::Hardware => hardware,
            Self::Application => application,
        }
    }
}

pub fn decode_qml_source(payload: &[u8]) -> Result<String, crate::package::PackageError> {
    use crate::package::PackageError;
    if payload.len() > MAX_QML_WIRE {
        return Err(PackageError::TooLarge(MAX_QML_WIRE));
    }
    let bytes = crate::qt_compressed::decompress(payload, MAX_LISP_CODE)?;
    String::from_utf8(bytes).map_err(|_| PackageError::QmlSlot)
}
pub(crate) const READ_CHUNK: u32 = 400;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum CodeReadError {
    #[error("code reply does not match the requested offset")]
    WrongChunk,
    #[error("controller reported an invalid code size or changed size during the read")]
    Size,
    #[error("code reply contains a different number of bytes than requested")]
    ChunkLength,
}

/// Tracks a read of the entire stored program, in the selected controller slot.
#[derive(Default)]
pub struct CodeRead {
    qml: Option<QmlSlot>,
    total: Option<u32>,
    offset: u32,
}

impl CodeRead {
    pub fn qml(slot: QmlSlot) -> Self {
        Self {
            qml: Some(slot),
            ..Self::default()
        }
    }

    pub fn next_request(&self) -> Option<ReadCommand> {
        // The firmware returns size and offset even for a zero-byte probe.
        // This also works when the stored program is shorter than one chunk.
        let length = match self.total {
            None => 0,
            Some(total) if self.offset < total => (total - self.offset).min(READ_CHUNK),
            Some(_) => return None,
        };
        let offset = self.offset;
        Some(match self.qml {
            None => ReadCommand::LispCode { length, offset },
            Some(slot) => ReadCommand::DeviceQml {
                slot,
                length,
                offset,
            },
        })
    }

    pub fn accept<'a>(&mut self, reply: &'a [u8]) -> Result<&'a [u8], CodeReadError> {
        let command = self.next_request().ok_or(CodeReadError::WrongChunk)?;
        let length = match command {
            ReadCommand::LispCode { length, .. } | ReadCommand::DeviceQml { length, .. } => length,
            _ => unreachable!("a code reader only issues code reads"),
        };
        let body = command.reply_body(reply).ok_or(CodeReadError::WrongChunk)?;
        let (header, bytes) = body
            .split_first_chunk::<8>()
            .ok_or(CodeReadError::WrongChunk)?;
        let [a, b, c, d, _, _, _, _] = *header;
        let total = u32::from_be_bytes([a, b, c, d]);
        let max = if self.qml.is_some() {
            MAX_QML_WIRE
        } else {
            MAX_LISP_CODE
        };
        if total as usize > max || self.total.is_some_and(|known| known != total) {
            return Err(CodeReadError::Size);
        }
        if bytes.len() != length as usize {
            return Err(CodeReadError::ChunkLength);
        }
        self.total = Some(total);
        self.offset += length;
        Ok(bytes)
    }
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum LispControlError {
    #[error("LispBM REPL expression cannot be empty")]
    EmptyExpression,
    #[error("LispBM REPL expression exceeds {MAX_REPL_BYTES} bytes")]
    ExpressionTooLong,
    #[error("LispBM REPL expression contains NUL bytes")]
    InvalidExpression,
    #[error("unexpected LispBM controller reply")]
    WrongCommand,
    #[error("truncated LispBM reply field {0}")]
    Truncated(&'static str),
    #[error("non-finite LispBM numeric value")]
    NonFinite,
    #[error("code payload is empty or exceeds size limit")]
    InvalidSize,
    #[error("controller rejected the code operation")]
    Rejected,
    #[error("controller acknowledged an unexpected write offset")]
    WrongOffset,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct LispBinding {
    pub name: String,
    pub value: f64,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct LispStats {
    pub cpu_use_percent: f64,
    pub heap_use_percent: f64,
    pub mem_use_percent: f64,
    pub stack_use_percent: f64,
    pub result: String,
    pub bindings: Vec<LispBinding>,
}

pub fn parse_lisp_stats(payload: &[u8]) -> Result<LispStats, LispControlError> {
    let mut body = payload
        .strip_prefix(&[LISP_GET_STATS])
        .ok_or(LISP_GET_STATS)
        .map_err(|_| LispControlError::WrongCommand)?;
    let cpu_use_percent = read_fixed16(&mut body, "cpu_use", 1e2)?;
    let heap_use_percent = read_fixed16(&mut body, "heap_use", 1e2)?;
    let mem_use_percent = read_fixed16(&mut body, "mem_use", 1e2)?;
    let stack_use_percent = read_fixed16(&mut body, "stack_use", 1e2)?;
    let result = read_cstr(&mut body, "result")?;
    let mut bindings = Vec::new();
    while !body.is_empty() {
        let name = read_cstr(&mut body, "binding name")?;
        let (chunk, rest) = body
            .split_first_chunk::<4>()
            .ok_or(LispControlError::Truncated("binding value"))?;
        body = rest;
        let value =
            auto_float_value(u32::from_be_bytes(*chunk)).ok_or(LispControlError::NonFinite)?;
        bindings.push(LispBinding { name, value });
    }
    Ok(LispStats {
        cpu_use_percent,
        heap_use_percent,
        mem_use_percent,
        stack_use_percent,
        result,
        bindings,
    })
}

pub fn parse_lisp_print(payload: &[u8]) -> Result<String, LispControlError> {
    let body = payload
        .strip_prefix(&[LISP_PRINT])
        .ok_or(LispControlError::WrongCommand)?;
    let body = body.strip_suffix(&[0]).unwrap_or(body);
    Ok(String::from_utf8_lossy(body).into_owned())
}

pub fn validate_repl_expression(expr: &str) -> Result<&str, LispControlError> {
    let trimmed = expr.trim();
    if trimmed.is_empty() {
        return Err(LispControlError::EmptyExpression);
    }
    if trimmed.len() > MAX_REPL_BYTES {
        return Err(LispControlError::ExpressionTooLong);
    }
    if trimmed.bytes().any(|b| b == 0) {
        return Err(LispControlError::InvalidExpression);
    }
    Ok(trimmed)
}

pub fn encode_lisp_set_running(running: bool, can_id: Option<u8>) -> Vec<u8> {
    let mut bytes = prefix_can(can_id, LISP_SET_RUNNING);
    bytes.push(u8::from(running));
    bytes
}

pub fn parse_bool_ack(expected_command: u8, payload: &[u8]) -> Result<bool, LispControlError> {
    match payload {
        [cmd, ok] if *cmd == expected_command => Ok(*ok != 0),
        _ => Err(LispControlError::WrongCommand),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CodeUploadTarget {
    Lisp,
    QmlApplication,
}

impl CodeUploadTarget {
    pub const fn erase_command(self) -> u8 {
        match self {
            Self::Lisp => ERASE_LISP,
            Self::QmlApplication => ERASE_QML_APP,
        }
    }

    pub const fn write_command(self) -> u8 {
        match self {
            Self::Lisp => WRITE_LISP,
            Self::QmlApplication => WRITE_QML_APP,
        }
    }
}

/// Chunked erase-then-write state machine for LispBM and QML application slots.
pub struct CodeUpload {
    target: CodeUploadTarget,
    data: Vec<u8>,
    erased: bool,
    offset: usize,
}

impl CodeUpload {
    pub fn new(target: CodeUploadTarget, data: Vec<u8>) -> Result<Self, LispControlError> {
        let limit = match target {
            CodeUploadTarget::Lisp => MAX_LISP_CODE,
            CodeUploadTarget::QmlApplication => MAX_QML_WIRE,
        };
        if data.is_empty() || data.len() > limit {
            return Err(LispControlError::InvalidSize);
        }
        Ok(Self {
            target,
            data,
            erased: false,
            offset: 0,
        })
    }

    pub fn next_request(&self, can_id: Option<u8>) -> Option<Vec<u8>> {
        if !self.erased {
            return Some(prefix_can(can_id, self.target.erase_command()));
        }
        if self.offset >= self.data.len() {
            return None;
        }
        let end = (self.offset + WRITE_CHUNK).min(self.data.len());
        let mut bytes = prefix_can(can_id, self.target.write_command());
        bytes.extend((self.offset as u32).to_be_bytes());
        bytes.extend_from_slice(&self.data[self.offset..end]);
        Some(bytes)
    }

    pub fn accept(&mut self, reply: &[u8]) -> Result<bool, LispControlError> {
        if !self.erased {
            let ok = parse_bool_ack(self.target.erase_command(), reply)?;
            if !ok {
                return Err(LispControlError::Rejected);
            }
            self.erased = true;
            return Ok(false);
        }
        if self.offset >= self.data.len() {
            return Err(LispControlError::WrongCommand);
        }
        let Some([cmd, ok, a, b, c, d]) = reply.get(..6).and_then(|s| <[u8; 6]>::try_from(s).ok())
        else {
            return Err(LispControlError::WrongCommand);
        };
        if cmd != self.target.write_command() {
            return Err(LispControlError::WrongCommand);
        }
        if ok == 0 {
            return Err(LispControlError::Rejected);
        }
        let ack_offset = u32::from_be_bytes([a, b, c, d]) as usize;
        if ack_offset != self.offset {
            return Err(LispControlError::WrongOffset);
        }
        self.offset = (self.offset + WRITE_CHUNK).min(self.data.len());
        Ok(self.offset >= self.data.len())
    }
}

fn prefix_can(can_id: Option<u8>, command: u8) -> Vec<u8> {
    match can_id {
        None => vec![command],
        Some(node) => vec![FORWARD_CAN_COMMAND, node, command],
    }
}

fn read_fixed16(body: &mut &[u8], name: &'static str, scale: f64) -> Result<f64, LispControlError> {
    let (chunk, rest) = body
        .split_first_chunk::<2>()
        .ok_or(LispControlError::Truncated(name))?;
    *body = rest;
    Ok(f64::from(i16::from_be_bytes(*chunk)) / scale)
}

fn read_cstr(body: &mut &[u8], name: &'static str) -> Result<String, LispControlError> {
    let nul = body
        .iter()
        .position(|&b| b == 0)
        .ok_or(LispControlError::Truncated(name))?;
    let text = String::from_utf8_lossy(&body[..nul]).into_owned();
    *body = &body[nul + 1..];
    Ok(text)
}

#[cfg(test)]
mod read_tests {
    use super::*;

    #[test]
    fn rejects_uncorrelated_or_partial_chunks_without_advancing() {
        let mut read = CodeRead::default();
        let probe = read.next_request().unwrap();
        assert_eq!(probe.request(Some(7)), [34, 7, 130, 0, 0, 0, 0, 0, 0, 0, 0]);
        assert_eq!(
            read.accept(&[130, 255, 255, 255, 255, 0, 0, 0, 0]),
            Err(CodeReadError::Size)
        );
        assert!(read
            .accept(&[130, 0, 0, 0, 2, 0, 0, 0, 0])
            .unwrap()
            .is_empty());
        let request = read.next_request().unwrap();
        assert_eq!(request.request(None), [130, 0, 0, 0, 2, 0, 0, 0, 0]);
        assert_eq!(
            read.accept(&[130, 0, 0, 0, 2, 0, 0, 0, 1, 0, 255]),
            Err(CodeReadError::WrongChunk)
        );
        assert_eq!(
            read.accept(&[130, 0, 0, 0, 3, 0, 0, 0, 0, 0, 255]),
            Err(CodeReadError::Size)
        );
        assert_eq!(
            read.accept(&[130, 0, 0, 0, 2, 0, 0, 0, 0, 0]),
            Err(CodeReadError::ChunkLength)
        );
        assert_eq!(read.next_request(), Some(request));
        assert_eq!(
            read.accept(&[130, 0, 0, 0, 2, 0, 0, 0, 0, 0, 255]).unwrap(),
            [0, 255]
        );
        assert_eq!(read.next_request(), None);
    }
}
