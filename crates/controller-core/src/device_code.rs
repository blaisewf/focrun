// SPDX-License-Identifier: GPL-3.0-or-later

use crate::read_command::ReadCommand;

pub const READ_LISP: u8 = 130;
pub const READ_QML_HW: u8 = 117;
pub const READ_QML_APP: u8 = 118;
pub(crate) const MAX_LISP_CODE: usize = 32 * 1024 * 1024;
const MAX_QML_WIRE: usize = 2 * 1024 * 1024;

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
